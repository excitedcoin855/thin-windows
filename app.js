(() => {
  "use strict";

  const STATE_KEY = "thin-windows.state.v1";
  const SYNC_KEY = "thin-windows.sync.v1";
  const WATER_STEP_ML = 250;
  const DEFAULT_WATER_GOAL_ML = 2000;
  const MAX_BLOCK_START_MIN = 23 * 60 + 30;
  const MAX_PINNED_THREADS = 3;
  const MUST_WIP_LIMIT = 3;
  const DRIFT_DURATION_MS = 5 * 60 * 1000;
  const SENSORY_DURATION_MS = 2 * 60 * 1000;
  const AUTO_SYNC_DEBOUNCE_MS = 2500;
  const GUARDIAN_POLL_INTERVAL_MS = 20000;
  const UNDO_TIMEOUT_MS = 5000;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const ENERGY_LABELS = { low: "Low", steady: "Steady", deep: "Deep" };
  const TIER_ORDER = ["must", "try", "better"];
  const TIER_LABELS = { must: "MUST", try: "TRY TO", better: "BETTER IF" };
  const MEAL_KEYS = ["breakfast", "lunch", "dinner", "snack"];
  const GOAL_COLORS = ["#7f97cc", "#6ea895", "#d49468", "#9e8ec4", "#7da7b8"];

  // Local device date (YYYY-MM-DD), never UTC toISOString().
  function getLocalDateKey(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function isCompletedToday(task) {
    if (!task || task.status !== "done" || !task.completedAt) return false;
    const d = new Date(task.completedAt);
    return !Number.isNaN(d.getTime()) && getLocalDateKey(d) === getLocalDateKey();
  }

  function formatHeaderDate(d = new Date()) {
    try {
      return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    } catch {
      return getLocalDateKey(d);
    }
  }

  function formatMonthLabel(year, monthIndex) {
    try {
      return new Date(year, monthIndex, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
    } catch {
      return `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
    }
  }

  function formatDateShort(dateKey) {
    if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return "";
    if (dateKey === getLocalDateKey()) return "Today";
    const [y, m, day] = dateKey.split("-").map(Number);
    try {
      return new Date(y, m - 1, day).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    } catch {
      return dateKey;
    }
  }

  function formatTimeHHMM(dateOrIso) {
    const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
    if (Number.isNaN(d.getTime())) return "--:--";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    return `${String(Math.floor(totalSec / 60)).padStart(2, "0")}:${String(totalSec % 60).padStart(2, "0")}`;
  }

  function parseHHMM(hhmm) {
    if (typeof hhmm !== "string" || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
    const [h, m] = hhmm.split(":").map(Number);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  function parseStartMinutes(hhmm) {
    const p = parseHHMM(hhmm);
    return p === null ? 9 * 60 : p;
  }

  function minutesToHHMM(total) {
    const clamped = ((Math.round(total) % 1440) + 1440) % 1440;
    return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
  }

  function clampMinutesHHMM(total) {
    const c = Math.min(23 * 60 + 59, Math.max(0, Math.round(total)));
    return `${String(Math.floor(c / 60)).padStart(2, "0")}:${String(c % 60).padStart(2, "0")}`;
  }

  function formatDurationShort(min) {
    if (!min || !Number.isFinite(min)) return "";
    if (min === 60) return "1h";
    if (min === 90) return "1.5h";
    if (min === 120) return "2h";
    if (min % 60 === 0) return `${min / 60}h`;
    return `${min}m`;
  }

  function formatRangeText(startTime, durationMin) {
    const startMin = parseHHMM(startTime);
    if (startMin === null) return "No time";
    const dur = durationMin || 30;
    return `${minutesToHHMM(startMin)} – ${minutesToHHMM(startMin + dur)}`;
  }

  function makeId(prefix) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalizeEnergy(val) {
    if (val === "high") return "deep";
    return ENERGY_LABELS[val] ? val : "steady";
  }

  function normalizeTier(val) {
    return TIER_LABELS[val] ? val : "try";
  }

  function createEmptyState() {
    return {
      updatedAt: new Date().toISOString(),
      tasks: [],
      blocks: [],
      body: {
        date: getLocalDateKey(),
        waterMl: 0,
        waterGoalMl: DEFAULT_WATER_GOAL_ML,
        meds: [],
        meals: { breakfast: false, lunch: false, dinner: false, snack: false }
      },
      goals: [],
      dailyWins: {}
    };
  }

  function isValidStateObject(raw) {
    return (
      raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      typeof raw.updatedAt === "string" &&
      Array.isArray(raw.tasks) &&
      Array.isArray(raw.blocks) &&
      raw.body &&
      typeof raw.body === "object"
    );
  }

  function normalizeState(raw) {
    const base = createEmptyState();
    if (!raw || typeof raw !== "object") return base;

    const goals = Array.isArray(raw.goals)
      ? raw.goals
          .filter((g) => g && typeof g === "object" && typeof g.title === "string" && g.title.trim())
          .map((g, idx) => ({
            id: typeof g.id === "string" && g.id ? g.id : makeId("g"),
            title: g.title.trim(),
            color:
              typeof g.color === "string" && /^#[0-9a-fA-F]{6}$/.test(g.color)
                ? g.color
                : GOAL_COLORS[idx % GOAL_COLORS.length],
            targetDate:
              typeof g.targetDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(g.targetDate)
                ? g.targetDate
                : "",
            targetTime:
              typeof g.targetTime === "string" && parseHHMM(g.targetTime) !== null
                ? g.targetTime
                : "",
            archived: Boolean(g.archived),
            order: typeof g.order === "number" && Number.isFinite(g.order) ? g.order : idx
          }))
      : [];

    const validGoalIds = new Set(goals.map((g) => g.id));

    const tasks = Array.isArray(raw.tasks)
      ? raw.tasks
          .filter((t) => t && typeof t === "object" && typeof t.title === "string" && t.title.trim())
          .map((t, idx) => {
            const status = t.status === "later" ? "later" : t.status === "done" ? "done" : "active";
            const startTime =
              typeof t.startTime === "string" && parseHHMM(t.startTime) !== null
                ? t.startTime
                : null;
            const durationMin =
              typeof t.durationMin === "number" && Number.isFinite(t.durationMin) && t.durationMin > 0
                ? Math.min(480, Math.round(t.durationMin))
                : null;
            const scheduledDate =
              typeof t.scheduledDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.scheduledDate)
                ? t.scheduledDate
                : null;
            return {
              id: typeof t.id === "string" && t.id ? t.id : makeId("t"),
              title: t.title.trim(),
              firstStep: typeof t.firstStep === "string" ? t.firstStep.trim() : "",
              breadcrumb: typeof t.breadcrumb === "string" ? t.breadcrumb.trim() : "",
              energy: normalizeEnergy(t.energy),
              status,
              started: status === "active" ? Boolean(t.started) : false,
              timerEndAt:
                typeof t.timerEndAt === "string" && !Number.isNaN(Date.parse(t.timerEndAt))
                  ? t.timerEndAt
                  : null,
              timerDurationMin:
                typeof t.timerDurationMin === "number" &&
                Number.isFinite(t.timerDurationMin) &&
                t.timerDurationMin > 0
                  ? Math.min(180, Math.round(t.timerDurationMin))
                  : null,
              order: typeof t.order === "number" && Number.isFinite(t.order) ? t.order : idx,
              tier: normalizeTier(t.tier),
              goalId: typeof t.goalId === "string" && validGoalIds.has(t.goalId) ? t.goalId : null,
              whenCue: typeof t.whenCue === "string" ? t.whenCue.trim() : "",
              pinned: Boolean(t.pinned),
              completedAt:
                typeof t.completedAt === "string" && !Number.isNaN(Date.parse(t.completedAt))
                  ? t.completedAt
                  : null,
              scheduledDate,
              startTime,
              durationMin
            };
          })
      : [];

    const blocks = Array.isArray(raw.blocks)
      ? raw.blocks
          .filter((b) => b && typeof b === "object" && typeof b.title === "string" && b.title.trim())
          .map((b) => ({
            id: typeof b.id === "string" && b.id ? b.id : makeId("b"),
            title: b.title.trim(),
            start: typeof b.start === "string" && parseHHMM(b.start) !== null ? b.start : "09:00",
            durationMin:
              typeof b.durationMin === "number" && Number.isFinite(b.durationMin)
                ? Math.min(480, Math.max(5, Math.round(b.durationMin)))
                : 30,
            kind: b.kind === "fixed" ? "fixed" : "flexible",
            done: Boolean(b.done)
          }))
      : [];

    const rawBody = raw.body && typeof raw.body === "object" ? raw.body : {};
    const rawMeals = rawBody.meals && typeof rawBody.meals === "object" ? rawBody.meals : {};
    const meds = Array.isArray(rawBody.meds)
      ? rawBody.meds
          .filter((m) => m && typeof m === "object" && typeof m.name === "string" && m.name.trim())
          .map((m) => ({
            id: typeof m.id === "string" && m.id ? m.id : makeId("m"),
            name: m.name.trim(),
            cooldownMin:
              typeof m.cooldownMin === "number" && Number.isFinite(m.cooldownMin)
                ? Math.min(1440, Math.max(15, Math.round(m.cooldownMin)))
                : 240,
            takenAt:
              typeof m.takenAt === "string" && !Number.isNaN(Date.parse(m.takenAt))
                ? m.takenAt
                : null
          }))
      : [];

    const dailyWins = {};
    if (raw.dailyWins && typeof raw.dailyWins === "object" && !Array.isArray(raw.dailyWins)) {
      Object.entries(raw.dailyWins).forEach(([dateKey, entry]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !entry || typeof entry !== "object") return;
        dailyWins[dateKey] = {
          mustDone:
            typeof entry.mustDone === "number" && Number.isFinite(entry.mustDone)
              ? Math.max(0, Math.round(entry.mustDone))
              : 0,
          totalDone:
            typeof entry.totalDone === "number" && Number.isFinite(entry.totalDone)
              ? Math.max(0, Math.round(entry.totalDone))
              : 0
        };
      });
    }

    const bodyDate =
      typeof rawBody.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawBody.date)
        ? rawBody.date
        : getLocalDateKey();

    return {
      updatedAt:
        typeof raw.updatedAt === "string" && !Number.isNaN(Date.parse(raw.updatedAt))
          ? raw.updatedAt
          : base.updatedAt,
      tasks,
      blocks,
      body: {
        date: bodyDate,
        waterMl:
          typeof rawBody.waterMl === "number" && Number.isFinite(rawBody.waterMl)
            ? Math.max(0, Math.round(rawBody.waterMl))
            : 0,
        waterGoalMl:
          typeof rawBody.waterGoalMl === "number" &&
          Number.isFinite(rawBody.waterGoalMl) &&
          rawBody.waterGoalMl > 0
            ? Math.round(rawBody.waterGoalMl)
            : DEFAULT_WATER_GOAL_ML,
        meds,
        meals: {
          breakfast: Boolean(rawMeals.breakfast),
          lunch: Boolean(rawMeals.lunch),
          dinner: Boolean(rawMeals.dinner),
          snack: Boolean(rawMeals.snack)
        }
      },
      goals,
      dailyWins
    };
  }

  function applyDailyRollover(targetState) {
    const today = getLocalDateKey();
    if (targetState.body.date === today) return false;
    const nowMs = Date.now();
    targetState.body.date = today;
    targetState.body.waterMl = 0;
    targetState.body.meals = { breakfast: false, lunch: false, dinner: false, snack: false };
    targetState.body.meds = targetState.body.meds.map((med) => {
      if (!med.takenAt) return med;
      const unlockAt = Date.parse(med.takenAt) + med.cooldownMin * 60000;
      return Number.isFinite(unlockAt) && unlockAt > nowMs ? med : { ...med, takenAt: null };
    });
    targetState.updatedAt = new Date().toISOString();
    return true;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return createEmptyState();
      const normalized = normalizeState(JSON.parse(raw));
      if (applyDailyRollover(normalized)) saveStateRaw(normalized);
      return normalized;
    } catch {
      return createEmptyState();
    }
  }

  function saveStateRaw(nextState) {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(nextState));
    } catch {
      // Ignore storage errors gracefully.
    }
  }

  function loadSyncConfig() {
    const fallback = {
      url: "",
      secret: "",
      guardianSecret: "",
      role: "owner",
      lastSyncedAt: null,
      lastStatus: "Not synced yet."
    };
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return fallback;
      return {
        url: typeof parsed.url === "string" ? parsed.url.trim() : "",
        secret: typeof parsed.secret === "string" ? parsed.secret.trim() : "",
        guardianSecret:
          typeof parsed.guardianSecret === "string" ? parsed.guardianSecret.trim() : "",
        role: parsed.role === "guardian" ? "guardian" : "owner",
        lastSyncedAt: typeof parsed.lastSyncedAt === "string" ? parsed.lastSyncedAt : null,
        lastStatus: typeof parsed.lastStatus === "string" ? parsed.lastStatus : "Not synced yet."
      };
    } catch {
      return fallback;
    }
  }

  function saveSyncConfig() {
    try {
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
    } catch {
      // Ignore storage errors.
    }
  }

  // Runtime state
  let state = loadState();
  let syncConfig = loadSyncConfig();
  let activeTab = "now";
  let planMode = "ordered";
  let planSchedFilter = "all";
  let planEnergyFilter = "all";
  let energyFilter = "all";
  let goalFilter = "all";
  let parkTier = "better";
  let focusedTaskId = null;
  let inlineCrumbTaskId = null;

  // Calendar runtime state
  const nowInit = new Date();
  let calYear = nowInit.getFullYear();
  let calMonth = nowInit.getMonth();
  let calSelectedDate = getLocalDateKey(nowInit);
  let calQuickStartTime = null;
  let calQuickDurationMin = null;

  // Dialog form state
  let editingTaskId = null;
  let selectedTaskEnergy = "steady";
  let selectedTaskTier = "try";
  let dialogTaskStartTime = null;
  let dialogTaskDurationMin = null;
  let editingGoalId = null;
  let selectedGoalColor = GOAL_COLORS[0];
  let dialogGoalTargetTime = "";
  let selectedBlockKind = "flexible";
  let pauseDialogTaskId = null;
  let draggedTaskId = null;
  let draggedTaskTier = null;

  // Direct-DOM timer tracking (no full re-render per second)
  const activeTimerNodes = new Map();
  let driftEndMs = 0;
  let undoTaskId = null;
  let undoTimerId = null;
  let noticeTimerId = null;

  // Sync & Guardian Monitor state
  let autoSyncTimerId = null;
  let guardianPollTimerId = null;
  let isSyncing = false;
  let pendingAutoSync = false;
  let bridgeMessages = [];
  let monitorState = null;
  let monitorDoneCount = null;
  let monitorLastFetchedAt = null;
  let monitorSupportKind = "nudge";

  // Sensory Reset & Web Audio brown noise
  let sensoryEndMs = 0;
  let sensoryStartMs = 0;
  let sensoryActive = false;
  let audioCtx = null;
  let noiseSource = null;
  let noiseGain = null;
  let noiseOn = false;

  // Clock Picker State
  const clockState = {
    step: "hour", // "hour" | "minute"
    hour24: 9,
    minute: 0,
    durationMin: 30,
    is24h: false,
    kbdMode: false,
    showDuration: true,
    showDate: true,
    date: "",
    dragging: false,
    onConfirm: null
  };

  function isGuardianMode() {
    return syncConfig.role === "guardian";
  }

  function touchAndSave() {
    state.updatedAt = new Date().toISOString();
    saveStateRaw(state);
    scheduleAutoSync();
  }

  function syncDailyWinDelta(task, delta) {
    const today = getLocalDateKey();
    const cur = state.dailyWins[today] || { mustDone: 0, totalDone: 0 };
    state.dailyWins[today] = {
      mustDone: task.tier === "must" ? Math.max(0, cur.mustDone + delta) : cur.mustDone,
      totalDone: Math.max(0, cur.totalDone + delta)
    };
  }

  const $ = (id) => document.getElementById(id);

  // Header & Nav
  const elOwnerHeader = $("owner-header");
  const elHeaderDate = $("header-date");
  const elSummaryBar = $("summary-bar");
  const elSummaryMustLabel = $("summary-must-label");
  const elSummaryMustBar = $("summary-must-bar");
  const elSummaryDoneCount = $("summary-done-count");
  const elSummaryDayWon = $("summary-day-won");
  const elOwnerMain = $("owner-main");
  const elOwnerTabBar = $("owner-tab-bar");
  const tabButtons = Array.from(document.querySelectorAll(".tab-btn, .dnav-btn"));
  const tabPanels = {
    now: $("tab-now"),
    plan: $("tab-plan"),
    body: $("tab-body"),
    settings: $("tab-settings")
  };

  // NOW elements
  const elGuardianMessagesBanner = $("guardian-messages-banner");
  const elDockCount = $("dock-count");
  const elActiveDockList = $("active-dock-list");
  const elInlineCrumbForm = $("inline-crumb-form");
  const elInlineCrumbInput = $("inline-crumb-input");
  const elInlineCrumbSkip = $("inline-crumb-skip");
  const elParkForm = $("park-thought-form");
  const elParkInput = $("park-thought-input");
  const elParkTierToggle = $("park-tier-toggle");
  const filterButtons = Array.from(document.querySelectorAll("[data-energy]"));
  const elGoalFilterRow = $("goal-filter-row");
  const elDriftBanner = $("drift-banner");
  const elDriftTime = $("drift-time");
  const elDriftProgress = $("drift-progress");
  const elDriftDismiss = $("drift-dismiss");
  const elBtnAdd = $("btn-add");
  const elBtnDrifted = $("btn-drifted");
  const elBtnFresh = $("btn-fresh");
  const elNowNotice = $("now-notice");
  const elMustWipBadge = $("must-wip-badge");
  const elMustWipWarning = $("must-wip-warning");
  const elTierMustList = $("tier-must-list");
  const elTryCountBadge = $("try-count-badge");
  const elTierTryList = $("tier-try-list");
  const elBetterCountBadge = $("better-count-badge");
  const elTierBetterList = $("tier-better-list");
  const elLaterDrawer = $("later-drawer");
  const elLaterList = $("later-list");
  const elBtnAskHelp = $("btn-ask-help");
  const elHelpStatus = $("help-status");

  // PLAN elements
  const planModeButtons = Array.from(document.querySelectorAll("[data-plan-mode]"));
  const planModePanels = {
    ordered: $("plan-mode-ordered"),
    goals: $("plan-mode-goals"),
    today: $("plan-mode-today"),
    calendar: $("plan-mode-calendar")
  };
  const planSchedButtons = Array.from(document.querySelectorAll("[data-plan-sched]"));
  const planEnergyButtons = Array.from(document.querySelectorAll("[data-plan-energy]"));
  const elPlanMustCount = $("plan-must-count");
  const elPlanMustList = $("plan-must-list");
  const elPlanTryCount = $("plan-try-count");
  const elPlanTryList = $("plan-try-list");
  const elPlanBetterCount = $("plan-better-count");
  const elPlanBetterList = $("plan-better-list");
  const elGoalsList = $("goals-list");
  const elUnassignedCount = $("unassigned-count");
  const elUnassignedGoalList = $("unassigned-goal-list");
  const elArchivedGoalsDrawer = $("archived-goals-drawer");
  const elArchivedGoalsList = $("archived-goals-list");
  const elTodayOverlapWarning = $("today-overlap-warning");
  const elTodayTimeline = $("today-timeline");
  const elTodayUntimedCount = $("today-untimed-count");
  const elTodayUntimedList = $("today-untimed-list");
  const elCalMonthLabel = $("cal-month-label");
  const elCalGrid = $("cal-grid");
  const elCalSelectedLabel = $("cal-selected-label");
  const elCalSelectedCount = $("cal-selected-count");
  const elCalDayGoals = $("cal-day-goals");
  const elCalDayTasks = $("cal-day-tasks");
  const elCalQuickForm = $("cal-quick-add-form");
  const elCalQuickTitle = $("cal-quick-title");
  const elCalQuickTier = $("cal-quick-tier");
  const elCalQuickClock = $("cal-quick-clock");

  // DAY + BODY elements
  const elWaterReadout = $("water-readout");
  const elWaterBarWrap = $("water-bar-wrap");
  const elWaterBar = $("water-bar");
  const elBtnWaterAdd = $("btn-water-add");
  const elBtnWaterSub = $("btn-water-sub");
  const mealButtons = Array.from(document.querySelectorAll("[data-meal]"));
  const elMedsList = $("meds-list");
  const elBlocksList = $("blocks-list");
  const elDoneTodayBadge = $("done-today-badge");
  const elDoneTodayList = $("done-today-list");
  const elBtnWrapUp = $("btn-wrap-up");
  const elWrapUpStatus = $("wrapup-status");

  // SETTINGS elements
  const elSyncUrl = $("sync-url");
  const elSyncSecret = $("sync-secret");
  const elBtnToggleSecret = $("btn-toggle-secret");
  const elBtnSyncSave = $("btn-sync-save");
  const elBtnSyncNow = $("btn-sync-now");
  const elSyncStatus = $("sync-status");
  const elSyncGuardianSecret = $("sync-guardian-secret");
  const elBtnToggleGuardianSecret = $("btn-toggle-guardian-secret");
  const elBtnCopyGuardianLink = $("btn-copy-guardian-link");
  const elGuardianLinkStatus = $("guardian-link-status");
  const elBtnExportJson = $("btn-export-json");
  const elBtnImportJson = $("btn-import-json");
  const elImportInput = $("import-file-input");
  const elBackupStatus = $("backup-status");

  // Guardian Monitor elements
  const elGuardianView = $("guardian-view");
  const elGuardianUpdatedRel = $("guardian-updated-rel");
  const elBtnGuardianRefresh = $("btn-guardian-refresh");
  const elBtnGuardianLeave = $("btn-guardian-leave");
  const elGuardianStatus = $("guardian-status");
  const elGuardianHelpAlerts = $("guardian-help-alerts");
  const elGNowEyebrow = $("g-now-eyebrow");
  const elGNowEnergy = $("g-now-energy");
  const elGNowTitle = $("g-now-title");
  const elGNowStepWrap = $("g-now-step-wrap");
  const elGNowStep = $("g-now-step");
  const elGNowBreadcrumbWrap = $("g-now-breadcrumb-wrap");
  const elGNowBreadcrumb = $("g-now-breadcrumb");
  const elGQueueCounts = $("g-queue-counts");
  const elGQueueList = $("g-queue-list");
  const elGBlocksList = $("g-blocks-list");
  const elGWaterReadout = $("g-water-readout");
  const elGWaterBar = $("g-water-bar");
  const elGMealsRow = $("g-meals-row");
  const elGMedsList = $("g-meds-list");
  const elGuardianSupportForm = $("guardian-support-form");
  const supportKindButtons = Array.from(document.querySelectorAll("[data-support-kind]"));
  const elGSupportLabel = $("g-support-label");
  const elGSupportInput = $("g-support-input");
  const elBtnGuardianSend = $("btn-guardian-send");
  const elGSupportStatus = $("g-support-status");

  // Toast
  const elUndoToast = $("undo-toast");
  const elUndoToastText = $("undo-toast-text");
  const elBtnUndoDone = $("btn-undo-done");

  // Analog Clock Picker elements
  const dialogClock = $("dialog-clock");
  const elClockTitle = $("clock-dialog-title");
  const elClockMode24h = $("clock-mode-24h");
  const elClockToggleKbd = $("clock-toggle-kbd");
  const clockPresetBtns = Array.from(document.querySelectorAll("[data-clock-preset]"));
  const elClockPickHour = $("clock-pick-hour");
  const elClockPickMin = $("clock-pick-min");
  const elClockAmPmGroup = $("clock-ampm-group");
  const elClockAmBtn = $("clock-am-btn");
  const elClockPmBtn = $("clock-pm-btn");
  const elClockDialWrap = $("clock-dial-wrap");
  const elClockSvg = $("clock-svg");
  const elClockHandLine = $("clock-hand-line");
  const elClockHandTip = $("clock-hand-tip");
  const elClockMarkers = $("clock-markers");
  const elClockKbdWrap = $("clock-kbd-wrap");
  const elClockKbdInput = $("clock-kbd-input");
  const elClockDurationWrap = $("clock-duration-wrap");
  const elClockRangeLabel = $("clock-range-label");
  const clockDurBtns = Array.from(document.querySelectorAll("[data-dur]"));
  const elClockDateWrap = $("clock-date-wrap");
  const elClockDateInput = $("clock-date-input");
  const elClockConfirmBtn = $("clock-confirm-btn");

  // Task / Goal / Pause / Block / Med dialogs
  const dialogAddTask = $("dialog-add-task");
  const formAddTask = $("form-add-task");
  const elDialogAddTitle = $("dialog-add-title");
  const elAddNote = $("dialog-add-note");
  const elInputTaskTitle = $("input-task-title");
  const elInputTaskStep = $("input-task-step");
  const elInputTaskCue = $("input-task-cue");
  const elInputTaskDate = $("input-task-date");
  const elBtnTaskClockOpen = $("btn-task-clock-open");
  const elInputTaskTimer = $("input-task-timer");
  const elInputTaskGoal = $("input-task-goal");
  const taskEnergyButtons = Array.from(document.querySelectorAll("[data-task-energy]"));
  const taskTierButtons = Array.from(document.querySelectorAll("[data-task-tier]"));

  const dialogGoal = $("dialog-goal");
  const formGoal = $("form-goal");
  const elDialogGoalTitle = $("dialog-goal-title");
  const elInputGoalTitle = $("input-goal-title");
  const elInputGoalDate = $("input-goal-date");
  const elBtnGoalClockOpen = $("btn-goal-clock-open");
  const goalColorButtons = Array.from(document.querySelectorAll("[data-goal-color]"));

  const dialogPause = $("dialog-pause");
  const formPause = $("form-pause");
  const elInputBreadcrumb = $("input-breadcrumb");

  const dialogAddBlock = $("dialog-add-block");
  const formAddBlock = $("form-add-block");
  const elInputBlockTitle = $("input-block-title");
  const elInputBlockStart = $("input-block-start");
  const elInputBlockDuration = $("input-block-duration");
  const blockKindButtons = Array.from(document.querySelectorAll("[data-block-kind]"));

  const dialogAddMed = $("dialog-add-med");
  const formAddMed = $("form-add-med");
  const elInputMedName = $("input-med-name");
  const elInputMedCooldown = $("input-med-cooldown");

  // Sensory Reset
  const elSensoryOverlay = $("sensory-overlay");
  const elSensoryCue = $("sensory-cue");
  const elSensoryTime = $("sensory-time");
  const elSensoryProgress = $("sensory-progress");
  const elBtnSensoryOpen = $("btn-sensory-open");
  const elBtnBrownNoise = $("btn-brown-noise");
  const elBtnSensoryClose = $("btn-sensory-close");

  // =========================================================================
  // Analog Clock-Face Time Picker (Pure JS + SVG)
  // =========================================================================
  function getClockStartHHMM() {
    return `${String(clockState.hour24).padStart(2, "0")}:${String(clockState.minute).padStart(2, "0")}`;
  }

  function renderClockPicker() {
    const isPm = clockState.hour24 >= 12;
    const h12 = clockState.hour24 % 12 === 0 ? 12 : clockState.hour24 % 12;
    const dispHour = clockState.is24h ? clockState.hour24 : h12;

    elClockPickHour.textContent = String(dispHour).padStart(2, "0");
    elClockPickMin.textContent = String(clockState.minute).padStart(2, "0");
    elClockPickHour.setAttribute("aria-pressed", String(clockState.step === "hour"));
    elClockPickMin.setAttribute("aria-pressed", String(clockState.step === "minute"));

    elClockMode24h.textContent = clockState.is24h ? "24h" : "12h";
    elClockMode24h.setAttribute("aria-pressed", String(clockState.is24h));
    elClockAmPmGroup.hidden = clockState.is24h;
    elClockAmBtn.setAttribute("aria-pressed", String(!isPm));
    elClockPmBtn.setAttribute("aria-pressed", String(isPm));

    elClockDialWrap.hidden = clockState.kbdMode;
    elClockKbdWrap.hidden = !clockState.kbdMode;
    elClockToggleKbd.setAttribute("aria-pressed", String(clockState.kbdMode));
    if (clockState.kbdMode) {
      elClockKbdInput.value = getClockStartHHMM();
    }

    elClockDurationWrap.hidden = !clockState.showDuration;
    elClockDateWrap.hidden = !clockState.showDate;
    elClockRangeLabel.textContent = formatRangeText(getClockStartHHMM(), clockState.durationMin);
    clockDurBtns.forEach((b) => {
      b.setAttribute("aria-pressed", String(Number(b.dataset.dur) === clockState.durationMin));
    });

    // Draw SVG clock markers & hand
    const cx = 128;
    const cy = 128;
    const outerR = 92;
    const innerR = 60;
    let handAngleDeg = 0;
    let handRadius = outerR;

    if (clockState.step === "hour") {
      if (clockState.is24h) {
        const isInner = clockState.hour24 >= 12;
        handAngleDeg = (clockState.hour24 % 12) * 30;
        handRadius = isInner ? innerR : outerR;
      } else {
        handAngleDeg = (clockState.hour24 % 12) * 30;
        handRadius = outerR;
      }
    } else {
      handAngleDeg = clockState.minute * 6;
      handRadius = outerR;
    }

    const rad = ((handAngleDeg - 90) * Math.PI) / 180;
    const tipX = cx + Math.cos(rad) * handRadius;
    const tipY = cy + Math.sin(rad) * handRadius;
    elClockHandLine.setAttribute("x2", tipX.toFixed(1));
    elClockHandLine.setAttribute("y2", tipY.toFixed(1));
    elClockHandTip.setAttribute("cx", tipX.toFixed(1));
    elClockHandTip.setAttribute("cy", tipY.toFixed(1));
    elClockHandTip.setAttribute("r", clockState.is24h && clockState.step === "hour" && clockState.hour24 >= 12 ? "15" : "19");

    elClockMarkers.textContent = "";
    const addMarker = (label, angleDeg, radius, isActive, isInner) => {
      const a = ((angleDeg - 90) * Math.PI) / 180;
      const mx = cx + Math.cos(a) * radius;
      const my = cy + Math.sin(a) * radius;
      const txt = document.createElementNS(SVG_NS, "text");
      txt.setAttribute("x", mx.toFixed(1));
      txt.setAttribute("y", my.toFixed(1));
      let cls = "clock-marker-text";
      if (isInner) cls += " is-inner";
      if (isActive) cls += " is-active";
      txt.setAttribute("class", cls);
      txt.textContent = label;
      elClockMarkers.appendChild(txt);
    };

    if (clockState.step === "hour") {
      for (let i = 0; i < 12; i += 1) {
        if (clockState.is24h) {
          addMarker(String(i).padStart(2, "0"), i * 30, outerR, clockState.hour24 === i, false);
          const hInner = i + 12;
          addMarker(String(hInner), i * 30, innerR, clockState.hour24 === hInner, true);
        } else {
          const h = i === 0 ? 12 : i;
          addMarker(String(h), i * 30, outerR, h12 === h, false);
        }
      }
    } else {
      for (let i = 0; i < 12; i += 1) {
        const m = i * 5;
        addMarker(String(m).padStart(2, "0"), i * 30, outerR, clockState.minute === m, false);
      }
    }
  }

  function applyClockPointer(clientX, clientY) {
    const rect = elClockSvg.getBoundingClientRect();
    const dx = clientX - (rect.left + rect.width / 2);
    const dy = clientY - (rect.top + rect.height / 2);
    const scaleDist = Math.hypot(dx, dy) * (256 / rect.width);
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;

    if (clockState.step === "hour") {
      const slot = Math.round(deg / 30) % 12;
      if (clockState.is24h) {
        clockState.hour24 = scaleDist < 76 ? slot + 12 : slot;
      } else {
        const wasPm = clockState.hour24 >= 12;
        clockState.hour24 = wasPm ? slot + 12 : slot;
      }
    } else {
      clockState.minute = Math.round(deg / 6) % 60;
    }
    renderClockPicker();
  }

  function openClockPicker(options = {}) {
    const {
      title = "Set time",
      startTime = null,
      durationMin = 30,
      date = "",
      showDuration = true,
      showDate = true,
      onConfirm = null
    } = options;

    const parsed = parseHHMM(startTime);
    if (parsed !== null) {
      clockState.hour24 = Math.floor(parsed / 60);
      clockState.minute = parsed % 60;
    } else {
      const nowPlus = new Date(Date.now() + 15 * 60000);
      clockState.hour24 = nowPlus.getHours();
      clockState.minute = Math.round(nowPlus.getMinutes() / 5) * 5 % 60;
    }
    clockState.step = "hour";
    clockState.kbdMode = false;
    clockState.durationMin = durationMin && Number.isFinite(durationMin) ? durationMin : 30;
    clockState.showDuration = showDuration;
    clockState.showDate = showDate;
    clockState.date = date || "";
    clockState.onConfirm = onConfirm;

    elClockTitle.textContent = title;
    elClockDateInput.value = date || getLocalDateKey();
    renderClockPicker();
    dialogClock.showModal();
  }

  // Pointer drag events on SVG dial
  elClockSvg.addEventListener("pointerdown", (event) => {
    clockState.dragging = true;
    try {
      elClockSvg.setPointerCapture(event.pointerId);
    } catch {
      // Ignore unsupported capture
    }
    applyClockPointer(event.clientX, event.clientY);
  });

  elClockSvg.addEventListener("pointermove", (event) => {
    if (!clockState.dragging) return;
    applyClockPointer(event.clientX, event.clientY);
  });

  function finishClockPointer(event) {
    if (!clockState.dragging) return;
    clockState.dragging = false;
    applyClockPointer(event.clientX, event.clientY);
    if (clockState.step === "hour") {
      clockState.step = "minute";
      renderClockPicker();
    }
  }

  elClockSvg.addEventListener("pointerup", finishClockPointer);
  elClockSvg.addEventListener("pointercancel", () => {
    clockState.dragging = false;
  });

  elClockPickHour.addEventListener("click", () => {
    clockState.step = "hour";
    renderClockPicker();
  });

  elClockPickMin.addEventListener("click", () => {
    clockState.step = "minute";
    renderClockPicker();
  });

  elClockAmBtn.addEventListener("click", () => {
    if (clockState.hour24 >= 12) clockState.hour24 -= 12;
    renderClockPicker();
  });

  elClockPmBtn.addEventListener("click", () => {
    if (clockState.hour24 < 12) clockState.hour24 += 12;
    renderClockPicker();
  });

  elClockMode24h.addEventListener("click", () => {
    clockState.is24h = !clockState.is24h;
    renderClockPicker();
  });

  elClockToggleKbd.addEventListener("click", () => {
    clockState.kbdMode = !clockState.kbdMode;
    renderClockPicker();
    if (clockState.kbdMode) elClockKbdInput.focus();
  });

  elClockKbdInput.addEventListener("input", () => {
    const p = parseHHMM(elClockKbdInput.value);
    if (p !== null) {
      clockState.hour24 = Math.floor(p / 60);
      clockState.minute = p % 60;
      elClockRangeLabel.textContent = formatRangeText(getClockStartHHMM(), clockState.durationMin);
    }
  });

  clockPresetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.dataset.clockPreset;
      if (preset === "clear") {
        const cb = clockState.onConfirm;
        dialogClock.close();
        if (cb) cb({ date: elClockDateInput.value || null, startTime: null, durationMin: null });
        return;
      }
      if (preset === "now15") {
        const d = new Date(Date.now() + 15 * 60000);
        clockState.hour24 = d.getHours();
        clockState.minute = d.getMinutes();
      } else {
        const p = parseHHMM(preset);
        if (p !== null) {
          clockState.hour24 = Math.floor(p / 60);
          clockState.minute = p % 60;
        }
      }
      clockState.step = "minute";
      renderClockPicker();
    });
  });

  clockDurBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      clockState.durationMin = Number(btn.dataset.dur);
      renderClockPicker();
    });
  });

  elClockConfirmBtn.addEventListener("click", () => {
    if (clockState.kbdMode) {
      const p = parseHHMM(elClockKbdInput.value);
      if (p !== null) {
        clockState.hour24 = Math.floor(p / 60);
        clockState.minute = p % 60;
      }
    }
    const chosenTime = getClockStartHHMM();
    const chosenDate = elClockDateInput.value || getLocalDateKey();
    const cb = clockState.onConfirm;
    dialogClock.close();
    if (cb) {
      cb({
        date: chosenDate,
        startTime: chosenTime,
        durationMin: clockState.showDuration ? clockState.durationMin : null
      });
    }
  });

  // =========================================================================
  // Core Task Helpers
  // =========================================================================
  function showNowNotice(msg) {
    if (noticeTimerId) clearTimeout(noticeTimerId);
    elNowNotice.textContent = msg;
    elNowNotice.hidden = false;
    noticeTimerId = setTimeout(() => {
      elNowNotice.hidden = true;
      noticeTimerId = null;
    }, 3500);
  }

  function getNextOrder() {
    return state.tasks.length === 0 ? 0 : Math.max(...state.tasks.map((t) => t.order)) + 1;
  }

  function getGoalById(goalId) {
    return goalId ? state.goals.find((g) => g.id === goalId) || null : null;
  }

  function getEnergyBadgeClass(energy) {
    if (energy === "low") return "tag tag-sage";
    if (energy === "deep") return "tag tag-amber";
    return "tag tag-slate";
  }

  function getPinnedActiveTasks() {
    return state.tasks
      .filter((t) => t.status === "active" && t.pinned)
      .sort((a, b) => a.order - b.order)
      .slice(0, MAX_PINNED_THREADS);
  }

  function getActiveFilteredTasks() {
    return state.tasks
      .filter((t) => t.status === "active")
      .filter((t) => energyFilter === "all" || t.energy === energyFilter)
      .filter((t) => goalFilter === "all" || t.goalId === goalFilter)
      .sort((a, b) => a.order - b.order);
  }

  function getPlanFilteredActiveTasks() {
    return state.tasks
      .filter((t) => t.status === "active")
      .filter((t) => planEnergyFilter === "all" || t.energy === planEnergyFilter)
      .filter((t) => {
        if (planSchedFilter === "unscheduled") return !t.scheduledDate && !t.startTime;
        if (planSchedFilter === "timed") return Boolean(t.startTime);
        return true;
      })
      .sort((a, b) => a.order - b.order);
  }

  function getCurrentRunningOrFocusedTask() {
    const running = state.tasks.find((t) => t.status === "active" && t.started);
    if (running) return running;
    if (focusedTaskId) {
      const f = state.tasks.find((t) => t.status === "active" && t.id === focusedTaskId);
      if (f) return f;
    }
    return getPinnedActiveTasks()[0] || getActiveFilteredTasks()[0] || null;
  }

  function cycleTierValue(current) {
    return TIER_ORDER[(TIER_ORDER.indexOf(current) + 1) % TIER_ORDER.length];
  }

  function taskClockLabel(task) {
    if (task.startTime) {
      const dur = task.durationMin ? ` · ${formatDurationShort(task.durationMin)}` : "";
      return `🕒 ${task.startTime}${dur}`;
    }
    if (task.scheduledDate) return `🕒 ${formatDateShort(task.scheduledDate)}`;
    return "🕒 Set time";
  }

  function openTaskClock(task) {
    openClockPicker({
      title: task.title.slice(0, 32),
      startTime: task.startTime,
      durationMin: task.durationMin || 30,
      date: task.scheduledDate || getLocalDateKey(),
      showDuration: true,
      showDate: true,
      onConfirm: ({ date, startTime, durationMin }) => {
        if (!startTime) {
          task.startTime = null;
          task.durationMin = null;
        } else {
          task.scheduledDate = date || getLocalDateKey();
          task.startTime = startTime;
          task.durationMin = durationMin || 30;
        }
        touchAndSave();
        renderAllOwnerTabs();
      }
    });
  }

  function startTask(task) {
    state.tasks.forEach((other) => {
      if (other.id !== task.id && other.status === "active" && other.started) {
        other.started = false;
        other.timerEndAt = null;
      }
    });
    task.started = true;
    focusedTaskId = task.id;
    if (task.timerDurationMin && !task.timerEndAt) {
      task.timerEndAt = new Date(Date.now() + task.timerDurationMin * 60000).toISOString();
    }
    touchAndSave();
    renderNowTab();
    renderSummaryBar();
  }

  function completeTask(task) {
    task.status = "done";
    task.started = false;
    task.pinned = false;
    task.timerEndAt = null;
    task.completedAt = new Date().toISOString();
    if (focusedTaskId === task.id) focusedTaskId = null;
    if (inlineCrumbTaskId === task.id) inlineCrumbTaskId = null;
    syncDailyWinDelta(task, 1);
    touchAndSave();
    showUndoToast(task.id);
    renderAllOwnerTabs();
  }

  function undoCompletedTask(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task || task.status !== "done") return;
    task.status = "active";
    task.completedAt = null;
    task.started = false;
    task.timerEndAt = null;
    syncDailyWinDelta(task, -1);
    hideUndoToast();
    touchAndSave();
    renderAllOwnerTabs();
  }

  function switchActiveThread(nextTask) {
    const prevRunning = state.tasks.find(
      (t) => t.status === "active" && t.started && t.id !== nextTask.id
    );
    const prevFocused =
      !prevRunning && focusedTaskId && focusedTaskId !== nextTask.id
        ? state.tasks.find((t) => t.status === "active" && t.id === focusedTaskId)
        : null;
    const departing = prevRunning || prevFocused;
    if (prevRunning) {
      prevRunning.started = false;
      prevRunning.timerEndAt = null;
      touchAndSave();
    }
    focusedTaskId = nextTask.id;
    if (departing) {
      inlineCrumbTaskId = departing.id;
      elInlineCrumbInput.value = departing.breadcrumb || "";
      elInlineCrumbInput.placeholder = `Left off at (${departing.title.slice(0, 26)})...`;
      elInlineCrumbForm.hidden = false;
      renderNowTab();
      elInlineCrumbInput.focus();
    } else {
      renderNowTab();
    }
  }

  function moveTaskWithinTier(taskId, tier, direction) {
    const tierTasks = state.tasks
      .filter((t) => t.status === "active" && t.tier === tier)
      .sort((a, b) => a.order - b.order);
    const idx = tierTasks.findIndex((t) => t.id === taskId);
    const swapIdx = idx + direction;
    if (idx < 0 || swapIdx < 0 || swapIdx >= tierTasks.length) return;
    const temp = tierTasks[idx].order;
    tierTasks[idx].order = tierTasks[swapIdx].order;
    tierTasks[swapIdx].order = temp;
    if (tierTasks[idx].order === tierTasks[swapIdx].order) {
      tierTasks.forEach((t, i) => {
        t.order = i * 10;
      });
      const tA = tierTasks[idx].order;
      tierTasks[idx].order = tierTasks[swapIdx].order;
      tierTasks[swapIdx].order = tA;
    }
    touchAndSave();
    renderAllOwnerTabs();
  }

  function reorderTierOnDrop(dragId, targetTier, beforeId) {
    const dragged = state.tasks.find((t) => t.id === dragId && t.status === "active");
    if (!dragged) return;
    dragged.tier = targetTier;

    const list = state.tasks
      .filter((t) => t.status === "active" && t.tier === targetTier && t.id !== dragId)
      .sort((a, b) => a.order - b.order);

    const insertIdx = beforeId ? list.findIndex((t) => t.id === beforeId) : -1;
    if (insertIdx >= 0) list.splice(insertIdx, 0, dragged);
    else list.push(dragged);

    // Reassign monotonically spaced order values preserving cross-tier ordering
    const baseOffset = TIER_ORDER.indexOf(targetTier) * 10000;
    list.forEach((t, i) => {
      t.order = baseOffset + i * 10;
    });
    touchAndSave();
    renderAllOwnerTabs();
  }

  // =========================================================================
  // Renderers: Summary Bar, NOW Tab, PLAN Hub, DAY+BODY, SETTINGS, Guardian
  // =========================================================================
  function renderSummaryBar() {
    const activeMust = state.tasks.filter((t) => t.status === "active" && t.tier === "must").length;
    const doneToday = state.tasks.filter(isCompletedToday);
    const mustDoneFromTasks = doneToday.filter((t) => t.tier === "must").length;
    const storedWin = state.dailyWins[getLocalDateKey()] || { mustDone: 0, totalDone: 0 };
    const mustDone = Math.max(mustDoneFromTasks, storedWin.mustDone);
    const totalDone = Math.max(doneToday.length, storedWin.totalDone);
    const mustTotal = activeMust + mustDone;

    elSummaryMustLabel.textContent = `MUST ${mustDone}/${mustTotal}`;
    elSummaryMustBar.style.width = `${mustTotal > 0 ? Math.min(100, Math.round((mustDone / mustTotal) * 100)) : 0}%`;
    elSummaryDoneCount.textContent = `${totalDone} done`;
    elSummaryDayWon.hidden = !(mustTotal > 0 && activeMust === 0 && mustDone > 0);
  }

  function createTaskCard(task, options = {}) {
    const { orderIndex = null, showPlanControls = false, tierListRef = null } = options;
    const card = document.createElement("article");
    let cls = "task-card";
    if (task.started) cls += " is-started";
    else if (focusedTaskId === task.id) cls += " is-focused";
    card.className = cls;

    if (showPlanControls) {
      card.draggable = true;
      card.dataset.taskId = task.id;
      card.addEventListener("dragstart", (e) => {
        draggedTaskId = task.id;
        draggedTaskTier = task.tier;
        card.classList.add("is-dragging");
        if (e.dataTransfer) e.dataTransfer.setData("text/plain", task.id);
      });
      card.addEventListener("dragend", () => {
        draggedTaskId = null;
        draggedTaskTier = null;
        card.classList.remove("is-dragging");
        document.querySelectorAll(".is-drag-over").forEach((el) => el.classList.remove("is-drag-over"));
      });
      card.addEventListener("dragover", (e) => {
        if (!draggedTaskId || draggedTaskId === task.id) return;
        e.preventDefault();
      });
      card.addEventListener("drop", (e) => {
        if (!draggedTaskId || draggedTaskId === task.id) return;
        e.preventDefault();
        e.stopPropagation();
        reorderTierOnDrop(draggedTaskId, task.tier, task.id);
      });
    }

    const head = document.createElement("div");
    head.className = "task-card-head";

    const titleWrap = document.createElement("div");
    titleWrap.style.display = "flex";
    titleWrap.style.alignItems = "center";
    titleWrap.style.gap = "7px";
    titleWrap.style.minWidth = "0";

    if (orderIndex !== null) {
      const badge = document.createElement("span");
      badge.className = "order-badge";
      badge.textContent = `#${orderIndex + 1}`;
      titleWrap.appendChild(badge);
    }

    const title = document.createElement("h3");
    title.className = "task-card-title";
    title.textContent = task.title;
    titleWrap.appendChild(title);

    const tierBtn = document.createElement("button");
    tierBtn.type = "button";
    tierBtn.className = "btn-card btn-tier-cycle";
    tierBtn.dataset.tier = task.tier;
    tierBtn.textContent = TIER_LABELS[task.tier];
    tierBtn.addEventListener("click", () => {
      task.tier = cycleTierValue(task.tier);
      touchAndSave();
      renderAllOwnerTabs();
    });

    head.appendChild(titleWrap);
    head.appendChild(tierBtn);
    card.appendChild(head);

    const pills = document.createElement("div");
    pills.className = "task-meta-pills";

    const energyTag = document.createElement("span");
    energyTag.className = getEnergyBadgeClass(task.energy);
    energyTag.textContent = ENERGY_LABELS[task.energy];
    pills.appendChild(energyTag);

    if (task.whenCue) {
      const cueTag = document.createElement("span");
      cueTag.className = "tag";
      cueTag.textContent = task.whenCue;
      pills.appendChild(cueTag);
    }

    const goal = getGoalById(task.goalId);
    if (goal) {
      const goalTag = document.createElement("span");
      goalTag.className = "tag";
      const dot = document.createElement("span");
      dot.className = "tier-dot";
      dot.style.background = goal.color;
      goalTag.appendChild(dot);
      goalTag.appendChild(document.createTextNode(goal.title));
      pills.appendChild(goalTag);
    }

    card.appendChild(pills);

    if (task.firstStep) {
      const step = document.createElement("p");
      step.className = "task-detail-line";
      step.textContent = `2m start: ${task.firstStep}`;
      card.appendChild(step);
    }

    if (task.breadcrumb) {
      const crumb = document.createElement("p");
      crumb.className = "task-detail-line task-detail-crumb";
      crumb.textContent = `Left off: ${task.breadcrumb}`;
      card.appendChild(crumb);
    }

    if (!showPlanControls && task.started && task.timerEndAt) {
      const timerRow = document.createElement("div");
      timerRow.className = "task-card-timer";
      const label = document.createElement("span");
      label.className = "meta-label";
      label.textContent = "Window";
      const timeSpan = document.createElement("span");
      timeSpan.className = "timer-text";
      const rem = Date.parse(task.timerEndAt) - Date.now();
      timeSpan.textContent = rem > 0 ? formatCountdown(rem) : "Complete";
      timerRow.appendChild(label);
      timerRow.appendChild(timeSpan);
      card.appendChild(timerRow);
      activeTimerNodes.set(task.id, timeSpan);
    }

    const actions = document.createElement("div");
    actions.className = "task-card-actions";

    if (showPlanControls) {
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "btn-card btn-order-arrow";
      upBtn.setAttribute("aria-label", "Move up");
      upBtn.textContent = "↑";
      upBtn.disabled = orderIndex === 0;
      upBtn.addEventListener("click", () => moveTaskWithinTier(task.id, task.tier, -1));
      actions.appendChild(upBtn);

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "btn-card btn-order-arrow";
      downBtn.setAttribute("aria-label", "Move down");
      downBtn.textContent = "↓";
      downBtn.disabled = tierListRef ? orderIndex === tierListRef.length - 1 : false;
      downBtn.addEventListener("click", () => moveTaskWithinTier(task.id, task.tier, 1));
      actions.appendChild(downBtn);

      const todayKey = getLocalDateKey();
      const todayBtn = document.createElement("button");
      todayBtn.type = "button";
      todayBtn.className = "btn-card btn-card-pin";
      const isToday = task.scheduledDate === todayKey;
      todayBtn.setAttribute("aria-pressed", String(isToday));
      todayBtn.textContent = "Today";
      todayBtn.addEventListener("click", () => {
        task.scheduledDate = isToday ? null : todayKey;
        if (!task.scheduledDate) {
          task.startTime = null;
          task.durationMin = null;
        }
        touchAndSave();
        renderAllOwnerTabs();
      });
      actions.appendChild(todayBtn);
    } else {
      const primaryBtn = document.createElement("button");
      primaryBtn.type = "button";
      primaryBtn.className = "btn-card btn-card-primary";
      primaryBtn.textContent = task.started ? "Done" : "Start";
      primaryBtn.addEventListener("click", () => {
        if (task.started) completeTask(task);
        else startTask(task);
      });
      actions.appendChild(primaryBtn);

      const pauseBtn = document.createElement("button");
      pauseBtn.type = "button";
      pauseBtn.className = "btn-card";
      pauseBtn.textContent = "Pause";
      pauseBtn.addEventListener("click", () => {
        pauseDialogTaskId = task.id;
        elInputBreadcrumb.value = task.breadcrumb || "";
        dialogPause.showModal();
        elInputBreadcrumb.focus();
      });
      actions.appendChild(pauseBtn);

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "btn-card btn-card-pin";
      pinBtn.setAttribute("aria-pressed", String(task.pinned));
      pinBtn.textContent = task.pinned ? "Pinned" : "Pin";
      pinBtn.addEventListener("click", () => {
        if (!task.pinned) {
          const count = state.tasks.filter((t) => t.status === "active" && t.pinned).length;
          if (count >= MAX_PINNED_THREADS) {
            showNowNotice("Unpin a thread first (max 3 Active Threads).");
            return;
          }
          task.pinned = true;
        } else {
          task.pinned = false;
        }
        touchAndSave();
        renderNowTab();
      });
      actions.appendChild(pinBtn);
    }

    const clockBtn = document.createElement("button");
    clockBtn.type = "button";
    clockBtn.className = task.startTime ? "btn-card btn-clock-pill has-time" : "btn-card btn-clock-pill";
    clockBtn.textContent = taskClockLabel(task);
    clockBtn.addEventListener("click", () => openTaskClock(task));
    actions.appendChild(clockBtn);

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn-card";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openTaskDialog({ editTask: task }));
    actions.appendChild(editBtn);

    card.appendChild(actions);
    return card;
  }

  function renderDock() {
    const pinned = getPinnedActiveTasks();
    elDockCount.textContent = `${pinned.length} / ${MAX_PINNED_THREADS}`;
    elActiveDockList.textContent = "";
    for (let i = 0; i < MAX_PINNED_THREADS; i += 1) {
      const task = pinned[i];
      if (!task) {
        const slot = document.createElement("div");
        slot.className = "dock-slot dock-slot-empty";
        slot.textContent = i === 0 && pinned.length === 0 ? "Pin a task" : "Open slot";
        elActiveDockList.appendChild(slot);
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      let cls = "dock-slot";
      if (task.started) cls += " is-running";
      else if (focusedTaskId === task.id) cls += " is-current";
      btn.className = cls;
      btn.setAttribute("aria-pressed", String(focusedTaskId === task.id || task.started));
      btn.addEventListener("click", () => switchActiveThread(task));

      const title = document.createElement("span");
      title.className = "dock-slot-title";
      title.textContent = task.title;

      const meta = document.createElement("span");
      meta.className = "dock-slot-meta";
      const dot = document.createElement("span");
      dot.className = `tier-dot dot-${task.tier}`;
      meta.appendChild(dot);
      meta.appendChild(document.createTextNode(task.started ? "Active" : TIER_LABELS[task.tier]));

      btn.appendChild(title);
      btn.appendChild(meta);
      elActiveDockList.appendChild(btn);
    }
    elInlineCrumbForm.hidden = !inlineCrumbTaskId;
  }

  function renderGoalFilterChips() {
    const activeGoals = state.goals.filter((g) => !g.archived);
    if (goalFilter !== "all" && !activeGoals.some((g) => g.id === goalFilter)) goalFilter = "all";
    elGoalFilterRow.textContent = "";
    if (activeGoals.length === 0) {
      elGoalFilterRow.hidden = true;
      return;
    }
    elGoalFilterRow.hidden = false;
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "goal-chip";
    allBtn.textContent = "All goals";
    allBtn.setAttribute("aria-pressed", String(goalFilter === "all"));
    allBtn.addEventListener("click", () => {
      goalFilter = "all";
      renderNowTab();
    });
    elGoalFilterRow.appendChild(allBtn);
    activeGoals.forEach((goal) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "goal-chip";
      chip.style.setProperty("--chip-color", goal.color);
      chip.setAttribute("aria-pressed", String(goalFilter === goal.id));
      const dot = document.createElement("span");
      dot.className = "tier-dot";
      dot.style.background = goal.color;
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(goal.title));
      chip.addEventListener("click", () => {
        goalFilter = goal.id;
        renderNowTab();
      });
      elGoalFilterRow.appendChild(chip);
    });
  }

  function renderNowTab() {
    activeTimerNodes.clear();
    renderDock();
    filterButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.energy === energyFilter));
    });
    renderGoalFilterChips();

    const filtered = getActiveFilteredTasks();
    const mustTasks = filtered.filter((t) => t.tier === "must");
    const tryTasks = filtered.filter((t) => t.tier === "try");
    const betterTasks = filtered.filter((t) => t.tier === "better");

    const totalActiveMust = state.tasks.filter((t) => t.status === "active" && t.tier === "must").length;
    elMustWipBadge.textContent = `${totalActiveMust} / ${MUST_WIP_LIMIT}`;
    elMustWipBadge.classList.toggle("is-over", totalActiveMust > MUST_WIP_LIMIT);
    elMustWipWarning.hidden = totalActiveMust <= MUST_WIP_LIMIT;
    elTryCountBadge.textContent = String(tryTasks.length);
    elBetterCountBadge.textContent = String(betterTasks.length);

    function fill(container, items, emptyText) {
      container.textContent = "";
      if (items.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-line";
        empty.textContent = emptyText;
        container.appendChild(empty);
        return;
      }
      items.forEach((t) => container.appendChild(createTaskCard(t)));
    }

    fill(elTierMustList, mustTasks, "No MUST tasks right now.");
    fill(elTierTryList, tryTasks, "No TRY TO tasks queued.");
    fill(elTierBetterList, betterTasks, "Nothing parked in BETTER IF.");

    const later = state.tasks.filter((t) => t.status === "later").sort((a, b) => a.order - b.order);
    elLaterList.textContent = "";
    if (later.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "Nothing parked in Later.";
      elLaterList.appendChild(empty);
    } else {
      later.forEach((task) => {
        const row = document.createElement("div");
        row.className = "later-item";
        const info = document.createElement("div");
        info.className = "later-item-info";
        const title = document.createElement("span");
        title.className = "later-item-title";
        title.textContent = task.title;
        const meta = document.createElement("span");
        meta.className = "later-item-meta";
        meta.textContent = task.breadcrumb
          ? `${TIER_LABELS[task.tier]} · ${ENERGY_LABELS[task.energy]} · ${task.breadcrumb}`
          : `${TIER_LABELS[task.tier]} · ${ENERGY_LABELS[task.energy]}`;
        info.appendChild(title);
        info.appendChild(meta);
        const bringBtn = document.createElement("button");
        bringBtn.type = "button";
        bringBtn.className = "btn btn-quiet btn-compact";
        bringBtn.textContent = "Bring back";
        bringBtn.addEventListener("click", () => {
          task.status = "active";
          task.started = false;
          task.timerEndAt = null;
          task.order = getNextOrder();
          touchAndSave();
          renderAllOwnerTabs();
        });
        row.appendChild(info);
        row.appendChild(bringBtn);
        elLaterList.appendChild(row);
      });
    }
    updateTimers();
  }

  // PLAN HUB
  function renderPlanTab() {
    planModeButtons.forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.planMode === planMode));
    });
    Object.entries(planModePanels).forEach(([k, p]) => {
      p.hidden = k !== planMode;
    });
    planSchedButtons.forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.planSched === planSchedFilter));
    });
    planEnergyButtons.forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.planEnergy === planEnergyFilter));
    });

    if (planMode === "ordered") renderPlanOrdered();
    else if (planMode === "goals") renderPlanGoals();
    else if (planMode === "today") renderPlanToday();
    else if (planMode === "calendar") renderPlanCalendar();
  }

  function renderPlanOrdered() {
    const filtered = getPlanFilteredActiveTasks();
    const groups = {
      must: filtered.filter((t) => t.tier === "must"),
      try: filtered.filter((t) => t.tier === "try"),
      better: filtered.filter((t) => t.tier === "better")
    };
    elPlanMustCount.textContent = String(groups.must.length);
    elPlanTryCount.textContent = String(groups.try.length);
    elPlanBetterCount.textContent = String(groups.better.length);

    [
      [elPlanMustList, groups.must, "No matching MUST tasks."],
      [elPlanTryList, groups.try, "No matching TRY TO tasks."],
      [elPlanBetterList, groups.better, "No matching BETTER IF tasks."]
    ].forEach(([container, items, emptyText]) => {
      container.textContent = "";
      if (items.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-line";
        empty.textContent = emptyText;
        container.appendChild(empty);
        return;
      }
      items.forEach((t, idx) => {
        container.appendChild(
          createTaskCard(t, { orderIndex: idx, showPlanControls: true, tierListRef: items })
        );
      });
    });
  }

  function renderPlanGoals() {
    const activeGoals = state.goals.filter((g) => !g.archived).sort((a, b) => a.order - b.order);
    const archivedGoals = state.goals.filter((g) => g.archived).sort((a, b) => a.order - b.order);

    function buildGoalCard(goal) {
      const linked = state.tasks.filter((t) => t.goalId === goal.id).sort((a, b) => a.order - b.order);
      const done = linked.filter((t) => t.status === "done").length;
      const pct = linked.length > 0 ? Math.min(100, Math.round((done / linked.length) * 100)) : 0;

      const card = document.createElement("article");
      card.className = "goal-card";
      card.style.setProperty("--goal-color", goal.color);

      const head = document.createElement("div");
      head.className = "goal-head";
      const title = document.createElement("h3");
      title.className = "goal-title";
      title.textContent = goal.title;
      const meta = document.createElement("span");
      meta.className = "goal-meta";
      const parts = [`${done}/${linked.length}`];
      if (goal.targetDate) parts.push(goal.targetDate);
      if (goal.targetTime) parts.push(goal.targetTime);
      meta.textContent = parts.join(" · ");
      head.appendChild(title);
      head.appendChild(meta);
      card.appendChild(head);

      const track = document.createElement("div");
      track.className = "progress-track";
      const fill = document.createElement("div");
      fill.className = "progress-fill";
      fill.style.width = `${pct}%`;
      fill.style.background = goal.color;
      track.appendChild(fill);
      card.appendChild(track);

      if (linked.length > 0) {
        const sub = document.createElement("div");
        sub.className = "goal-task-sublist";
        linked.forEach((t) => {
          const row = document.createElement("div");
          row.className = t.status === "done" ? "goal-subtask-row is-done" : "goal-subtask-row";
          const label = document.createElement("span");
          label.textContent = `${TIER_LABELS[t.tier]} · ${t.title}`;
          const right = document.createElement("div");
          right.style.display = "flex";
          right.style.gap = "4px";
          if (t.status !== "done") {
            const cBtn = document.createElement("button");
            cBtn.type = "button";
            cBtn.className = t.startTime ? "btn-card btn-clock-pill has-time" : "btn-card btn-clock-pill";
            cBtn.textContent = t.startTime ? t.startTime : "🕒";
            cBtn.addEventListener("click", () => openTaskClock(t));
            right.appendChild(cBtn);
            const dBtn = document.createElement("button");
            dBtn.type = "button";
            dBtn.className = "btn-card";
            dBtn.textContent = "Done";
            dBtn.addEventListener("click", () => completeTask(t));
            right.appendChild(dBtn);
          }
          row.appendChild(label);
          row.appendChild(right);
          sub.appendChild(row);
        });
        card.appendChild(sub);
      }

      const actions = document.createElement("div");
      actions.className = "goal-actions";
      if (!goal.archived) {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "btn-card";
        addBtn.textContent = "+ Add task to goal";
        addBtn.addEventListener("click", () => openTaskDialog({ presetGoalId: goal.id }));
        actions.appendChild(addBtn);
      }
      const clockBtn = document.createElement("button");
      clockBtn.type = "button";
      clockBtn.className = goal.targetTime ? "btn-card btn-clock-pill has-time" : "btn-card btn-clock-pill";
      clockBtn.textContent = goal.targetTime ? `🕒 ${goal.targetTime}` : "🕒 Reminder";
      clockBtn.addEventListener("click", () => {
        openClockPicker({
          title: `Reminder: ${goal.title.slice(0, 24)}`,
          startTime: goal.targetTime || "09:00",
          date: goal.targetDate || getLocalDateKey(),
          showDuration: false,
          showDate: true,
          onConfirm: ({ date, startTime }) => {
            goal.targetDate = date || goal.targetDate;
            goal.targetTime = startTime || "";
            touchAndSave();
            renderPlanTab();
          }
        });
      });
      actions.appendChild(clockBtn);

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn-card";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => openGoalDialog(goal));
      actions.appendChild(editBtn);

      const archBtn = document.createElement("button");
      archBtn.type = "button";
      archBtn.className = "btn-card";
      archBtn.textContent = goal.archived ? "Restore" : "Archive";
      archBtn.addEventListener("click", () => {
        goal.archived = !goal.archived;
        touchAndSave();
        renderAllOwnerTabs();
      });
      actions.appendChild(archBtn);

      card.appendChild(actions);
      return card;
    }

    elGoalsList.textContent = "";
    if (activeGoals.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No goals yet. Add one to group tasks and track completion.";
      elGoalsList.appendChild(empty);
    } else {
      activeGoals.forEach((g) => elGoalsList.appendChild(buildGoalCard(g)));
    }

    const unassigned = state.tasks
      .filter((t) => t.status === "active" && !t.goalId)
      .sort((a, b) => a.order - b.order);
    elUnassignedCount.textContent = String(unassigned.length);
    elUnassignedGoalList.textContent = "";
    if (unassigned.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "All active tasks belong to a goal.";
      elUnassignedGoalList.appendChild(empty);
    } else {
      unassigned.forEach((t) => elUnassignedGoalList.appendChild(createTaskCard(t)));
    }

    elArchivedGoalsList.textContent = "";
    elArchivedGoalsDrawer.hidden = archivedGoals.length === 0;
    archivedGoals.forEach((g) => elArchivedGoalsList.appendChild(buildGoalCard(g)));
  }

  function renderPlanToday() {
    const today = getLocalDateKey();
    const timed = state.tasks
      .filter((t) => t.scheduledDate === today && t.startTime && (t.status === "active" || isCompletedToday(t)))
      .sort((a, b) => parseStartMinutes(a.startTime) - parseStartMinutes(b.startTime));

    // Detect overlaps among active timed tasks
    const overlapIds = new Set();
    let overlapPairs = 0;
    const activeTimed = timed.filter((t) => t.status === "active");
    for (let i = 0; i < activeTimed.length; i += 1) {
      const a = activeTimed[i];
      const aStart = parseStartMinutes(a.startTime);
      const aEnd = aStart + (a.durationMin || 30);
      for (let j = i + 1; j < activeTimed.length; j += 1) {
        const b = activeTimed[j];
        const bStart = parseStartMinutes(b.startTime);
        const bEnd = bStart + (b.durationMin || 30);
        if (bStart < aEnd && aStart < bEnd) {
          overlapIds.add(a.id);
          overlapIds.add(b.id);
          overlapPairs += 1;
        }
      }
    }

    elTodayOverlapWarning.hidden = overlapPairs === 0;
    if (overlapPairs > 0) {
      elTodayOverlapWarning.textContent = `${overlapPairs} schedule overlap${overlapPairs === 1 ? "" : "s"} detected. Tap a time pill to adjust.`;
    }

    elTodayTimeline.textContent = "";
    if (timed.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No timed tasks between 06:00 and 23:30 yet. Tap a clock pill to schedule.";
      elTodayTimeline.appendChild(empty);
    } else {
      timed.forEach((t) => {
        const row = document.createElement("div");
        let cls = "timeline-item";
        if (overlapIds.has(t.id)) cls += " is-overlap";
        if (t.status === "done") cls += " is-done";
        row.className = cls;

        const timeCol = document.createElement("div");
        timeCol.className = "timeline-time-col";
        const startM = parseStartMinutes(t.startTime);
        const endM = startM + (t.durationMin || 30);
        timeCol.textContent = `${t.startTime}\n${minutesToHHMM(endM)}`;

        const main = document.createElement("div");
        main.className = "timeline-main";
        const title = document.createElement("span");
        title.className = "block-title";
        title.textContent = t.title;
        const meta = document.createElement("span");
        meta.className = "block-time";
        meta.textContent = `${TIER_LABELS[t.tier]} · ${formatDurationShort(t.durationMin || 30)}${overlapIds.has(t.id) ? " · Overlap" : ""}`;
        main.appendChild(title);
        main.appendChild(meta);

        const cBtn = document.createElement("button");
        cBtn.type = "button";
        cBtn.className = "btn-card btn-clock-pill has-time";
        cBtn.textContent = "🕒";
        cBtn.setAttribute("aria-label", "Adjust time");
        cBtn.addEventListener("click", () => openTaskClock(t));

        row.appendChild(timeCol);
        row.appendChild(main);
        row.appendChild(cBtn);
        elTodayTimeline.appendChild(row);
      });
    }

    const untimed = state.tasks
      .filter((t) => t.status === "active" && t.scheduledDate === today && !t.startTime)
      .sort((a, b) => a.order - b.order);
    elTodayUntimedCount.textContent = String(untimed.length);
    elTodayUntimedList.textContent = "";
    if (untimed.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No untimed tasks assigned to Today.";
      elTodayUntimedList.appendChild(empty);
    } else {
      untimed.forEach((t) => {
        const row = document.createElement("div");
        row.className = "later-item";
        const info = document.createElement("div");
        info.className = "later-item-info";
        const title = document.createElement("span");
        title.className = "later-item-title";
        title.textContent = t.title;
        const meta = document.createElement("span");
        meta.className = "later-item-meta";
        meta.textContent = `${TIER_LABELS[t.tier]} · ${ENERGY_LABELS[t.energy]}`;
        info.appendChild(title);
        info.appendChild(meta);

        const cBtn = document.createElement("button");
        cBtn.type = "button";
        cBtn.className = "btn-card btn-clock-pill";
        cBtn.textContent = "🕒 Schedule";
        cBtn.addEventListener("click", () => openTaskClock(t));

        row.appendChild(info);
        row.appendChild(cBtn);
        elTodayUntimedList.appendChild(row);
      });
    }
  }

  function renderPlanCalendar() {
    elCalMonthLabel.textContent = formatMonthLabel(calYear, calMonth);
    const firstDay = new Date(calYear, calMonth, 1);
    const startOffset = firstDay.getDay();
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    const todayKey = getLocalDateKey();

    elCalGrid.textContent = "";
    for (let i = 0; i < totalCells; i += 1) {
      const cellDate = new Date(calYear, calMonth, 1 - startOffset + i);
      const key = getLocalDateKey(cellDate);
      const outside = cellDate.getMonth() !== calMonth;

      const btn = document.createElement("button");
      btn.type = "button";
      let cls = "cal-day";
      if (outside) cls += " is-outside";
      if (key === todayKey) cls += " is-today";
      if (key === calSelectedDate) cls += " is-selected";
      btn.className = cls;
      btn.setAttribute("aria-pressed", String(key === calSelectedDate));
      btn.addEventListener("click", () => {
        calSelectedDate = key;
        if (outside) {
          calYear = cellDate.getFullYear();
          calMonth = cellDate.getMonth();
        }
        renderPlanCalendar();
      });

      const num = document.createElement("span");
      num.textContent = String(cellDate.getDate());
      btn.appendChild(num);

      const hasMust = state.tasks.some((t) => t.status === "active" && t.scheduledDate === key && t.tier === "must");
      const hasTimed = state.tasks.some((t) => t.status === "active" && t.scheduledDate === key && Boolean(t.startTime));
      const hasGoal = state.goals.some((g) => !g.archived && g.targetDate === key);

      const dots = document.createElement("span");
      dots.className = "cal-dots";
      if (hasMust) {
        const d = document.createElement("span");
        d.className = "cal-dot dot-must";
        dots.appendChild(d);
      }
      if (hasTimed) {
        const d = document.createElement("span");
        d.className = "cal-dot dot-try";
        dots.appendChild(d);
      }
      if (hasGoal) {
        const d = document.createElement("span");
        d.className = "cal-dot dot-better";
        dots.appendChild(d);
      }
      btn.appendChild(dots);
      elCalGrid.appendChild(btn);
    }

    // Selected date panel
    elCalSelectedLabel.textContent = formatDateShort(calSelectedDate);
    const dayGoals = state.goals.filter((g) => !g.archived && g.targetDate === calSelectedDate);
    elCalDayGoals.textContent = "";
    elCalDayGoals.hidden = dayGoals.length === 0;
    dayGoals.forEach((g) => {
      const item = document.createElement("div");
      item.className = "later-item";
      item.style.borderLeft = `3px solid ${g.color}`;
      const title = document.createElement("span");
      title.className = "later-item-title";
      title.textContent = `Goal due: ${g.title}${g.targetTime ? ` (${g.targetTime})` : ""}`;
      item.appendChild(title);
      elCalDayGoals.appendChild(item);
    });

    const dayTasks = state.tasks
      .filter((t) => t.scheduledDate === calSelectedDate && (t.status === "active" || t.status === "done"))
      .sort((a, b) => {
        if (a.startTime && b.startTime) return parseStartMinutes(a.startTime) - parseStartMinutes(b.startTime);
        if (a.startTime) return -1;
        if (b.startTime) return 1;
        return a.order - b.order;
      });
    elCalSelectedCount.textContent = String(dayTasks.length);
    elCalDayTasks.textContent = "";
    if (dayTasks.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No tasks scheduled for this date.";
      elCalDayTasks.appendChild(empty);
    } else {
      dayTasks.forEach((t) => {
        const row = document.createElement("div");
        row.className = t.status === "done" ? "done-row" : "later-item";
        const info = document.createElement("div");
        info.className = "later-item-info";
        const title = document.createElement("span");
        title.className = t.status === "done" ? "done-title" : "later-item-title";
        title.textContent = t.title;
        const meta = document.createElement("span");
        meta.className = "later-item-meta";
        meta.textContent = t.startTime
          ? `${TIER_LABELS[t.tier]} · ${formatRangeText(t.startTime, t.durationMin)}`
          : TIER_LABELS[t.tier];
        info.appendChild(title);
        info.appendChild(meta);
        const cBtn = document.createElement("button");
        cBtn.type = "button";
        cBtn.className = t.startTime ? "btn-card btn-clock-pill has-time" : "btn-card btn-clock-pill";
        cBtn.textContent = t.startTime ? t.startTime : "🕒";
        cBtn.addEventListener("click", () => openTaskClock(t));
        row.appendChild(info);
        row.appendChild(cBtn);
        elCalDayTasks.appendChild(row);
      });
    }

    elCalQuickClock.textContent = calQuickStartTime
      ? `🕒 ${calQuickStartTime}`
      : "🕒 Set time";
  }

  // DAY + BODY Tab (includes Done Today & Wrap Up Day)
  function renderBodyTab() {
    const sortedBlocks = [...state.blocks].sort((a, b) => parseStartMinutes(a.start) - parseStartMinutes(b.start));
    elBlocksList.textContent = "";
    if (sortedBlocks.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No time blocks added for today.";
      elBlocksList.appendChild(empty);
    } else {
      sortedBlocks.forEach((block) => {
        const row = document.createElement("div");
        row.className = block.done ? "block-row is-done" : "block-row";
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "block-toggle";
        toggleBtn.setAttribute("aria-pressed", String(block.done));
        toggleBtn.addEventListener("click", () => {
          block.done = !block.done;
          touchAndSave();
          renderBodyTab();
        });
        const main = document.createElement("div");
        main.className = "block-main";
        const title = document.createElement("span");
        title.className = "block-title";
        title.textContent = block.title;
        const startMin = parseStartMinutes(block.start);
        const endMin = Math.min(23 * 60 + 59, startMin + block.durationMin);
        const time = document.createElement("span");
        time.className = "block-time";
        time.textContent = `${block.start}–${clampMinutesHHMM(endMin)} · ${block.durationMin}m`;
        main.appendChild(title);
        main.appendChild(time);
        const badge = document.createElement("span");
        badge.className = block.kind === "fixed" ? "tag tag-slate" : "tag tag-sage";
        badge.textContent = block.kind === "fixed" ? "Fixed" : "Flexible";
        toggleBtn.appendChild(main);
        toggleBtn.appendChild(badge);
        row.appendChild(toggleBtn);
        if (block.kind === "flexible") {
          const footer = document.createElement("div");
          footer.className = "block-footer";
          const shiftBtn = document.createElement("button");
          shiftBtn.type = "button";
          shiftBtn.className = "btn btn-quiet btn-compact";
          shiftBtn.textContent = "Shift +30m";
          const atCap = startMin >= MAX_BLOCK_START_MIN;
          shiftBtn.disabled = atCap;
          shiftBtn.addEventListener("click", () => {
            block.start = clampMinutesHHMM(Math.min(MAX_BLOCK_START_MIN, parseStartMinutes(block.start) + 30));
            touchAndSave();
            renderBodyTab();
          });
          footer.appendChild(shiftBtn);
          row.appendChild(footer);
        }
        elBlocksList.appendChild(row);
      });
    }

    const waterMl = state.body.waterMl;
    const goalMl = state.body.waterGoalMl || DEFAULT_WATER_GOAL_ML;
    elWaterReadout.textContent = `${waterMl} / ${goalMl} mL`;
    elWaterBarWrap.setAttribute("aria-valuemax", String(goalMl));
    elWaterBarWrap.setAttribute("aria-valuenow", String(Math.min(waterMl, goalMl)));
    elWaterBar.style.width = `${Math.min(100, Math.round((waterMl / goalMl) * 100))}%`;
    elBtnWaterSub.disabled = waterMl <= 0;

    const nowMs = Date.now();
    elMedsList.textContent = "";
    if (state.body.meds.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No meds added yet.";
      elMedsList.appendChild(empty);
    } else {
      state.body.meds.forEach((med) => {
        const takenMs = med.takenAt ? Date.parse(med.takenAt) : NaN;
        const locked = Number.isFinite(takenMs) && takenMs + med.cooldownMin * 60000 > nowMs;
        const row = document.createElement("div");
        row.className = locked ? "med-row is-locked" : "med-row";
        const head = document.createElement("div");
        head.className = "med-head";
        const name = document.createElement("span");
        name.className = "med-name";
        name.textContent = med.name;
        const tag = document.createElement("span");
        tag.className = locked ? "tag tag-amber" : "tag tag-muted";
        tag.textContent = locked ? "Locked" : `${med.cooldownMin}m lock`;
        head.appendChild(name);
        head.appendChild(tag);
        const meta = document.createElement("span");
        meta.className = "med-meta";
        if (locked) meta.textContent = `Taken at ${formatTimeHHMM(med.takenAt)} - cooldown active`;
        else if (med.takenAt) meta.textContent = `Last taken at ${formatTimeHHMM(med.takenAt)}. Cooldown complete.`;
        else meta.textContent = "Not logged yet today.";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = locked ? "btn btn-quiet btn-compact" : "btn btn-secondary btn-compact";
        btn.textContent = locked ? "Cooldown active" : "Mark taken";
        btn.disabled = locked;
        btn.addEventListener("click", () => {
          const checkNow = Date.now();
          const prev = med.takenAt ? Date.parse(med.takenAt) : NaN;
          if (Number.isFinite(prev) && prev + med.cooldownMin * 60000 > checkNow) {
            renderBodyTab();
            return;
          }
          med.takenAt = new Date(checkNow).toISOString();
          touchAndSave();
          renderBodyTab();
        });
        row.appendChild(head);
        row.appendChild(meta);
        row.appendChild(btn);
        elMedsList.appendChild(row);
      });
    }

    mealButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(Boolean(state.body.meals[btn.dataset.meal])));
    });

    // Done Today log
    const doneToday = state.tasks
      .filter(isCompletedToday)
      .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
    elDoneTodayBadge.textContent = String(doneToday.length);
    elDoneTodayList.textContent = "";
    if (doneToday.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No completions logged today yet.";
      elDoneTodayList.appendChild(empty);
    } else {
      doneToday.forEach((task) => {
        const row = document.createElement("div");
        row.className = "done-row";
        const info = document.createElement("div");
        info.className = "done-info";
        const title = document.createElement("span");
        title.className = "done-title";
        title.textContent = task.title;
        const meta = document.createElement("span");
        meta.className = "done-meta";
        meta.textContent = `${TIER_LABELS[task.tier]} · ${formatTimeHHMM(task.completedAt)}`;
        info.appendChild(title);
        info.appendChild(meta);
        const undoBtn = document.createElement("button");
        undoBtn.type = "button";
        undoBtn.className = "btn btn-quiet btn-compact";
        undoBtn.textContent = "Undo";
        undoBtn.addEventListener("click", () => undoCompletedTask(task.id));
        row.appendChild(info);
        row.appendChild(undoBtn);
        elDoneTodayList.appendChild(row);
      });
    }
  }

  function renderSettingsTab() {
    if (document.activeElement !== elSyncUrl) elSyncUrl.value = syncConfig.url;
    if (document.activeElement !== elSyncSecret) elSyncSecret.value = syncConfig.secret;
    if (document.activeElement !== elSyncGuardianSecret) elSyncGuardianSecret.value = syncConfig.guardianSecret;
    elSyncStatus.textContent = formatSyncStatus();
  }

  function formatSyncStatus() {
    if (!syncConfig.lastSyncedAt) return syncConfig.lastStatus || "Not synced yet.";
    return `${syncConfig.lastStatus} (${formatTimeHHMM(syncConfig.lastSyncedAt)})`;
  }

  function formatRelativeTime(isoOrMs) {
    const ts = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
    if (!Number.isFinite(ts)) return "Waiting for snapshot…";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 10) return "Updated just now";
    if (diffSec < 60) return `Updated ${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    return mins < 60 ? `Updated ${mins}m ago` : `Updated ${Math.floor(mins / 60)}h ago`;
  }

  function normalizeMessages(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList
      .filter((m) => m && typeof m === "object" && !m.closed && m.status !== "closed")
      .map((m, idx) => ({
        id: typeof m.id === "string" && m.id ? m.id : `msg_${idx}_${Date.now().toString(36)}`,
        kind: typeof m.kind === "string" ? m.kind : "nudge",
        from: typeof m.from === "string" ? m.from : "",
        text: typeof m.text === "string" ? m.text.trim() : "",
        createdAt: typeof m.createdAt === "string" ? m.createdAt : null
      }))
      .filter((m) => m.text);
  }

  function renderOwnerMessagesBanner() {
    const incoming = bridgeMessages.filter(
      (m) => m.from === "guardian" || (m.from !== "owner" && (m.kind === "nudge" || m.kind === "suggest_task"))
    );
    elGuardianMessagesBanner.textContent = "";
    elGuardianMessagesBanner.hidden = incoming.length === 0;
    incoming.forEach((msg) => {
      const card = document.createElement("div");
      card.className = "guardian-msg-card";
      const label = document.createElement("span");
      label.className = "guardian-msg-label";
      label.textContent = msg.kind === "suggest_task" ? "Guardian suggested task" : "Guardian nudge";
      const text = document.createElement("p");
      text.className = "guardian-msg-text";
      text.textContent = msg.text;
      const actions = document.createElement("div");
      actions.className = "guardian-msg-actions";
      if (msg.kind === "suggest_task") {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "btn btn-secondary btn-compact";
        addBtn.textContent = "Add as Task";
        addBtn.addEventListener("click", () => {
          state.tasks.push({
            id: makeId("t"),
            title: msg.text,
            firstStep: "",
            breadcrumb: "",
            energy: "steady",
            status: "active",
            started: false,
            timerEndAt: null,
            timerDurationMin: null,
            order: getNextOrder(),
            tier: "try",
            goalId: null,
            whenCue: "",
            pinned: false,
            completedAt: null,
            scheduledDate: null,
            startTime: null,
            durationMin: null
          });
          touchAndSave();
          dismissBridgeMessage(msg.id);
          renderAllOwnerTabs();
        });
        actions.appendChild(addBtn);
      }
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "btn btn-quiet btn-compact";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.addEventListener("click", () => dismissBridgeMessage(msg.id));
      actions.appendChild(dismissBtn);
      card.appendChild(label);
      card.appendChild(text);
      card.appendChild(actions);
      elGuardianMessagesBanner.appendChild(card);
    });
  }

  function applyModeVisibility() {
    const guardian = isGuardianMode();
    elOwnerHeader.hidden = guardian;
    elSummaryBar.hidden = guardian;
    elOwnerMain.hidden = guardian;
    elOwnerTabBar.hidden = guardian;
    elGuardianView.hidden = !guardian;
    if (guardian) {
      clearAutoSyncTimer();
      hideUndoToast();
    } else {
      stopGuardianPolling();
    }
  }

  function renderGuardianView() {
    elGuardianUpdatedRel.textContent = formatRelativeTime(
      monitorLastFetchedAt || (monitorState && monitorState.updatedAt)
    );
    const helpAlerts = bridgeMessages.filter((m) => m.kind === "help");
    elGuardianHelpAlerts.textContent = "";
    elGuardianHelpAlerts.hidden = helpAlerts.length === 0;
    helpAlerts.forEach((msg) => {
      const card = document.createElement("div");
      card.className = "guardian-msg-card is-help";
      const label = document.createElement("span");
      label.className = "guardian-msg-label";
      label.textContent = "Help requested";
      const text = document.createElement("p");
      text.className = "guardian-msg-text";
      text.textContent = msg.text;
      const actions = document.createElement("div");
      actions.className = "guardian-msg-actions";
      const ackBtn = document.createElement("button");
      ackBtn.type = "button";
      ackBtn.className = "btn btn-quiet btn-compact";
      ackBtn.textContent = "Acknowledge";
      ackBtn.addEventListener("click", () => dismissBridgeMessage(msg.id));
      actions.appendChild(ackBtn);
      card.appendChild(label);
      card.appendChild(text);
      card.appendChild(actions);
      elGuardianHelpAlerts.appendChild(card);
    });

    const viewState = monitorState || createEmptyState();
    const activeTasks = viewState.tasks.filter((t) => t.status === "active").sort((a, b) => a.order - b.order);
    const activeTask = activeTasks.find((t) => t.started) || activeTasks[0] || null;
    const pausedCrumb = !activeTask ? viewState.tasks.find((t) => t.breadcrumb) || null : null;

    if (!activeTask) {
      elGNowEyebrow.textContent = "ACTIVE TASK";
      elGNowEnergy.hidden = true;
      elGNowTitle.textContent = "No active task right now.";
      elGNowStepWrap.hidden = true;
      elGNowBreadcrumbWrap.hidden = !(pausedCrumb && pausedCrumb.breadcrumb);
      elGNowBreadcrumb.textContent = pausedCrumb ? pausedCrumb.breadcrumb : "";
    } else {
      elGNowEyebrow.textContent = activeTask.started ? "ACTIVE · IN PROGRESS" : "ACTIVE · WAITING";
      elGNowEnergy.hidden = false;
      elGNowEnergy.textContent = ENERGY_LABELS[activeTask.energy] || "Steady";
      elGNowEnergy.className = getEnergyBadgeClass(activeTask.energy);
      elGNowTitle.textContent = activeTask.title;
      elGNowStepWrap.hidden = !activeTask.firstStep;
      elGNowStep.textContent = activeTask.firstStep || "";
      elGNowBreadcrumbWrap.hidden = !activeTask.breadcrumb;
      elGNowBreadcrumb.textContent = activeTask.breadcrumb || "";
    }

    const todayKey = getLocalDateKey();
    const winDone = viewState.dailyWins && viewState.dailyWins[todayKey] ? viewState.dailyWins[todayKey].totalDone : 0;
    const taskDone = viewState.tasks.filter((t) => t.status === "done").length;
    const doneVal = typeof monitorDoneCount === "number" ? monitorDoneCount : Math.max(winDone, taskDone);
    elGQueueCounts.textContent = `${activeTasks.length} active · ${doneVal} done`;
    elGQueueList.textContent = "";
    if (activeTasks.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "Queue is clear.";
      elGQueueList.appendChild(empty);
    } else {
      activeTasks.slice(0, 8).forEach((t) => {
        const row = document.createElement("div");
        row.className = "g-queue-row";
        const title = document.createElement("span");
        title.className = "later-item-title";
        title.textContent = `${TIER_LABELS[t.tier]}: ${t.title}`;
        const badge = document.createElement("span");
        badge.className = "tag tag-muted";
        badge.textContent = ENERGY_LABELS[t.energy] || "Steady";
        row.appendChild(title);
        row.appendChild(badge);
        elGQueueList.appendChild(row);
      });
    }

    const blocks = [...viewState.blocks].sort((a, b) => parseStartMinutes(a.start) - parseStartMinutes(b.start));
    elGBlocksList.textContent = "";
    if (blocks.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No schedule blocks today.";
      elGBlocksList.appendChild(empty);
    } else {
      blocks.forEach((b) => {
        const row = document.createElement("div");
        row.className = b.done ? "g-block-row is-done" : "g-block-row";
        const main = document.createElement("div");
        main.className = "block-main";
        const title = document.createElement("span");
        title.className = "block-title";
        title.textContent = b.title;
        const time = document.createElement("span");
        time.className = "block-time";
        time.textContent = `${b.start}–${clampMinutesHHMM(parseStartMinutes(b.start) + b.durationMin)}`;
        main.appendChild(title);
        main.appendChild(time);
        const tag = document.createElement("span");
        tag.className = b.kind === "fixed" ? "tag tag-slate" : "tag tag-sage";
        tag.textContent = b.done ? "Done" : b.kind === "fixed" ? "Fixed" : "Flexible";
        row.appendChild(main);
        row.appendChild(tag);
        elGBlocksList.appendChild(row);
      });
    }

    const waterMl = viewState.body.waterMl;
    const goalMl = viewState.body.waterGoalMl || DEFAULT_WATER_GOAL_ML;
    elGWaterReadout.textContent = `${waterMl} / ${goalMl} mL`;
    elGWaterBar.style.width = `${Math.min(100, Math.round((waterMl / goalMl) * 100))}%`;

    const mealLabels = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };
    elGMealsRow.textContent = "";
    MEAL_KEYS.forEach((key) => {
      const done = Boolean(viewState.body.meals[key]);
      const pill = document.createElement("div");
      pill.className = done ? "g-meal-pill is-done" : "g-meal-pill";
      const label = document.createElement("span");
      label.textContent = mealLabels[key];
      const mark = document.createElement("span");
      mark.textContent = done ? "Done" : "—";
      pill.appendChild(label);
      pill.appendChild(mark);
      elGMealsRow.appendChild(pill);
    });

    const nowMs = Date.now();
    elGMedsList.textContent = "";
    if (viewState.body.meds.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No meds listed.";
      elGMedsList.appendChild(empty);
    } else {
      viewState.body.meds.forEach((med) => {
        const takenMs = med.takenAt ? Date.parse(med.takenAt) : NaN;
        const locked = Number.isFinite(takenMs) && takenMs + med.cooldownMin * 60000 > nowMs;
        const row = document.createElement("div");
        row.className = locked ? "med-row is-locked" : "med-row";
        const name = document.createElement("span");
        name.className = "med-name";
        name.textContent = med.name;
        const meta = document.createElement("span");
        meta.className = "med-meta";
        if (locked) meta.textContent = `Taken at ${formatTimeHHMM(med.takenAt)} - cooldown active`;
        else if (med.takenAt) meta.textContent = `Taken at ${formatTimeHHMM(med.takenAt)}`;
        else meta.textContent = "Not logged yet today.";
        row.appendChild(name);
        row.appendChild(meta);
        elGMedsList.appendChild(row);
      });
    }

    supportKindButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.supportKind === monitorSupportKind));
    });
    elGSupportLabel.textContent = monitorSupportKind === "suggest_task" ? "Suggested task" : "Message";
  }

  function renderAllOwnerTabs() {
    renderSummaryBar();
    renderOwnerMessagesBanner();
    renderNowTab();
    renderPlanTab();
    renderBodyTab();
    renderSettingsTab();
  }

  function renderAll() {
    applyModeVisibility();
    elHeaderDate.textContent = formatHeaderDate();
    if (isGuardianMode()) {
      renderGuardianView();
      return;
    }
    renderAllOwnerTabs();
  }

  function switchTab(nextTab) {
    if (!tabPanels[nextTab]) return;
    activeTab = nextTab;
    tabButtons.forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.tab === nextTab));
    });
    Object.entries(tabPanels).forEach(([k, panel]) => {
      panel.hidden = k !== nextTab;
    });
    if (nextTab === "plan") renderPlanTab();
    if (nextTab === "body") renderBodyTab();
  }

  // Direct-DOM timer updates only (no full DOM re-render every second)
  function updateTimers() {
    const nowMs = Date.now();
    activeTimerNodes.forEach((node, taskId) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task || !task.started || !task.timerEndAt) return;
      const rem = Date.parse(task.timerEndAt) - nowMs;
      node.textContent = rem > 0 ? formatCountdown(rem) : "Complete";
    });
    if (driftEndMs > nowMs) {
      const rem = driftEndMs - nowMs;
      elDriftBanner.hidden = false;
      elDriftTime.textContent = formatCountdown(rem);
      elDriftProgress.style.width = `${Math.max(0, Math.min(100, (rem / DRIFT_DURATION_MS) * 100))}%`;
    } else if (driftEndMs !== 0 || !elDriftBanner.hidden) {
      driftEndMs = 0;
      elDriftBanner.hidden = true;
    }
    if (sensoryActive) {
      const rem = sensoryEndMs - nowMs;
      if (rem <= 0) closeSensoryOverlay();
      else {
        const phase = Math.floor((nowMs - sensoryStartMs) / 1000) % 16;
        elSensoryCue.textContent =
          phase < 4 ? "Breathe in" : phase < 8 ? "Hold softly" : phase < 14 ? "Breathe out" : "Rest";
        elSensoryTime.textContent = formatCountdown(rem);
        elSensoryProgress.style.width = `${Math.max(0, Math.min(100, ((nowMs - sensoryStartMs) / SENSORY_DURATION_MS) * 100))}%`;
      }
    }
  }

  // Undo Toast
  function hideUndoToast() {
    if (undoTimerId) {
      clearTimeout(undoTimerId);
      undoTimerId = null;
    }
    undoTaskId = null;
    elUndoToast.hidden = true;
  }

  function showUndoToast(taskId) {
    hideUndoToast();
    undoTaskId = taskId;
    elUndoToastText.textContent = "Done. Small win logged.";
    elUndoToast.hidden = false;
    undoTimerId = setTimeout(hideUndoToast, UNDO_TIMEOUT_MS);
  }

  // Dialog helpers
  function populateGoalSelect(selectedId) {
    elInputTaskGoal.textContent = "";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "No linked goal";
    elInputTaskGoal.appendChild(none);
    state.goals
      .filter((g) => !g.archived || g.id === selectedId)
      .forEach((g) => {
        const opt = document.createElement("option");
        opt.value = g.id;
        opt.textContent = g.title;
        elInputTaskGoal.appendChild(opt);
      });
    elInputTaskGoal.value = selectedId || "";
  }

  function updateTaskDialogClockBtn() {
    elBtnTaskClockOpen.textContent = dialogTaskStartTime
      ? `🕒 ${dialogTaskStartTime}${dialogTaskDurationMin ? ` · ${formatDurationShort(dialogTaskDurationMin)}` : ""}`
      : "🕒 Set time";
  }

  function openTaskDialog(options = {}) {
    const { editTask = null, noteText = "", presetGoalId = null, presetDate = "", presetTime = null } = options;
    editingTaskId = editTask ? editTask.id : null;
    elDialogAddTitle.textContent = editTask ? "Edit task" : "Add task";
    elAddNote.hidden = !noteText;
    elAddNote.textContent = noteText || "";
    elInputTaskTitle.value = editTask ? editTask.title : "";
    elInputTaskStep.value = editTask ? editTask.firstStep : "";
    elInputTaskCue.value = editTask ? editTask.whenCue : "";
    elInputTaskDate.value = editTask ? editTask.scheduledDate || "" : presetDate || "";
    dialogTaskStartTime = editTask ? editTask.startTime : presetTime || null;
    dialogTaskDurationMin = editTask ? editTask.durationMin : presetTime ? 30 : null;
    updateTaskDialogClockBtn();
    elInputTaskTimer.value = editTask && editTask.timerDurationMin ? String(editTask.timerDurationMin) : "";
    selectedTaskEnergy = editTask ? editTask.energy : energyFilter === "all" ? "steady" : energyFilter;
    selectedTaskTier = editTask ? editTask.tier : "try";
    taskEnergyButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.taskEnergy === selectedTaskEnergy)));
    taskTierButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.taskTier === selectedTaskTier)));
    populateGoalSelect(editTask ? editTask.goalId : presetGoalId || (goalFilter !== "all" ? goalFilter : null));
    dialogAddTask.showModal();
    elInputTaskTitle.focus();
  }

  function updateGoalDialogClockBtn() {
    elBtnGoalClockOpen.textContent = dialogGoalTargetTime ? `🕒 ${dialogGoalTargetTime}` : "🕒 Reminder";
  }

  function openGoalDialog(editGoal = null) {
    editingGoalId = editGoal ? editGoal.id : null;
    elDialogGoalTitle.textContent = editGoal ? "Edit goal" : "Add goal";
    elInputGoalTitle.value = editGoal ? editGoal.title : "";
    elInputGoalDate.value = editGoal ? editGoal.targetDate : "";
    dialogGoalTargetTime = editGoal ? editGoal.targetTime || "" : "";
    updateGoalDialogClockBtn();
    selectedGoalColor = editGoal ? editGoal.color : GOAL_COLORS[state.goals.length % GOAL_COLORS.length];
    goalColorButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.goalColor === selectedGoalColor)));
    dialogGoal.showModal();
    elInputGoalTitle.focus();
  }

  // Sensory Reset & Brown Noise
  function startBrownNoise() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      elBtnBrownNoise.textContent = "Brown Noise: Unavailable";
      return;
    }
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    const buf = audioCtx.createBuffer(1, audioCtx.sampleRate * 3, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i += 1) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      data[i] = last * 2.4;
    }
    noiseSource = audioCtx.createBufferSource();
    noiseSource.buffer = buf;
    noiseSource.loop = true;
    const filter = audioCtx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 320;
    noiseGain = audioCtx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    noiseGain.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.6);
    noiseSource.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(audioCtx.destination);
    noiseSource.start();
    noiseOn = true;
    elBtnBrownNoise.setAttribute("aria-pressed", "true");
    elBtnBrownNoise.textContent = "Brown Noise: On";
  }

  function stopBrownNoise() {
    if (noiseSource && audioCtx && noiseGain) {
      try {
        noiseGain.gain.cancelScheduledValues(audioCtx.currentTime);
        noiseGain.gain.setTargetAtTime(0.0001, audioCtx.currentTime, 0.08);
        const src = noiseSource;
        setTimeout(() => {
          try {
            src.stop();
            src.disconnect();
          } catch {
            // Already stopped.
          }
        }, 250);
      } catch {
        // Ignore teardown issues.
      }
    }
    noiseSource = null;
    noiseOn = false;
    elBtnBrownNoise.setAttribute("aria-pressed", "false");
    elBtnBrownNoise.textContent = "Brown Noise: Off";
  }

  function openSensoryOverlay() {
    sensoryActive = true;
    sensoryStartMs = Date.now();
    sensoryEndMs = sensoryStartMs + SENSORY_DURATION_MS;
    elSensoryOverlay.hidden = false;
    updateTimers();
    elBtnSensoryClose.focus();
  }

  function closeSensoryOverlay() {
    sensoryActive = false;
    elSensoryOverlay.hidden = true;
    stopBrownNoise();
    elBtnSensoryOpen.focus();
  }

  // Sync & Guardian Network Bridge (with iOS Safari GET fallback)
  function validateSyncUrl(urlStr) {
    if (!urlStr) return { ok: false, message: "Enter your Web App URL first." };
    try {
      const p = new URL(urlStr);
      const ok =
        p.protocol === "https:" ||
        (p.protocol === "http:" && (p.hostname === "localhost" || p.hostname === "127.0.0.1"));
      return ok ? { ok: true, url: p.toString() } : { ok: false, message: "Use an https:// Google Apps Script URL." };
    } catch {
      return { ok: false, message: "That URL doesn't look valid." };
    }
  }

  function persistSyncInputs() {
    syncConfig.url = elSyncUrl.value.trim();
    syncConfig.secret = elSyncSecret.value.trim();
    syncConfig.guardianSecret = elSyncGuardianSecret.value.trim();
    saveSyncConfig();
  }

  function clearAutoSyncTimer() {
    if (autoSyncTimerId) {
      clearTimeout(autoSyncTimerId);
      autoSyncTimerId = null;
    }
  }

  function scheduleAutoSync() {
    if (isGuardianMode() || !syncConfig.url.trim() || !syncConfig.secret.trim()) return;
    clearAutoSyncTimer();
    autoSyncTimerId = setTimeout(() => {
      autoSyncTimerId = null;
      handleSyncNow({ silent: true });
    }, AUTO_SYNC_DEBOUNCE_MS);
  }

  function startGuardianPolling() {
    stopGuardianPolling();
    if (!isGuardianMode() || document.visibilityState !== "visible") return;
    guardianPollTimerId = setInterval(() => {
      if (document.visibilityState === "visible" && isGuardianMode()) fetchMonitorSnapshot({ silent: true });
    }, GUARDIAN_POLL_INTERVAL_MS);
  }

  function stopGuardianPolling() {
    if (guardianPollTimerId) {
      clearInterval(guardianPollTimerId);
      guardianPollTimerId = null;
    }
  }

  function applyStartupHash() {
    const hash = location.hash || "";
    if (!hash.startsWith("#watch?")) return;
    const params = new URLSearchParams(hash.slice("#watch?".length));
    const u = (params.get("u") || "").trim();
    const k = (params.get("k") || "").trim();
    if (!u || !k) return;
    const check = validateSyncUrl(u);
    if (!check.ok) return;
    syncConfig.url = check.url;
    syncConfig.secret = k;
    syncConfig.role = "guardian";
    syncConfig.lastStatus = "Connecting to bridge…";
    saveSyncConfig();
    try {
      history.replaceState(null, "", location.pathname + location.search);
    } catch {
      // Ignore history edge cases.
    }
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below.
      }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  async function fetchWithSafariRetry(url, options) {
    try {
      return await fetch(url, options);
    } catch (err) {
      if (err && String(err.message || "").includes("Load failed")) {
        await new Promise((r) => setTimeout(r, 400));
        return await fetch(url, options);
      }
      throw err;
    }
  }

  function isNetworkError(err) {
    if (!err) return false;
    if (err instanceof TypeError) return true;
    return /load failed|failed to fetch|networkerror|network request failed/i.test(String(err.message || ""));
  }

  function extractRemoteState(json) {
    if (!json || typeof json !== "object") return null;
    if (json.serverState && isValidStateObject(json.serverState)) return json.serverState;
    if (json.state && isValidStateObject(json.state)) return json.state;
    return isValidStateObject(json) ? json : null;
  }

  async function parseSaveResponse(res, label) {
    if (!res.ok) throw new Error(`${label} returned status ${res.status}`);
    const txt = await res.text();
    if (!txt.trim()) return { ok: true };
    let data;
    try {
      data = JSON.parse(txt);
    } catch {
      throw new Error(`${label} response wasn't valid JSON.`);
    }
    if (data && data.ok === false) throw new Error(data.error || `${label} rejected.`);
    return data && typeof data === "object" ? data : { ok: true };
  }

  async function fetchRemotePayload(url, secret) {
    const sep = url.includes("?") ? "&" : "?";
    const pullUrl = secret ? `${url}${sep}secret=${encodeURIComponent(secret)}` : url;
    const res = await fetchWithSafariRetry(pullUrl, {
      method: "GET",
      mode: "cors",
      cache: "no-store",
      redirect: "follow",
      credentials: "omit"
    });
    if (!res.ok) throw new Error(`Pull returned status ${res.status}`);
    const txt = await res.text();
    if (!txt.trim()) return { role: null, state: null, messages: [], doneCount: null };
    let json;
    try {
      json = JSON.parse(txt);
    } catch {
      throw new Error("Remote response wasn't valid JSON.");
    }
    return {
      role: json && json.role === "guardian" ? "guardian" : json && json.role === "owner" ? "owner" : null,
      state: extractRemoteState(json),
      messages: json && Array.isArray(json.messages) ? normalizeMessages(json.messages) : [],
      doneCount: json && typeof json.doneCount === "number" ? json.doneCount : null
    };
  }

  async function sendBridgeAction(url, secret, actionPayload) {
    const bodyStr = JSON.stringify({ secret, ...actionPayload });
    try {
      const res = await fetchWithSafariRetry(url, {
        method: "POST",
        mode: "cors",
        cache: "no-store",
        redirect: "follow",
        credentials: "omit",
        body: bodyStr
      });
      return await parseSaveResponse(res, actionPayload.action || "Action");
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      const sep = url.includes("?") ? "&" : "?";
      const params = new URLSearchParams();
      params.set("action", String(actionPayload.action || ""));
      params.set("secret", secret);
      Object.entries(actionPayload).forEach(([k, v]) => {
        if (k === "action" || v === undefined || v === null) return;
        params.set(k, typeof v === "string" ? v : JSON.stringify(v));
      });
      const getUrl = `${url}${sep}${params.toString()}`;
      if (getUrl.length < 6000) {
        const res = await fetchWithSafariRetry(getUrl, {
          method: "GET",
          mode: "cors",
          cache: "no-store",
          redirect: "follow",
          credentials: "omit"
        });
        return await parseSaveResponse(res, `GET ${actionPayload.action || "action"}`);
      }
      await fetch(url, { method: "POST", mode: "no-cors", credentials: "omit", body: bodyStr });
      return { ok: true, opaque: true };
    }
  }

  async function pushStateToRemote(url, secret, payloadState) {
    const bodyStr = JSON.stringify({ secret, state: payloadState });
    try {
      const res = await fetchWithSafariRetry(url, {
        method: "POST",
        mode: "cors",
        cache: "no-store",
        redirect: "follow",
        credentials: "omit",
        body: bodyStr
      });
      return await parseSaveResponse(res, "Push");
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      const sep = url.includes("?") ? "&" : "?";
      const saveGetUrl = `${url}${sep}action=save&secret=${encodeURIComponent(secret)}&payload=${encodeURIComponent(JSON.stringify(payloadState))}`;
      if (saveGetUrl.length < 6000) {
        const res = await fetchWithSafariRetry(saveGetUrl, {
          method: "GET",
          mode: "cors",
          cache: "no-store",
          redirect: "follow",
          credentials: "omit"
        });
        return await parseSaveResponse(res, "GET save");
      }
      await fetch(url, { method: "POST", mode: "no-cors", credentials: "omit", body: bodyStr });
      const verified = (await fetchRemotePayload(url, secret)).state;
      const localMs = Date.parse(payloadState.updatedAt);
      const serverMs = verified ? Date.parse(verified.updatedAt) : NaN;
      if (verified && Number.isFinite(serverMs) && serverMs >= localMs) {
        return serverMs > localMs
          ? { ok: true, conflict: true, serverState: verified }
          : { ok: true, serverState: verified };
      }
      throw new Error("no-cors save could not be verified.");
    }
  }

  function applySaveResult(result, defaultStatus) {
    if (result && result.conflict && result.serverState && isValidStateObject(result.serverState)) {
      state = normalizeState(result.serverState);
      applyDailyRollover(state);
      saveStateRaw(state);
      renderAllOwnerTabs();
      syncConfig.lastSyncedAt = new Date().toISOString();
      syncConfig.lastStatus = "Pulled newer remote state";
      return;
    }
    syncConfig.lastSyncedAt = new Date().toISOString();
    syncConfig.lastStatus = defaultStatus;
  }

  async function dismissBridgeMessage(msgId) {
    if (!msgId) return;
    const prev = bridgeMessages;
    bridgeMessages = bridgeMessages.filter((m) => m.id !== msgId);
    if (isGuardianMode()) renderGuardianView();
    else renderOwnerMessagesBanner();
    const check = validateSyncUrl(syncConfig.url.trim());
    if (!check.ok || !syncConfig.secret.trim()) return;
    try {
      await sendBridgeAction(check.url, syncConfig.secret.trim(), { action: "closeMsg", id: msgId });
    } catch {
      bridgeMessages = prev;
      if (isGuardianMode()) renderGuardianView();
      else renderOwnerMessagesBanner();
    }
  }

  async function fetchMonitorSnapshot(options = {}) {
    const { silent = false } = options;
    const check = validateSyncUrl(syncConfig.url.trim());
    const cleanSecret = syncConfig.secret.trim();
    if (!check.ok || !cleanSecret) {
      elGuardianStatus.textContent = "Monitor link is missing URL or key.";
      return;
    }
    if (!silent) {
      elBtnGuardianRefresh.disabled = true;
      elGuardianStatus.textContent = "Refreshing…";
    }
    try {
      const payload = await fetchRemotePayload(check.url, cleanSecret);
      monitorState = payload.state ? normalizeState(payload.state) : createEmptyState();
      bridgeMessages = payload.messages;
      monitorDoneCount = payload.doneCount;
      monitorLastFetchedAt = Date.now();
      elGuardianStatus.textContent = "";
      renderGuardianView();
    } catch (err) {
      elGuardianStatus.textContent = `Couldn't refresh snapshot. (${String((err && err.message) || "Unknown error").slice(0, 120)})`;
    } finally {
      if (!silent) elBtnGuardianRefresh.disabled = false;
    }
  }

  async function handleSyncNow(options = {}) {
    const { silent = false } = options;
    if (isGuardianMode()) {
      await fetchMonitorSnapshot({ silent });
      return;
    }
    if (!silent) persistSyncInputs();
    const check = validateSyncUrl(syncConfig.url.trim());
    const cleanSecret = syncConfig.secret.trim();
    if (!check.ok) {
      if (!silent) {
        syncConfig.lastStatus = check.message;
        saveSyncConfig();
        elSyncStatus.textContent = check.message;
      }
      return;
    }
    if (isSyncing) {
      pendingAutoSync = true;
      return;
    }
    isSyncing = true;
    clearAutoSyncTimer();
    if (!silent) {
      elBtnSyncNow.disabled = true;
      elSyncStatus.textContent = "Syncing calmly…";
    }
    let phase = "GET";
    try {
      const payload = await fetchRemotePayload(check.url, cleanSecret);
      bridgeMessages = payload.messages;
      if (payload.role === "guardian") {
        syncConfig.role = "guardian";
        monitorState = payload.state ? normalizeState(payload.state) : createEmptyState();
        monitorDoneCount = payload.doneCount;
        monitorLastFetchedAt = Date.now();
        saveSyncConfig();
        renderAll();
        startGuardianPolling();
        return;
      }
      const candidate = payload.state;
      if (candidate) {
        const remoteMs = Date.parse(candidate.updatedAt);
        const localMs = Date.parse(state.updatedAt);
        if (Number.isFinite(remoteMs) && (!Number.isFinite(localMs) || remoteMs > localMs)) {
          state = normalizeState(candidate);
          applyDailyRollover(state);
          saveStateRaw(state);
          renderAllOwnerTabs();
          syncConfig.lastSyncedAt = new Date().toISOString();
          syncConfig.lastStatus = "Pulled latest";
        } else if (Number.isFinite(localMs) && (!Number.isFinite(remoteMs) || localMs > remoteMs)) {
          phase = "POST";
          applySaveResult(await pushStateToRemote(check.url, cleanSecret, state), "Pushed changes");
          renderOwnerMessagesBanner();
        } else {
          syncConfig.lastSyncedAt = new Date().toISOString();
          syncConfig.lastStatus = "Up to date";
          renderOwnerMessagesBanner();
        }
      } else {
        phase = "POST";
        applySaveResult(await pushStateToRemote(check.url, cleanSecret, state), "Pushed initial state");
        renderOwnerMessagesBanner();
      }
    } catch (err) {
      const detail = String((err && err.message) || "Unknown error").trim().slice(0, 120);
      syncConfig.lastStatus = `Couldn't reach sync bridge. Local data is safe. (${phase}: ${detail})`;
    } finally {
      isSyncing = false;
      saveSyncConfig();
      elSyncStatus.textContent = formatSyncStatus();
      if (!silent) elBtnSyncNow.disabled = false;
      if (pendingAutoSync) {
        pendingAutoSync = false;
        scheduleAutoSync();
      }
    }
  }

  function exportBackup() {
    const payload = {
      updatedAt: state.updatedAt,
      tasks: state.tasks,
      blocks: state.blocks,
      body: state.body,
      goals: state.goals,
      dailyWins: state.dailyWins
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `thin-windows-backup-${getLocalDateKey()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    elBackupStatus.textContent = "Backup exported (no secrets included).";
  }

  function importBackup(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        if (!isValidStateObject(parsed)) {
          elBackupStatus.textContent = "File doesn't match Thin Windows format.";
          return;
        }
        state = normalizeState(parsed);
        applyDailyRollover(state);
        touchAndSave();
        renderAllOwnerTabs();
        elBackupStatus.textContent = "Backup imported.";
      } catch {
        elBackupStatus.textContent = "Couldn't read that JSON file.";
      } finally {
        elImportInput.value = "";
      }
    };
    reader.readAsText(file);
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================
  tabButtons.forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));

  // Tier drop zones for drag-and-drop between tier sections in PLAN Ordered mode
  document.querySelectorAll("[data-tier-drop]").forEach((zone) => {
    zone.addEventListener("dragover", (e) => {
      if (!draggedTaskId) return;
      e.preventDefault();
      zone.classList.add("is-drag-over");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-drag-over"));
    zone.addEventListener("drop", (e) => {
      if (!draggedTaskId) return;
      e.preventDefault();
      zone.classList.remove("is-drag-over");
      reorderTierOnDrop(draggedTaskId, zone.dataset.tierDrop, null);
    });
  });

  // PLAN mode & filter events
  planModeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      planMode = btn.dataset.planMode;
      renderPlanTab();
    });
  });
  planSchedButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      planSchedFilter = btn.dataset.planSched;
      renderPlanTab();
    });
  });
  planEnergyButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      planEnergyFilter = btn.dataset.planEnergy;
      renderPlanTab();
    });
  });

  $("btn-plan-add-task").addEventListener("click", () => openTaskDialog());
  $("btn-today-add-timed").addEventListener("click", () =>
    openTaskDialog({ presetDate: getLocalDateKey(), presetTime: "09:00" })
  );

  // Calendar events
  $("btn-cal-prev").addEventListener("click", () => {
    calMonth -= 1;
    if (calMonth < 0) {
      calMonth = 11;
      calYear -= 1;
    }
    renderPlanCalendar();
  });
  $("btn-cal-next").addEventListener("click", () => {
    calMonth += 1;
    if (calMonth > 11) {
      calMonth = 0;
      calYear += 1;
    }
    renderPlanCalendar();
  });
  $("btn-cal-today").addEventListener("click", () => {
    const t = new Date();
    calYear = t.getFullYear();
    calMonth = t.getMonth();
    calSelectedDate = getLocalDateKey(t);
    renderPlanCalendar();
  });
  elCalQuickClock.addEventListener("click", () => {
    openClockPicker({
      title: `Time for ${formatDateShort(calSelectedDate)}`,
      startTime: calQuickStartTime,
      durationMin: calQuickDurationMin || 30,
      date: calSelectedDate,
      showDuration: true,
      showDate: true,
      onConfirm: ({ date, startTime, durationMin }) => {
        if (date) calSelectedDate = date;
        calQuickStartTime = startTime;
        calQuickDurationMin = startTime ? durationMin || 30 : null;
        renderPlanCalendar();
      }
    });
  });
  elCalQuickForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elCalQuickTitle.value.trim();
    if (!title) return;
    state.tasks.push({
      id: makeId("t"),
      title,
      firstStep: "",
      breadcrumb: "",
      energy: "steady",
      status: "active",
      started: false,
      timerEndAt: null,
      timerDurationMin: null,
      order: getNextOrder(),
      tier: normalizeTier(elCalQuickTier.value),
      goalId: null,
      whenCue: "",
      pinned: false,
      completedAt: null,
      scheduledDate: calSelectedDate,
      startTime: calQuickStartTime,
      durationMin: calQuickStartTime ? calQuickDurationMin || 30 : null
    });
    elCalQuickTitle.value = "";
    calQuickStartTime = null;
    calQuickDurationMin = null;
    touchAndSave();
    renderAllOwnerTabs();
  });

  // Inline breadcrumb on Active Thread switch
  elInlineCrumbForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (inlineCrumbTaskId) {
      const prev = state.tasks.find((t) => t.id === inlineCrumbTaskId);
      if (prev) {
        prev.breadcrumb = elInlineCrumbInput.value.trim();
        touchAndSave();
      }
    }
    inlineCrumbTaskId = null;
    elInlineCrumbForm.hidden = true;
    renderNowTab();
  });
  elInlineCrumbSkip.addEventListener("click", () => {
    inlineCrumbTaskId = null;
    elInlineCrumbForm.hidden = true;
    renderNowTab();
  });
  elInlineCrumbInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      inlineCrumbTaskId = null;
      elInlineCrumbForm.hidden = true;
      renderNowTab();
    }
  });

  // Park a Thought
  elParkTierToggle.addEventListener("click", () => {
    parkTier = parkTier === "better" ? "try" : "better";
    elParkTierToggle.dataset.parkTier = parkTier;
    elParkTierToggle.textContent = parkTier === "better" ? "Better" : "Try";
  });
  elParkForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elParkInput.value.trim();
    if (!title) return;
    state.tasks.push({
      id: makeId("t"),
      title,
      firstStep: "",
      breadcrumb: "",
      energy: "steady",
      status: "active",
      started: false,
      timerEndAt: null,
      timerDurationMin: null,
      order: getNextOrder(),
      tier: parkTier,
      goalId: null,
      whenCue: "",
      pinned: false,
      completedAt: null,
      scheduledDate: null,
      startTime: null,
      durationMin: null
    });
    elParkInput.value = "";
    touchAndSave();
    showNowNotice(`Parked in ${TIER_LABELS[parkTier]}.`);
    renderAllOwnerTabs();
  });

  // Filters & Dialog controls
  filterButtons.forEach((b) => b.addEventListener("click", () => { energyFilter = b.dataset.energy; renderNowTab(); }));
  taskEnergyButtons.forEach((b) => b.addEventListener("click", () => {
    selectedTaskEnergy = b.dataset.taskEnergy;
    taskEnergyButtons.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.taskEnergy === selectedTaskEnergy)));
  }));
  taskTierButtons.forEach((b) => b.addEventListener("click", () => {
    selectedTaskTier = b.dataset.taskTier;
    taskTierButtons.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.taskTier === selectedTaskTier)));
  }));
  goalColorButtons.forEach((b) => b.addEventListener("click", () => {
    selectedGoalColor = b.dataset.goalColor;
    goalColorButtons.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.goalColor === selectedGoalColor)));
  }));
  blockKindButtons.forEach((b) => b.addEventListener("click", () => {
    selectedBlockKind = b.dataset.blockKind;
    blockKindButtons.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.blockKind === selectedBlockKind)));
  }));
  document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = $(btn.dataset.closeDialog);
      if (target && typeof target.close === "function") target.close();
    });
  });

  elBtnTaskClockOpen.addEventListener("click", () => {
    openClockPicker({
      title: "Schedule task",
      startTime: dialogTaskStartTime,
      durationMin: dialogTaskDurationMin || 30,
      date: elInputTaskDate.value || getLocalDateKey(),
      showDuration: true,
      showDate: true,
      onConfirm: ({ date, startTime, durationMin }) => {
        elInputTaskDate.value = date || elInputTaskDate.value;
        dialogTaskStartTime = startTime;
        dialogTaskDurationMin = startTime ? durationMin || 30 : null;
        updateTaskDialogClockBtn();
      }
    });
  });

  elBtnGoalClockOpen.addEventListener("click", () => {
    openClockPicker({
      title: "Goal reminder",
      startTime: dialogGoalTargetTime || "09:00",
      date: elInputGoalDate.value || getLocalDateKey(),
      showDuration: false,
      showDate: true,
      onConfirm: ({ date, startTime }) => {
        if (date) elInputGoalDate.value = date;
        dialogGoalTargetTime = startTime || "";
        updateGoalDialogClockBtn();
      }
    });
  });

  elBtnUndoDone.addEventListener("click", () => {
    if (undoTaskId) undoCompletedTask(undoTaskId);
  });

  elBtnAdd.addEventListener("click", () => openTaskDialog());
  formAddTask.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elInputTaskTitle.value.trim();
    if (!title) return;
    const rawTimer = elInputTaskTimer.value.trim();
    const parsedTimer = rawTimer ? Number(rawTimer) : null;
    const timerDurationMin = parsedTimer && Number.isFinite(parsedTimer) && parsedTimer > 0 ? Math.min(180, Math.round(parsedTimer)) : null;
    const goalId = elInputTaskGoal.value || null;
    const scheduledDate = elInputTaskDate.value || (dialogTaskStartTime ? getLocalDateKey() : null);

    if (editingTaskId) {
      const target = state.tasks.find((t) => t.id === editingTaskId);
      if (target) {
        target.title = title;
        target.firstStep = elInputTaskStep.value.trim();
        target.whenCue = elInputTaskCue.value.trim();
        target.energy = selectedTaskEnergy;
        target.tier = selectedTaskTier;
        target.goalId = goalId;
        target.timerDurationMin = timerDurationMin;
        target.scheduledDate = scheduledDate;
        target.startTime = dialogTaskStartTime;
        target.durationMin = dialogTaskStartTime ? dialogTaskDurationMin || 30 : null;
      }
    } else {
      state.tasks.push({
        id: makeId("t"),
        title,
        firstStep: elInputTaskStep.value.trim(),
        breadcrumb: "",
        energy: selectedTaskEnergy,
        status: "active",
        started: false,
        timerEndAt: null,
        timerDurationMin,
        order: getNextOrder(),
        tier: selectedTaskTier,
        goalId,
        whenCue: elInputTaskCue.value.trim(),
        pinned: false,
        completedAt: null,
        scheduledDate,
        startTime: dialogTaskStartTime,
        durationMin: dialogTaskStartTime ? dialogTaskDurationMin || 30 : null
      });
    }
    editingTaskId = null;
    touchAndSave();
    dialogAddTask.close();
    renderAllOwnerTabs();
  });

  formPause.addEventListener("submit", (event) => {
    event.preventDefault();
    const target = state.tasks.find((t) => t.id === pauseDialogTaskId);
    if (target) {
      target.breadcrumb = elInputBreadcrumb.value.trim();
      target.started = false;
      target.timerEndAt = null;
      touchAndSave();
      renderNowTab();
    }
    pauseDialogTaskId = null;
    dialogPause.close();
  });

  elBtnDrifted.addEventListener("click", () => { driftEndMs = Date.now() + DRIFT_DURATION_MS; updateTimers(); });
  elDriftDismiss.addEventListener("click", () => { driftEndMs = 0; updateTimers(); });

  elBtnFresh.addEventListener("click", () => {
    let moved = false;
    state.tasks.forEach((t) => {
      if (t.status === "active") {
        t.status = "later";
        t.started = false;
        t.pinned = false;
        t.timerEndAt = null;
        moved = true;
      }
    });
    focusedTaskId = null;
    inlineCrumbTaskId = null;
    elLaterDrawer.open = false;
    if (moved) touchAndSave();
    renderAllOwnerTabs();
    openTaskDialog({ noteText: moved ? "Moved pending items quietly to Later. Pick one task for now." : "Pick one small task for now." });
  });

  $("btn-open-goal-dialog").addEventListener("click", () => openGoalDialog());
  formGoal.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elInputGoalTitle.value.trim();
    if (!title) return;
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(elInputGoalDate.value) ? elInputGoalDate.value : "";
    if (editingGoalId) {
      const target = state.goals.find((g) => g.id === editingGoalId);
      if (target) {
        target.title = title;
        target.targetDate = targetDate;
        target.targetTime = dialogGoalTargetTime || "";
        target.color = selectedGoalColor;
      }
    } else {
      state.goals.push({
        id: makeId("g"),
        title,
        color: selectedGoalColor,
        targetDate,
        targetTime: dialogGoalTargetTime || "",
        archived: false,
        order: state.goals.length
      });
    }
    editingGoalId = null;
    touchAndSave();
    dialogGoal.close();
    renderAllOwnerTabs();
  });

  // Wrap Up Day
  elBtnWrapUp.addEventListener("click", () => {
    const today = getLocalDateKey();
    const doneToday = state.tasks.filter(isCompletedToday);
    const mustDone = doneToday.filter((t) => t.tier === "must").length;
    const totalDone = doneToday.length;
    const prev = state.dailyWins[today] || { mustDone: 0, totalDone: 0 };
    state.dailyWins[today] = {
      mustDone: Math.max(prev.mustDone, mustDone),
      totalDone: Math.max(prev.totalDone, totalDone)
    };
    const cleared = state.tasks.filter((t) => t.status === "done").length;
    state.tasks = state.tasks.filter((t) => t.status !== "done");
    touchAndSave();
    elWrapUpStatus.hidden = false;
    elWrapUpStatus.textContent =
      cleared > 0
        ? `Day wrapped. Saved ${state.dailyWins[today].totalDone} win${state.dailyWins[today].totalDone === 1 ? "" : "s"} (${state.dailyWins[today].mustDone} MUST) and kept unfinished tasks ready.`
        : "Day wrapped. Unfinished tasks are ready for tomorrow.";
    renderAllOwnerTabs();
  });

  // DAY + BODY events
  $("btn-open-block-dialog").addEventListener("click", () => {
    elInputBlockTitle.value = "";
    elInputBlockStart.value = "09:00";
    elInputBlockDuration.value = "30";
    selectedBlockKind = "flexible";
    blockKindButtons.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.blockKind === selectedBlockKind)));
    dialogAddBlock.showModal();
    elInputBlockTitle.focus();
  });
  formAddBlock.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elInputBlockTitle.value.trim();
    if (!title) return;
    const start = parseHHMM(elInputBlockStart.value) !== null ? elInputBlockStart.value : "09:00";
    const durationMin = Math.min(480, Math.max(5, Math.round(Number(elInputBlockDuration.value) || 30)));
    state.blocks.push({ id: makeId("b"), title, start, durationMin, kind: selectedBlockKind, done: false });
    touchAndSave();
    dialogAddBlock.close();
    renderBodyTab();
  });
  elBtnWaterAdd.addEventListener("click", () => { state.body.waterMl += WATER_STEP_ML; touchAndSave(); renderBodyTab(); });
  elBtnWaterSub.addEventListener("click", () => { state.body.waterMl = Math.max(0, state.body.waterMl - WATER_STEP_ML); touchAndSave(); renderBodyTab(); });
  $("btn-open-med-dialog").addEventListener("click", () => {
    elInputMedName.value = "";
    elInputMedCooldown.value = "240";
    dialogAddMed.showModal();
    elInputMedName.focus();
  });
  formAddMed.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = elInputMedName.value.trim();
    if (!name) return;
    const cooldownMin = Math.min(1440, Math.max(15, Math.round(Number(elInputMedCooldown.value) || 240)));
    state.body.meds.push({ id: makeId("m"), name, cooldownMin, takenAt: null });
    touchAndSave();
    dialogAddMed.close();
    renderBodyTab();
  });
  mealButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = btn.dataset.meal;
      if (!MEAL_KEYS.includes(k)) return;
      state.body.meals[k] = !state.body.meals[k];
      touchAndSave();
      renderBodyTab();
    });
  });

  // Two-way Help & Settings & Guardian
  elBtnAskHelp.addEventListener("click", async () => {
    const check = validateSyncUrl(syncConfig.url.trim());
    const cleanSecret = syncConfig.secret.trim();
    if (!check.ok || !cleanSecret) {
      elHelpStatus.hidden = false;
      elHelpStatus.textContent = "Connect your sync bridge in Settings first.";
      return;
    }
    const active = getCurrentRunningOrFocusedTask();
    elBtnAskHelp.disabled = true;
    elHelpStatus.hidden = false;
    elHelpStatus.textContent = "Sending help request…";
    try {
      await sendBridgeAction(check.url, cleanSecret, { action: "msg", kind: "help", text: active ? active.title : "Need a quick check-in" });
      elHelpStatus.textContent = "Asked Guardian for help.";
    } catch (err) {
      elHelpStatus.textContent = `Couldn't send help request. (${String((err && err.message) || "Unknown error").slice(0, 120)})`;
    } finally {
      elBtnAskHelp.disabled = false;
    }
  });

  elBtnToggleSecret.addEventListener("click", () => {
    const isPw = elSyncSecret.type === "password";
    elSyncSecret.type = isPw ? "text" : "password";
    elBtnToggleSecret.textContent = isPw ? "Hide" : "Show";
  });
  elBtnToggleGuardianSecret.addEventListener("click", () => {
    const isPw = elSyncGuardianSecret.type === "password";
    elSyncGuardianSecret.type = isPw ? "text" : "password";
    elBtnToggleGuardianSecret.textContent = isPw ? "Hide" : "Show";
  });
  elBtnCopyGuardianLink.addEventListener("click", async () => {
    persistSyncInputs();
    const check = validateSyncUrl(syncConfig.url.trim());
    const gk = syncConfig.guardianSecret.trim();
    if (!check.ok) { elGuardianLinkStatus.textContent = "Enter your Web App URL above first."; return; }
    if (!gk) { elGuardianLinkStatus.textContent = "Enter a Guardian Secret first."; return; }
    const invite = `${location.origin}${location.pathname}#watch?u=${encodeURIComponent(check.url)}&k=${encodeURIComponent(gk)}`;
    elGuardianLinkStatus.textContent = (await copyTextToClipboard(invite))
      ? "Guardian Monitor link copied."
      : "Couldn't copy automatically. Check clipboard permissions.";
  });
  elBtnSyncSave.addEventListener("click", () => { persistSyncInputs(); elSyncStatus.textContent = "Saved on this device."; });
  elBtnSyncNow.addEventListener("click", () => handleSyncNow({ silent: false }));
  elBtnExportJson.addEventListener("click", exportBackup);
  elBtnImportJson.addEventListener("click", () => elImportInput.click());
  elImportInput.addEventListener("change", (e) => importBackup(e.target.files && e.target.files[0]));

  elBtnGuardianRefresh.addEventListener("click", () => fetchMonitorSnapshot({ silent: false }));
  elBtnGuardianLeave.addEventListener("click", () => {
    stopGuardianPolling();
    syncConfig.role = "owner";
    syncConfig.lastStatus = "Left Monitor Mode.";
    monitorState = null;
    monitorDoneCount = null;
    monitorLastFetchedAt = null;
    bridgeMessages = [];
    saveSyncConfig();
    renderAll();
  });
  supportKindButtons.forEach((b) => {
    b.addEventListener("click", () => {
      monitorSupportKind = b.dataset.supportKind === "suggest_task" ? "suggest_task" : "nudge";
      renderGuardianView();
    });
  });
  elGuardianSupportForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = elGSupportInput.value.trim();
    if (!text) return;
    const check = validateSyncUrl(syncConfig.url.trim());
    const cleanSecret = syncConfig.secret.trim();
    if (!check.ok || !cleanSecret) { elGSupportStatus.textContent = "Missing monitor URL or key."; return; }
    elBtnGuardianSend.disabled = true;
    elGSupportStatus.textContent = "Sending…";
    try {
      await sendBridgeAction(check.url, cleanSecret, { action: "msg", kind: monitorSupportKind, text });
      elGSupportInput.value = "";
      elGSupportStatus.textContent = monitorSupportKind === "suggest_task" ? "Task suggestion sent." : "Nudge sent.";
      await fetchMonitorSnapshot({ silent: true });
    } catch (err) {
      elGSupportStatus.textContent = `Couldn't send message. (${String((err && err.message) || "Unknown error").slice(0, 120)})`;
    } finally {
      elBtnGuardianSend.disabled = false;
    }
  });

  elBtnSensoryOpen.addEventListener("click", openSensoryOverlay);
  elBtnSensoryClose.addEventListener("click", closeSensoryOverlay);
  elBtnBrownNoise.addEventListener("click", () => (noiseOn ? stopBrownNoise() : startBrownNoise()));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sensoryActive) closeSensoryOverlay(); });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (isGuardianMode()) { fetchMonitorSnapshot({ silent: true }); startGuardianPolling(); return; }
      if (applyDailyRollover(state)) saveStateRaw(state);
      renderAll();
      if (syncConfig.url.trim() && syncConfig.secret.trim()) handleSyncNow({ silent: true });
    } else {
      stopGuardianPolling();
    }
  });

  let lastMedLockSig = "";
  function getMedLockSig() {
    const nowMs = Date.now();
    return state.body.meds
      .map((m) => {
        const t = m.takenAt ? Date.parse(m.takenAt) : NaN;
        return `${m.id}:${Number.isFinite(t) && t + m.cooldownMin * 60000 > nowMs ? 1 : 0}`;
      })
      .join("|");
  }
  lastMedLockSig = getMedLockSig();

  setInterval(() => {
    if (isGuardianMode()) {
      elGuardianUpdatedRel.textContent = formatRelativeTime(monitorLastFetchedAt || (monitorState && monitorState.updatedAt));
      return;
    }
    updateTimers();
    if (applyDailyRollover(state)) {
      saveStateRaw(state);
      scheduleAutoSync();
      lastMedLockSig = getMedLockSig();
      renderAll();
      return;
    }
    const nextSig = getMedLockSig();
    if (nextSig !== lastMedLockSig) {
      lastMedLockSig = nextSig;
      if (activeTab === "body") renderBodyTab();
    }
  }, 1000);

  if ("serviceWorker" in navigator) {
    const okOrigin =
      location.protocol === "https:" ||
      location.hostname === "localhost" ||
      location.hostname === "127.0.0.1";
    if (okOrigin) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
      });
    }
  }

  applyStartupHash();
  renderAll();
  if (isGuardianMode()) {
    fetchMonitorSnapshot({ silent: false });
    startGuardianPolling();
  } else if (syncConfig.url.trim() && syncConfig.secret.trim()) {
    handleSyncNow({ silent: true });
  }
})();
