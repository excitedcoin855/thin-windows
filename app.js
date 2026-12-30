(() => {
  "use strict";

  const STATE_KEY = "thin-windows.state.v1";
  const SYNC_KEY = "thin-windows.sync.v1";
  const WATER_STEP_ML = 250;
  const DEFAULT_WATER_GOAL_ML = 2000;
  const MAX_BLOCK_START_MIN = 23 * 60 + 30; // Clamp Shift +30m at 23:30
  const DRIFT_DURATION_MS = 5 * 60 * 1000;
  const SENSORY_DURATION_MS = 2 * 60 * 1000;
  const AUTO_SYNC_DEBOUNCE_MS = 2500;
  const GUARDIAN_POLL_INTERVAL_MS = 20000;
  const UNDO_TIMEOUT_MS = 5000;

  const ENERGY_LABELS = {
    low: "Low Battery",
    steady: "Steady",
    deep: "Deep Focus"
  };

  const MEAL_KEYS = ["breakfast", "lunch", "dinner", "snack"];

  // Local device date (YYYY-MM-DD), never UTC toISOString().
  function getLocalDateKey(d = new Date()) {
    const year = String(d.getFullYear());
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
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
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    return `${h}:${m}`;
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
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  function makeId(prefix) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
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
      }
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

    const tasks = Array.isArray(raw.tasks)
      ? raw.tasks
          .filter((t) => t && typeof t === "object" && typeof t.title === "string" && t.title.trim())
          .map((t, idx) => ({
            id: typeof t.id === "string" && t.id ? t.id : makeId("t"),
            title: t.title.trim(),
            firstStep: typeof t.firstStep === "string" ? t.firstStep.trim() : "",
            breadcrumb: typeof t.breadcrumb === "string" ? t.breadcrumb.trim() : "",
            energy: ENERGY_LABELS[t.energy] ? t.energy : "steady",
            status: t.status === "later" ? "later" : "active",
            started: Boolean(t.started),
            timerEndAt: typeof t.timerEndAt === "string" && !Number.isNaN(Date.parse(t.timerEndAt)) ? t.timerEndAt : null,
            timerDurationMin:
              typeof t.timerDurationMin === "number" && Number.isFinite(t.timerDurationMin) && t.timerDurationMin > 0
                ? Math.min(180, Math.round(t.timerDurationMin))
                : null,
            order: typeof t.order === "number" && Number.isFinite(t.order) ? t.order : idx
          }))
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
            takenAt: typeof m.takenAt === "string" && !Number.isNaN(Date.parse(m.takenAt)) ? m.takenAt : null
          }))
      : [];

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
          typeof rawBody.waterGoalMl === "number" && Number.isFinite(rawBody.waterGoalMl) && rawBody.waterGoalMl > 0
            ? Math.round(rawBody.waterGoalMl)
            : DEFAULT_WATER_GOAL_ML,
        meds,
        meals: {
          breakfast: Boolean(rawMeals.breakfast),
          lunch: Boolean(rawMeals.lunch),
          dinner: Boolean(rawMeals.dinner),
          snack: Boolean(rawMeals.snack)
        }
      }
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
      // Ignore storage quota/privacy errors gracefully.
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
        guardianSecret: typeof parsed.guardianSecret === "string" ? parsed.guardianSecret.trim() : "",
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
  let energyFilter = "all";
  let selectedTaskEnergy = "steady";
  let selectedBlockKind = "flexible";
  let driftEndMs = 0;
  let undoPayload = null;
  let undoTimerId = null;

  // Auto-sync & Guardian Monitor runtime state (never stored in owner state schema)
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

  function touchAndSave() {
    state.updatedAt = new Date().toISOString();
    saveStateRaw(state);
    scheduleAutoSync();
  }

  // DOM references
  const $ = (id) => document.getElementById(id);

  const elOwnerHeader = $("owner-header");
  const elOwnerMain = $("owner-main");
  const elOwnerTabBar = $("owner-tab-bar");
  const elHeaderDate = $("header-date");
  const elGuardianMessagesBanner = $("guardian-messages-banner");
  const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
  const tabPanels = {
    now: $("tab-now"),
    body: $("tab-body"),
    settings: $("tab-settings")
  };

  // NOW elements
  const filterButtons = Array.from(document.querySelectorAll("[data-energy]"));
  const elDriftBanner = $("drift-banner");
  const elDriftTime = $("drift-time");
  const elDriftProgress = $("drift-progress");
  const elDriftDismiss = $("drift-dismiss");

  const elNowCard = $("now-card");
  const elNowEyebrow = $("now-eyebrow");
  const elNowEnergyBadge = $("now-energy-badge");
  const elNowEmpty = $("now-empty");
  const elNowEmptyTitle = $("now-empty-title");
  const elNowEmptySub = $("now-empty-sub");
  const elNowContent = $("now-content");
  const elNowTitle = $("now-title");
  const elNowFirstStepWrap = $("now-first-step-wrap");
  const elNowFirstStep = $("now-first-step");
  const elNowBreadcrumbWrap = $("now-breadcrumb-wrap");
  const elNowBreadcrumb = $("now-breadcrumb");
  const elNowTimerWrap = $("now-timer-wrap");
  const elNowTimerText = $("now-timer-text");
  const elNowTimerBar = $("now-timer-bar");

  const elBtnPrimary = $("btn-primary");
  const elBtnPause = $("btn-pause");
  const elBtnDrifted = $("btn-drifted");
  const elBtnAdd = $("btn-add");
  const elBtnFresh = $("btn-fresh");
  const elBtnAskHelp = $("btn-ask-help");
  const elHelpStatus = $("help-status");

  const elNextEnergyBadge = $("next-energy-badge");
  const elNextTitle = $("next-title");
  const elLaterDrawer = $("later-drawer");
  const elLaterList = $("later-list");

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
  const elBtnImportJson = $("btn-import-json");
  const elImportInput = $("import-file-input");
  const elBackupStatus = $("backup-status");

  // Toast
  const elUndoToast = $("undo-toast");
  const elUndoToastText = $("undo-toast-text");
  const elBtnUndoDone = $("btn-undo-done");

  // Dialogs
  const dialogAddTask = $("dialog-add-task");
  const formAddTask = $("form-add-task");
  const elAddNote = $("dialog-add-note");
  const elInputTaskTitle = $("input-task-title");
  const elInputTaskStep = $("input-task-step");
  const elInputTaskTimer = $("input-task-timer");
  const taskEnergyButtons = Array.from(document.querySelectorAll("[data-task-energy]"));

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

  // Helpers for NOW queue
  function getActiveFilteredTasks() {
    return state.tasks
      .filter((t) => t.status === "active")
      .filter((t) => energyFilter === "all" || t.energy === energyFilter)
      .sort((a, b) => a.order - b.order);
  }

  function getLaterTasks() {
    return state.tasks
      .filter((t) => t.status === "later")
      .sort((a, b) => a.order - b.order);
  }

  function getNextOrder() {
    if (state.tasks.length === 0) return 0;
    return Math.max(...state.tasks.map((t) => t.order)) + 1;
  }

  function getEnergyBadgeClass(energy) {
    if (energy === "low") return "tag tag-sage";
    if (energy === "deep") return "tag tag-amber";
    return "tag tag-slate";
  }

  // Renderers
  function renderNowTab() {
    filterButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.energy === energyFilter));
    });

    const filtered = getActiveFilteredTasks();
    const nowTask = filtered[0] || null;
    const nextTask = filtered[1] || null;

    if (!nowTask) {
      elNowCard.classList.remove("is-started");
      elNowEyebrow.textContent = "NOW";
      elNowEnergyBadge.hidden = true;
      elNowEmpty.hidden = false;
      elNowContent.hidden = true;

      if (energyFilter === "all") {
        elNowEmptyTitle.textContent = "Quiet slate.";
        elNowEmptySub.textContent = "Pick one small thing to bring into view.";
      } else {
        elNowEmptyTitle.textContent = `Nothing for ${ENERGY_LABELS[energyFilter]}.`;
        elNowEmptySub.textContent = "Switch filter or add a task for this energy.";
      }

      elBtnPrimary.textContent = "Add a task";
      elBtnPause.disabled = true;
    } else {
      elNowCard.classList.toggle("is-started", nowTask.started);
      elNowEyebrow.textContent = nowTask.started ? "NOW · IN PROGRESS" : "NOW";
      elNowEnergyBadge.hidden = false;
      elNowEnergyBadge.textContent = ENERGY_LABELS[nowTask.energy] || "Steady";
      elNowEnergyBadge.className = getEnergyBadgeClass(nowTask.energy);

      elNowEmpty.hidden = true;
      elNowContent.hidden = false;
      elNowTitle.textContent = nowTask.title;

      if (nowTask.firstStep) {
        elNowFirstStepWrap.hidden = false;
        elNowFirstStep.textContent = nowTask.firstStep;
      } else {
        elNowFirstStepWrap.hidden = true;
      }

      if (nowTask.breadcrumb) {
        elNowBreadcrumbWrap.hidden = false;
        elNowBreadcrumb.textContent = nowTask.breadcrumb;
      } else {
        elNowBreadcrumbWrap.hidden = true;
      }

      elBtnPrimary.textContent = nowTask.started ? "Done" : "Start";
      elBtnPause.disabled = false;
    }

    // NEXT preview (muted single card)
    if (!nextTask) {
      elNextTitle.textContent = "Nothing lined up right now.";
      elNextEnergyBadge.hidden = true;
    } else {
      elNextTitle.textContent = nextTask.title;
      elNextEnergyBadge.hidden = false;
      elNextEnergyBadge.textContent = ENERGY_LABELS[nextTask.energy] || "Steady";
    }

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
          ? `${ENERGY_LABELS[task.energy]} · ${task.breadcrumb}`
          : ENERGY_LABELS[task.energy];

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
          renderAll();
        });

        row.appendChild(info);
        row.appendChild(bringBtn);
        elLaterList.appendChild(row);
      });
    }

    updateTimers();
  }

  function renderBodyTab() {
    // Blocks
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
          if (atCap) {
            shiftBtn.setAttribute("aria-disabled", "true");
          }
          shiftBtn.addEventListener("click", () => {
            const current = parseStartMinutes(block.start);
            const next = Math.min(MAX_BLOCK_START_MIN, current + 30);
            block.start = minutesToHHMM(next);
            touchAndSave();
            renderBodyTab();
          });

          footer.appendChild(shiftBtn);
          row.appendChild(footer);
        }

        elBlocksList.appendChild(row);
      });
    }

    // Water
    const waterMl = state.body.waterMl;
    const goalMl = state.body.waterGoalMl || DEFAULT_WATER_GOAL_ML;
    const pct = Math.min(100, Math.round((waterMl / goalMl) * 100));
    elWaterReadout.textContent = `${waterMl} / ${goalMl} mL`;
    elWaterBarWrap.setAttribute("aria-valuemax", String(goalMl));
    elWaterBarWrap.setAttribute("aria-valuenow", String(Math.min(waterMl, goalMl)));
    elWaterBar.style.width = `${pct}%`;
    elBtnWaterSub.disabled = waterMl <= 0;

    // Meds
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
        const unlockMs = Number.isFinite(takenMs) ? takenMs + med.cooldownMin * 60000 : 0;
        const locked = Number.isFinite(takenMs) && unlockMs > nowMs;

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
        if (locked) {
          meta.textContent = `Taken at ${formatTimeHHMM(med.takenAt)} - cooldown active`;
        } else if (med.takenAt) {
          meta.textContent = `Last taken at ${formatTimeHHMM(med.takenAt)}. Cooldown complete.`;
        } else {
          meta.textContent = "Not logged yet today.";
        }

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

    // Meals
    mealButtons.forEach((btn) => {
      const mealKey = btn.dataset.meal;
      const done = Boolean(state.body.meals[mealKey]);
      btn.setAttribute("aria-pressed", String(done));
    });
  }

  function renderSettingsTab() {
    if (document.activeElement !== elSyncUrl) {
      elSyncUrl.value = syncConfig.url;
    }
    if (document.activeElement !== elSyncSecret) {
      elSyncSecret.value = syncConfig.secret;
    }
    if (document.activeElement !== elSyncGuardianSecret) {
      elSyncGuardianSecret.value = syncConfig.guardianSecret;
    }
    elSyncStatus.textContent = formatSyncStatus();
  }

  function formatSyncStatus() {
    if (!syncConfig.lastSyncedAt) {
      return syncConfig.lastStatus || "Not synced yet.";
    }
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
    const hrs = Math.floor(mins / 60);
    return `Updated ${hrs}h ago`;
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
      (m) => m.from === "guardian" || (m.from !== "owner" && (m.kind === "nudge" || m.kind === "suggest_task"))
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
            order: getNextOrder()
          });
          touchAndSave();
          dismissBridgeMessage(msg.id);
          renderNowTab();
        });
        actions.appendChild(addBtn);
      }

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "btn btn-quiet btn-compact";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.addEventListener("click", () => {
        dismissBridgeMessage(msg.id);
      });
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

    // Highlighted help alerts from Owner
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
    const activeTask = activeTasks[0] || null;
    const pausedWithCrumb = !activeTask
      ? viewState.tasks.find((t) => t.breadcrumb) || null
      : null;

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

      if (activeTask.firstStep) {
        elGNowStepWrap.hidden = false;
        elGNowStep.textContent = activeTask.firstStep;
      } else {
        elGNowStepWrap.hidden = true;
      }

      if (activeTask.breadcrumb) {
        elGNowBreadcrumbWrap.hidden = false;
        elGNowBreadcrumb.textContent = activeTask.breadcrumb;
      } else {
        elGNowBreadcrumbWrap.hidden = true;
      }
    }

    // Queue & Done count
    const doneVal =
      typeof monitorDoneCount === "number" && Number.isFinite(monitorDoneCount)
        ? monitorDoneCount
        : viewState.tasks.filter((t) => t.status === "done").length;
    elGQueueCounts.textContent = `${activeTasks.length} active · ${doneVal} done`;

    elGQueueList.textContent = "";
    if (activeTasks.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-line";
      empty.textContent = "Queue is clear.";
      elGQueueList.appendChild(empty);
    } else {
      activeTasks.slice(0, 6).forEach((t, idx) => {
        const row = document.createElement("div");
        row.className = "g-queue-row";

        const title = document.createElement("span");
        title.className = "later-item-title";
        title.textContent = idx === 0 ? `NOW: ${t.title}` : t.title;

        const badge = document.createElement("span");
        badge.className = "tag tag-muted";
        badge.textContent = ENERGY_LABELS[t.energy] || "Steady";

        row.appendChild(title);
        row.appendChild(badge);
        elGQueueList.appendChild(row);
      });
    }

    // Schedule Blocks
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

    // Body (water, meals, meds)
    const waterMl = viewState.body.waterMl;
    const goalMl = viewState.body.waterGoalMl || DEFAULT_WATER_GOAL_ML;
    elGWaterReadout.textContent = `${waterMl} / ${goalMl} mL`;
    elGWaterBar.style.width = `${Math.min(100, Math.round((waterMl / goalMl) * 100))}%`;

    const mealLabels = {
      breakfast: "Breakfast",
      lunch: "Lunch",
      dinner: "Dinner",
      snack: "Snack"
    };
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
        if (locked) {
          meta.textContent = `Taken at ${formatTimeHHMM(med.takenAt)} - cooldown active`;
        } else if (med.takenAt) {
          meta.textContent = `Taken at ${formatTimeHHMM(med.takenAt)}`;
        } else {
          meta.textContent = "Not logged yet today.";
        }

        row.appendChild(name);
        row.appendChild(meta);
        elGMedsList.appendChild(row);
      });
    }

    // Support toggle pills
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
    renderOwnerMessagesBanner();
    renderNowTab();
    renderBodyTab();
    renderSettingsTab();
  }

  function switchTab(nextTab) {
    if (!tabPanels[nextTab]) return;
    activeTab = nextTab;
    tabButtons.forEach((btn) => {
      const selected = btn.dataset.tab === nextTab;
      btn.setAttribute("aria-selected", String(selected));
    });
    Object.entries(tabPanels).forEach(([key, panel]) => {
      panel.hidden = key !== nextTab;
    });
  }

  function updateTimers() {
    const nowMs = Date.now();

    // Drifted 5-minute gentle reset banner
    if (driftEndMs > nowMs) {
      const remaining = driftEndMs - nowMs;
      elDriftBanner.hidden = false;
      elDriftTime.textContent = formatCountdown(remaining);
      const pct = Math.max(0, Math.min(100, (remaining / DRIFT_DURATION_MS) * 100));
      elDriftProgress.style.width = `${pct}%`;
    } else {
      driftEndMs = 0;
      elDriftBanner.hidden = true;
    }

    // Optional NOW task countdown bar
    const nowTask = getActiveFilteredTasks()[0] || null;
    if (nowTask && nowTask.started && nowTask.timerEndAt) {
      const endMs = Date.parse(nowTask.timerEndAt);
      const remaining = endMs - nowMs;
      if (Number.isFinite(endMs) && remaining > 0) {
        elNowTimerWrap.hidden = false;
        elNowTimerText.textContent = formatCountdown(remaining);
        const totalMs = (nowTask.timerDurationMin || 25) * 60000;
        const pct = Math.max(0, Math.min(100, (remaining / totalMs) * 100));
        elNowTimerBar.style.width = `${pct}%`;
      } else {
        elNowTimerWrap.hidden = false;
        elNowTimerText.textContent = "Window complete";
        elNowTimerBar.style.width = "0%";
      }
    } else {
      elNowTimerWrap.hidden = true;
    }

    // Sensory Reset 2-minute breathing timer
    if (sensoryActive) {
      const remaining = sensoryEndMs - nowMs;
      if (remaining <= 0) {
        closeSensoryOverlay();
      } else {
        const elapsedSec = Math.floor((nowMs - sensoryStartMs) / 1000);
        // Calm 4-4-6-2 breathing cycle (16 seconds total)
        const phase = elapsedSec % 16;
        if (phase < 4) elSensoryCue.textContent = "Breathe in";
        else if (phase < 8) elSensoryCue.textContent = "Hold softly";
        else if (phase < 14) elSensoryCue.textContent = "Breathe out";
        else elSensoryCue.textContent = "Rest";

        elSensoryTime.textContent = formatCountdown(remaining);
        const pct = Math.max(0, Math.min(100, ((nowMs - sensoryStartMs) / SENSORY_DURATION_MS) * 100));
        elSensoryProgress.style.width = `${pct}%`;
      }
    }
  }

  // Undo toast for accidental Done tap (5s)
  function hideUndoToast() {
    if (undoTimerId) {
      clearTimeout(undoTimerId);
      undoTimerId = null;
    }
    undoPayload = null;
    elUndoToast.hidden = true;
  }

  function showUndoToast(task) {
    hideUndoToast();
    undoPayload = { task: { ...task } };
    elUndoToastText.textContent = "Done. Next up is ready.";
    elUndoToast.hidden = false;
    undoTimerId = setTimeout(hideUndoToast, UNDO_TIMEOUT_MS);
  }

  // Dialog helpers
  function openAddTaskDialog(noteText = "") {
    if (noteText) {
      elAddNote.textContent = noteText;
      elAddNote.hidden = false;
    } else {
      elAddNote.textContent = "";
      elAddNote.hidden = true;
    }
    elInputTaskTitle.value = "";
    elInputTaskStep.value = "";
    elInputTaskTimer.value = "";
    selectedTaskEnergy = energyFilter === "all" ? "steady" : energyFilter;
    updateTaskEnergyPills();
    dialogAddTask.showModal();
    elInputTaskTitle.focus();
  }

  function updateTaskEnergyPills() {
    taskEnergyButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.taskEnergy === selectedTaskEnergy));
    });
  }

  function updateBlockKindPills() {
    blockKindButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.blockKind === selectedBlockKind));
    });
  }

  // Sensory Reset & Web Audio brown noise (local synthesis, zero files)
  function startBrownNoise() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      elBtnBrownNoise.textContent = "Brown Noise: Unavailable";
      return;
    }
    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }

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

  // Sync validation & Google Apps Script GET/POST bridge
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
    if (elSyncGuardianSecret) {
      syncConfig.guardianSecret = elSyncGuardianSecret.value.trim();
    }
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
      // Ignore history restriction edge cases.
    }
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback.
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
    if (!response.ok) {
      throw new Error(`${label} returned status ${response.status}`);
    }
    const rawText = await response.text();
    if (!rawText.trim()) {
      return { ok: true };
    }
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(`${label} response wasn't valid JSON.`);
    }
    if (data && data.ok === false) {
      throw new Error(typeof data.error === "string" && data.error ? data.error : `${label} rejected.`);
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

    if (!getRes.ok) {
      throw new Error(`Pull returned status ${getRes.status}`);
    }

    const rawText = await getRes.text();
    if (!rawText.trim()) {
      return { role: null, state: null, messages: [], doneCount: null };
    }

    let remoteJson;
    try {
      remoteJson = JSON.parse(rawText);
    } catch {
      throw new Error("Remote response wasn't valid JSON.");
    }

    const role =
      remoteJson && typeof remoteJson === "object" && remoteJson.role === "guardian"
        ? "guardian"
        : remoteJson && typeof remoteJson === "object" && remoteJson.role === "owner"
        ? "owner"
        : null;

    const messages =
      remoteJson && typeof remoteJson === "object" && Array.isArray(remoteJson.messages)
        ? normalizeMessages(remoteJson.messages)
        : [];

    const doneCount =
      remoteJson && typeof remoteJson === "object" && typeof remoteJson.doneCount === "number"
        ? remoteJson.doneCount
        : remoteJson &&
          remoteJson.state &&
          remoteJson.state.body &&
          typeof remoteJson.state.body.doneCount === "number"
        ? remoteJson.state.body.doneCount
        : null;

    return {
      role,
      state: extractRemoteState(remoteJson),
      messages,
      doneCount
    };
  }

  async function fetchRemoteState(url, secret) {
    const payload = await fetchRemotePayload(url, secret);
    return payload.state;
  }

  async function sendBridgeAction(url, secret, actionPayload) {
    const bodyObj = { secret, ...actionPayload };
    const bodyStr = JSON.stringify(bodyObj);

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
      if (!isNetworkError(postErr)) {
        throw postErr;
      }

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
      if (!silent) {
        elBtnGuardianRefresh.disabled = false;
      }
    }
  }

  async function pushStateToRemote(url, secret, payloadState) {
    const bodyStr = JSON.stringify({ secret, state: payloadState });

    // Primary write method: standard CORS POST (no custom headers)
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
      if (!isNetworkError(postErr)) {
        throw postErr;
      }

      // Fallback 1: GET save when URL fits under 6000 characters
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

      // Fallback 2: opaque no-cors POST followed by GET verification read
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
        if (serverMs > localMs) {
          return { ok: true, conflict: true, serverState: verifiedState };
        }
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

  async function handleSyncNow(options = {}) {
    const { silent = false } = options;
    if (isGuardianMode()) {
      await fetchMonitorSnapshot({ silent });
      return;
    }

    if (!silent) {
      persistSyncInputs();
    }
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

      // Switch seamlessly into Guardian Monitor Mode if the bridge reports role === "guardian".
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
      if (!silent) {
        elBtnSyncNow.disabled = false;
      }
      if (pendingAutoSync) {
        pendingAutoSync = false;
        scheduleAutoSync();
      }
    }
  }

  // Export / Import JSON backup (strictly { updatedAt, tasks, blocks, body })
  function exportBackup() {
    const cleanPayload = {
      updatedAt: state.updatedAt,
      tasks: state.tasks.map(({ timerDurationMin, ...rest }) => rest),
      blocks: state.blocks,
      body: state.body
    };
    const blob = new Blob([JSON.stringify(cleanPayload, null, 2)], {
      type: "application/json"
    });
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
        state.updatedAt = new Date().toISOString();
        saveStateRaw(state);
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

  blockKindButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedBlockKind = btn.dataset.blockKind;
      updateBlockKindPills();
    });
  });

  // Close buttons on dialogs
  document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = $(btn.dataset.closeDialog);
      if (target && typeof target.close === "function") target.close();
    });
  });

  // Primary button: Add a task / Start / Done
  elBtnPrimary.addEventListener("click", () => {
    const nowTask = getActiveFilteredTasks()[0] || null;
    if (!nowTask) {
      openAddTaskDialog();
      return;
    }
    if (!nowTask.started) {
      nowTask.started = true;
      if (nowTask.timerDurationMin && !nowTask.timerEndAt) {
        nowTask.timerEndAt = new Date(Date.now() + nowTask.timerDurationMin * 60000).toISOString();
      }
      touchAndSave();
      renderNowTab();
      return;
    }

    // Done: remove from tasks and offer calm 5-second Undo toast
    const snapshot = { ...nowTask };
    state.tasks = state.tasks.filter((t) => t.id !== nowTask.id);
    touchAndSave();
    showUndoToast(snapshot);
    renderNowTab();
  });

  elBtnUndoDone.addEventListener("click", () => {
    if (!undoPayload) return;
    state.tasks.push(undoPayload.task);
    hideUndoToast();
    touchAndSave();
    renderNowTab();
  });

  // Pause dialog
  elBtnPause.addEventListener("click", () => {
    const nowTask = getActiveFilteredTasks()[0] || null;
    if (!nowTask) return;
    elInputBreadcrumb.value = nowTask.breadcrumb || "";
    dialogPause.showModal();
    elInputBreadcrumb.focus();
  });

  formPause.addEventListener("submit", (event) => {
    event.preventDefault();
    const nowTask = getActiveFilteredTasks()[0] || null;
    if (nowTask) {
      nowTask.breadcrumb = elInputBreadcrumb.value.trim();
      nowTask.started = false;
      nowTask.timerEndAt = null;
      touchAndSave();
      renderNowTab();
    }
    dialogPause.close();
  });

  // Drifted 5-minute gentle reset
  elBtnDrifted.addEventListener("click", () => {
    driftEndMs = Date.now() + DRIFT_DURATION_MS;
    updateTimers();
  });

  elDriftDismiss.addEventListener("click", () => {
    driftEndMs = 0;
    updateTimers();
  });

  // Add Task dialog
  elBtnAdd.addEventListener("click", () => openAddTaskDialog());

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
      order: getNextOrder()
    });
    touchAndSave();
    dialogAddTask.close();
    renderNowTab();
  });

  // Fresh Start: quietly move all active tasks into collapsed Later drawer
  elBtnFresh.addEventListener("click", () => {
    let moved = false;
    state.tasks.forEach((task) => {
      if (task.status === "active") {
        task.status = "later";
        task.started = false;
        task.timerEndAt = null;
        moved = true;
      }
    });
    elLaterDrawer.open = false;
    if (moved) {
      touchAndSave();
    }
    renderNowTab();
    openAddTaskDialog(
      moved
        ? "Moved pending items quietly to Later. Pick one task for now."
        : "Pick one small task for now."
    );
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
    state.blocks.push({
      id: makeId("b"),
      title,
      start,
      durationMin,
      kind: selectedBlockKind,
      done: false
    });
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
    state.body.meds.push({
      id: makeId("m"),
      name,
      cooldownMin,
      takenAt: null
    });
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

  // Ask Guardian for Help (Owner NOW tab)
  elBtnAskHelp.addEventListener("click", async () => {
    const cleanUrl = syncConfig.url.trim();
    const cleanSecret = syncConfig.secret.trim();
    const check = validateSyncUrl(cleanUrl);
    if (!check.ok || !cleanSecret) {
      elHelpStatus.hidden = false;
      elHelpStatus.textContent = "Connect your sync bridge in Settings first.";
      return;
    }

    const nowTask = getActiveFilteredTasks()[0] || null;
    const text = nowTask ? nowTask.title : "Need a quick check-in";
    elBtnAskHelp.disabled = true;
    elHelpStatus.hidden = false;
    elHelpStatus.textContent = "Sending help request…";

    try {
      await sendBridgeAction(check.url, cleanSecret, {
        action: "msg",
        kind: "help",
        text
      });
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

  elBtnSyncNow.addEventListener("click", () => {
    handleSyncNow({ silent: false });
  });

  // Guardian Monitor events
  elBtnGuardianRefresh.addEventListener("click", () => {
    fetchMonitorSnapshot({ silent: false });
  });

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

  elBtnExportJson.addEventListener("click", exportBackup);
  elBtnImportJson.addEventListener("click", () => elImportInput.click());
  elImportInput.addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    importBackup(file);
  });

  // Sensory Reset events
  elBtnSensoryOpen.addEventListener("click", openSensoryOverlay);
  elBtnSensoryClose.addEventListener("click", closeSensoryOverlay);
  elBtnBrownNoise.addEventListener("click", () => {
    if (noiseOn) stopBrownNoise();
    else startBrownNoise();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sensoryActive) {
      closeSensoryOverlay();
    }
  });

  // Check local midnight rollover & sync/poll when tab visibility changes
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (isGuardianMode()) {
        fetchMonitorSnapshot({ silent: true });
        startGuardianPolling();
        return;
      }
      if (applyDailyRollover(state)) {
        saveStateRaw(state);
      }
      renderAll();
      if (syncConfig.url.trim() && syncConfig.secret.trim()) {
        handleSyncNow({ silent: true });
      }
    } else {
      stopGuardianPolling();
    }
  });

  // Periodic UI tick (timers + midnight check + med cooldown unlock check + relative time)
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
      if (activeTab === "body") {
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
        navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
          // App stays fully usable offline via localStorage even if SW registration fails.
        });
      });
    }
  }

  // Check #watch? invite hash before initial render
  applyStartupHash();

  // Initial render
  renderAll();

  // Initial background sync (Owner) or immediate fetch + 20s poll (Guardian)
  if (isGuardianMode()) {
    fetchMonitorSnapshot({ silent: false });
    startGuardianPolling();
  } else if (syncConfig.url.trim() && syncConfig.secret.trim()) {
    handleSyncNow({ silent: true });
  }
})();
