(() => {
  "use strict";

  const STATE_KEY = "thin-windows.state.v1";
  const SYNC_KEY = "thin-windows.sync.v1";
  const WATER_STEP_ML = 250;
  const DEFAULT_WATER_GOAL_ML = 2000;
  const MAX_BLOCK_START_MIN = 23 * 60 + 30; // Clamp Shift +30m at 23:30
  const MAX_PINNED_THREADS = 3;
  const MUST_WIP_LIMIT = 3;
  const DRIFT_DURATION_MS = 5 * 60 * 1000;
  const SENSORY_DURATION_MS = 2 * 60 * 1000;
  const AUTO_SYNC_DEBOUNCE_MS = 2500;
  const GUARDIAN_POLL_INTERVAL_MS = 20000;
  const UNDO_TIMEOUT_MS = 5000;

  const ENERGY_LABELS = {
    low: "Low",
    steady: "Steady",
    deep: "Deep"
  };

  const TIER_ORDER = ["must", "try", "better"];
  const TIER_LABELS = {
    must: "MUST",
    try: "TRY TO",
    better: "BETTER IF"
  };

  const MEAL_KEYS = ["breakfast", "lunch", "dinner", "snack"];
  const GOAL_COLORS = ["#7f97cc", "#6ea895", "#d49468", "#9e8ec4", "#7da7b8"];

  // Local device date (YYYY-MM-DD), never UTC toISOString().
  function getLocalDateKey(d = new Date()) {
    const year = String(d.getFullYear());
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function isCompletedToday(task) {
    if (!task || task.status !== "done" || !task.completedAt) return false;
    const d = new Date(task.completedAt);
    if (Number.isNaN(d.getTime())) return false;
    return getLocalDateKey(d) === getLocalDateKey();
  }

  function formatHeaderDate(d = new Date()) {
    try {
      return d.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric"
      });
    } catch {
      return getLocalDateKey(d);
    }
  }

  function formatTimeHHMM(dateOrIso) {
    const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
    if (Number.isNaN(d.getTime())) return "--:--";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function parseStartMinutes(hhmm) {
    if (typeof hhmm !== "string" || !/^\d{2}:\d{2}$/.test(hhmm)) return 9 * 60;
    const [h, m] = hhmm.split(":").map(Number);
    return Math.min(23 * 60 + 59, Math.max(0, h * 60 + m));
  }

  function minutesToHHMM(total) {
    const clamped = Math.min(23 * 60 + 59, Math.max(0, total));
    return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
  }

  function makeId(prefix) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalizeEnergy(val) {
    if (val === "high") return "deep";
    if (ENERGY_LABELS[val]) return val;
    return "steady";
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
        meals: {
          breakfast: false,
          lunch: false,
          dinner: false,
          snack: false
        }
      },
      goals: [],
      dailyWins: {}
    };
  }

  // Keep validation backwards-compatible with original { updatedAt, tasks, blocks, body }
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
          .map((g) => ({
            id: typeof g.id === "string" && g.id ? g.id : makeId("g"),
            title: g.title.trim(),
            color:
              typeof g.color === "string" && /^#[0-9a-fA-F]{6}$/.test(g.color)
                ? g.color
                : GOAL_COLORS[0],
            targetDate:
              typeof g.targetDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(g.targetDate)
                ? g.targetDate
                : "",
            archived: Boolean(g.archived)
          }))
      : [];

    const validGoalIds = new Set(goals.map((g) => g.id));

    const tasks = Array.isArray(raw.tasks)
      ? raw.tasks
          .filter((t) => t && typeof t === "object" && typeof t.title === "string" && t.title.trim())
          .map((t, idx) => {
            const status =
              t.status === "later" ? "later" : t.status === "done" ? "done" : "active";
            const goalId =
              typeof t.goalId === "string" && validGoalIds.has(t.goalId) ? t.goalId : null;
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
              // Backwards-compatible extensions
              tier: normalizeTier(t.tier),
              goalId,
              whenCue: typeof t.whenCue === "string" ? t.whenCue.trim() : "",
              pinned: Boolean(t.pinned),
              completedAt:
                typeof t.completedAt === "string" && !Number.isNaN(Date.parse(t.completedAt))
                  ? t.completedAt
                  : null
            };
          })
      : [];

    const blocks = Array.isArray(raw.blocks)
      ? raw.blocks
          .filter((b) => b && typeof b === "object" && typeof b.title === "string" && b.title.trim())
          .map((b) => ({
            id: typeof b.id === "string" && b.id ? b.id : makeId("b"),
            title: b.title.trim(),
            start: typeof b.start === "string" && /^\d{2}:\d{2}$/.test(b.start) ? b.start : "09:00",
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
    targetState.body.meals = {
      breakfast: false,
      lunch: false,
      dinner: false,
      snack: false
    };

    // Keep takenAt if cooldown is still active across midnight.
    targetState.body.meds = targetState.body.meds.map((med) => {
      if (!med.takenAt) return med;
      const unlockAt = Date.parse(med.takenAt) + med.cooldownMin * 60000;
      if (Number.isFinite(unlockAt) && unlockAt > nowMs) {
        return med;
      }
      return { ...med, takenAt: null };
    });

    targetState.updatedAt = new Date().toISOString();
    return true;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return createEmptyState();
      const parsed = JSON.parse(raw);
      const normalized = normalizeState(parsed);
      if (applyDailyRollover(normalized)) {
        saveStateRaw(normalized);
      }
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
  let desktopSettingsOpen = false;
  let energyFilter = "all";
  let goalFilter = "all";
  let parkTier = "better";
  let focusedTaskId = null;
  let inlineCrumbTaskId = null;

  // Dialog form state
  let editingTaskId = null;
  let selectedTaskEnergy = "steady";
  let selectedTaskTier = "try";
  let editingGoalId = null;
  let selectedGoalColor = GOAL_COLORS[0];
  let selectedBlockKind = "flexible";
  let pauseDialogTaskId = null;

  // Timers & transient UI
  let driftEndMs = 0;
  let undoTaskId = null;
  let undoTimerId = null;
  let noticeTimerId = null;
  const activeTimerNodes = new Map(); // Direct DOM updates: taskId -> HTMLElement

  // Auto-sync & Guardian Monitor runtime state (never stored in state schema)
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

  function isGuardianMode() {
    return syncConfig.role === "guardian";
  }

  function recordWinCounts() {
    const today = getLocalDateKey();
    const doneTodayTasks = state.tasks.filter(isCompletedToday);
    const mustDone = doneTodayTasks.filter((t) => t.tier === "must").length;
    const totalDone = doneTodayTasks.length;
    const existing = state.dailyWins[today] || { mustDone: 0, totalDone: 0 };
    // Preserve any earlier wrapped-up wins added to today's record
    return {
      today,
      mustDone: Math.max(existing.mustDone, mustDone),
      totalDone: Math.max(existing.totalDone, totalDone)
    };
  }

  function syncDailyWinDelta(task, delta) {
    const today = getLocalDateKey();
    const current = state.dailyWins[today] || { mustDone: 0, totalDone: 0 };
    const nextTotal = Math.max(0, current.totalDone + delta);
    const nextMust =
      task.tier === "must" ? Math.max(0, current.mustDone + delta) : current.mustDone;
    state.dailyWins[today] = { mustDone: nextMust, totalDone: nextTotal };
  }

  function touchAndSave() {
    state.updatedAt = new Date().toISOString();
    saveStateRaw(state);
    scheduleAutoSync();
  }

  // DOM helper
  const $ = (id) => document.getElementById(id);

  const elOwnerHeader = $("owner-header");
  const elSummaryBar = $("summary-bar");
  const elSummaryMustLabel = $("summary-must-label");
  const elSummaryMustBar = $("summary-must-bar");
  const elSummaryDoneCount = $("summary-done-count");
  const elSummaryDayWon = $("summary-day-won");
  const elBtnDesktopSettings = $("btn-desktop-settings");

  const elOwnerMain = $("owner-main");
  const elOwnerTabBar = $("owner-tab-bar");
  const elHeaderDate = $("header-date");
  const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
  const tabPanels = {
    now: $("tab-now"),
    goals: $("tab-goals"),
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

  // GOALS & DONE TODAY elements
  const elGoalsList = $("goals-list");
  const elArchivedGoalsDrawer = $("archived-goals-drawer");
  const elArchivedGoalsList = $("archived-goals-list");
  const elDoneTodayBadge = $("done-today-badge");
  const elDoneTodayList = $("done-today-list");
  const elBtnWrapUp = $("btn-wrap-up");
  const elWrapUpStatus = $("wrapup-status");

  // DAY + BODY elements
  const elBlocksList = $("blocks-list");
  const elWaterReadout = $("water-readout");
  const elWaterBarWrap = $("water-bar-wrap");
  const elWaterBar = $("water-bar");
  const elBtnWaterAdd = $("btn-water-add");
  const elBtnWaterSub = $("btn-water-sub");
  const elMedsList = $("meds-list");
  const mealButtons = Array.from(document.querySelectorAll("[data-meal]"));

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

  // Dialogs
  const dialogAddTask = $("dialog-add-task");
  const formAddTask = $("form-add-task");
  const elDialogAddTitle = $("dialog-add-title");
  const elAddNote = $("dialog-add-note");
  const elInputTaskTitle = $("input-task-title");
  const elInputTaskStep = $("input-task-step");
  const elInputTaskCue = $("input-task-cue");
  const elInputTaskTimer = $("input-task-timer");
  const elInputTaskGoal = $("input-task-goal");
  const taskEnergyButtons = Array.from(document.querySelectorAll("[data-task-energy]"));
  const taskTierButtons = Array.from(document.querySelectorAll("[data-task-tier]"));

  const dialogGoal = $("dialog-goal");
  const formGoal = $("form-goal");
  const elDialogGoalTitle = $("dialog-goal-title");
  const elInputGoalTitle = $("input-goal-title");
  const elInputGoalDate = $("input-goal-date");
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

  // Helpers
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
    if (state.tasks.length === 0) return 0;
    return Math.max(...state.tasks.map((t) => t.order)) + 1;
  }

  function getGoalById(goalId) {
    if (!goalId) return null;
    return state.goals.find((g) => g.id === goalId) || null;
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

  function getLaterTasks() {
    return state.tasks
      .filter((t) => t.status === "later")
      .sort((a, b) => a.order - b.order);
  }

  function getCurrentRunningOrFocusedTask() {
    const running = state.tasks.find((t) => t.status === "active" && t.started);
    if (running) return running;
    if (focusedTaskId) {
      const focused = state.tasks.find((t) => t.status === "active" && t.id === focusedTaskId);
      if (focused) return focused;
    }
    return getPinnedActiveTasks()[0] || getActiveFilteredTasks()[0] || null;
  }

  function cycleTierValue(current) {
    const idx = TIER_ORDER.indexOf(current);
    return TIER_ORDER[(idx + 1) % TIER_ORDER.length];
  }

  // Task actions
  function startTask(task) {
    // Pause any other currently running task calmly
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
    renderSummaryBar();
    renderNowTab();
    renderGoalsAndDoneTab();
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
    renderSummaryBar();
    renderNowTab();
    renderGoalsAndDoneTab();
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
      elInlineCrumbInput.placeholder = `Left off at (${departing.title.slice(0, 28)})...`;
      elInlineCrumbForm.hidden = false;
      renderNowTab();
      elInlineCrumbInput.focus();
    } else {
      renderNowTab();
    }
  }

  // Render: Top Summary Bar
  function renderSummaryBar() {
    const activeMust = state.tasks.filter((t) => t.status === "active" && t.tier === "must").length;
    const doneToday = state.tasks.filter(isCompletedToday);
    const mustDoneFromTasks = doneToday.filter((t) => t.tier === "must").length;
    const storedWin = state.dailyWins[getLocalDateKey()] || { mustDone: 0, totalDone: 0 };
    const mustDone = Math.max(mustDoneFromTasks, storedWin.mustDone);
    const totalDone = Math.max(doneToday.length, storedWin.totalDone);
    const mustTotal = activeMust + mustDone;

    elSummaryMustLabel.textContent = `MUST ${mustDone}/${mustTotal}`;
    const pct = mustTotal > 0 ? Math.min(100, Math.round((mustDone / mustTotal) * 100)) : 0;
    elSummaryMustBar.style.width = `${pct}%`;
    elSummaryDoneCount.textContent = `${totalDone} done`;

    const dayWon = mustTotal > 0 && activeMust === 0 && mustDone > 0;
    elSummaryDayWon.hidden = !dayWon;
  }

  // Render: NOW Tab (Dock + Park + Filters + Tiers + Later)
  function renderTaskCard(task) {
    const card = document.createElement("article");
    const isFocused = focusedTaskId === task.id;
    let cls = "task-card";
    if (task.started) cls += " is-started";
    else if (isFocused) cls += " is-focused";
    card.className = cls;

    const head = document.createElement("div");
    head.className = "task-card-head";

    const title = document.createElement("h3");
    title.className = "task-card-title";
    title.textContent = task.title;

    const tierBtn = document.createElement("button");
    tierBtn.type = "button";
    tierBtn.className = "btn-card btn-tier-cycle";
    tierBtn.dataset.tier = task.tier;
    tierBtn.title = "Tap to cycle tier";
    tierBtn.textContent = TIER_LABELS[task.tier];
    tierBtn.addEventListener("click", () => {
      task.tier = cycleTierValue(task.tier);
      touchAndSave();
      renderSummaryBar();
      renderNowTab();
    });

    head.appendChild(title);
    head.appendChild(tierBtn);
    card.appendChild(head);

    // Compact metadata pills (Energy, When/Cue, Goal)
    const pills = document.createElement("div");
    pills.className = "task-meta-pills";

    const energyTag = document.createElement("span");
    energyTag.className = getEnergyBadgeClass(task.energy);
    energyTag.textContent = ENERGY_LABELS[task.energy] || "Steady";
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

    // Running countdown timer (updated directly via textContent in tick!)
    if (task.started && task.timerEndAt) {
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

    // Actions row
    const actions = document.createElement("div");
    actions.className = "task-card-actions";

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
        const pinnedCount = state.tasks.filter((t) => t.status === "active" && t.pinned).length;
        if (pinnedCount >= MAX_PINNED_THREADS) {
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
    if (goalFilter !== "all" && !activeGoals.some((g) => g.id === goalFilter)) {
      goalFilter = "all";
    }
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

    // Soft WIP limit badge uses total active MUST count (unfiltered)
    const totalActiveMust = state.tasks.filter((t) => t.status === "active" && t.tier === "must").length;
    elMustWipBadge.textContent = `${totalActiveMust} / ${MUST_WIP_LIMIT}`;
    elMustWipBadge.classList.toggle("is-over", totalActiveMust > MUST_WIP_LIMIT);
    elMustWipWarning.hidden = totalActiveMust <= MUST_WIP_LIMIT;

    elTryCountBadge.textContent = String(tryTasks.length);
    elBetterCountBadge.textContent = String(betterTasks.length);

    function fillTierList(container, items, emptyText) {
      container.textContent = "";
      if (items.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-line";
        empty.textContent = emptyText;
        container.appendChild(empty);
        return;
      }
      items.forEach((t) => container.appendChild(renderTaskCard(t)));
    }

    fillTierList(elTierMustList, mustTasks, "No MUST tasks right now.");
    fillTierList(elTierTryList, tryTasks, "No TRY TO tasks queued.");
    fillTierList(elTierBetterList, betterTasks, "Nothing parked in BETTER IF.");

    // Collapsed Later drawer
    const later = getLaterTasks();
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
          renderSummaryBar();
          renderNowTab();
        });

        row.appendChild(info);
        row.appendChild(bringBtn);
        elLaterList.appendChild(row);
      });
    }

    updateTimers();
  }

  // Render: Goals & Done Today Tab / Right Column
  function renderGoalsAndDoneTab() {
    const activeGoals = state.goals.filter((g) => !g.archived);
    const archivedGoals = state.goals.filter((g) => g.archived);

    function createGoalCard(goal) {
      const linked = state.tasks.filter((t) => t.goalId === goal.id);
      const completed = linked.filter((t) => t.status === "done").length;
      const total = linked.length;
      const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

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
      meta.textContent = `${completed}/${total}${goal.targetDate ? ` · ${goal.targetDate}` : ""}`;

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

      const actions = document.createElement("div");
      actions.className = "goal-actions";

      if (!goal.archived) {
        const addTaskBtn = document.createElement("button");
        addTaskBtn.type = "button";
        addTaskBtn.className = "btn-card";
        addTaskBtn.textContent = "+ Task";
        addTaskBtn.addEventListener("click", () => openTaskDialog({ presetGoalId: goal.id }));
        actions.appendChild(addTaskBtn);
      }

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn-card";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => openGoalDialog(goal));
      actions.appendChild(editBtn);

      const archiveBtn = document.createElement("button");
      archiveBtn.type = "button";
      archiveBtn.className = "btn-card";
      archiveBtn.textContent = goal.archived ? "Restore" : "Archive";
      archiveBtn.addEventListener("click", () => {
        goal.archived = !goal.archived;
        touchAndSave();
        renderNowTab();
        renderGoalsAndDoneTab();
      });
      actions.appendChild(archiveBtn);

      card.appendChild(actions);
      return card;
    }

    elGoalsList.textContent = "";
    if (activeGoals.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No goals yet. Add one to group small wins.";
      elGoalsList.appendChild(empty);
    } else {
      activeGoals.forEach((g) => elGoalsList.appendChild(createGoalCard(g)));
    }

    elArchivedGoalsList.textContent = "";
    if (archivedGoals.length === 0) {
      elArchivedGoalsDrawer.hidden = true;
    } else {
      elArchivedGoalsDrawer.hidden = false;
      archivedGoals.forEach((g) => elArchivedGoalsList.appendChild(createGoalCard(g)));
    }

    // Done Today list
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

  // Render: DAY + BODY
  function renderBodyTab() {
    const sortedBlocks = [...state.blocks].sort(
      (a, b) => parseStartMinutes(a.start) - parseStartMinutes(b.start)
    );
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
        time.textContent = `${block.start}–${minutesToHHMM(endMin)} · ${block.durationMin}m`;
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
          if (atCap) shiftBtn.setAttribute("aria-disabled", "true");
          shiftBtn.addEventListener("click", () => {
            block.start = minutesToHHMM(Math.min(MAX_BLOCK_START_MIN, parseStartMinutes(block.start) + 30));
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
    const pct = Math.min(100, Math.round((waterMl / goalMl) * 100));
    elWaterReadout.textContent = `${waterMl} / ${goalMl} mL`;
    elWaterBarWrap.setAttribute("aria-valuemax", String(goalMl));
    elWaterBarWrap.setAttribute("aria-valuenow", String(Math.min(waterMl, goalMl)));
    elWaterBar.style.width = `${pct}%`;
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
          const prevTaken = med.takenAt ? Date.parse(med.takenAt) : NaN;
          if (Number.isFinite(prevTaken) && prevTaken + med.cooldownMin * 60000 > checkNow) {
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
  }

  function renderSettingsTab() {
    if (document.activeElement !== elSyncUrl) elSyncUrl.value = syncConfig.url;
    if (document.activeElement !== elSyncSecret) elSyncSecret.value = syncConfig.secret;
    if (document.activeElement !== elSyncGuardianSecret) {
      elSyncGuardianSecret.value = syncConfig.guardianSecret;
    }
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
    if (mins < 60) return `Updated ${mins}m ago`;
    return `Updated ${Math.floor(mins / 60)}h ago`;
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

  function getIncomingGuardianMessages() {
    return bridgeMessages.filter(
      (m) =>
        m.from === "guardian" ||
        (m.from !== "owner" && (m.kind === "nudge" || m.kind === "suggest_task"))
    );
  }

  function renderOwnerMessagesBanner() {
    const incoming = getIncomingGuardianMessages();
    elGuardianMessagesBanner.textContent = "";
    if (incoming.length === 0) {
      elGuardianMessagesBanner.hidden = true;
      return;
    }

    elGuardianMessagesBanner.hidden = false;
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
            completedAt: null
          });
          touchAndSave();
          dismissBridgeMessage(msg.id);
          renderSummaryBar();
          renderNowTab();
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
      syncDesktopSettingsVisibility();
    }
  }

  function syncDesktopSettingsVisibility() {
    const isDesktop = window.matchMedia && window.matchMedia("(min-width: 960px)").matches;
    if (isDesktop) {
      tabPanels.settings.hidden = !desktopSettingsOpen;
      elBtnDesktopSettings.textContent = desktopSettingsOpen ? "Hide Settings" : "Settings";
    } else {
      Object.entries(tabPanels).forEach(([key, panel]) => {
        panel.hidden = key !== activeTab;
      });
    }
  }

  function renderGuardianView() {
    elGuardianUpdatedRel.textContent = formatRelativeTime(
      monitorLastFetchedAt || (monitorState && monitorState.updatedAt)
    );

    const helpAlerts = bridgeMessages.filter((m) => m.kind === "help");
    elGuardianHelpAlerts.textContent = "";
    if (helpAlerts.length === 0) {
      elGuardianHelpAlerts.hidden = true;
    } else {
      elGuardianHelpAlerts.hidden = false;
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
    }

    const viewState = monitorState || createEmptyState();
    const activeTasks = viewState.tasks
      .filter((t) => t.status === "active")
      .sort((a, b) => a.order - b.order);
    const activeTask = activeTasks.find((t) => t.started) || activeTasks[0] || null;
    const pausedWithCrumb = !activeTask ? viewState.tasks.find((t) => t.breadcrumb) || null : null;

    if (!activeTask) {
      elGNowEyebrow.textContent = "ACTIVE TASK";
      elGNowEnergy.hidden = true;
      elGNowTitle.textContent = "No active task right now.";
      elGNowStepWrap.hidden = true;
      if (pausedWithCrumb && pausedWithCrumb.breadcrumb) {
        elGNowBreadcrumbWrap.hidden = false;
        elGNowBreadcrumb.textContent = pausedWithCrumb.breadcrumb;
      } else {
        elGNowBreadcrumbWrap.hidden = true;
      }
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
    const dailyWinDone =
      viewState.dailyWins && viewState.dailyWins[todayKey]
        ? viewState.dailyWins[todayKey].totalDone
        : 0;
    const taskDoneCount = viewState.tasks.filter((t) => t.status === "done").length;
    const doneVal =
      typeof monitorDoneCount === "number" && Number.isFinite(monitorDoneCount)
        ? monitorDoneCount
        : Math.max(dailyWinDone, taskDoneCount);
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

    const blocks = [...viewState.blocks].sort(
      (a, b) => parseStartMinutes(a.start) - parseStartMinutes(b.start)
    );
    elGBlocksList.textContent = "";
    if (blocks.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "No schedule blocks today.";
      elGBlocksList.appendChild(empty);
    } else {
      blocks.forEach((block) => {
        const row = document.createElement("div");
        row.className = block.done ? "g-block-row is-done" : "g-block-row";
        const main = document.createElement("div");
        main.className = "block-main";
        const title = document.createElement("span");
        title.className = "block-title";
        title.textContent = block.title;
        const endMin = Math.min(23 * 60 + 59, parseStartMinutes(block.start) + block.durationMin);
        const time = document.createElement("span");
        time.className = "block-time";
        time.textContent = `${block.start}–${minutesToHHMM(endMin)}`;
        main.appendChild(title);
        main.appendChild(time);
        const tag = document.createElement("span");
        tag.className = block.kind === "fixed" ? "tag tag-slate" : "tag tag-sage";
        tag.textContent = block.done ? "Done" : block.kind === "fixed" ? "Fixed" : "Flexible";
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
    elGSupportInput.placeholder =
      monitorSupportKind === "suggest_task"
        ? "One gentle task idea"
        : "Gentle check-in or encouragement";
  }

  function renderAll() {
    applyModeVisibility();
    elHeaderDate.textContent = formatHeaderDate();
    if (isGuardianMode()) {
      renderGuardianView();
      return;
    }
    renderSummaryBar();
    renderOwnerMessagesBanner();
    renderNowTab();
    renderGoalsAndDoneTab();
    renderBodyTab();
    renderSettingsTab();
  }

  function switchTab(nextTab) {
    if (!tabPanels[nextTab]) return;
    activeTab = nextTab;
    tabButtons.forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.tab === nextTab));
    });
    syncDesktopSettingsVisibility();
  }

  // Lightweight direct-DOM timer tick (NO full list re-renders every second)
  function updateTimers() {
    const nowMs = Date.now();

    activeTimerNodes.forEach((node, taskId) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task || !task.started || !task.timerEndAt) return;
      const rem = Date.parse(task.timerEndAt) - nowMs;
      node.textContent = rem > 0 ? formatCountdown(rem) : "Complete";
    });

    if (driftEndMs > nowMs) {
      const remaining = driftEndMs - nowMs;
      elDriftBanner.hidden = false;
      elDriftTime.textContent = formatCountdown(remaining);
      elDriftProgress.style.width = `${Math.max(0, Math.min(100, (remaining / DRIFT_DURATION_MS) * 100))}%`;
    } else if (driftEndMs !== 0 || !elDriftBanner.hidden) {
      driftEndMs = 0;
      elDriftBanner.hidden = true;
    }

    if (sensoryActive) {
      const remaining = sensoryEndMs - nowMs;
      if (remaining <= 0) {
        closeSensoryOverlay();
      } else {
        const phase = Math.floor((nowMs - sensoryStartMs) / 1000) % 16;
        if (phase < 4) elSensoryCue.textContent = "Breathe in";
        else if (phase < 8) elSensoryCue.textContent = "Hold softly";
        else if (phase < 14) elSensoryCue.textContent = "Breathe out";
        else elSensoryCue.textContent = "Rest";
        elSensoryTime.textContent = formatCountdown(remaining);
        elSensoryProgress.style.width = `${Math.max(0, Math.min(100, ((nowMs - sensoryStartMs) / SENSORY_DURATION_MS) * 100))}%`;
      }
    }
  }

  // Undo toast (5s)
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
    const noneOpt = document.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = "No linked goal";
    elInputTaskGoal.appendChild(noneOpt);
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

  function updateTaskEnergyPills() {
    taskEnergyButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.taskEnergy === selectedTaskEnergy));
    });
  }

  function updateTaskTierPills() {
    taskTierButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.taskTier === selectedTaskTier));
    });
  }

  function openTaskDialog(options = {}) {
    const { editTask = null, noteText = "", presetGoalId = null } = options;
    editingTaskId = editTask ? editTask.id : null;
    elDialogAddTitle.textContent = editTask ? "Edit task" : "Add task";

    if (noteText) {
      elAddNote.textContent = noteText;
      elAddNote.hidden = false;
    } else {
      elAddNote.textContent = "";
      elAddNote.hidden = true;
    }

    elInputTaskTitle.value = editTask ? editTask.title : "";
    elInputTaskStep.value = editTask ? editTask.firstStep : "";
    elInputTaskCue.value = editTask ? editTask.whenCue : "";
    elInputTaskTimer.value = editTask && editTask.timerDurationMin ? String(editTask.timerDurationMin) : "";
    selectedTaskEnergy = editTask
      ? editTask.energy
      : energyFilter === "all"
      ? "steady"
      : energyFilter;
    selectedTaskTier = editTask ? editTask.tier : "try";
    updateTaskEnergyPills();
    updateTaskTierPills();
    populateGoalSelect(editTask ? editTask.goalId : presetGoalId || (goalFilter !== "all" ? goalFilter : null));

    dialogAddTask.showModal();
    elInputTaskTitle.focus();
  }

  function updateGoalColorSwatches() {
    goalColorButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.goalColor === selectedGoalColor));
    });
  }

  function openGoalDialog(editGoal = null) {
    editingGoalId = editGoal ? editGoal.id : null;
    elDialogGoalTitle.textContent = editGoal ? "Edit goal" : "Add goal";
    elInputGoalTitle.value = editGoal ? editGoal.title : "";
    elInputGoalDate.value = editGoal ? editGoal.targetDate : "";
    selectedGoalColor = editGoal ? editGoal.color : GOAL_COLORS[state.goals.length % GOAL_COLORS.length];
    updateGoalColorSwatches();
    dialogGoal.showModal();
    elInputGoalTitle.focus();
  }

  function updateBlockKindPills() {
    blockKindButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.blockKind === selectedBlockKind));
    });
  }

  // Sensory Reset & Web Audio brown noise
  function startBrownNoise() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      elBtnBrownNoise.textContent = "Brown Noise: Unavailable";
      return;
    }
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});

    const bufferSize = audioCtx.sampleRate * 3;
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0.0;
    for (let i = 0; i < bufferSize; i += 1) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.02 * white) / 1.02;
      lastOut = data[i];
      data[i] *= 2.4;
    }

    noiseSource = audioCtx.createBufferSource();
    noiseSource.buffer = buffer;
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

  // Sync helpers (Google Apps Script + iOS Safari GET fallback)
  function validateSyncUrl(urlStr) {
    if (!urlStr) return { ok: false, message: "Enter your Web App URL first." };
    try {
      const parsed = new URL(urlStr);
      const isHttps = parsed.protocol === "https:";
      const isLocal =
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
      if (!isHttps && !isLocal) {
        return { ok: false, message: "Use an https:// Google Apps Script URL." };
      }
      return { ok: true, url: parsed.toString() };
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
    if (isGuardianMode()) return;
    if (!syncConfig.url.trim() || !syncConfig.secret.trim()) return;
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
      if (document.visibilityState === "visible" && isGuardianMode()) {
        fetchMonitorSnapshot({ silent: true });
      }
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
      const msg = err && err.message ? String(err.message) : "";
      if (msg.includes("Load failed")) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return await fetch(url, options);
      }
      throw err;
    }
  }

  function isNetworkError(err) {
    if (!err) return false;
    if (err instanceof TypeError) return true;
    const msg = typeof err.message === "string" ? err.message : "";
    return /load failed|failed to fetch|networkerror|network request failed/i.test(msg);
  }

  function extractRemoteState(json) {
    if (!json || typeof json !== "object") return null;
    if (json.serverState && isValidStateObject(json.serverState)) return json.serverState;
    if (json.state && isValidStateObject(json.state)) return json.state;
    if (isValidStateObject(json)) return json;
    return null;
  }

  async function parseSaveResponse(response, label) {
    if (!response.ok) throw new Error(`${label} returned status ${response.status}`);
    const rawText = await response.text();
    if (!rawText.trim()) return { ok: true };
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(`${label} response wasn't valid JSON.`);
    }
    if (data && data.ok === false) {
      throw new Error(
        typeof data.error === "string" && data.error ? data.error : `${label} rejected.`
      );
    }
    return data && typeof data === "object" ? data : { ok: true };
  }

  async function fetchRemotePayload(url, secret) {
    const sep = url.includes("?") ? "&" : "?";
    const pullUrl = secret ? `${url}${sep}secret=${encodeURIComponent(secret)}` : url;

    const getRes = await fetchWithSafariRetry(pullUrl, {
      method: "GET",
      mode: "cors",
      cache: "no-store",
      redirect: "follow",
      credentials: "omit"
    });
    if (!getRes.ok) throw new Error(`Pull returned status ${getRes.status}`);

    const rawText = await getRes.text();
    if (!rawText.trim()) return { role: null, state: null, messages: [], doneCount: null };

    let remoteJson;
    try {
      remoteJson = JSON.parse(rawText);
    } catch {
      throw new Error("Remote response wasn't valid JSON.");
    }

    const role =
      remoteJson && remoteJson.role === "guardian"
        ? "guardian"
        : remoteJson && remoteJson.role === "owner"
        ? "owner"
        : null;

    const messages =
      remoteJson && Array.isArray(remoteJson.messages)
        ? normalizeMessages(remoteJson.messages)
        : [];

    const doneCount =
      remoteJson && typeof remoteJson.doneCount === "number"
        ? remoteJson.doneCount
        : null;

    return { role, state: extractRemoteState(remoteJson), messages, doneCount };
  }

  async function fetchRemoteState(url, secret) {
    return (await fetchRemotePayload(url, secret)).state;
  }

  async function sendBridgeAction(url, secret, actionPayload) {
    const bodyStr = JSON.stringify({ secret, ...actionPayload });

    try {
      const response = await fetchWithSafariRetry(url, {
        method: "POST",
        mode: "cors",
        cache: "no-store",
        redirect: "follow",
        credentials: "omit",
        body: bodyStr
      });
      return await parseSaveResponse(response, actionPayload.action || "Action");
    } catch (postErr) {
      if (!isNetworkError(postErr)) throw postErr;

      const sep = url.includes("?") ? "&" : "?";
      const params = new URLSearchParams();
      params.set("action", String(actionPayload.action || ""));
      params.set("secret", secret);
      Object.entries(actionPayload).forEach(([k, v]) => {
        if (k === "action" || v === undefined || v === null) return;
        params.set(k, typeof v === "string" ? v : JSON.stringify(v));
      });
      const getActionUrl = `${url}${sep}${params.toString()}`;

      if (getActionUrl.length < 6000) {
        const res = await fetchWithSafariRetry(getActionUrl, {
          method: "GET",
          mode: "cors",
          cache: "no-store",
          redirect: "follow",
          credentials: "omit"
        });
        return await parseSaveResponse(res, `GET ${actionPayload.action || "action"}`);
      }

      await fetch(url, {
        method: "POST",
        mode: "no-cors",
        credentials: "omit",
        body: bodyStr
      });
      return { ok: true, opaque: true };
    }
  }

  async function pushStateToRemote(url, secret, payloadState) {
    const bodyStr = JSON.stringify({ secret, state: payloadState });

    try {
      const response = await fetchWithSafariRetry(url, {
        method: "POST",
        mode: "cors",
        cache: "no-store",
        redirect: "follow",
        credentials: "omit",
        body: bodyStr
      });
      return await parseSaveResponse(response, "Push");
    } catch (postErr) {
      if (!isNetworkError(postErr)) throw postErr;

      const sep = url.includes("?") ? "&" : "?";
      const saveGetUrl = `${url}${sep}action=save&secret=${encodeURIComponent(secret)}&payload=${encodeURIComponent(JSON.stringify(payloadState))}`;

      if (saveGetUrl.length < 6000) {
        const getSaveRes = await fetchWithSafariRetry(saveGetUrl, {
          method: "GET",
          mode: "cors",
          cache: "no-store",
          redirect: "follow",
          credentials: "omit"
        });
        return await parseSaveResponse(getSaveRes, "GET save");
      }

      await fetch(url, {
        method: "POST",
        mode: "no-cors",
        credentials: "omit",
        body: bodyStr
      });

      const verifiedState = await fetchRemoteState(url, secret);
      const localMs = Date.parse(payloadState.updatedAt);
      const serverMs = verifiedState ? Date.parse(verifiedState.updatedAt) : NaN;

      if (verifiedState && Number.isFinite(serverMs) && serverMs >= localMs) {
        if (serverMs > localMs) return { ok: true, conflict: true, serverState: verifiedState };
        return { ok: true, serverState: verifiedState };
      }
      throw new Error("no-cors save could not be verified.");
    }
  }

  function applySaveResult(result, defaultStatus) {
    if (result && result.conflict && result.serverState && isValidStateObject(result.serverState)) {
      state = normalizeState(result.serverState);
      applyDailyRollover(state);
      saveStateRaw(state);
      renderAll();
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
      await sendBridgeAction(check.url, syncConfig.secret.trim(), {
        action: "closeMsg",
        id: msgId
      });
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
      const detail = err && err.message ? String(err.message).trim().slice(0, 120) : "Unknown error";
      elGuardianStatus.textContent = `Couldn't refresh snapshot. (${detail})`;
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

    const cleanUrl = syncConfig.url.trim();
    const cleanSecret = syncConfig.secret.trim();
    const check = validateSyncUrl(cleanUrl);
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
          renderAll();
          syncConfig.lastSyncedAt = new Date().toISOString();
          syncConfig.lastStatus = "Pulled latest";
        } else if (Number.isFinite(localMs) && (!Number.isFinite(remoteMs) || localMs > remoteMs)) {
          phase = "POST";
          const result = await pushStateToRemote(check.url, cleanSecret, state);
          applySaveResult(result, "Pushed changes");
          renderOwnerMessagesBanner();
        } else {
          syncConfig.lastSyncedAt = new Date().toISOString();
          syncConfig.lastStatus = "Up to date";
          renderOwnerMessagesBanner();
        }
      } else {
        phase = "POST";
        const result = await pushStateToRemote(check.url, cleanSecret, state);
        applySaveResult(result, "Pushed initial state");
        renderOwnerMessagesBanner();
      }
    } catch (err) {
      const detail = err && err.message ? String(err.message).trim().slice(0, 120) : "Unknown error";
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

  // Export / Import JSON backup (keeps goals & dailyWins, zero secrets)
  function exportBackup() {
    const cleanPayload = {
      updatedAt: state.updatedAt,
      tasks: state.tasks,
      blocks: state.blocks,
      body: state.body,
      goals: state.goals,
      dailyWins: state.dailyWins
    };
    const blob = new Blob([JSON.stringify(cleanPayload, null, 2)], { type: "application/json" });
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
        renderAll();
        elBackupStatus.textContent = "Backup imported.";
      } catch {
        elBackupStatus.textContent = "Couldn't read that JSON file.";
      } finally {
        elImportInput.value = "";
      }
    };
    reader.readAsText(file);
  }

  // Event bindings
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  elBtnDesktopSettings.addEventListener("click", () => {
    desktopSettingsOpen = !desktopSettingsOpen;
    syncDesktopSettingsVisibility();
  });

  if (window.matchMedia) {
    const mq = window.matchMedia("(min-width: 960px)");
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", syncDesktopSettingsVisibility);
    }
  }

  // Inline breadcrumb bar on Active Thread switch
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

  // Park a Thought bar (never interrupts active timer!)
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
      completedAt: null
    });
    elParkInput.value = "";
    touchAndSave();
    showNowNotice(`Parked in ${TIER_LABELS[parkTier]}.`);
    renderNowTab();
  });

  // Filters
  filterButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      energyFilter = btn.dataset.energy;
      renderNowTab();
    });
  });

  taskEnergyButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedTaskEnergy = btn.dataset.taskEnergy;
      updateTaskEnergyPills();
    });
  });

  taskTierButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedTaskTier = btn.dataset.taskTier;
      updateTaskTierPills();
    });
  });

  goalColorButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedGoalColor = btn.dataset.goalColor;
      updateGoalColorSwatches();
    });
  });

  blockKindButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedBlockKind = btn.dataset.blockKind;
      updateBlockKindPills();
    });
  });

  document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = $(btn.dataset.closeDialog);
      if (target && typeof target.close === "function") target.close();
    });
  });

  // Undo toast
  elBtnUndoDone.addEventListener("click", () => {
    if (undoTaskId) undoCompletedTask(undoTaskId);
  });

  // Add / Edit Task dialog
  elBtnAdd.addEventListener("click", () => openTaskDialog());

  formAddTask.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elInputTaskTitle.value.trim();
    if (!title) return;
    const rawTimer = elInputTaskTimer.value.trim();
    const parsedTimer = rawTimer ? Number(rawTimer) : null;
    const timerDurationMin =
      parsedTimer && Number.isFinite(parsedTimer) && parsedTimer > 0
        ? Math.min(180, Math.round(parsedTimer))
        : null;
    const goalId = elInputTaskGoal.value || null;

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
        completedAt: null
      });
    }
    editingTaskId = null;
    touchAndSave();
    dialogAddTask.close();
    renderSummaryBar();
    renderNowTab();
    renderGoalsAndDoneTab();
  });

  // Pause dialog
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

  // Drifted 5-min reset
  elBtnDrifted.addEventListener("click", () => {
    driftEndMs = Date.now() + DRIFT_DURATION_MS;
    updateTimers();
  });

  elDriftDismiss.addEventListener("click", () => {
    driftEndMs = 0;
    updateTimers();
  });

  // Fresh Start
  elBtnFresh.addEventListener("click", () => {
    let moved = false;
    state.tasks.forEach((task) => {
      if (task.status === "active") {
        task.status = "later";
        task.started = false;
        task.pinned = false;
        task.timerEndAt = null;
        moved = true;
      }
    });
    focusedTaskId = null;
    inlineCrumbTaskId = null;
    elLaterDrawer.open = false;
    if (moved) touchAndSave();
    renderSummaryBar();
    renderNowTab();
    openTaskDialog({
      noteText: moved
        ? "Moved pending items quietly to Later. Pick one task for now."
        : "Pick one small task for now."
    });
  });

  // Goal dialog
  $("btn-open-goal-dialog").addEventListener("click", () => openGoalDialog());

  formGoal.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elInputGoalTitle.value.trim();
    if (!title) return;
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(elInputGoalDate.value)
      ? elInputGoalDate.value
      : "";

    if (editingGoalId) {
      const target = state.goals.find((g) => g.id === editingGoalId);
      if (target) {
        target.title = title;
        target.targetDate = targetDate;
        target.color = selectedGoalColor;
      }
    } else {
      state.goals.push({
        id: makeId("g"),
        title,
        color: selectedGoalColor,
        targetDate,
        archived: false
      });
    }
    editingGoalId = null;
    touchAndSave();
    dialogGoal.close();
    renderNowTab();
    renderGoalsAndDoneTab();
  });

  // Wrap Up Day (record counts in dailyWins, clear done items, keep unfinished)
  elBtnWrapUp.addEventListener("click", () => {
    const counts = recordWinCounts();
    const cleared = state.tasks.filter((t) => t.status === "done").length;
    state.dailyWins[counts.today] = {
      mustDone: counts.mustDone,
      totalDone: counts.totalDone
    };
    state.tasks = state.tasks.filter((t) => t.status !== "done");
    touchAndSave();
    elWrapUpStatus.hidden = false;
    elWrapUpStatus.textContent =
      cleared > 0
        ? `Day wrapped. Saved ${counts.totalDone} win${counts.totalDone === 1 ? "" : "s"} (${counts.mustDone} MUST) and kept unfinished tasks ready.`
        : "Day wrapped. Unfinished tasks are ready for tomorrow.";
    renderSummaryBar();
    renderGoalsAndDoneTab();
    renderNowTab();
  });

  // DAY + BODY events
  $("btn-open-block-dialog").addEventListener("click", () => {
    elInputBlockTitle.value = "";
    elInputBlockStart.value = "09:00";
    elInputBlockDuration.value = "30";
    selectedBlockKind = "flexible";
    updateBlockKindPills();
    dialogAddBlock.showModal();
    elInputBlockTitle.focus();
  });

  formAddBlock.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = elInputBlockTitle.value.trim();
    if (!title) return;
    const start = /^\d{2}:\d{2}$/.test(elInputBlockStart.value) ? elInputBlockStart.value : "09:00";
    const durationMin = Math.min(480, Math.max(5, Math.round(Number(elInputBlockDuration.value) || 30)));
    state.blocks.push({ id: makeId("b"), title, start, durationMin, kind: selectedBlockKind, done: false });
    touchAndSave();
    dialogAddBlock.close();
    renderBodyTab();
  });

  elBtnWaterAdd.addEventListener("click", () => {
    state.body.waterMl += WATER_STEP_ML;
    touchAndSave();
    renderBodyTab();
  });

  elBtnWaterSub.addEventListener("click", () => {
    state.body.waterMl = Math.max(0, state.body.waterMl - WATER_STEP_ML);
    touchAndSave();
    renderBodyTab();
  });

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
      const mealKey = btn.dataset.meal;
      if (!MEAL_KEYS.includes(mealKey)) return;
      state.body.meals[mealKey] = !state.body.meals[mealKey];
      touchAndSave();
      renderBodyTab();
    });
  });

  // Ask Guardian for Help
  elBtnAskHelp.addEventListener("click", async () => {
    const cleanUrl = syncConfig.url.trim();
    const cleanSecret = syncConfig.secret.trim();
    const check = validateSyncUrl(cleanUrl);
    if (!check.ok || !cleanSecret) {
      elHelpStatus.hidden = false;
      elHelpStatus.textContent = "Connect your sync bridge in Settings first.";
      return;
    }

    const active = getCurrentRunningOrFocusedTask();
    const text = active ? active.title : "Need a quick check-in";
    elBtnAskHelp.disabled = true;
    elHelpStatus.hidden = false;
    elHelpStatus.textContent = "Sending help request…";

    try {
      await sendBridgeAction(check.url, cleanSecret, { action: "msg", kind: "help", text });
      elHelpStatus.textContent = "Asked Guardian for help.";
    } catch (err) {
      const detail = err && err.message ? String(err.message).trim().slice(0, 120) : "Unknown error";
      elHelpStatus.textContent = `Couldn't send help request. (${detail})`;
    } finally {
      elBtnAskHelp.disabled = false;
    }
  });

  // SETTINGS events
  elBtnToggleSecret.addEventListener("click", () => {
    const isPassword = elSyncSecret.type === "password";
    elSyncSecret.type = isPassword ? "text" : "password";
    elBtnToggleSecret.textContent = isPassword ? "Hide" : "Show";
  });

  elBtnToggleGuardianSecret.addEventListener("click", () => {
    const isPassword = elSyncGuardianSecret.type === "password";
    elSyncGuardianSecret.type = isPassword ? "text" : "password";
    elBtnToggleGuardianSecret.textContent = isPassword ? "Hide" : "Show";
  });

  elBtnCopyGuardianLink.addEventListener("click", async () => {
    persistSyncInputs();
    const check = validateSyncUrl(syncConfig.url.trim());
    const gk = syncConfig.guardianSecret.trim();
    if (!check.ok) {
      elGuardianLinkStatus.textContent = "Enter your Web App URL above first.";
      return;
    }
    if (!gk) {
      elGuardianLinkStatus.textContent = "Enter a Guardian Secret first.";
      return;
    }
    const inviteUrl = `${location.origin}${location.pathname}#watch?u=${encodeURIComponent(check.url)}&k=${encodeURIComponent(gk)}`;
    const copied = await copyTextToClipboard(inviteUrl);
    elGuardianLinkStatus.textContent = copied
      ? "Guardian Monitor link copied."
      : "Couldn't copy automatically. Check clipboard permissions.";
  });

  elBtnSyncSave.addEventListener("click", () => {
    persistSyncInputs();
    elSyncStatus.textContent = "Saved on this device.";
  });

  elBtnSyncNow.addEventListener("click", () => handleSyncNow({ silent: false }));
  elBtnExportJson.addEventListener("click", exportBackup);
  elBtnImportJson.addEventListener("click", () => elImportInput.click());
  elImportInput.addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    importBackup(file);
  });

  // Guardian Monitor events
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

  supportKindButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      monitorSupportKind = btn.dataset.supportKind === "suggest_task" ? "suggest_task" : "nudge";
      renderGuardianView();
    });
  });

  elGuardianSupportForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = elGSupportInput.value.trim();
    if (!text) return;
    const check = validateSyncUrl(syncConfig.url.trim());
    const cleanSecret = syncConfig.secret.trim();
    if (!check.ok || !cleanSecret) {
      elGSupportStatus.textContent = "Missing monitor URL or key.";
      return;
    }

    elBtnGuardianSend.disabled = true;
    elGSupportStatus.textContent = "Sending…";
    try {
      await sendBridgeAction(check.url, cleanSecret, {
        action: "msg",
        kind: monitorSupportKind,
        text
      });
      elGSupportInput.value = "";
      elGSupportStatus.textContent =
        monitorSupportKind === "suggest_task" ? "Task suggestion sent." : "Nudge sent.";
      await fetchMonitorSnapshot({ silent: true });
    } catch (err) {
      const detail = err && err.message ? String(err.message).trim().slice(0, 120) : "Unknown error";
      elGSupportStatus.textContent = `Couldn't send message. (${detail})`;
    } finally {
      elBtnGuardianSend.disabled = false;
    }
  });

  // Sensory Reset events
  elBtnSensoryOpen.addEventListener("click", openSensoryOverlay);
  elBtnSensoryClose.addEventListener("click", closeSensoryOverlay);
  elBtnBrownNoise.addEventListener("click", () => {
    if (noiseOn) stopBrownNoise();
    else startBrownNoise();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sensoryActive) closeSensoryOverlay();
  });

  // Visibility handling
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (isGuardianMode()) {
        fetchMonitorSnapshot({ silent: true });
        startGuardianPolling();
        return;
      }
      if (applyDailyRollover(state)) saveStateRaw(state);
      renderAll();
      if (syncConfig.url.trim() && syncConfig.secret.trim()) handleSyncNow({ silent: true });
    } else {
      stopGuardianPolling();
    }
  });

  // 1s tick: direct-DOM timer text updates only; checks midnight + med unlock signature
  let lastMedLockSig = "";
  function getMedLockSignature() {
    const nowMs = Date.now();
    return state.body.meds
      .map((m) => {
        const t = m.takenAt ? Date.parse(m.takenAt) : NaN;
        return `${m.id}:${Number.isFinite(t) && t + m.cooldownMin * 60000 > nowMs ? 1 : 0}`;
      })
      .join("|");
  }
  lastMedLockSig = getMedLockSignature();

  setInterval(() => {
    if (isGuardianMode()) {
      elGuardianUpdatedRel.textContent = formatRelativeTime(
        monitorLastFetchedAt || (monitorState && monitorState.updatedAt)
      );
      return;
    }
    updateTimers();
    if (applyDailyRollover(state)) {
      saveStateRaw(state);
      scheduleAutoSync();
      lastMedLockSig = getMedLockSignature();
      renderAll();
      return;
    }
    const nextSig = getMedLockSignature();
    if (nextSig !== lastMedLockSig) {
      lastMedLockSig = nextSig;
      if (activeTab === "body" || (window.matchMedia && window.matchMedia("(min-width: 960px)").matches)) {
        renderBodyTab();
      }
    }
  }, 1000);

  // Register Service Worker with relative path (subpath-safe)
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

  // Startup
  applyStartupHash();
  renderAll();
  if (isGuardianMode()) {
    fetchMonitorSnapshot({ silent: false });
    startGuardianPolling();
  } else if (syncConfig.url.trim() && syncConfig.secret.trim()) {
    handleSyncNow({ silent: true });
  }
})();
