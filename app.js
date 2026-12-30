(() => {
  "use strict";

  const STATE_KEY = "thin-windows.state.v1";
  const SYNC_KEY = "thin-windows.sync.v1";
  const MEDIA_DB_NAME = "thinWindowsMediaDB";
  const MEDIA_STORE = "blobs";
  const WATER_STEP_ML = 250;
  const DEFAULT_WATER_GOAL_ML = 2000;
  const MAX_PINNED_THREADS = 3;
  const MUST_WIP_LIMIT = 3;
  const DRIFT_DURATION_MS = 5 * 60 * 1000;
  const SENSORY_DURATION_MS = 2 * 60 * 1000;
  const AUTO_SYNC_DEBOUNCE_MS = 2500;
  const GUARDIAN_POLL_INTERVAL_MS = 20000;
  const UNDO_TIMEOUT_MS = 6000;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const ENERGY_LABELS = { low: "Low", steady: "Steady", high: "High" };
  const TIER_ORDER = ["must", "try", "better"];
  const TIER_LABELS = { must: "MUST", try: "TRY TO", better: "BETTER IF" };
  const MEAL_KEYS = ["breakfast", "lunch", "dinner", "snack"];
  const GOAL_COLORS = ["#7f97cc", "#6ea895", "#d49468", "#9e8ec4", "#7da7b8"];

  // Built-in Mini-Table Presets
  const TABLE_PRESETS = [
    {
      name: "Checklist",
      columns: [
        { id: "c_done", name: "Done", type: "check" },
        { id: "c_item", name: "Item", type: "text" }
      ],
      rows: [{ id: "r_1", cells: { c_done: false, c_item: "" } }]
    },
    {
      name: "Study Tracker",
      columns: [
        { id: "c_topic", name: "Topic", type: "text" },
        { id: "c_mins", name: "Min", type: "number" },
        { id: "c_status", name: "Status", type: "select", options: ["Read", "Practice", "Recall", "Done"] },
        { id: "c_done", name: "Done", type: "check" }
      ],
      rows: [{ id: "r_1", cells: { c_topic: "", c_mins: 25, c_status: "Read", c_done: false } }]
    },
    {
      name: "Workout / Habit",
      columns: [
        { id: "c_move", name: "Exercise", type: "text" },
        { id: "c_sets", name: "Sets", type: "number" },
        { id: "c_reps", name: "Reps", type: "number" },
        { id: "c_done", name: "Done", type: "check" }
      ],
      rows: [{ id: "r_1", cells: { c_move: "", c_sets: 3, c_reps: 10, c_done: false } }]
    },
    {
      name: "Key-Value",
      columns: [
        { id: "c_key", name: "Key", type: "text" },
        { id: "c_val", name: "Value", type: "text" }
      ],
      rows: [{ id: "r_1", cells: { c_key: "", c_val: "" } }]
    },
    {
      name: "Custom",
      columns: [
        { id: "c_a", name: "Col 1", type: "text" },
        { id: "c_b", name: "Col 2", type: "number" },
        { id: "c_c", name: "At", type: "time" }
      ],
      rows: [{ id: "r_1", cells: { c_a: "", c_b: 0, c_c: "" } }]
    }
  ];

  // =========================================================================
  // Local Date & Time Utilities (never UTC toISOString for day keys)
  // =========================================================================
  function getLocalToday() {
    return getLocalDateKey(new Date());
  }

  function getLocalDateKey(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function shiftDateKey(dateKey, deltaDays) {
    const [y, m, day] = dateKey.split("-").map(Number);
    return getLocalDateKey(new Date(y, m - 1, day + deltaDays));
  }

  function formatDateRibbon(dateKey) {
    const [y, m, day] = dateKey.split("-").map(Number);
    try {
      return new Date(y, m - 1, day).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    } catch {
      return dateKey;
    }
  }

  function formatMonthLabel(year, monthIndex) {
    try {
      return new Date(year, monthIndex, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
    } catch {
      return `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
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
    return h >= 0 && h <= 23 && m >= 0 && m <= 59 ? h * 60 + m : null;
  }

  function parseStartMinutes(hhmm) {
    const p = parseHHMM(hhmm);
    return p === null ? 9 * 60 : p;
  }

  function minutesToHHMM(total) {
    const c = ((Math.round(total) % 1440) + 1440) % 1440;
    return `${String(Math.floor(c / 60)).padStart(2, "0")}:${String(c % 60).padStart(2, "0")}`;
  }

  function clampHHMM(total) {
    const c = Math.min(23 * 60 + 59, Math.max(0, Math.round(total)));
    return `${String(Math.floor(c / 60)).padStart(2, "0")}:${String(c % 60).padStart(2, "0")}`;
  }

  function formatDurationShort(min) {
    if (!min || !Number.isFinite(min)) return "";
    if (min === 60) return "1h";
    if (min === 90) return "1.5h";
    if (min === 120) return "2h";
    return min % 60 === 0 ? `${min / 60}h` : `${min}m`;
  }

  function formatRangeText(startTime, durationMin) {
    const s = parseHHMM(startTime);
    if (s === null) return "No time";
    return `${minutesToHHMM(s)} – ${minutesToHHMM(s + (durationMin || 30))}`;
  }

  function makeId(prefix) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalizeEnergy(val) {
    if (val === "deep" || val === "high") return "high";
    return ENERGY_LABELS[val] ? val : "steady";
  }

  function normalizeTier(val) {
    return TIER_LABELS[val] ? val : "try";
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  // =========================================================================
  // IndexedDB Media Layer (thinWindowsMediaDB / blobs store)
  // =========================================================================
  let mediaDbPromise = null;
  const mediaUrlCache = new Map();

  function openMediaDB() {
    if (mediaDbPromise) return mediaDbPromise;
    mediaDbPromise = new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(MEDIA_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MEDIA_STORE)) {
          db.createObjectStore(MEDIA_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return mediaDbPromise;
  }

  async function saveMediaBlob(id, blob) {
    const db = await openMediaDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(MEDIA_STORE, "readwrite");
      tx.objectStore(MEDIA_STORE).put(blob, id);
      tx.oncomplete = () => {
        if (mediaUrlCache.has(id)) {
          URL.revokeObjectURL(mediaUrlCache.get(id));
        }
        mediaUrlCache.set(id, URL.createObjectURL(blob));
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getMediaBlob(id) {
    try {
      const db = await openMediaDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(MEDIA_STORE, "readonly");
        const req = tx.objectStore(MEDIA_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  async function deleteMediaBlob(id) {
    if (mediaUrlCache.has(id)) {
      URL.revokeObjectURL(mediaUrlCache.get(id));
      mediaUrlCache.delete(id);
    }
    try {
      const db = await openMediaDB();
      await new Promise((resolve) => {
        const tx = db.transaction(MEDIA_STORE, "readwrite");
        tx.objectStore(MEDIA_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore cleanup errors
    }
  }

  async function getMediaUrl(mediaMeta) {
    if (!mediaMeta || !mediaMeta.id) return "";
    if (mediaUrlCache.has(mediaMeta.id)) return mediaUrlCache.get(mediaMeta.id);
    let blob = await getMediaBlob(mediaMeta.id);
    if (!blob && syncConfig.driveMediaEnabled && mediaMeta.driveFileId) {
      blob = await fetchMediaFromDrive(mediaMeta);
      if (blob) {
        await saveMediaBlob(mediaMeta.id, blob);
        return mediaUrlCache.get(mediaMeta.id) || "";
      }
    }
    if (!blob) return "";
    const url = URL.createObjectURL(blob);
    mediaUrlCache.set(mediaMeta.id, url);
    return url;
  }

  async function compressImageFile(file) {
    const imgUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = imgUrl;
      });
      const maxDim = 1200;
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      if (w > maxDim || h > maxDim) {
        const scale = maxDim / Math.max(w, h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.72));
      return {
        blob,
        mime: "image/jpeg",
        w,
        h,
        sizeKb: Math.max(1, Math.round((blob ? blob.size : 0) / 1024))
      };
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        resolve(res.includes(",") ? res.split(",")[1] : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function uploadMediaToDrive(mediaMeta, blob) {
    if (!syncConfig.driveMediaEnabled) return null;
    const check = validateSyncUrl(syncConfig.url.trim());
    const secret = syncConfig.secret.trim();
    if (!check.ok || !secret || !blob) return null;
    try {
      const base64 = await blobToBase64(blob);
      const res = await fetch(check.url, {
        method: "POST",
        mode: "cors",
        redirect: "follow",
        credentials: "omit",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          secret,
          action: "uploadMedia",
          id: mediaMeta.id,
          mime: mediaMeta.mime,
          name: `${mediaMeta.id}.${mediaMeta.kind === "sketch" ? "png" : "jpg"}`,
          data: base64
        })
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data && data.fileId ? String(data.fileId) : null;
    } catch {
      return null;
    }
  }

  async function fetchMediaFromDrive(mediaMeta) {
    if (!syncConfig.driveMediaEnabled || !mediaMeta.driveFileId) return null;
    const check = validateSyncUrl(syncConfig.url.trim());
    const secret = syncConfig.secret.trim();
    if (!check.ok || !secret) return null;
    try {
      const res = await fetch(check.url, {
        method: "POST",
        mode: "cors",
        redirect: "follow",
        credentials: "omit",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ secret, action: "getMedia", fileId: mediaMeta.driveFileId })
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || !data.data) return null;
      const bin = atob(data.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: data.mime || mediaMeta.mime || "image/jpeg" });
    } catch {
      return null;
    }
  }

  // =========================================================================
  // Day-Keyed Schema v2 & One-Time Automatic Migration
  // =========================================================================
  function createBlankDay(dateKey) {
    return {
      tasks: [],
      blocks: [],
      body: {
        date: dateKey,
        waterMl: 0,
        waterGoalMl: DEFAULT_WATER_GOAL_ML,
        meds: [],
        meals: { breakfast: false, lunch: false, dinner: false, snack: false }
      },
      dailyWins: { mustDone: 0, totalDone: 0 },
      dayNote: ""
    };
  }

  function createEmptyState() {
    return {
      updatedAt: new Date().toISOString(),
      schemaVersion: 2,
      days: {},
      goals: [],
      tableTemplates: [],
      dayTemplates: [],
      uiPrefs: { collapseQuietHours: true, quietStart: 0, quietEnd: 6, hourSplitMin: 60 },
      tasks: [],
      blocks: [],
      body: createBlankDay(getLocalToday()).body
    };
  }

  function normalizeTask(t, idx, validGoalIds) {
    const status = t.status === "later" ? "later" : t.status === "done" ? "done" : "active";
    const startTime = typeof t.startTime === "string" && parseHHMM(t.startTime) !== null ? t.startTime : null;
    const durationMin =
      typeof t.durationMin === "number" && Number.isFinite(t.durationMin) && t.durationMin > 0
        ? Math.min(480, Math.round(t.durationMin))
        : null;
    return {
      id: typeof t.id === "string" && t.id ? t.id : makeId("t"),
      title: String(t.title || "").trim(),
      firstStep: typeof t.firstStep === "string" ? t.firstStep.trim() : "",
      breadcrumb: typeof t.breadcrumb === "string" ? t.breadcrumb.trim() : "",
      energy: normalizeEnergy(t.energy),
      status,
      started: status === "active" ? Boolean(t.started) : false,
      timerEndAt: typeof t.timerEndAt === "string" && !Number.isNaN(Date.parse(t.timerEndAt)) ? t.timerEndAt : null,
      timerDurationMin:
        typeof t.timerDurationMin === "number" && Number.isFinite(t.timerDurationMin) && t.timerDurationMin > 0
          ? Math.min(180, Math.round(t.timerDurationMin))
          : null,
      order: typeof t.order === "number" && Number.isFinite(t.order) ? t.order : idx,
      tier: normalizeTier(t.tier),
      goalId: typeof t.goalId === "string" && validGoalIds.has(t.goalId) ? t.goalId : null,
      whenCue: typeof t.whenCue === "string" ? t.whenCue.trim() : "",
      pinned: Boolean(t.pinned),
      completedAt: typeof t.completedAt === "string" && !Number.isNaN(Date.parse(t.completedAt)) ? t.completedAt : null,
      startTime,
      durationMin
    };
  }

  function normalizeTable(tbl) {
    if (!tbl || typeof tbl !== "object") return null;
    const columns = Array.isArray(tbl.columns)
      ? tbl.columns
          .filter((c) => c && typeof c === "object" && typeof c.name === "string")
          .map((c) => ({
            id: typeof c.id === "string" && c.id ? c.id : makeId("c"),
            name: c.name.trim() || "Col",
            type: ["text", "check", "number", "select", "time", "photo"].includes(c.type) ? c.type : "text",
            options: Array.isArray(c.options) ? c.options.map(String) : undefined
          }))
      : [];
    const rows = Array.isArray(tbl.rows)
      ? tbl.rows
          .filter((r) => r && typeof r === "object")
          .map((r) => ({
            id: typeof r.id === "string" && r.id ? r.id : makeId("r"),
            cells: r.cells && typeof r.cells === "object" ? { ...r.cells } : {}
          }))
      : [];
    return {
      id: typeof tbl.id === "string" && tbl.id ? tbl.id : makeId("tbl"),
      name: typeof tbl.name === "string" && tbl.name.trim() ? tbl.name.trim() : "Table",
      columns,
      rows
    };
  }

  function normalizeMediaMeta(m) {
    if (!m || typeof m !== "object" || !m.id) return null;
    return {
      id: String(m.id),
      kind: m.kind === "sketch" ? "sketch" : "image",
      mime: typeof m.mime === "string" ? m.mime : "image/jpeg",
      caption: typeof m.caption === "string" ? m.caption : "",
      w: typeof m.w === "number" ? m.w : 0,
      h: typeof m.h === "number" ? m.h : 0,
      sizeKb: typeof m.sizeKb === "number" ? m.sizeKb : 0,
      driveFileId: typeof m.driveFileId === "string" ? m.driveFileId : null,
      createdAt: typeof m.createdAt === "string" ? m.createdAt : new Date().toISOString(),
      pinnedRef: Boolean(m.pinnedRef)
    };
  }

  function normalizeBlock(b, validGoalIds) {
    const startRaw = typeof b.startTime === "string" ? b.startTime : typeof b.start === "string" ? b.start : "09:00";
    return {
      id: typeof b.id === "string" && b.id ? b.id : makeId("b"),
      startTime: parseHHMM(startRaw) !== null ? startRaw : "09:00",
      durationMin:
        typeof b.durationMin === "number" && Number.isFinite(b.durationMin)
          ? Math.min(480, Math.max(15, Math.round(b.durationMin)))
          : 60,
      title: String(b.title || "Block").trim(),
      tier: normalizeTier(b.tier),
      energy: normalizeEnergy(b.energy),
      goalId: typeof b.goalId === "string" && validGoalIds.has(b.goalId) ? b.goalId : null,
      taskIds: Array.isArray(b.taskIds) ? b.taskIds.filter((id) => typeof id === "string") : [],
      notes: typeof b.notes === "string" ? b.notes : "",
      done: Boolean(b.done),
      collapsed: typeof b.collapsed === "boolean" ? b.collapsed : true,
      tables: Array.isArray(b.tables) ? b.tables.map(normalizeTable).filter(Boolean) : [],
      media: Array.isArray(b.media) ? b.media.map(normalizeMediaMeta).filter(Boolean) : [],
      links: Array.isArray(b.links) ? b.links.filter((l) => l && typeof l.url === "string") : [],
      pinnedRef: Boolean(b.pinnedRef),
      started: Boolean(b.started),
      timerEndAt: typeof b.timerEndAt === "string" && !Number.isNaN(Date.parse(b.timerEndAt)) ? b.timerEndAt : null
    };
  }

  function normalizeDayObject(rawDay, dateKey, validGoalIds) {
    const base = createBlankDay(dateKey);
    if (!rawDay || typeof rawDay !== "object") return base;
    const rawBody = rawDay.body && typeof rawDay.body === "object" ? rawDay.body : {};
    const rawMeals = rawBody.meals && typeof rawBody.meals === "object" ? rawBody.meals : {};
    const wins = rawDay.dailyWins && typeof rawDay.dailyWins === "object" ? rawDay.dailyWins : {};
    return {
      tasks: Array.isArray(rawDay.tasks)
        ? rawDay.tasks.filter((t) => t && t.title && String(t.title).trim()).map((t, i) => normalizeTask(t, i, validGoalIds))
        : [],
      blocks: Array.isArray(rawDay.blocks)
        ? rawDay.blocks.filter((b) => b && b.title && String(b.title).trim()).map((b) => normalizeBlock(b, validGoalIds))
        : [],
      body: {
        date: dateKey,
        waterMl: typeof rawBody.waterMl === "number" && Number.isFinite(rawBody.waterMl) ? Math.max(0, Math.round(rawBody.waterMl)) : 0,
        waterGoalMl:
          typeof rawBody.waterGoalMl === "number" && Number.isFinite(rawBody.waterGoalMl) && rawBody.waterGoalMl > 0
            ? Math.round(rawBody.waterGoalMl)
            : DEFAULT_WATER_GOAL_ML,
        meds: Array.isArray(rawBody.meds)
          ? rawBody.meds
              .filter((m) => m && typeof m.name === "string" && m.name.trim())
              .map((m) => ({
                id: typeof m.id === "string" && m.id ? m.id : makeId("m"),
                name: m.name.trim(),
                cooldownMin:
                  typeof m.cooldownMin === "number" && Number.isFinite(m.cooldownMin)
                    ? Math.min(1440, Math.max(15, Math.round(m.cooldownMin)))
                    : 240,
                takenAt: typeof m.takenAt === "string" && !Number.isNaN(Date.parse(m.takenAt)) ? m.takenAt : null
              }))
          : [],
        meals: {
          breakfast: Boolean(rawMeals.breakfast),
          lunch: Boolean(rawMeals.lunch),
          dinner: Boolean(rawMeals.dinner),
          snack: Boolean(rawMeals.snack)
        }
      },
      dailyWins: {
        mustDone: typeof wins.mustDone === "number" && Number.isFinite(wins.mustDone) ? Math.max(0, Math.round(wins.mustDone)) : 0,
        totalDone: typeof wins.totalDone === "number" && Number.isFinite(wins.totalDone) ? Math.max(0, Math.round(wins.totalDone)) : 0
      },
      dayNote: typeof rawDay.dayNote === "string" ? rawDay.dayNote : ""
    };
  }

  function isValidStateObject(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const hasV2 = raw.days && typeof raw.days === "object" && !Array.isArray(raw.days);
    const hasV1 = Array.isArray(raw.tasks) && Array.isArray(raw.blocks) && raw.body && typeof raw.body === "object";
    return typeof raw.updatedAt === "string" && (hasV2 || hasV1);
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== "object") return createEmptyState();

    const goals = Array.isArray(raw.goals)
      ? raw.goals
          .filter((g) => g && typeof g === "object" && typeof g.title === "string" && g.title.trim())
          .map((g, idx) => ({
            id: typeof g.id === "string" && g.id ? g.id : makeId("g"),
            title: g.title.trim(),
            color: typeof g.color === "string" && /^#[0-9a-fA-F]{6}$/.test(g.color) ? g.color : GOAL_COLORS[idx % GOAL_COLORS.length],
            targetDate: typeof g.targetDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(g.targetDate) ? g.targetDate : "",
            targetTime: typeof g.targetTime === "string" && parseHHMM(g.targetTime) !== null ? g.targetTime : "",
            archived: Boolean(g.archived),
            order: typeof g.order === "number" && Number.isFinite(g.order) ? g.order : idx
          }))
      : [];
    const validGoalIds = new Set(goals.map((g) => g.id));

    const days = {};
    if (raw.days && typeof raw.days === "object" && !Array.isArray(raw.days)) {
      Object.entries(raw.days).forEach(([k, val]) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(k)) {
          days[k] = normalizeDayObject(val, k, validGoalIds);
        }
      });
    } else {
      // One-time v1 -> v2 migration
      const targetKey =
        raw.body && typeof raw.body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.body.date)
          ? raw.body.date
          : getLocalToday();
      const rawWinsMap = raw.dailyWins && typeof raw.dailyWins === "object" ? raw.dailyWins : {};
      days[targetKey] = normalizeDayObject(
        {
          tasks: raw.tasks || [],
          blocks: raw.blocks || [],
          body: raw.body || createBlankDay(targetKey).body,
          dailyWins: rawWinsMap[targetKey] || { mustDone: 0, totalDone: 0 },
          dayNote: ""
        },
        targetKey,
        validGoalIds
      );
      // Carry over any additional tasks placed on scheduledDate
      if (Array.isArray(raw.tasks)) {
        const movedIds = new Set();
        raw.tasks.forEach((t) => {
          if (t && typeof t.scheduledDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.scheduledDate) && t.scheduledDate !== targetKey) {
            if (!days[t.scheduledDate]) days[t.scheduledDate] = createBlankDay(t.scheduledDate);
            days[t.scheduledDate].tasks.push(normalizeTask(t, days[t.scheduledDate].tasks.length, validGoalIds));
            movedIds.add(t.id);
          }
        });
        if (movedIds.size > 0) {
          days[targetKey].tasks = days[targetKey].tasks.filter((t) => !movedIds.has(t.id));
        }
      }
      // Preserve older dailyWins entries
      Object.entries(rawWinsMap).forEach(([dk, w]) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dk) && dk !== targetKey && !days[dk] && w && typeof w === "object") {
          const d = createBlankDay(dk);
          d.dailyWins = { mustDone: w.mustDone || 0, totalDone: w.totalDone || 0 };
          days[dk] = d;
        }
      });
    }

    const tableTemplates = Array.isArray(raw.tableTemplates)
      ? raw.tableTemplates.map(normalizeTable).filter(Boolean)
      : [];

    const dayTemplates = Array.isArray(raw.dayTemplates)
      ? raw.dayTemplates
          .filter((dt) => dt && typeof dt.name === "string" && dt.name.trim())
          .map((dt) => ({
            id: typeof dt.id === "string" && dt.id ? dt.id : makeId("dt"),
            name: dt.name.trim(),
            blocks: Array.isArray(dt.blocks) ? dt.blocks.map((b) => normalizeBlock(b, validGoalIds)) : []
          }))
      : [];

    const rawPrefs = raw.uiPrefs && typeof raw.uiPrefs === "object" ? raw.uiPrefs : {};
    const uiPrefs = {
      collapseQuietHours: typeof rawPrefs.collapseQuietHours === "boolean" ? rawPrefs.collapseQuietHours : true,
      quietStart: typeof rawPrefs.quietStart === "number" ? rawPrefs.quietStart : 0,
      quietEnd: typeof rawPrefs.quietEnd === "number" ? rawPrefs.quietEnd : 6,
      hourSplitMin: rawPrefs.hourSplitMin === 30 ? 30 : 60
    };

    const result = {
      updatedAt: typeof raw.updatedAt === "string" && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : new Date().toISOString(),
      schemaVersion: 2,
      days,
      goals,
      tableTemplates,
      dayTemplates,
      uiPrefs,
      tasks: [],
      blocks: [],
      body: createBlankDay(getLocalToday()).body
    };
    syncRootMirrors(result);
    return result;
  }

  // Mirror today's local date entry onto root tasks/blocks/body for legacy/external readers
  function syncRootMirrors(targetState) {
    const today = getLocalToday();
    const todayDay = targetState.days[today] || createBlankDay(today);
    targetState.tasks = deepClone(todayDay.tasks);
    targetState.blocks = deepClone(todayDay.blocks);
    targetState.body = deepClone(todayDay.body);
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return createEmptyState();
      return normalizeState(JSON.parse(raw));
    } catch {
      return createEmptyState();
    }
  }

  function saveStateRaw(nextState) {
    syncRootMirrors(nextState);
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
      driveMediaEnabled: false,
      lastSyncedAt: null,
      lastStatus: "Not synced yet."
    };
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (!raw) return fallback;
      const p = JSON.parse(raw);
      return {
        url: typeof p.url === "string" ? p.url.trim() : "",
        secret: typeof p.secret === "string" ? p.secret.trim() : "",
        guardianSecret: typeof p.guardianSecret === "string" ? p.guardianSecret.trim() : "",
        role: p.role === "guardian" ? "guardian" : "owner",
        driveMediaEnabled: Boolean(p.driveMediaEnabled),
        lastSyncedAt: typeof p.lastSyncedAt === "string" ? p.lastSyncedAt : null,
        lastStatus: typeof p.lastStatus === "string" ? p.lastStatus : "Not synced yet."
      };
    } catch {
      return fallback;
    }
  }

  function saveSyncConfig() {
    try {
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
    } catch {
      // Ignore
    }
  }

  // =========================================================================
  // Runtime State & Lazy Day Getters
  // =========================================================================
  let state = loadState();
  let syncConfig = loadSyncConfig();
  let selectedDate = getLocalToday(); // UI-only: defaults to local today every launch
  let activeTab = "now";
  let hubMode = "order";
  let energyFilter = "all";
  let goalFilter = "all";
  let parkTier = "better";
  let focusedTaskId = null;
  let inlineCrumbTaskId = null;

  // Calendar view state
  const initNow = new Date();
  let calYear = initNow.getFullYear();
  let calMonth = initNow.getMonth();
  let lastCalTapKey = "";
  let lastCalTapMs = 0;

  // Form / modal state
  let editingBlockId = null;
  let dialogBlockStart = "09:00";
  let dialogBlockDur = 60;
  let dialogBlockTier = "try";
  let dialogBlockEnergy = "steady";
  let editingTaskId = null;
  let dialogTaskEnergy = "steady";
  let dialogTaskTier = "try";
  let dialogTaskStart = null;
  let dialogTaskDur = null;
  let editingGoalId = null;
  let selectedGoalColor = GOAL_COLORS[0];
  let dialogGoalTime = "";
  let pauseDialogTaskId = null;
  let moveDialogTaskId = null;
  let tableTargetBlockId = null;
  let mediaTarget = null; // { kind: "block", blockId } or { kind: "cell", blockId, tableId, rowId, colId }
  let lightboxTarget = null; // { blockId, mediaId }
  let draggedTaskId = null;
  let draggedBlockId = null;
  let lastFocusedBlockId = null;

  // Undo toast stack (supports Ctrl+Z)
  const undoStack = [];
  let undoTimerId = null;
  let noticeTimerId = null;

  // Direct-DOM timer nodes & NOW beam
  const activeTimerNodes = new Map();
  let driftEndMs = 0;
  let sensoryEndMs = 0;
  let sensoryStartMs = 0;
  let sensoryActive = false;
  let audioCtx = null;
  let noiseSource = null;
  let noiseGain = null;
  let noiseOn = false;

  // Sync & Guardian state
  let autoSyncTimerId = null;
  let guardianPollTimerId = null;
  let isSyncing = false;
  let pendingAutoSync = false;
  let bridgeMessages = [];
  let monitorState = null;
  let monitorDoneCount = null;
  let monitorLastFetchedAt = null;
  let monitorSupportKind = "nudge";

  // Clock Picker state
  const clockState = {
    step: "hour",
    hour24: 9,
    minute: 0,
    durationMin: 30,
    is24h: false,
    kbdMode: false,
    showDuration: true,
    showDate: true,
    dragging: false,
    onConfirm: null
  };

  // Sketch Pad state
  const sketchState = {
    color: "#eef1f5",
    eraser: false,
    drawing: false,
    history: []
  };

  // LAZY STORAGE RULE: read returns in-memory blank day without mutating state.days!
  function getActiveDay() {
    return state.days[selectedDate] || createBlankDay(selectedDate);
  }

  // Only create state.days[dateKey] when the user actually adds/edits on that date
  function ensureDayMutable(dateKey = selectedDate) {
    if (!state.days[dateKey]) {
      state.days[dateKey] = createBlankDay(dateKey);
    }
    return state.days[dateKey];
  }

  function touchAndSave() {
    state.updatedAt = new Date().toISOString();
    saveStateRaw(state);
    scheduleAutoSync();
  }

  function isGuardianMode() {
    return syncConfig.role === "guardian";
  }

  function pushUndo(label, undoFn) {
    undoStack.push({ label, undoFn });
    if (undoStack.length > 10) undoStack.shift();
    if (undoTimerId) clearTimeout(undoTimerId);
    elUndoToastText.textContent = label;
    elUndoToast.hidden = false;
    undoTimerId = setTimeout(() => {
      elUndoToast.hidden = true;
      undoTimerId = null;
    }, UNDO_TIMEOUT_MS);
  }

  function triggerUndo() {
    const entry = undoStack.pop();
    if (!entry) return;
    if (undoTimerId) clearTimeout(undoTimerId);
    elUndoToast.hidden = true;
    entry.undoFn();
    touchAndSave();
    renderAll();
  }

  // =========================================================================
  // DOM References
  // =========================================================================
  const $ = (id) => document.getElementById(id);

  const elOwnerHeader = $("owner-header");
  const elHeaderSyncDot = $("header-sync-dot");
  const elDateRibbon = $("date-ribbon");
  const elRibbonDateText = $("ribbon-date-text");
  const elRibbonTodayTag = $("ribbon-today-tag");
  const elBtnBackToday = $("btn-back-today");
  const elSummaryBar = $("summary-bar");
  const elSummaryMustLabel = $("summary-must-label");
  const elSummaryMustBar = $("summary-must-bar");
  const elSummaryDoneCount = $("summary-done-count");
  const elSummaryDayWon = $("summary-day-won");
  const elOwnerMain = $("owner-main");
  const elOwnerTabBar = $("owner-tab-bar");
  const tabButtons = Array.from(document.querySelectorAll(".tab-btn, .dnav-btn"));
  const tabPanels = {
    day: $("tab-day"),
    now: $("tab-now"),
    cal: $("tab-cal"),
    hub: $("tab-hub"),
    settings: $("tab-settings")
  };

  // DAY
  const elBtnToggleQuiet = $("btn-toggle-quiet");
  const elBtnToggleSplit = $("btn-toggle-split");
  const elDayGridWrap = $("day-grid-wrap");
  const elDayNowBeam = $("day-now-beam");
  const elDayTimelineGrid = $("day-timeline-grid");
  const elDayQuickNote = $("day-quick-note");
  const elDayPinnedRefsCount = $("day-pinned-refs-count");
  const elDayPinnedRefsList = $("day-pinned-refs-list");

  // NOW
  const elGuardianMessagesBanner = $("guardian-messages-banner");
  const elDockCount = $("dock-count");
  const elActiveDockList = $("active-dock-list");
  const elInlineCrumbForm = $("inline-crumb-form");
  const elInlineCrumbInput = $("inline-crumb-input");
  const elInlineCrumbSkip = $("inline-crumb-skip");
  const elParkForm = $("park-thought-form");
  const elParkInput = $("park-thought-input");
  const elParkTierToggle = $("park-tier-toggle");
  const elNowPinnedRefStrip = $("now-pinned-ref-strip");
  const elNowPinnedRefContent = $("now-pinned-ref-content");
  const elDriftBanner = $("drift-banner");
  const elDriftTime = $("drift-time");
  const elDriftProgress = $("drift-progress");
  const elNowNotice = $("now-notice");
  const elMustWipBadge = $("must-wip-badge");
  const elMustWipWarning = $("must-wip-warning");
  const elTierMustList = $("tier-must-list");
  const elTryCountBadge = $("try-count-badge");
  const elTierTryList = $("tier-try-list");
  const elBetterCountBadge = $("better-count-badge");
  const elTierBetterList = $("tier-better-list");
  const elLaterList = $("later-list");
  const filterButtons = Array.from(document.querySelectorAll("[data-energy]"));
  const elGoalFilterRow = $("goal-filter-row");
  const elBtnAskHelp = $("btn-ask-help");
  const elHelpStatus = $("help-status");

  // CAL
  const elCalMonthLabel = $("cal-month-label");
  const elCalGrid = $("cal-grid");
  const elCalPreviewTitle = $("cal-preview-title");
  const elCalPreviewStats = $("cal-preview-stats");
  const elCalDayNote = $("cal-day-note");
  const elCalPreviewGoals = $("cal-preview-goals");
  const elCalPreviewList = $("cal-preview-list");

  // HUB
  const hubModeButtons = Array.from(document.querySelectorAll("[data-hub-mode]"));
  const hubModePanels = {
    order: $("hub-mode-order"),
    goals: $("hub-mode-goals"),
    templates: $("hub-mode-templates")
  };
  const elHubMustCount = $("hub-must-count");
  const elHubMustList = $("hub-must-list");
  const elHubTryCount = $("hub-try-count");
  const elHubTryList = $("hub-try-list");
  const elHubBetterCount = $("hub-better-count");
  const elHubBetterList = $("hub-better-list");
  const elGoalsList = $("goals-list");
  const elArchivedGoalsDrawer = $("archived-goals-drawer");
  const elArchivedGoalsList = $("archived-goals-list");
  const elTableTemplatesList = $("table-templates-list");
  const elDayTemplatesList = $("day-templates-list");

  // SETTINGS
  const elBodyDateLabel = $("body-date-label");
  const elWaterReadout = $("water-readout");
  const elWaterBarWrap = $("water-bar-wrap");
  const elWaterBar = $("water-bar");
  const elBtnWaterSub = $("btn-water-sub");
  const mealButtons = Array.from(document.querySelectorAll("[data-meal]"));
  const elMedsList = $("meds-list");
  const elDoneTodayBadge = $("done-today-badge");
  const elDoneTodayList = $("done-today-list");
  const elBtnWrapCarry = $("btn-wrap-carry");
  const elWrapUpStatus = $("wrapup-status");
  const elSyncUrl = $("sync-url");
  const elSyncSecret = $("sync-secret");
  const elChkDriveMedia = $("chk-drive-media");
  const elSyncStatus = $("sync-status");
  const elSyncGuardianSecret = $("sync-guardian-secret");
  const elGuardianLinkStatus = $("guardian-link-status");
  const elImportInput = $("import-file-input");
  const elBackupStatus = $("backup-status");

  // Guardian View
  const elGuardianView = $("guardian-view");
  const elGuardianUpdatedRel = $("guardian-updated-rel");
  const elBtnGuardianRefresh = $("btn-guardian-refresh");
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
  const elGSupportInput = $("g-support-input");
  const elBtnGuardianSend = $("btn-guardian-send");
  const elGSupportStatus = $("g-support-status");
  const supportKindButtons = Array.from(document.querySelectorAll("[data-support-kind]"));

  // Toast, Media Inputs & Dialogs
  const elUndoToast = $("undo-toast");
  const elUndoToastText = $("undo-toast-text");
  const elMediaFileInput = $("media-file-input");
  const elMediaCameraInput = $("media-camera-input");

  const dialogClock = $("dialog-clock");
  const elClockTitle = $("clock-dialog-title");
  const elClockMode24h = $("clock-mode-24h");
  const elClockToggleKbd = $("clock-toggle-kbd");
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
  const elClockDateWrap = $("clock-date-wrap");
  const elClockDateInput = $("clock-date-input");
  const clockDurBtns = Array.from(document.querySelectorAll("[data-dur]"));
  const clockPresetBtns = Array.from(document.querySelectorAll("[data-clock-preset]"));

  const dialogBlock = $("dialog-block");
  const formBlock = $("form-block");
  const elInputBlockTitle = $("input-block-title");
  const elBtnBlockClockOpen = $("btn-block-clock-open");
  const elInputBlockGoal = $("input-block-goal");
  const blockTierBtns = Array.from(document.querySelectorAll("[data-block-tier]"));
  const blockEnergyBtns = Array.from(document.querySelectorAll("[data-block-energy]"));

  const dialogTask = $("dialog-task");
  const formTask = $("form-task");
  const elDialogTaskTitle = $("dialog-task-title");
  const elDialogTaskNote = $("dialog-task-note");
  const elInputTaskTitle = $("input-task-title");
  const elBtnTaskClockOpen = $("btn-task-clock-open");
  const elInputTaskStep = $("input-task-step");
  const elInputTaskCue = $("input-task-cue");
  const elInputTaskTimer = $("input-task-timer");
  const elInputTaskGoal = $("input-task-goal");
  const taskTierBtns = Array.from(document.querySelectorAll("[data-task-tier]"));
  const taskEnergyBtns = Array.from(document.querySelectorAll("[data-task-energy]"));

  const dialogGoal = $("dialog-goal");
  const formGoal = $("form-goal");
  const elInputGoalTitle = $("input-goal-title");
  const elInputGoalDate = $("input-goal-date");
  const elBtnGoalClockOpen = $("btn-goal-clock-open");
  const goalColorBtns = Array.from(document.querySelectorAll("[data-goal-color]"));

  const dialogAddTable = $("dialog-add-table");
  const elTablePresetList = $("table-preset-list");
  const dialogDayTpl = $("dialog-day-tpl");
  const elDayTplPickerList = $("day-tpl-picker-list");
  const dialogMoveDate = $("dialog-move-date");
  const elInputMoveDate = $("input-move-date");
  const dialogPause = $("dialog-pause");
  const elInputBreadcrumb = $("input-breadcrumb");
  const dialogAddMed = $("dialog-add-med");
  const elInputMedName = $("input-med-name");
  const elInputMedCooldown = $("input-med-cooldown");

  const dialogSketch = $("dialog-sketch");
  const elSketchCanvas = $("sketch-canvas");
  const sketchCtx = elSketchCanvas.getContext("2d");
  const elSketchEraser = $("sketch-eraser");
  const sketchPenBtns = Array.from(document.querySelectorAll("[data-pen]"));

  const dialogLightbox = $("dialog-lightbox");
  const elLightboxImg = $("lightbox-img");
  const elLightboxCaption = $("lightbox-caption");
  const elLightboxPin = $("lightbox-pin");
  const elLightboxDownload = $("lightbox-download");

  const elSensoryOverlay = $("sensory-overlay");
  const elSensoryCue = $("sensory-cue");
  const elSensoryTime = $("sensory-time");
  const elSensoryProgress = $("sensory-progress");
  const elBtnBrownNoise = $("btn-brown-noise");

  // =========================================================================
  // Analog Clock-Face Time Picker (Pure JS + SVG)
  // =========================================================================
  function getClockStartHHMM() {
    return `${String(clockState.hour24).padStart(2, "0")}:${String(clockState.minute).padStart(2, "0")}`;
  }

  function renderClockPicker() {
    const isPm = clockState.hour24 >= 12;
    const h12 = clockState.hour24 % 12 === 0 ? 12 : clockState.hour24 % 12;
    elClockPickHour.textContent = String(clockState.is24h ? clockState.hour24 : h12).padStart(2, "0");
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
    if (clockState.kbdMode) elClockKbdInput.value = getClockStartHHMM();
    elClockDurationWrap.hidden = !clockState.showDuration;
    elClockDateWrap.hidden = !clockState.showDate;
    elClockRangeLabel.textContent = formatRangeText(getClockStartHHMM(), clockState.durationMin);
    clockDurBtns.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.dur) === clockState.durationMin)));

    const cx = 128;
    const cy = 128;
    const outerR = 92;
    const innerR = 60;
    const isInnerHour = clockState.step === "hour" && clockState.is24h && clockState.hour24 >= 12;
    const angleDeg = clockState.step === "hour" ? (clockState.hour24 % 12) * 30 : clockState.minute * 6;
    const radius = isInnerHour ? innerR : outerR;
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    const tx = cx + Math.cos(rad) * radius;
    const ty = cy + Math.sin(rad) * radius;
    elClockHandLine.setAttribute("x2", tx.toFixed(1));
    elClockHandLine.setAttribute("y2", ty.toFixed(1));
    elClockHandTip.setAttribute("cx", tx.toFixed(1));
    elClockHandTip.setAttribute("cy", ty.toFixed(1));
    elClockHandTip.setAttribute("r", isInnerHour ? "15" : "19");

    elClockMarkers.textContent = "";
    const addMarker = (label, deg, r, active, inner) => {
      const a = ((deg - 90) * Math.PI) / 180;
      const t = document.createElementNS(SVG_NS, "text");
      t.setAttribute("x", (cx + Math.cos(a) * r).toFixed(1));
      t.setAttribute("y", (cy + Math.sin(a) * r).toFixed(1));
      t.setAttribute("class", `clock-marker-text${inner ? " is-inner" : ""}${active ? " is-active" : ""}`);
      t.textContent = label;
      elClockMarkers.appendChild(t);
    };

    if (clockState.step === "hour") {
      for (let i = 0; i < 12; i += 1) {
        if (clockState.is24h) {
          addMarker(String(i).padStart(2, "0"), i * 30, outerR, clockState.hour24 === i, false);
          addMarker(String(i + 12), i * 30, innerR, clockState.hour24 === i + 12, true);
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
    const dist = Math.hypot(dx, dy) * (256 / rect.width);
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;
    if (clockState.step === "hour") {
      const slot = Math.round(deg / 30) % 12;
      clockState.hour24 = clockState.is24h ? (dist < 76 ? slot + 12 : slot) : clockState.hour24 >= 12 ? slot + 12 : slot;
    } else {
      clockState.minute = Math.round(deg / 6) % 60;
    }
    renderClockPicker();
  }

  function openClockPicker(opts = {}) {
    const parsed = parseHHMM(opts.startTime);
    if (parsed !== null) {
      clockState.hour24 = Math.floor(parsed / 60);
      clockState.minute = parsed % 60;
    } else {
      const d = new Date(Date.now() + 15 * 60000);
      clockState.hour24 = d.getHours();
      clockState.minute = (Math.round(d.getMinutes() / 5) * 5) % 60;
    }
    clockState.step = "hour";
    clockState.kbdMode = false;
    clockState.durationMin = opts.durationMin || 30;
    clockState.showDuration = opts.showDuration !== false;
    clockState.showDate = opts.showDate !== false;
    clockState.onConfirm = opts.onConfirm || null;
    elClockTitle.textContent = opts.title || "Set time";
    elClockDateInput.value = opts.date || selectedDate;
    renderClockPicker();
    dialogClock.showModal();
  }

  // =========================================================================
  // Sketch Pad & Lightbox
  // =========================================================================
  function clearSketchCanvas() {
    sketchCtx.fillStyle = "#0c0e12";
    sketchCtx.fillRect(0, 0, elSketchCanvas.width, elSketchCanvas.height);
    sketchState.history = [];
  }

  function openSketchPad(target) {
    mediaTarget = target;
    sketchState.eraser = false;
    elSketchEraser.setAttribute("aria-pressed", "false");
    clearSketchCanvas();
    dialogSketch.showModal();
  }

  function getSketchCoords(e) {
    const rect = elSketchCanvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * elSketchCanvas.width,
      y: ((e.clientY - rect.top) / rect.height) * elSketchCanvas.height
    };
  }

  elSketchCanvas.addEventListener("pointerdown", (e) => {
    sketchState.history.push(sketchCtx.getImageData(0, 0, elSketchCanvas.width, elSketchCanvas.height));
    if (sketchState.history.length > 12) sketchState.history.shift();
    sketchState.drawing = true;
    try { elSketchCanvas.setPointerCapture(e.pointerId); } catch {}
    const { x, y } = getSketchCoords(e);
    sketchCtx.beginPath();
    sketchCtx.moveTo(x, y);
  });
  elSketchCanvas.addEventListener("pointermove", (e) => {
    if (!sketchState.drawing) return;
    const { x, y } = getSketchCoords(e);
    sketchCtx.lineCap = "round";
    sketchCtx.lineJoin = "round";
    sketchCtx.strokeStyle = sketchState.eraser ? "#0c0e12" : sketchState.color;
    sketchCtx.lineWidth = sketchState.eraser ? 22 : 3.5;
    sketchCtx.lineTo(x, y);
    sketchCtx.stroke();
  });
  elSketchCanvas.addEventListener("pointerup", () => { sketchState.drawing = false; });
  elSketchCanvas.addEventListener("pointercancel", () => { sketchState.drawing = false; });

  async function attachMediaBlob(target, kind, blob, w, h, mime) {
    if (!target || !blob) return;
    const id = makeId("m");
    await saveMediaBlob(id, blob);
    const meta = {
      id,
      kind,
      mime: mime || blob.type || "image/jpeg",
      caption: "",
      w: w || 0,
      h: h || 0,
      sizeKb: Math.max(1, Math.round(blob.size / 1024)),
      driveFileId: null,
      createdAt: new Date().toISOString(),
      pinnedRef: false
    };

    const day = ensureDayMutable(selectedDate);
    const block = day.blocks.find((b) => b.id === target.blockId);
    if (!block) return;
    if (target.kind === "cell") {
      const tbl = block.tables.find((t) => t.id === target.tableId);
      const row = tbl && tbl.rows.find((r) => r.id === target.rowId);
      if (row) row.cells[target.colId] = id;
    } else {
      block.media.push(meta);
    }
    touchAndSave();
    renderAll();

    // Optional Drive upload hook
    if (syncConfig.driveMediaEnabled) {
      uploadMediaToDrive(meta, blob).then((fileId) => {
        if (fileId) {
          meta.driveFileId = fileId;
          touchAndSave();
        }
      });
    }
  }

  async function openLightbox(blockId, mediaMeta) {
    lightboxTarget = { blockId, mediaId: mediaMeta.id };
    elLightboxImg.classList.remove("is-zoomed");
    elLightboxCaption.value = mediaMeta.caption || "";
    elLightboxPin.textContent = mediaMeta.pinnedRef ? "Unpin Focus" : "Pin to Focus";
    const url = await getMediaUrl(mediaMeta);
    elLightboxImg.src = url;
    elLightboxDownload.href = url;
    elLightboxDownload.download = `${mediaMeta.id}.${mediaMeta.kind === "sketch" ? "png" : "jpg"}`;
    dialogLightbox.showModal();
  }

  // =========================================================================
  // Common Helpers
  // =========================================================================
  function showNowNotice(msg) {
    if (noticeTimerId) clearTimeout(noticeTimerId);
    elNowNotice.textContent = msg;
    elNowNotice.hidden = false;
    noticeTimerId = setTimeout(() => { elNowNotice.hidden = true; noticeTimerId = null; }, 3500);
  }

  function getGoalById(id) {
    return id ? state.goals.find((g) => g.id === id) || null : null;
  }

  function getNextOrder(day) {
    return day.tasks.length === 0 ? 0 : Math.max(...day.tasks.map((t) => t.order)) + 1;
  }

  function getEnergyBadgeClass(e) {
    return e === "low" ? "tag tag-sage" : e === "high" ? "tag tag-amber" : "tag tag-slate";
  }

  function getTableRollup(tbl) {
    const checkCol = tbl.columns.find((c) => c.type === "check");
    if (checkCol) {
      const done = tbl.rows.filter((r) => Boolean(r.cells[checkCol.id])).length;
      return `${done}/${tbl.rows.length}`;
    }
    return `${tbl.rows.length}r`;
  }

  function cycleTier(cur) {
    return TIER_ORDER[(TIER_ORDER.indexOf(cur) + 1) % TIER_ORDER.length];
  }

  function populateGoalSelect(el, selectedId) {
    el.textContent = "";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "No linked goal";
    el.appendChild(none);
    state.goals.filter((g) => !g.archived || g.id === selectedId).forEach((g) => {
      const o = document.createElement("option");
      o.value = g.id;
      o.textContent = g.title;
      el.appendChild(o);
    });
    el.value = selectedId || "";
  }

  // =========================================================================
  // Renderers
  // =========================================================================
  function renderDateRibbonAndSummary() {
    const today = getLocalToday();
    const isToday = selectedDate === today;
    elRibbonDateText.textContent = formatDateRibbon(selectedDate);
    elRibbonTodayTag.hidden = !isToday;
    elBtnBackToday.hidden = isToday;
    elDateRibbon.classList.toggle("is-other-day", !isToday);

    const day = getActiveDay();
    const activeMust = day.tasks.filter((t) => t.status === "active" && t.tier === "must").length;
    const doneToday = day.tasks.filter((t) => t.status === "done");
    const mustDone = Math.max(doneToday.filter((t) => t.tier === "must").length, day.dailyWins.mustDone || 0);
    const totalDone = Math.max(doneToday.length, day.dailyWins.totalDone || 0);
    const mustTotal = activeMust + mustDone;
    elSummaryMustLabel.textContent = `MUST ${mustDone}/${mustTotal}`;
    elSummaryMustBar.style.width = `${mustTotal > 0 ? Math.min(100, Math.round((mustDone / mustTotal) * 100)) : 0}%`;
    elSummaryDoneCount.textContent = `${totalDone} done`;
    elSummaryDayWon.hidden = !(mustTotal > 0 && activeMust === 0 && mustDone > 0);
  }

  // Render Mini-Table Editor inside an expanded block
  function renderMiniTable(block, tbl) {
    const card = document.createElement("div");
    card.className = "mini-table-card";

    const head = document.createElement("div");
    head.className = "section-head";
    const nameInput = document.createElement("input");
    nameInput.className = "mini-cell-input";
    nameInput.style.fontWeight = "600";
    nameInput.style.maxWidth = "180px";
    nameInput.value = tbl.name;
    nameInput.addEventListener("change", () => {
      tbl.name = nameInput.value.trim() || "Table";
      touchAndSave();
      renderDayTab();
    });
    const headBtns = document.createElement("div");
    headBtns.style.display = "flex";
    headBtns.style.gap = "4px";
    const addRowBtn = document.createElement("button");
    addRowBtn.type = "button"; addRowBtn.className = "btn-card"; addRowBtn.textContent = "+ Row";
    addRowBtn.addEventListener("click", () => {
      tbl.rows.push({ id: makeId("r"), cells: {} });
      touchAndSave(); renderDayTab();
    });
    const addColBtn = document.createElement("button");
    addColBtn.type = "button"; addColBtn.className = "btn-card"; addColBtn.textContent = "+ Col";
    addColBtn.addEventListener("click", () => {
      tbl.columns.push({ id: makeId("c"), name: `Col ${tbl.columns.length + 1}`, type: "text" });
      touchAndSave(); renderDayTab();
    });
    const saveTplBtn = document.createElement("button");
    saveTplBtn.type = "button"; saveTplBtn.className = "btn-card"; saveTplBtn.textContent = "Save Tpl";
    saveTplBtn.addEventListener("click", () => {
      state.tableTemplates.push({ id: makeId("tt"), name: tbl.name, columns: deepClone(tbl.columns), rows: deepClone(tbl.rows) });
      touchAndSave();
      showNowNotice("Table saved to Templates.");
    });
    const delTblBtn = document.createElement("button");
    delTblBtn.type = "button"; delTblBtn.className = "btn-card"; delTblBtn.textContent = "×";
    delTblBtn.setAttribute("aria-label", "Delete table");
    delTblBtn.addEventListener("click", () => {
      const snap = deepClone(tbl);
      const idx = block.tables.findIndex((x) => x.id === tbl.id);
      block.tables = block.tables.filter((x) => x.id !== tbl.id);
      touchAndSave();
      pushUndo(`Removed table "${snap.name}"`, () => block.tables.splice(idx, 0, snap));
      renderDayTab();
    });
    headBtns.append(addRowBtn, addColBtn, saveTplBtn, delTblBtn);
    head.append(nameInput, headBtns);
    card.appendChild(head);

    const scroll = document.createElement("div");
    scroll.className = "mini-table-scroll";
    const table = document.createElement("table");
    table.className = "mini-table";
    const thead = document.createElement("thead");
    const trHead = document.createElement("tr");
    tbl.columns.forEach((col) => {
      const th = document.createElement("th");
      const wrap = document.createElement("div");
      wrap.style.display = "flex"; wrap.style.gap = "3px"; wrap.style.alignItems = "center";
      const cn = document.createElement("input");
      cn.className = "mini-cell-input";
      cn.style.minWidth = "56px";
      cn.value = col.name;
      cn.addEventListener("change", () => { col.name = cn.value.trim() || "Col"; touchAndSave(); });
      const ts = document.createElement("select");
      ts.className = "mini-cell-input";
      ts.style.minWidth = "60px";
      ["text", "check", "number", "select", "time", "photo"].forEach((ty) => {
        const o = document.createElement("option"); o.value = ty; o.textContent = ty;
        if (col.type === ty) o.selected = true;
        ts.appendChild(o);
      });
      ts.addEventListener("change", () => { col.type = ts.value; touchAndSave(); renderDayTab(); });
      const dx = document.createElement("button");
      dx.type = "button"; dx.className = "btn-card"; dx.textContent = "×";
      dx.style.minHeight = "32px"; dx.style.padding = "2px 6px";
      dx.addEventListener("click", () => {
        tbl.columns = tbl.columns.filter((c) => c.id !== col.id);
        touchAndSave(); renderDayTab();
      });
      wrap.append(cn, ts, dx);
      th.appendChild(wrap);
      trHead.appendChild(th);
    });
    const thAct = document.createElement("th"); thAct.textContent = "";
    trHead.appendChild(thAct);
    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    tbl.rows.forEach((row) => {
      const tr = document.createElement("tr");
      tbl.columns.forEach((col) => {
        const td = document.createElement("td");
        const val = row.cells[col.id];
        if (col.type === "check") {
          const cb = document.createElement("input");
          cb.type = "checkbox"; cb.className = "mod-check"; cb.checked = Boolean(val);
          cb.addEventListener("change", () => { row.cells[col.id] = cb.checked; touchAndSave(); renderDayTab(); });
          td.appendChild(cb);
        } else if (col.type === "number") {
          const ni = document.createElement("input");
          ni.type = "number"; ni.className = "mini-cell-input"; ni.value = val ?? "";
          ni.addEventListener("change", () => { row.cells[col.id] = ni.value === "" ? "" : Number(ni.value); touchAndSave(); renderDayTab(); });
          td.appendChild(ni);
        } else if (col.type === "select") {
          const si = document.createElement("select");
          si.className = "mini-cell-input";
          (col.options && col.options.length ? col.options : ["Todo", "Doing", "Done"]).forEach((opt) => {
            const o = document.createElement("option"); o.value = opt; o.textContent = opt;
            if (val === opt) o.selected = true;
            si.appendChild(o);
          });
          si.addEventListener("change", () => { row.cells[col.id] = si.value; touchAndSave(); });
          td.appendChild(si);
        } else if (col.type === "time") {
          const tb = document.createElement("button");
          tb.type = "button"; tb.className = "btn-card btn-clock-pill";
          tb.textContent = val || "🕒";
          tb.addEventListener("click", () => {
            openClockPicker({
              title: `${tbl.name} time`,
              startTime: val || "09:00",
              showDuration: false, showDate: false,
              onConfirm: ({ startTime }) => { row.cells[col.id] = startTime || ""; touchAndSave(); renderDayTab(); }
            });
          });
          td.appendChild(tb);
        } else if (col.type === "photo") {
          const pb = document.createElement("button");
          pb.type = "button"; pb.className = "btn-card";
          pb.textContent = val ? "View" : "📷";
          pb.addEventListener("click", async () => {
            if (val) {
              const found = block.media.find((m) => m.id === val) || { id: val, kind: "image", mime: "image/jpeg", caption: "" };
              openLightbox(block.id, found);
            } else {
              mediaTarget = { kind: "cell", blockId: block.id, tableId: tbl.id, rowId: row.id, colId: col.id };
              elMediaFileInput.click();
            }
          });
          td.appendChild(pb);
        } else {
          const ti = document.createElement("input");
          ti.type = "text"; ti.className = "mini-cell-input"; ti.value = val ?? "";
          ti.addEventListener("change", () => { row.cells[col.id] = ti.value; touchAndSave(); });
          td.appendChild(ti);
        }
        tr.appendChild(td);
      });
      const tdAct = document.createElement("td");
      tdAct.style.whiteSpace = "nowrap";
      const dup = document.createElement("button");
      dup.type = "button"; dup.className = "btn-card"; dup.textContent = "⧉";
      dup.title = "Duplicate row";
      dup.addEventListener("click", () => {
        tbl.rows.push({ id: makeId("r"), cells: { ...row.cells } });
        touchAndSave(); renderDayTab();
      });
      const del = document.createElement("button");
      del.type = "button"; del.className = "btn-card"; del.textContent = "×";
      del.addEventListener("click", () => {
        const snap = deepClone(row);
        const idx = tbl.rows.findIndex((r) => r.id === row.id);
        tbl.rows = tbl.rows.filter((r) => r.id !== row.id);
        touchAndSave();
        pushUndo("Deleted row", () => tbl.rows.splice(idx, 0, snap));
        renderDayTab();
      });
      tdAct.append(dup, del);
      tr.appendChild(tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    scroll.appendChild(table);
    card.appendChild(scroll);

    // Inline roll-up footers (check X/Y done, number Sum/Avg)
    const footer = document.createElement("div");
    footer.className = "mini-table-footer";
    tbl.columns.forEach((col) => {
      if (col.type === "check") {
        const d = tbl.rows.filter((r) => Boolean(r.cells[col.id])).length;
        const s = document.createElement("span");
        s.textContent = `${col.name}: ${d}/${tbl.rows.length} done`;
        footer.appendChild(s);
      } else if (col.type === "number") {
        const nums = tbl.rows.map((r) => Number(r.cells[col.id])).filter((n) => Number.isFinite(n));
        if (nums.length > 0) {
          const sum = nums.reduce((a, b) => a + b, 0);
          const avg = sum / nums.length;
          const s = document.createElement("span");
          s.textContent = `${col.name}: Sum ${Number(sum.toFixed(1))} • Avg ${Number(avg.toFixed(1))}`;
          footer.appendChild(s);
        }
      }
    });
    if (footer.childNodes.length > 0) card.appendChild(footer);
    return card;
  }

  function renderBlockCard(block) {
    const card = document.createElement("article");
    card.className = `mod-block${block.done ? " is-done" : ""}`;
    card.dataset.tier = block.tier;
    card.tabIndex = 0;
    card.addEventListener("focus", () => { lastFocusedBlockId = block.id; });
    card.addEventListener("dragover", (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
        e.preventDefault();
        card.classList.add("is-drag-over");
      }
    });
    card.addEventListener("dragleave", () => card.classList.remove("is-drag-over"));
    card.addEventListener("drop", async (e) => {
      card.classList.remove("is-drag-over");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        lastFocusedBlockId = block.id;
        for (const f of Array.from(e.dataTransfer.files)) {
          if (f.type.startsWith("image/")) {
            const c = await compressImageFile(f);
            await attachMediaBlob({ kind: "block", blockId: block.id }, "image", c.blob, c.w, c.h, c.mime);
          }
        }
      }
    });

    const head = document.createElement("div");
    head.className = "mod-block-head";
    const check = document.createElement("input");
    check.type = "checkbox"; check.className = "mod-check"; check.checked = block.done;
    check.addEventListener("change", () => {
      ensureDayMutable(); block.done = check.checked; touchAndSave(); renderDayTab();
    });

    const main = document.createElement("div");
    main.className = "mod-block-main";
    const title = document.createElement("span");
    title.className = "mod-block-title";
    title.textContent = block.title;
    const meta = document.createElement("div");
    meta.className = "mod-block-meta";
    meta.appendChild(document.createTextNode(`${block.startTime}–${minutesToHHMM(parseStartMinutes(block.startTime) + block.durationMin)}`));
    if (block.tables.length > 0) {
      const chip = document.createElement("span"); chip.className = "rollup-chip";
      const summary = block.tables.map(getTableRollup).join(", ");
      chip.textContent = `Tables: ${block.tables.length} • ${summary}`;
      meta.appendChild(chip);
    }
    if (block.media.length > 0) {
      const chip = document.createElement("span"); chip.className = "rollup-chip";
      chip.textContent = `📎 ${block.media.length}`;
      meta.appendChild(chip);
    }
    main.append(title, meta);

    const expandBtn = document.createElement("button");
    expandBtn.type = "button"; expandBtn.className = "btn-card";
    expandBtn.textContent = block.collapsed ? "▾" : "▴";
    expandBtn.setAttribute("aria-label", block.collapsed ? "Expand block" : "Collapse block");
    expandBtn.addEventListener("click", () => {
      ensureDayMutable(); block.collapsed = !block.collapsed; lastFocusedBlockId = block.id; touchAndSave(); renderDayTab();
    });
    head.append(check, main, expandBtn);
    card.appendChild(head);

    const ctrls = document.createElement("div");
    ctrls.className = "mod-block-controls";
    const tmrBtn = document.createElement("button");
    tmrBtn.type = "button"; tmrBtn.className = "btn-card";
    if (block.started && block.timerEndAt) {
      const rem = Date.parse(block.timerEndAt) - Date.now();
      tmrBtn.textContent = rem > 0 ? `⏸ ${formatCountdown(rem)}` : "⏸ Done";
      activeTimerNodes.set(`blk_${block.id}`, tmrBtn);
    } else {
      tmrBtn.textContent = "▶ Start";
    }
    tmrBtn.addEventListener("click", () => {
      ensureDayMutable();
      if (block.started) { block.started = false; block.timerEndAt = null; }
      else { block.started = true; block.timerEndAt = new Date(Date.now() + block.durationMin * 60000).toISOString(); }
      touchAndSave(); renderDayTab();
    });
    const clkBtn = document.createElement("button");
    clkBtn.type = "button"; clkBtn.className = "btn-card btn-clock-pill has-time";
    clkBtn.textContent = `🕒 ${block.startTime}`;
    clkBtn.addEventListener("click", () => {
      openClockPicker({
        title: block.title.slice(0, 28),
        startTime: block.startTime,
        durationMin: block.durationMin,
        date: selectedDate,
        onConfirm: ({ startTime, durationMin }) => {
          if (startTime) {
            ensureDayMutable();
            block.startTime = startTime;
            block.durationMin = durationMin || block.durationMin;
            touchAndSave(); renderAll();
          }
        }
      });
    });
    const editBtn = document.createElement("button");
    editBtn.type = "button"; editBtn.className = "btn-card"; editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openBlockDialog({ editBlock: block }));
    ctrls.append(tmrBtn, clkBtn, editBtn);
    card.appendChild(ctrls);

    // Expanded panel: Notes, Linked Tasks, Links, Media Tray, Nestable Mini-Tables
    if (!block.collapsed) {
      const panel = document.createElement("div");
      panel.className = "mod-block-panel";

      const notes = document.createElement("textarea");
      notes.className = "input mod-notes";
      notes.placeholder = "Notes for this block...";
      notes.value = block.notes || "";
      notes.addEventListener("change", () => { ensureDayMutable(); block.notes = notes.value; touchAndSave(); });
      panel.appendChild(notes);

      // Media Toolbar + Tray
      const mBar = document.createElement("div");
      mBar.className = "media-toolbar";
      const camBtn = document.createElement("button");
      camBtn.type = "button"; camBtn.className = "btn-card"; camBtn.textContent = "📷 Camera";
      camBtn.addEventListener("click", () => { mediaTarget = { kind: "block", blockId: block.id }; elMediaCameraInput.click(); });
      const fileBtn = document.createElement("button");
      fileBtn.type = "button"; fileBtn.className = "btn-card"; fileBtn.textContent = "🖼 Photo";
      fileBtn.addEventListener("click", () => { mediaTarget = { kind: "block", blockId: block.id }; elMediaFileInput.click(); });
      const sketchBtn = document.createElement("button");
      sketchBtn.type = "button"; sketchBtn.className = "btn-card"; sketchBtn.textContent = "✎ Sketch";
      sketchBtn.addEventListener("click", () => openSketchPad({ kind: "block", blockId: block.id }));
      const tblBtn = document.createElement("button");
      tblBtn.type = "button"; tblBtn.className = "btn-card"; tblBtn.textContent = "+ Table";
      tblBtn.addEventListener("click", () => openAddTableDialog(block.id));
      const pinRefBtn = document.createElement("button");
      pinRefBtn.type = "button"; pinRefBtn.className = "btn-card btn-card-pin";
      pinRefBtn.setAttribute("aria-pressed", String(block.pinnedRef));
      pinRefBtn.textContent = block.pinnedRef ? "Ref Pinned" : "Pin Ref";
      pinRefBtn.addEventListener("click", () => { ensureDayMutable(); block.pinnedRef = !block.pinnedRef; touchAndSave(); renderAll(); });
      const delBtn = document.createElement("button");
      delBtn.type = "button"; delBtn.className = "btn-card"; delBtn.textContent = "Delete";
      delBtn.addEventListener("click", () => {
        const d = ensureDayMutable();
        const snap = deepClone(block);
        const idx = d.blocks.findIndex((b) => b.id === block.id);
        d.blocks = d.blocks.filter((b) => b.id !== block.id);
        touchAndSave();
        pushUndo(`Deleted block "${snap.title}"`, () => ensureDayMutable().blocks.splice(idx, 0, snap));
        renderAll();
      });
      mBar.append(camBtn, fileBtn, sketchBtn, tblBtn, pinRefBtn, delBtn);
      panel.appendChild(mBar);

      if (block.media.length > 0) {
        const tray = document.createElement("div");
        tray.className = "media-tray";
        block.media.forEach((meta) => {
          const btn = document.createElement("button");
          btn.type = "button"; btn.className = "media-thumb-btn";
          const img = document.createElement("img"); img.alt = meta.caption || meta.kind;
          getMediaUrl(meta).then((u) => { if (u) img.src = u; });
          btn.appendChild(img);
          btn.addEventListener("click", () => openLightbox(block.id, meta));
          tray.appendChild(btn);
        });
        panel.appendChild(tray);
      }

      block.tables.forEach((tbl) => panel.appendChild(renderMiniTable(block, tbl)));
      card.appendChild(panel);
    }

    return card;
  }

  function updateDayNowBeam() {
    if (selectedDate !== getLocalToday() || activeTab !== "day") {
      elDayNowBeam.hidden = true;
      return;
    }
    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();
    const startHour = state.uiPrefs.collapseQuietHours ? 6 : 0;
    if (curMin < startHour * 60) {
      elDayNowBeam.hidden = true;
      return;
    }
    const totalShownMin = (24 - startHour) * 60;
    const h = elDayTimelineGrid.offsetHeight;
    if (h <= 0) return;
    const topPx = 8 + ((curMin - startHour * 60) / totalShownMin) * h;
    elDayNowBeam.style.top = `${Math.round(topPx)}px`;
    elDayNowBeam.hidden = false;
  }

  function renderDayTab() {
    elBtnToggleQuiet.setAttribute("aria-pressed", String(state.uiPrefs.collapseQuietHours));
    elBtnToggleSplit.textContent = `${state.uiPrefs.hourSplitMin}m`;
    elBtnToggleSplit.setAttribute("aria-pressed", String(state.uiPrefs.hourSplitMin === 30));

    const day = getActiveDay();
    if (document.activeElement !== elDayQuickNote) elDayQuickNote.value = day.dayNote || "";

    elDayTimelineGrid.textContent = "";
    const startHour = state.uiPrefs.collapseQuietHours ? 6 : 0;
    const step = state.uiPrefs.hourSplitMin === 30 ? 30 : 60;

    for (let m = startHour * 60; m < 24 * 60; m += step) {
      const hhmm = minutesToHHMM(m);
      const nextM = m + step;
      const row = document.createElement("div");
      row.className = m < 6 * 60 ? "hour-row is-quiet" : "hour-row";

      const labelBtn = document.createElement("button");
      labelBtn.type = "button"; labelBtn.className = "hour-label-btn"; labelBtn.textContent = hhmm;
      labelBtn.addEventListener("click", () => openBlockDialog({ presetStart: hhmm }));

      const slot = document.createElement("div");
      slot.className = "hour-slot-content";

      const slotBlocks = day.blocks.filter((b) => {
        const bm = parseStartMinutes(b.startTime);
        return bm >= m && bm < nextM;
      });
      const slotTasks = day.tasks.filter((t) => {
        if (t.status !== "active" || !t.startTime) return false;
        const tm = parseStartMinutes(t.startTime);
        return tm >= m && tm < nextM;
      });

      slotBlocks.forEach((b) => slot.appendChild(renderBlockCard(b)));
      slotTasks.forEach((t) => {
        const pill = document.createElement("button");
        pill.type = "button"; pill.className = "btn-card btn-clock-pill has-time";
        pill.style.justifyContent = "flex-start";
        pill.textContent = `${t.startTime} • ${TIER_LABELS[t.tier]}: ${t.title}`;
        pill.addEventListener("click", () => openTaskDialog({ editTask: t }));
        slot.appendChild(pill);
      });

      if (slotBlocks.length === 0 && slotTasks.length === 0) {
        const tap = document.createElement("button");
        tap.type = "button"; tap.className = "hour-empty-tap"; tap.textContent = `+ Block at ${hhmm}`;
        tap.addEventListener("click", () => openBlockDialog({ presetStart: hhmm }));
        slot.appendChild(tap);
      }
      row.append(labelBtn, slot);
      elDayTimelineGrid.appendChild(row);
    }

    // Pinned References on side column
    const pinnedRefs = [];
    day.blocks.forEach((b) => {
      if (b.pinnedRef) pinnedRefs.push({ type: "block", block: b });
      b.media.forEach((m) => { if (m.pinnedRef) pinnedRefs.push({ type: "media", block: b, media: m }); });
    });
    elDayPinnedRefsCount.textContent = String(pinnedRefs.length);
    elDayPinnedRefsList.textContent = "";
    if (pinnedRefs.length === 0) {
      const e = document.createElement("p"); e.className = "empty-line"; e.textContent = "Pin any photo, sketch, or block to keep it beside focus.";
      elDayPinnedRefsList.appendChild(e);
    } else {
      pinnedRefs.forEach((ref) => {
        if (ref.type === "media") {
          const img = document.createElement("img"); img.className = "pinned-ref-thumb";
          getMediaUrl(ref.media).then((u) => { if (u) img.src = u; });
          img.addEventListener("click", () => openLightbox(ref.block.id, ref.media));
          elDayPinnedRefsList.appendChild(img);
        } else {
          const d = document.createElement("div"); d.className = "later-item";
          const s = document.createElement("span"); s.className = "later-item-title";
          s.textContent = `${ref.block.title} (${ref.block.tables.length} tables)`;
          d.appendChild(s);
          elDayPinnedRefsList.appendChild(d);
        }
      });
    }

    requestAnimationFrame(updateDayNowBeam);
  }

  function createTaskCard(task, opts = {}) {
    const { orderIndex = null, showOrderControls = false, tierItems = null } = opts;
    const card = document.createElement("article");
    card.className = `task-card${task.started ? " is-started" : focusedTaskId === task.id ? " is-focused" : ""}`;
    if (showOrderControls) {
      card.draggable = true;
      card.addEventListener("dragstart", () => { draggedTaskId = task.id; card.classList.add("is-dragging"); });
      card.addEventListener("dragend", () => { draggedTaskId = null; card.classList.remove("is-dragging"); });
      card.addEventListener("dragover", (e) => { if (draggedTaskId && draggedTaskId !== task.id) e.preventDefault(); });
      card.addEventListener("drop", (e) => {
        if (!draggedTaskId || draggedTaskId === task.id) return;
        e.preventDefault(); e.stopPropagation();
        reorderTaskInDay(draggedTaskId, task.tier, task.id);
      });
    }

    const head = document.createElement("div"); head.className = "task-card-head";
    const tw = document.createElement("div"); tw.className = "task-title-wrap";
    if (orderIndex !== null) {
      const b = document.createElement("span"); b.className = "order-badge"; b.textContent = `#${orderIndex + 1}`;
      tw.appendChild(b);
    }
    const title = document.createElement("h3"); title.className = "task-card-title"; title.textContent = task.title;
    tw.appendChild(title);
    const tierBtn = document.createElement("button");
    tierBtn.type = "button"; tierBtn.className = "btn-card btn-tier-cycle"; tierBtn.dataset.tier = task.tier;
    tierBtn.textContent = TIER_LABELS[task.tier];
    tierBtn.addEventListener("click", () => { ensureDayMutable(); task.tier = cycleTier(task.tier); touchAndSave(); renderAll(); });
    head.append(tw, tierBtn);
    card.appendChild(head);

    const pills = document.createElement("div"); pills.className = "task-meta-pills";
    const eTag = document.createElement("span"); eTag.className = getEnergyBadgeClass(task.energy); eTag.textContent = ENERGY_LABELS[task.energy];
    pills.appendChild(eTag);
    if (task.whenCue) { const c = document.createElement("span"); c.className = "tag"; c.textContent = task.whenCue; pills.appendChild(c); }
    const g = getGoalById(task.goalId);
    if (g) {
      const gt = document.createElement("span"); gt.className = "tag";
      const d = document.createElement("span"); d.className = "tier-dot"; d.style.background = g.color;
      gt.append(d, document.createTextNode(g.title)); pills.appendChild(gt);
    }
    card.appendChild(pills);

    if (task.firstStep) { const p = document.createElement("p"); p.className = "task-detail-line"; p.textContent = `2m start: ${task.firstStep}`; card.appendChild(p); }
    if (task.breadcrumb) { const p = document.createElement("p"); p.className = "task-detail-line task-detail-crumb"; p.textContent = `Left off: ${task.breadcrumb}`; card.appendChild(p); }

    if (!showOrderControls && task.started && task.timerEndAt) {
      const row = document.createElement("div"); row.className = "task-card-timer";
      const lbl = document.createElement("span"); lbl.className = "eyebrow eyebrow-muted"; lbl.textContent = "Window";
      const ts = document.createElement("span"); ts.className = "timer-text";
      const rem = Date.parse(task.timerEndAt) - Date.now();
      ts.textContent = rem > 0 ? formatCountdown(rem) : "Complete";
      row.append(lbl, ts); card.appendChild(row);
      activeTimerNodes.set(`tsk_${task.id}`, ts);
    }

    const acts = document.createElement("div"); acts.className = "task-card-actions";
    if (showOrderControls) {
      const up = document.createElement("button"); up.type = "button"; up.className = "btn-card btn-order-arrow"; up.textContent = "↑";
      up.disabled = orderIndex === 0;
      up.addEventListener("click", () => moveTaskOrder(task.id, task.tier, -1));
      const dn = document.createElement("button"); dn.type = "button"; dn.className = "btn-card btn-order-arrow"; dn.textContent = "↓";
      dn.disabled = tierItems ? orderIndex === tierItems.length - 1 : false;
      dn.addEventListener("click", () => moveTaskOrder(task.id, task.tier, 1));
      acts.append(up, dn);
    } else {
      const pBtn = document.createElement("button"); pBtn.type = "button"; pBtn.className = "btn-card btn-card-primary";
      pBtn.textContent = task.started ? "Done" : "Start";
      pBtn.addEventListener("click", () => (task.started ? completeTask(task) : startTask(task)));
      const pauseBtn = document.createElement("button"); pauseBtn.type = "button"; pauseBtn.className = "btn-card"; pauseBtn.textContent = "Pause";
      pauseBtn.addEventListener("click", () => { pauseDialogTaskId = task.id; elInputBreadcrumb.value = task.breadcrumb || ""; dialogPause.showModal(); elInputBreadcrumb.focus(); });
      const pinBtn = document.createElement("button"); pinBtn.type = "button"; pinBtn.className = "btn-card btn-card-pin";
      pinBtn.setAttribute("aria-pressed", String(task.pinned)); pinBtn.textContent = task.pinned ? "Pinned" : "Pin";
      pinBtn.addEventListener("click", () => {
        const d = ensureDayMutable();
        if (!task.pinned && d.tasks.filter((t) => t.status === "active" && t.pinned).length >= MAX_PINNED_THREADS) {
          showNowNotice("Unpin a thread first (max 3)."); return;
        }
        task.pinned = !task.pinned; touchAndSave(); renderNowTab();
      });
      acts.append(pBtn, pauseBtn, pinBtn);
    }

    const clk = document.createElement("button"); clk.type = "button";
    clk.className = task.startTime ? "btn-card btn-clock-pill has-time" : "btn-card btn-clock-pill";
    clk.textContent = task.startTime ? `🕒 ${task.startTime}` : "🕒";
    clk.addEventListener("click", () => {
      openClockPicker({
        title: task.title.slice(0, 28),
        startTime: task.startTime,
        durationMin: task.durationMin || 30,
        date: selectedDate,
        onConfirm: ({ date, startTime, durationMin }) => {
          const targetDate = date || selectedDate;
          if (targetDate !== selectedDate) moveTaskToDate(task.id, targetDate);
          const d = ensureDayMutable(targetDate);
          const ref = d.tasks.find((t) => t.id === task.id);
          if (ref) {
            ref.startTime = startTime || null;
            ref.durationMin = startTime ? durationMin || 30 : null;
          }
          touchAndSave(); renderAll();
        }
      });
    });
    const mvBtn = document.createElement("button"); mvBtn.type = "button"; mvBtn.className = "btn-card"; mvBtn.textContent = "Move";
    mvBtn.addEventListener("click", () => { moveDialogTaskId = task.id; elInputMoveDate.value = shiftDateKey(selectedDate, 1); dialogMoveDate.showModal(); });
    const edBtn = document.createElement("button"); edBtn.type = "button"; edBtn.className = "btn-card"; edBtn.textContent = "Edit";
    edBtn.addEventListener("click", () => openTaskDialog({ editTask: task }));
    acts.append(clk, mvBtn, edBtn);
    card.appendChild(acts);
    return card;
  }

  function startTask(task) {
    const day = ensureDayMutable();
    day.tasks.forEach((o) => { if (o.id !== task.id && o.started) { o.started = false; o.timerEndAt = null; } });
    task.started = true; focusedTaskId = task.id;
    if (task.timerDurationMin && !task.timerEndAt) task.timerEndAt = new Date(Date.now() + task.timerDurationMin * 60000).toISOString();
    touchAndSave(); renderAll();
  }

  function completeTask(task) {
    const day = ensureDayMutable();
    task.status = "done"; task.started = false; task.pinned = false; task.timerEndAt = null;
    task.completedAt = new Date().toISOString();
    day.dailyWins.totalDone = (day.dailyWins.totalDone || 0) + 1;
    if (task.tier === "must") day.dailyWins.mustDone = (day.dailyWins.mustDone || 0) + 1;
    if (focusedTaskId === task.id) focusedTaskId = null;
    touchAndSave();
    pushUndo(`Done: ${task.title.slice(0, 24)}`, () => undoTask(task.id));
    renderAll();
  }

  function undoTask(taskId) {
    const day = getActiveDay();
    const task = day.tasks.find((t) => t.id === taskId);
    if (!task || task.status !== "done") return;
    task.status = "active"; task.completedAt = null;
    day.dailyWins.totalDone = Math.max(0, (day.dailyWins.totalDone || 0) - 1);
    if (task.tier === "must") day.dailyWins.mustDone = Math.max(0, (day.dailyWins.mustDone || 0) - 1);
    touchAndSave(); renderAll();
  }

  function moveTaskToDate(taskId, targetDateKey) {
    if (!targetDateKey || targetDateKey === selectedDate) return;
    const fromDay = ensureDayMutable(selectedDate);
    const idx = fromDay.tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) return;
    const [task] = fromDay.tasks.splice(idx, 1);
    task.started = false; task.pinned = false; task.timerEndAt = null;
    const toDay = ensureDayMutable(targetDateKey);
    task.order = getNextOrder(toDay);
    toDay.tasks.push(task);
    touchAndSave();
    renderAll();
  }

  function moveTaskOrder(taskId, tier, dir) {
    const d = ensureDayMutable();
    const list = d.tasks.filter((t) => t.status === "active" && t.tier === tier).sort((a, b) => a.order - b.order);
    const i = list.findIndex((t) => t.id === taskId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    list.forEach((t, k) => { t.order = k * 10; });
    const tmp = list[i].order; list[i].order = list[j].order; list[j].order = tmp;
    touchAndSave(); renderAll();
  }

  function reorderTaskInDay(dragId, targetTier, beforeId) {
    const d = ensureDayMutable();
    const dragged = d.tasks.find((t) => t.id === dragId && t.status === "active");
    if (!dragged) return;
    dragged.tier = targetTier;
    const list = d.tasks.filter((t) => t.status === "active" && t.tier === targetTier && t.id !== dragId).sort((a, b) => a.order - b.order);
    const idx = beforeId ? list.findIndex((t) => t.id === beforeId) : -1;
    if (idx >= 0) list.splice(idx, 0, dragged); else list.push(dragged);
    const base = TIER_ORDER.indexOf(targetTier) * 10000;
    list.forEach((t, i) => { t.order = base + i * 10; });
    touchAndSave(); renderAll();
  }

  function renderNowTab() {
    activeTimerNodes.clear();
    const day = getActiveDay();

    // 3-slot Active Threads Dock
    const pinned = day.tasks.filter((t) => t.status === "active" && t.pinned).sort((a, b) => a.order - b.order).slice(0, MAX_PINNED_THREADS);
    elDockCount.textContent = `${pinned.length} / ${MAX_PINNED_THREADS}`;
    elActiveDockList.textContent = "";
    for (let i = 0; i < MAX_PINNED_THREADS; i += 1) {
      const t = pinned[i];
      if (!t) {
        const s = document.createElement("div"); s.className = "dock-slot dock-slot-empty";
        s.textContent = i === 0 && pinned.length === 0 ? "Pin a task" : "Open slot";
        elActiveDockList.appendChild(s); continue;
      }
      const b = document.createElement("button"); b.type = "button";
      b.className = `dock-slot${t.started ? " is-running" : focusedTaskId === t.id ? " is-current" : ""}`;
      b.addEventListener("click", () => {
        const prev = day.tasks.find((x) => x.status === "active" && x.started && x.id !== t.id);
        if (prev) { ensureDayMutable(); prev.started = false; prev.timerEndAt = null; touchAndSave(); }
        focusedTaskId = t.id;
        if (prev) {
          inlineCrumbTaskId = prev.id;
          elInlineCrumbInput.value = prev.breadcrumb || "";
          elInlineCrumbInput.placeholder = `Left off at (${prev.title.slice(0, 22)})...`;
          elInlineCrumbForm.hidden = false;
          renderNowTab();
          elInlineCrumbInput.focus();
        } else renderNowTab();
      });
      const ti = document.createElement("span"); ti.className = "dock-slot-title"; ti.textContent = t.title;
      const mt = document.createElement("span"); mt.className = "dock-slot-meta";
      const dot = document.createElement("span"); dot.className = `tier-dot dot-${t.tier}`;
      mt.append(dot, document.createTextNode(t.started ? "Active" : TIER_LABELS[t.tier]));
      b.append(ti, mt); elActiveDockList.appendChild(b);
    }
    elInlineCrumbForm.hidden = !inlineCrumbTaskId;

    // Pinned References Strip
    const pinnedRefs = [];
    day.blocks.forEach((b) => {
      if (b.pinnedRef) pinnedRefs.push({ type: "block", block: b });
      b.media.forEach((m) => { if (m.pinnedRef) pinnedRefs.push({ type: "media", block: b, media: m }); });
    });
    elNowPinnedRefStrip.hidden = pinnedRefs.length === 0;
    elNowPinnedRefContent.textContent = "";
    pinnedRefs.forEach((ref) => {
      if (ref.type === "media") {
        const img = document.createElement("img"); img.className = "pinned-ref-thumb";
        getMediaUrl(ref.media).then((u) => { if (u) img.src = u; });
        img.addEventListener("click", () => openLightbox(ref.block.id, ref.media));
        elNowPinnedRefContent.appendChild(img);
      } else {
        const d = document.createElement("div"); d.className = "later-item";
        d.textContent = `${ref.block.title}${ref.block.notes ? ` — ${ref.block.notes.slice(0, 60)}` : ""}`;
        elNowPinnedRefContent.appendChild(d);
      }
    });

    // Filters
    filterButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.energy === energyFilter)));
    const activeGoals = state.goals.filter((g) => !g.archived);
    elGoalFilterRow.textContent = "";
    elGoalFilterRow.hidden = activeGoals.length === 0;
    if (activeGoals.length > 0) {
      const ab = document.createElement("button"); ab.type = "button"; ab.className = "goal-chip"; ab.textContent = "All goals";
      ab.setAttribute("aria-pressed", String(goalFilter === "all"));
      ab.addEventListener("click", () => { goalFilter = "all"; renderNowTab(); });
      elGoalFilterRow.appendChild(ab);
      activeGoals.forEach((g) => {
        const c = document.createElement("button"); c.type = "button"; c.className = "goal-chip";
        c.setAttribute("aria-pressed", String(goalFilter === g.id));
        const d = document.createElement("span"); d.className = "tier-dot"; d.style.background = g.color;
        c.append(d, document.createTextNode(g.title));
        c.addEventListener("click", () => { goalFilter = g.id; renderNowTab(); });
        elGoalFilterRow.appendChild(c);
      });
    }

    const filtered = day.tasks
      .filter((t) => t.status === "active")
      .filter((t) => energyFilter === "all" || t.energy === energyFilter)
      .filter((t) => goalFilter === "all" || t.goalId === goalFilter)
      .sort((a, b) => a.order - b.order);

    const totalMust = day.tasks.filter((t) => t.status === "active" && t.tier === "must").length;
    elMustWipBadge.textContent = `${totalMust} / ${MUST_WIP_LIMIT}`;
    elMustWipWarning.hidden = totalMust <= MUST_WIP_LIMIT;
    const tryList = filtered.filter((t) => t.tier === "try");
    const betterList = filtered.filter((t) => t.tier === "better");
    elTryCountBadge.textContent = String(tryList.length);
    elBetterCountBadge.textContent = String(betterList.length);

    const fill = (el, items, empty) => {
      el.textContent = "";
      if (items.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = empty; el.appendChild(p); return; }
      items.forEach((t) => el.appendChild(createTaskCard(t)));
    };
    fill(elTierMustList, filtered.filter((t) => t.tier === "must"), "No MUST tasks for this day.");
    fill(elTierTryList, tryList, "No TRY TO tasks queued.");
    fill(elTierBetterList, betterList, "Nothing parked in BETTER IF.");

    const later = day.tasks.filter((t) => t.status === "later").sort((a, b) => a.order - b.order);
    elLaterList.textContent = "";
    if (later.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "Nothing parked in Later."; elLaterList.appendChild(p); }
    else later.forEach((t) => {
      const row = document.createElement("div"); row.className = "later-item";
      const sp = document.createElement("span"); sp.className = "later-item-title"; sp.textContent = t.title;
      const bb = document.createElement("button"); bb.type = "button"; bb.className = "btn btn-quiet btn-compact"; bb.textContent = "Bring back";
      bb.addEventListener("click", () => { ensureDayMutable(); t.status = "active"; t.order = getNextOrder(ensureDayMutable()); touchAndSave(); renderAll(); });
      row.append(sp, bb); elLaterList.appendChild(row);
    });
  }

  function renderCalTab() {
    elCalMonthLabel.textContent = formatMonthLabel(calYear, calMonth);
    const first = new Date(calYear, calMonth, 1);
    const startOff = first.getDay();
    const totalDays = new Date(calYear, calMonth + 1, 0).getDate();
    const cells = Math.ceil((startOff + totalDays) / 7) * 7;
    const today = getLocalToday();

    elCalGrid.textContent = "";
    for (let i = 0; i < cells; i += 1) {
      const cd = new Date(calYear, calMonth, 1 - startOff + i);
      const key = getLocalDateKey(cd);
      const outside = cd.getMonth() !== calMonth;
      const btn = document.createElement("button"); btn.type = "button";
      btn.className = `cal-day${outside ? " is-outside" : ""}${key === today ? " is-today" : ""}${key === selectedDate ? " is-selected" : ""}`;
      btn.addEventListener("click", () => {
        const now = Date.now();
        const isDouble = lastCalTapKey === key && now - lastCalTapMs < 400;
        lastCalTapKey = key; lastCalTapMs = now;
        selectedDate = key;
        if (outside) { calYear = cd.getFullYear(); calMonth = cd.getMonth(); }
        focusedTaskId = null; inlineCrumbTaskId = null;
        if (isDouble) switchTab("day");
        else renderAll();
      });
      const n = document.createElement("span"); n.textContent = String(cd.getDate());
      btn.appendChild(n);

      const dObj = state.days[key];
      const hasMust = Boolean(dObj && (dObj.tasks.some((t) => t.status === "active" && t.tier === "must") || dObj.blocks.some((b) => !b.done && b.tier === "must")));
      const hasBlk = Boolean(dObj && dObj.blocks.length > 0);
      const hasGoalOrWin = state.goals.some((g) => !g.archived && g.targetDate === key) || Boolean(dObj && dObj.dailyWins && dObj.dailyWins.totalDone > 0);
      const dots = document.createElement("span"); dots.className = "cal-dots";
      if (hasMust) { const d = document.createElement("span"); d.className = "cal-dot dot-must"; dots.appendChild(d); }
      if (hasBlk) { const d = document.createElement("span"); d.className = "cal-dot dot-try"; dots.appendChild(d); }
      if (hasGoalOrWin) { const d = document.createElement("span"); d.className = "cal-dot dot-better"; dots.appendChild(d); }
      btn.appendChild(dots);
      elCalGrid.appendChild(btn);
    }

    // Preview Card for selectedDate (lazy — does not mutate state.days!)
    const day = getActiveDay();
    elCalPreviewTitle.textContent = formatDateRibbon(selectedDate);
    if (document.activeElement !== elCalDayNote) elCalDayNote.value = day.dayNote || "";

    const activeMust = day.tasks.filter((t) => t.status === "active" && t.tier === "must").length;
    const doneCount = Math.max(day.tasks.filter((t) => t.status === "done").length, day.dailyWins.totalDone || 0);
    const mealsDone = MEAL_KEYS.filter((k) => day.body.meals[k]).length;
    elCalPreviewStats.textContent = "";
    [`MUST ${activeMust} open`, `${doneCount} done`, `${day.blocks.length} blocks`, `${day.body.waterMl} mL`, `${mealsDone}/4 meals`].forEach((txt) => {
      const sp = document.createElement("span"); sp.className = "tag"; sp.textContent = txt;
      elCalPreviewStats.appendChild(sp);
    });

    const dayGoals = state.goals.filter((g) => !g.archived && g.targetDate === selectedDate);
    elCalPreviewGoals.textContent = "";
    elCalPreviewGoals.hidden = dayGoals.length === 0;
    dayGoals.forEach((g) => {
      const d = document.createElement("div"); d.className = "later-item"; d.style.borderLeft = `3px solid ${g.color}`;
      d.textContent = `Goal due: ${g.title}${g.targetTime ? ` (${g.targetTime})` : ""}`;
      elCalPreviewGoals.appendChild(d);
    });

    elCalPreviewList.textContent = "";
    const items = [
      ...day.blocks.map((b) => ({ label: `${b.startTime} · ${b.title}`, meta: "Block" })),
      ...day.tasks.filter((t) => t.status === "active").map((t) => ({ label: `${t.startTime ? `${t.startTime} · ` : ""}${t.title}`, meta: TIER_LABELS[t.tier] }))
    ];
    if (items.length === 0) {
      const e = document.createElement("p"); e.className = "empty-line"; e.textContent = "Nothing saved on this date yet.";
      elCalPreviewList.appendChild(e);
    } else {
      items.slice(0, 8).forEach((it) => {
        const r = document.createElement("div"); r.className = "later-item";
        const l = document.createElement("span"); l.className = "later-item-title"; l.textContent = it.label;
        const m = document.createElement("span"); m.className = "tag tag-muted"; m.textContent = it.meta;
        r.append(l, m); elCalPreviewList.appendChild(r);
      });
    }
  }

  function renderHubTab() {
    hubModeButtons.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.hubMode === hubMode)));
    Object.entries(hubModePanels).forEach(([k, p]) => { p.hidden = k !== hubMode; });
    const day = getActiveDay();

    if (hubMode === "order") {
      const active = day.tasks.filter((t) => t.status === "active").sort((a, b) => a.order - b.order);
      const groups = { must: active.filter((t) => t.tier === "must"), try: active.filter((t) => t.tier === "try"), better: active.filter((t) => t.tier === "better") };
      elHubMustCount.textContent = String(groups.must.length);
      elHubTryCount.textContent = String(groups.try.length);
      elHubBetterCount.textContent = String(groups.better.length);
      [[elHubMustList, groups.must], [elHubTryList, groups.try], [elHubBetterList, groups.better]].forEach(([el, arr]) => {
        el.textContent = "";
        if (arr.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "No tasks in this tier."; el.appendChild(p); return; }
        arr.forEach((t, idx) => el.appendChild(createTaskCard(t, { orderIndex: idx, showOrderControls: true, tierItems: arr })));
      });
    } else if (hubMode === "goals") {
      // Cross-day goal progress across ALL days in state.days
      const allTasksWithDay = [];
      Object.entries(state.days).forEach(([dk, d]) => {
        d.tasks.forEach((t) => allTasksWithDay.push({ dateKey: dk, task: t }));
      });
      const renderGoalCard = (g) => {
        const linked = allTasksWithDay.filter((x) => x.task.goalId === g.id);
        const done = linked.filter((x) => x.task.status === "done").length;
        const pct = linked.length > 0 ? Math.min(100, Math.round((done / linked.length) * 100)) : 0;
        const card = document.createElement("article"); card.className = "goal-card"; card.style.setProperty("--goal-color", g.color);
        const head = document.createElement("div"); head.className = "goal-head";
        const ti = document.createElement("h3"); ti.className = "goal-title"; ti.textContent = g.title;
        const mt = document.createElement("span"); mt.className = "goal-meta";
        mt.textContent = `${done}/${linked.length}${g.targetDate ? ` · ${g.targetDate}` : ""}${g.targetTime ? ` ${g.targetTime}` : ""}`;
        head.append(ti, mt); card.appendChild(head);
        const tr = document.createElement("div"); tr.className = "progress-track";
        const fl = document.createElement("div"); fl.className = "progress-fill"; fl.style.width = `${pct}%`; fl.style.background = g.color;
        tr.appendChild(fl); card.appendChild(tr);

        if (linked.length > 0) {
          const sub = document.createElement("div"); sub.className = "goal-task-sublist";
          linked.slice(0, 8).forEach(({ dateKey, task }) => {
            const r = document.createElement("div"); r.className = `goal-subtask-row${task.status === "done" ? " is-done" : ""}`;
            const l = document.createElement("span"); l.textContent = `${task.title}`;
            const b = document.createElement("span"); b.className = "tag tag-muted"; b.textContent = dateKey === getLocalToday() ? "Today" : dateKey.slice(5);
            r.append(l, b); sub.appendChild(r);
          });
          card.appendChild(sub);
        }
        const acts = document.createElement("div"); acts.className = "goal-actions";
        if (!g.archived) {
          const ab = document.createElement("button"); ab.type = "button"; ab.className = "btn-card"; ab.textContent = "+ Add task to goal";
          ab.addEventListener("click", () => openTaskDialog({ presetGoalId: g.id }));
          acts.appendChild(ab);
        }
        const ed = document.createElement("button"); ed.type = "button"; ed.className = "btn-card"; ed.textContent = "Edit";
        ed.addEventListener("click", () => openGoalDialog(g));
        const ar = document.createElement("button"); ar.type = "button"; ar.className = "btn-card"; ar.textContent = g.archived ? "Restore" : "Archive";
        ar.addEventListener("click", () => { g.archived = !g.archived; touchAndSave(); renderAll(); });
        acts.append(ed, ar); card.appendChild(acts);
        return card;
      };
      const act = state.goals.filter((g) => !g.archived);
      const arc = state.goals.filter((g) => g.archived);
      elGoalsList.textContent = "";
      if (act.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "No shared goals yet."; elGoalsList.appendChild(p); }
      else act.forEach((g) => elGoalsList.appendChild(renderGoalCard(g)));
      elArchivedGoalsDrawer.hidden = arc.length === 0;
      elArchivedGoalsList.textContent = "";
      arc.forEach((g) => elArchivedGoalsList.appendChild(renderGoalCard(g)));
    } else {
      elTableTemplatesList.textContent = "";
      if (state.tableTemplates.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "Save any block mini-table as a reusable template."; elTableTemplatesList.appendChild(p); }
      else state.tableTemplates.forEach((tt) => {
        const r = document.createElement("div"); r.className = "later-item";
        const l = document.createElement("span"); l.className = "later-item-title"; l.textContent = `${tt.name} (${tt.columns.length} cols)`;
        const del = document.createElement("button"); del.type = "button"; del.className = "btn-card"; del.textContent = "Delete";
        del.addEventListener("click", () => { state.tableTemplates = state.tableTemplates.filter((x) => x.id !== tt.id); touchAndSave(); renderHubTab(); });
        r.append(l, del); elTableTemplatesList.appendChild(r);
      });

      elDayTemplatesList.textContent = "";
      if (state.dayTemplates.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "Save current day's blocks to stamp onto future dates."; elDayTemplatesList.appendChild(p); }
      else state.dayTemplates.forEach((dt) => {
        const r = document.createElement("div"); r.className = "later-item";
        const l = document.createElement("span"); l.className = "later-item-title"; l.textContent = `${dt.name} (${dt.blocks.length} blocks)`;
        const btns = document.createElement("div"); btns.style.display = "flex"; btns.style.gap = "5px";
        const st = document.createElement("button"); st.type = "button"; st.className = "btn-card"; st.textContent = "Stamp";
        st.addEventListener("click", () => { stampDayTemplate(dt); renderAll(); switchTab("day"); });
        const del = document.createElement("button"); del.type = "button"; del.className = "btn-card"; del.textContent = "Delete";
        del.addEventListener("click", () => { state.dayTemplates = state.dayTemplates.filter((x) => x.id !== dt.id); touchAndSave(); renderHubTab(); });
        btns.append(st, del); r.append(l, btns); elDayTemplatesList.appendChild(r);
      });
    }
  }

  function renderSettingsTab() {
    const day = getActiveDay();
    elBodyDateLabel.textContent = selectedDate === getLocalToday() ? "Today" : selectedDate;
    const goalMl = day.body.waterGoalMl || DEFAULT_WATER_GOAL_ML;
    elWaterReadout.textContent = `${day.body.waterMl} / ${goalMl} mL`;
    elWaterBarWrap.setAttribute("aria-valuemax", String(goalMl));
    elWaterBarWrap.setAttribute("aria-valuenow", String(Math.min(day.body.waterMl, goalMl)));
    elWaterBar.style.width = `${Math.min(100, Math.round((day.body.waterMl / goalMl) * 100))}%`;
    elBtnWaterSub.disabled = day.body.waterMl <= 0;

    mealButtons.forEach((b) => b.setAttribute("aria-pressed", String(Boolean(day.body.meals[b.dataset.meal]))));

    const nowMs = Date.now();
    elMedsList.textContent = "";
    if (day.body.meds.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "No meds added for this day."; elMedsList.appendChild(p); }
    else day.body.meds.forEach((med) => {
      const takenMs = med.takenAt ? Date.parse(med.takenAt) : NaN;
      const locked = Number.isFinite(takenMs) && takenMs + med.cooldownMin * 60000 > nowMs;
      const row = document.createElement("div"); row.className = `med-row${locked ? " is-locked" : ""}`;
      const hd = document.createElement("div"); hd.className = "med-head";
      const nm = document.createElement("span"); nm.className = "med-name"; nm.textContent = med.name;
      const tg = document.createElement("span"); tg.className = locked ? "tag tag-amber" : "tag tag-muted"; tg.textContent = locked ? "Locked" : `${med.cooldownMin}m lock`;
      hd.append(nm, tg);
      const mt = document.createElement("span"); mt.className = "med-meta";
      mt.textContent = locked ? `Taken at ${formatTimeHHMM(med.takenAt)} - cooldown active` : med.takenAt ? `Taken at ${formatTimeHHMM(med.takenAt)}` : "Not logged yet.";
      const btn = document.createElement("button"); btn.type = "button"; btn.className = locked ? "btn btn-quiet btn-compact" : "btn btn-secondary btn-compact";
      btn.textContent = locked ? "Cooldown active" : "Mark taken"; btn.disabled = locked;
      btn.addEventListener("click", () => { ensureDayMutable(); med.takenAt = new Date().toISOString(); touchAndSave(); renderSettingsTab(); });
      row.append(hd, mt, btn); elMedsList.appendChild(row);
    });

    const doneList = day.tasks.filter((t) => t.status === "done").sort((a, b) => Date.parse(b.completedAt || 0) - Date.parse(a.completedAt || 0));
    elDoneTodayBadge.textContent = String(doneList.length);
    elDoneTodayList.textContent = "";
    if (doneList.length === 0) { const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "No completions logged this day."; elDoneTodayList.appendChild(p); }
    else doneList.forEach((t) => {
      const r = document.createElement("div"); r.className = "done-row";
      const inf = document.createElement("div"); inf.className = "done-info";
      const ti = document.createElement("span"); ti.className = "done-title"; ti.textContent = t.title;
      const mt = document.createElement("span"); mt.className = "done-meta"; mt.textContent = `${TIER_LABELS[t.tier]} · ${formatTimeHHMM(t.completedAt)}`;
      inf.append(ti, mt);
      const u = document.createElement("button"); u.type = "button"; u.className = "btn btn-quiet btn-compact"; u.textContent = "Undo";
      u.addEventListener("click", () => undoTask(t.id));
      r.append(inf, u); elDoneTodayList.appendChild(r);
    });

    if (document.activeElement !== elSyncUrl) elSyncUrl.value = syncConfig.url;
    if (document.activeElement !== elSyncSecret) elSyncSecret.value = syncConfig.secret;
    if (document.activeElement !== elSyncGuardianSecret) elSyncGuardianSecret.value = syncConfig.guardianSecret;
    elChkDriveMedia.checked = Boolean(syncConfig.driveMediaEnabled);
    elSyncStatus.textContent = syncConfig.lastSyncedAt ? `${syncConfig.lastStatus} (${formatTimeHHMM(syncConfig.lastSyncedAt)})` : syncConfig.lastStatus;
  }

  function renderOwnerMessagesBanner() {
    const incoming = bridgeMessages.filter((m) => m.from === "guardian" || (m.from !== "owner" && (m.kind === "nudge" || m.kind === "suggest_task")));
    elGuardianMessagesBanner.textContent = "";
    elGuardianMessagesBanner.hidden = incoming.length === 0;
    incoming.forEach((msg) => {
      const card = document.createElement("div"); card.className = "guardian-msg-card";
      const lbl = document.createElement("span"); lbl.className = "guardian-msg-label";
      lbl.textContent = msg.kind === "suggest_task" ? "Guardian suggested task" : "Guardian nudge";
      const txt = document.createElement("p"); txt.className = "guardian-msg-text"; txt.textContent = msg.text;
      const acts = document.createElement("div"); acts.className = "guardian-msg-actions";
      if (msg.kind === "suggest_task") {
        const ab = document.createElement("button"); ab.type = "button"; ab.className = "btn btn-secondary btn-compact"; ab.textContent = "Add as Task";
        ab.addEventListener("click", () => {
          const d = ensureDayMutable();
          d.tasks.push(normalizeTask({ id: makeId("t"), title: msg.text, order: getNextOrder(d), tier: "try" }, d.tasks.length, new Set(state.goals.map((g) => g.id))));
          touchAndSave(); dismissBridgeMessage(msg.id); renderAll();
        });
        acts.appendChild(ab);
      }
      const db = document.createElement("button"); db.type = "button"; db.className = "btn btn-quiet btn-compact"; db.textContent = "Dismiss";
      db.addEventListener("click", () => dismissBridgeMessage(msg.id));
      acts.appendChild(db); card.append(lbl, txt, acts);
      elGuardianMessagesBanner.appendChild(card);
    });
  }

  function renderGuardianView() {
    const ts = monitorLastFetchedAt || (monitorState && Date.parse(monitorState.updatedAt));
    elGuardianUpdatedRel.textContent = Number.isFinite(ts)
      ? Math.floor((Date.now() - ts) / 1000) < 10 ? "Updated just now" : `Updated ${Math.floor((Date.now() - ts) / 60000)}m ago`
      : "Waiting…";
    const help = bridgeMessages.filter((m) => m.kind === "help");
    elGuardianHelpAlerts.textContent = "";
    elGuardianHelpAlerts.hidden = help.length === 0;
    help.forEach((m) => {
      const c = document.createElement("div"); c.className = "guardian-msg-card is-help";
      const l = document.createElement("span"); l.className = "guardian-msg-label"; l.textContent = "Help requested";
      const t = document.createElement("p"); t.className = "guardian-msg-text"; t.textContent = m.text;
      const b = document.createElement("button"); b.type = "button"; b.className = "btn btn-quiet btn-compact"; b.textContent = "Acknowledge";
      b.addEventListener("click", () => dismissBridgeMessage(m.id));
      c.append(l, t, b); elGuardianHelpAlerts.appendChild(c);
    });
    const vs = monitorState || createEmptyState();
    const todayD = (vs.days && vs.days[getLocalToday()]) || { tasks: vs.tasks || [], blocks: vs.blocks || [], body: vs.body || createBlankDay(getLocalToday()).body, dailyWins: { totalDone: 0 } };
    const act = todayD.tasks.filter((t) => t.status === "active").sort((a, b) => a.order - b.order);
    const cur = act.find((t) => t.started) || act[0] || null;
    if (!cur) {
      elGNowEyebrow.textContent = "ACTIVE TASK"; elGNowEnergy.hidden = true;
      elGNowTitle.textContent = "No active task right now."; elGNowStepWrap.hidden = true; elGNowBreadcrumbWrap.hidden = true;
    } else {
      elGNowEyebrow.textContent = cur.started ? "ACTIVE · IN PROGRESS" : "ACTIVE · WAITING";
      elGNowEnergy.hidden = false; elGNowEnergy.textContent = ENERGY_LABELS[cur.energy] || "Steady"; elGNowEnergy.className = getEnergyBadgeClass(cur.energy);
      elGNowTitle.textContent = cur.title; elGNowStepWrap.hidden = !cur.firstStep; elGNowStep.textContent = cur.firstStep || "";
      elGNowBreadcrumbWrap.hidden = !cur.breadcrumb; elGNowBreadcrumb.textContent = cur.breadcrumb || "";
    }
    const doneV = typeof monitorDoneCount === "number" ? monitorDoneCount : Math.max(todayD.dailyWins ? todayD.dailyWins.totalDone : 0, todayD.tasks.filter((t) => t.status === "done").length);
    elGQueueCounts.textContent = `${act.length} active · ${doneV} done`;
    elGQueueList.textContent = "";
    act.slice(0, 8).forEach((t) => {
      const r = document.createElement("div"); r.className = "g-queue-row";
      const s = document.createElement("span"); s.textContent = `${TIER_LABELS[t.tier]}: ${t.title}`;
      const e = document.createElement("span"); e.className = "tag tag-muted"; e.textContent = ENERGY_LABELS[t.energy];
      r.append(s, e); elGQueueList.appendChild(r);
    });
    elGBlocksList.textContent = "";
    todayD.blocks.forEach((b) => {
      const r = document.createElement("div"); r.className = "g-block-row";
      const s = document.createElement("span"); s.textContent = `${b.startTime} · ${b.title}`;
      const g = document.createElement("span"); g.className = "tag tag-muted"; g.textContent = b.done ? "Done" : TIER_LABELS[b.tier];
      r.append(s, g); elGBlocksList.appendChild(r);
    });
    elGWaterReadout.textContent = `${todayD.body.waterMl} / ${todayD.body.waterGoalMl} mL`;
    elGWaterBar.style.width = `${Math.min(100, Math.round((todayD.body.waterMl / (todayD.body.waterGoalMl || 2000)) * 100))}%`;
    elGMealsRow.textContent = "";
    MEAL_KEYS.forEach((k) => {
      const d = Boolean(todayD.body.meals[k]);
      const p = document.createElement("div"); p.className = `g-meal-pill${d ? " is-done" : ""}`;
      p.textContent = `${k}: ${d ? "Done" : "—"}`; elGMealsRow.appendChild(p);
    });
    elGMedsList.textContent = "";
    todayD.body.meds.forEach((m) => {
      const r = document.createElement("div"); r.className = "med-row";
      r.textContent = `${m.name}: ${m.takenAt ? `Taken ${formatTimeHHMM(m.takenAt)}` : "Not logged"}`;
      elGMedsList.appendChild(r);
    });
    supportKindButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.supportKind === monitorSupportKind)));
  }

  function applyModeVisibility() {
    const g = isGuardianMode();
    elOwnerHeader.hidden = g;
    elDateRibbon.hidden = g;
    elSummaryBar.hidden = g;
    elOwnerMain.hidden = g;
    elOwnerTabBar.hidden = g;
    elGuardianView.hidden = !g;
    if (g) clearAutoSyncTimer();
    else stopGuardianPolling();
  }

  function renderAll() {
    applyModeVisibility();
    if (isGuardianMode()) { renderGuardianView(); return; }
    renderDateRibbonAndSummary();
    renderOwnerMessagesBanner();
    renderDayTab();
    renderNowTab();
    renderCalTab();
    renderHubTab();
    renderSettingsTab();
  }

  function switchTab(tab) {
    if (!tabPanels[tab]) return;
    activeTab = tab;
    tabButtons.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    Object.entries(tabPanels).forEach(([k, p]) => { p.hidden = k !== tab; });
    if (tab === "day") renderDayTab();
    else if (tab === "cal") renderCalTab();
    else if (tab === "hub") renderHubTab();
    else if (tab === "settings") renderSettingsTab();
  }

  // Direct-DOM timer text updates only (no full DOM re-render per second)
  function updateTimers() {
    const nowMs = Date.now();
    const day = getActiveDay();
    activeTimerNodes.forEach((node, key) => {
      if (key.startsWith("tsk_")) {
        const id = key.slice(4);
        const t = day.tasks.find((x) => x.id === id);
        if (t && t.started && t.timerEndAt) {
          const rem = Date.parse(t.timerEndAt) - nowMs;
          node.textContent = rem > 0 ? formatCountdown(rem) : "Complete";
        }
      } else if (key.startsWith("blk_")) {
        const id = key.slice(4);
        const b = day.blocks.find((x) => x.id === id);
        if (b && b.started && b.timerEndAt) {
          const rem = Date.parse(b.timerEndAt) - nowMs;
          node.textContent = rem > 0 ? `⏸ ${formatCountdown(rem)}` : "⏸ Done";
        }
      }
    });
    if (driftEndMs > nowMs) {
      elDriftBanner.hidden = false;
      elDriftTime.textContent = formatCountdown(driftEndMs - nowMs);
      elDriftProgress.style.width = `${Math.max(0, Math.min(100, ((driftEndMs - nowMs) / DRIFT_DURATION_MS) * 100))}%`;
    } else if (driftEndMs !== 0 || !elDriftBanner.hidden) {
      driftEndMs = 0; elDriftBanner.hidden = true;
    }
    if (sensoryActive) {
      const rem = sensoryEndMs - nowMs;
      if (rem <= 0) closeSensoryOverlay();
      else {
        const ph = Math.floor((nowMs - sensoryStartMs) / 1000) % 16;
        elSensoryCue.textContent = ph < 4 ? "Breathe in" : ph < 8 ? "Hold softly" : ph < 14 ? "Breathe out" : "Rest";
        elSensoryTime.textContent = formatCountdown(rem);
        elSensoryProgress.style.width = `${Math.max(0, Math.min(100, ((nowMs - sensoryStartMs) / SENSORY_DURATION_MS) * 100))}%`;
      }
    }
  }

  // =========================================================================
  // Dialog Helpers
  // =========================================================================
  function openBlockDialog(opts = {}) {
    const b = opts.editBlock || null;
    editingBlockId = b ? b.id : null;
    $("dialog-block-title").textContent = b ? "Edit block" : "Add block";
    elInputBlockTitle.value = b ? b.title : "";
    dialogBlockStart = b ? b.startTime : opts.presetStart || "09:00";
    dialogBlockDur = b ? b.durationMin : 60;
    elBtnBlockClockOpen.textContent = `🕒 ${dialogBlockStart} · ${formatDurationShort(dialogBlockDur)}`;
    dialogBlockTier = b ? b.tier : "try";
    dialogBlockEnergy = b ? b.energy : "steady";
    blockTierBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.blockTier === dialogBlockTier)));
    blockEnergyBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.blockEnergy === dialogBlockEnergy)));
    populateGoalSelect(elInputBlockGoal, b ? b.goalId : null);
    dialogBlock.showModal();
    elInputBlockTitle.focus();
  }

  function openTaskDialog(opts = {}) {
    const t = opts.editTask || null;
    editingTaskId = t ? t.id : null;
    elDialogTaskTitle.textContent = t ? "Edit task" : "Add task";
    elDialogTaskNote.hidden = !opts.noteText;
    elDialogTaskNote.textContent = opts.noteText || "";
    elInputTaskTitle.value = t ? t.title : "";
    elInputTaskStep.value = t ? t.firstStep : "";
    elInputTaskCue.value = t ? t.whenCue : "";
    elInputTaskTimer.value = t && t.timerDurationMin ? String(t.timerDurationMin) : "";
    dialogTaskStart = t ? t.startTime : opts.presetStart || null;
    dialogTaskDur = t ? t.durationMin : dialogTaskStart ? 30 : null;
    elBtnTaskClockOpen.textContent = dialogTaskStart ? `🕒 ${dialogTaskStart} · ${formatDurationShort(dialogTaskDur || 30)}` : "🕒 Set time";
    dialogTaskEnergy = t ? t.energy : energyFilter === "all" ? "steady" : energyFilter;
    dialogTaskTier = t ? t.tier : "try";
    taskEnergyBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.taskEnergy === dialogTaskEnergy)));
    taskTierBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.taskTier === dialogTaskTier)));
    populateGoalSelect(elInputTaskGoal, t ? t.goalId : opts.presetGoalId || (goalFilter !== "all" ? goalFilter : null));
    dialogTask.showModal();
    elInputTaskTitle.focus();
  }

  function openGoalDialog(editGoal = null) {
    editingGoalId = editGoal ? editGoal.id : null;
    $("dialog-goal-title").textContent = editGoal ? "Edit goal" : "Add goal";
    elInputGoalTitle.value = editGoal ? editGoal.title : "";
    elInputGoalDate.value = editGoal ? editGoal.targetDate : "";
    dialogGoalTime = editGoal ? editGoal.targetTime || "" : "";
    elBtnGoalClockOpen.textContent = dialogGoalTime ? `🕒 ${dialogGoalTime}` : "🕒 Reminder";
    selectedGoalColor = editGoal ? editGoal.color : GOAL_COLORS[state.goals.length % GOAL_COLORS.length];
    goalColorBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.goalColor === selectedGoalColor)));
    dialogGoal.showModal();
    elInputGoalTitle.focus();
  }

  function openAddTableDialog(blockId) {
    tableTargetBlockId = blockId;
    elTablePresetList.textContent = "";
    const allPresets = [...TABLE_PRESETS, ...state.tableTemplates];
    allPresets.forEach((preset) => {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "btn btn-secondary btn-full";
      btn.textContent = `${preset.name} (${preset.columns.length} cols)`;
      btn.addEventListener("click", () => {
        const d = ensureDayMutable();
        const blk = d.blocks.find((b) => b.id === tableTargetBlockId);
        if (blk) {
          const tbl = normalizeTable({ id: makeId("tbl"), name: preset.name, columns: deepClone(preset.columns), rows: deepClone(preset.rows) });
          blk.tables.push(tbl);
          touchAndSave();
        }
        dialogAddTable.close();
        renderDayTab();
      });
      elTablePresetList.appendChild(btn);
    });
    dialogAddTable.showModal();
  }

  function stampDayTemplate(dt) {
    const d = ensureDayMutable(selectedDate);
    const gIds = new Set(state.goals.map((g) => g.id));
    dt.blocks.forEach((b) => {
      const clone = normalizeBlock(deepClone(b), gIds);
      clone.id = makeId("b"); clone.done = false; clone.started = false; clone.timerEndAt = null;
      clone.media = [];
      d.blocks.push(clone);
    });
    touchAndSave();
  }

  function openDayTplPicker() {
    elDayTplPickerList.textContent = "";
    if (state.dayTemplates.length === 0) {
      const p = document.createElement("p"); p.className = "empty-line"; p.textContent = "No day templates saved yet. Use 'Save Day Tpl' inside the DAY tab.";
      elDayTplPickerList.appendChild(p);
    } else {
      state.dayTemplates.forEach((dt) => {
        const btn = document.createElement("button"); btn.type = "button"; btn.className = "btn btn-secondary btn-full";
        btn.textContent = `${dt.name} (${dt.blocks.length} blocks)`;
        btn.addEventListener("click", () => { stampDayTemplate(dt); dialogDayTpl.close(); renderAll(); });
        elDayTplPickerList.appendChild(btn);
      });
    }
    dialogDayTpl.showModal();
  }

  // Sensory Reset & Brown Noise
  function startBrownNoise() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { elBtnBrownNoise.textContent = "Unavailable"; return; }
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    const buf = audioCtx.createBuffer(1, audioCtx.sampleRate * 3, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i += 1) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; data[i] = last * 2.4; }
    noiseSource = audioCtx.createBufferSource(); noiseSource.buffer = buf; noiseSource.loop = true;
    const f = audioCtx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 320;
    noiseGain = audioCtx.createGain(); noiseGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    noiseGain.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.6);
    noiseSource.connect(f); f.connect(noiseGain); noiseGain.connect(audioCtx.destination);
    noiseSource.start(); noiseOn = true;
    elBtnBrownNoise.setAttribute("aria-pressed", "true"); elBtnBrownNoise.textContent = "Brown Noise: On";
  }

  function stopBrownNoise() {
    if (noiseSource && audioCtx && noiseGain) {
      try {
        noiseGain.gain.cancelScheduledValues(audioCtx.currentTime);
        noiseGain.gain.setTargetAtTime(0.0001, audioCtx.currentTime, 0.08);
        const s = noiseSource;
        setTimeout(() => { try { s.stop(); s.disconnect(); } catch {} }, 250);
      } catch {}
    }
    noiseSource = null; noiseOn = false;
    elBtnBrownNoise.setAttribute("aria-pressed", "false"); elBtnBrownNoise.textContent = "Brown Noise: Off";
  }

  function closeSensoryOverlay() {
    sensoryActive = false; elSensoryOverlay.hidden = true; stopBrownNoise();
  }

  // =========================================================================
  // Sync Bridge (Google Sheets + iOS Safari GET fallback + Guardian)
  // =========================================================================
  function validateSyncUrl(u) {
    if (!u) return { ok: false, message: "Enter your Web App URL first." };
    try {
      const p = new URL(u);
      const ok = p.protocol === "https:" || (p.protocol === "http:" && (p.hostname === "localhost" || p.hostname === "127.0.0.1"));
      return ok ? { ok: true, url: p.toString() } : { ok: false, message: "Use an https:// URL." };
    } catch { return { ok: false, message: "Invalid URL." }; }
  }

  function clearAutoSyncTimer() { if (autoSyncTimerId) { clearTimeout(autoSyncTimerId); autoSyncTimerId = null; } }
  function scheduleAutoSync() {
    if (isGuardianMode() || !syncConfig.url.trim() || !syncConfig.secret.trim()) return;
    clearAutoSyncTimer();
    autoSyncTimerId = setTimeout(() => { autoSyncTimerId = null; handleSyncNow({ silent: true }); }, AUTO_SYNC_DEBOUNCE_MS);
  }
  function stopGuardianPolling() { if (guardianPollTimerId) { clearInterval(guardianPollTimerId); guardianPollTimerId = null; } }
  function startGuardianPolling() {
    stopGuardianPolling();
    if (!isGuardianMode() || document.visibilityState !== "visible") return;
    guardianPollTimerId = setInterval(() => {
      if (document.visibilityState === "visible" && isGuardianMode()) fetchMonitorSnapshot({ silent: true });
    }, GUARDIAN_POLL_INTERVAL_MS);
  }

  function setSyncDot(cls) { elHeaderSyncDot.className = `sync-dot${cls ? ` ${cls}` : ""}`; }

  async function fetchWithSafariRetry(url, opts) {
    try { return await fetch(url, opts); }
    catch (err) {
      if (err && String(err.message || "").includes("Load failed")) {
        await new Promise((r) => setTimeout(r, 400));
        return await fetch(url, opts);
      }
      throw err;
    }
  }

  function isNetworkError(err) {
    return err instanceof TypeError || /load failed|failed to fetch|networkerror/i.test(String((err && err.message) || ""));
  }

  async function parseSaveResponse(res, label) {
    if (!res.ok) throw new Error(`${label} ${res.status}`);
    const txt = await res.text();
    if (!txt.trim()) return { ok: true };
    const data = JSON.parse(txt);
    if (data && data.ok === false) throw new Error(data.error || `${label} rejected`);
    return data;
  }

  async function fetchRemotePayload(url, secret) {
    const sep = url.includes("?") ? "&" : "?";
    const res = await fetchWithSafariRetry(secret ? `${url}${sep}secret=${encodeURIComponent(secret)}` : url, {
      method: "GET", mode: "cors", cache: "no-store", redirect: "follow", credentials: "omit"
    });
    if (!res.ok) throw new Error(`GET ${res.status}`);
    const txt = await res.text();
    if (!txt.trim()) return { role: null, state: null, messages: [], doneCount: null };
    const json = JSON.parse(txt);
    const st = json.serverState && isValidStateObject(json.serverState) ? json.serverState
      : json.state && isValidStateObject(json.state) ? json.state
      : isValidStateObject(json) ? json : null;
    return {
      role: json.role === "guardian" ? "guardian" : json.role === "owner" ? "owner" : null,
      state: st,
      messages: Array.isArray(json.messages) ? json.messages.filter((m) => m && !m.closed && m.text) : [],
      doneCount: typeof json.doneCount === "number" ? json.doneCount : null
    };
  }

  async function sendBridgeAction(url, secret, actionPayload) {
    const bodyStr = JSON.stringify({ secret, ...actionPayload });
    try {
      const res = await fetchWithSafariRetry(url, { method: "POST", mode: "cors", cache: "no-store", redirect: "follow", credentials: "omit", body: bodyStr });
      return await parseSaveResponse(res, actionPayload.action);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      const sep = url.includes("?") ? "&" : "?";
      const params = new URLSearchParams({ action: String(actionPayload.action || ""), secret });
      Object.entries(actionPayload).forEach(([k, v]) => {
        if (k !== "action" && v !== undefined && v !== null) params.set(k, typeof v === "string" ? v : JSON.stringify(v));
      });
      const getUrl = `${url}${sep}${params.toString()}`;
      if (getUrl.length < 6000) {
        const res = await fetchWithSafariRetry(getUrl, { method: "GET", mode: "cors", cache: "no-store", redirect: "follow", credentials: "omit" });
        return await parseSaveResponse(res, `GET ${actionPayload.action}`);
      }
      await fetch(url, { method: "POST", mode: "no-cors", credentials: "omit", body: bodyStr });
      return { ok: true, opaque: true };
    }
  }

  async function pushStateToRemote(url, secret, payloadState) {
    syncRootMirrors(payloadState);
    const bodyStr = JSON.stringify({ secret, state: payloadState });
    try {
      const res = await fetchWithSafariRetry(url, { method: "POST", mode: "cors", cache: "no-store", redirect: "follow", credentials: "omit", body: bodyStr });
      return await parseSaveResponse(res, "POST");
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      const sep = url.includes("?") ? "&" : "?";
      const saveGetUrl = `${url}${sep}action=save&secret=${encodeURIComponent(secret)}&payload=${encodeURIComponent(JSON.stringify(payloadState))}`;
      if (saveGetUrl.length < 6000) {
        const res = await fetchWithSafariRetry(saveGetUrl, { method: "GET", mode: "cors", cache: "no-store", redirect: "follow", credentials: "omit" });
        return await parseSaveResponse(res, "GET save");
      }
      await fetch(url, { method: "POST", mode: "no-cors", credentials: "omit", body: bodyStr });
      const verified = (await fetchRemotePayload(url, secret)).state;
      if (verified && Date.parse(verified.updatedAt) >= Date.parse(payloadState.updatedAt)) {
        return Date.parse(verified.updatedAt) > Date.parse(payloadState.updatedAt)
          ? { ok: true, conflict: true, serverState: verified }
          : { ok: true };
      }
      throw new Error("no-cors save unverified");
    }
  }

  async function dismissBridgeMessage(msgId) {
    const prev = bridgeMessages;
    bridgeMessages = bridgeMessages.filter((m) => m.id !== msgId);
    if (isGuardianMode()) renderGuardianView(); else renderOwnerMessagesBanner();
    const check = validateSyncUrl(syncConfig.url.trim());
    if (!check.ok || !syncConfig.secret.trim()) return;
    try { await sendBridgeAction(check.url, syncConfig.secret.trim(), { action: "closeMsg", id: msgId }); }
    catch { bridgeMessages = prev; if (isGuardianMode()) renderGuardianView(); else renderOwnerMessagesBanner(); }
  }

  async function fetchMonitorSnapshot(opts = {}) {
    const check = validateSyncUrl(syncConfig.url.trim());
    if (!check.ok || !syncConfig.secret.trim()) return;
    if (!opts.silent) { elBtnGuardianRefresh.disabled = true; elGuardianStatus.textContent = "Refreshing…"; }
    try {
      const p = await fetchRemotePayload(check.url, syncConfig.secret.trim());
      monitorState = p.state ? normalizeState(p.state) : createEmptyState();
      bridgeMessages = p.messages; monitorDoneCount = p.doneCount; monitorLastFetchedAt = Date.now();
      elGuardianStatus.textContent = ""; renderGuardianView();
    } catch (err) {
      elGuardianStatus.textContent = `Refresh failed (${String(err.message || "Error").slice(0, 80)})`;
    } finally { if (!opts.silent) elBtnGuardianRefresh.disabled = false; }
  }

  async function handleSyncNow(opts = {}) {
    if (isGuardianMode()) { await fetchMonitorSnapshot(opts); return; }
    if (!opts.silent) {
      syncConfig.url = elSyncUrl.value.trim();
      syncConfig.secret = elSyncSecret.value.trim();
      syncConfig.guardianSecret = elSyncGuardianSecret.value.trim();
      syncConfig.driveMediaEnabled = elChkDriveMedia.checked;
      saveSyncConfig();
    }
    const check = validateSyncUrl(syncConfig.url.trim());
    const secret = syncConfig.secret.trim();
    if (!check.ok || !secret) {
      if (!opts.silent) { syncConfig.lastStatus = check.ok ? "Enter secret." : check.message; saveSyncConfig(); elSyncStatus.textContent = syncConfig.lastStatus; }
      return;
    }
    if (isSyncing) { pendingAutoSync = true; return; }
    isSyncing = true; clearAutoSyncTimer(); setSyncDot("is-busy");
    try {
      const payload = await fetchRemotePayload(check.url, secret);
      bridgeMessages = payload.messages;
      if (payload.role === "guardian") {
        syncConfig.role = "guardian"; monitorState = payload.state ? normalizeState(payload.state) : createEmptyState();
        monitorDoneCount = payload.doneCount; monitorLastFetchedAt = Date.now(); saveSyncConfig(); renderAll(); startGuardianPolling(); return;
      }
      const remote = payload.state;
      if (remote && Date.parse(remote.updatedAt) > Date.parse(state.updatedAt)) {
        state = normalizeState(remote); saveStateRaw(state); renderAll();
        syncConfig.lastSyncedAt = new Date().toISOString(); syncConfig.lastStatus = "Pulled latest";
      } else if (!remote || Date.parse(state.updatedAt) > Date.parse(remote.updatedAt)) {
        const r = await pushStateToRemote(check.url, secret, state);
        if (r && r.conflict && r.serverState) {
          state = normalizeState(r.serverState); saveStateRaw(state); renderAll();
          syncConfig.lastStatus = "Pulled newer remote";
        } else syncConfig.lastStatus = "Pushed changes";
        syncConfig.lastSyncedAt = new Date().toISOString();
      } else {
        syncConfig.lastSyncedAt = new Date().toISOString(); syncConfig.lastStatus = "Up to date";
      }
      setSyncDot("is-ok"); renderOwnerMessagesBanner();
    } catch (err) {
      setSyncDot("is-warn");
      syncConfig.lastStatus = `Sync error (${String((err && err.message) || "Network").slice(0, 80)})`;
    } finally {
      isSyncing = false; saveSyncConfig();
      elSyncStatus.textContent = syncConfig.lastSyncedAt ? `${syncConfig.lastStatus} (${formatTimeHHMM(syncConfig.lastSyncedAt)})` : syncConfig.lastStatus;
      if (pendingAutoSync) { pendingAutoSync = false; scheduleAutoSync(); }
    }
  }

  function applyStartupHash() {
    const h = location.hash || "";
    if (!h.startsWith("#watch?")) return;
    const p = new URLSearchParams(h.slice(7));
    const u = (p.get("u") || "").trim();
    const k = (p.get("k") || "").trim();
    if (!u || !k || !validateSyncUrl(u).ok) return;
    syncConfig.url = u; syncConfig.secret = k; syncConfig.role = "guardian"; saveSyncConfig();
    try { history.replaceState(null, "", location.pathname + location.search); } catch {}
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================
  tabButtons.forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  hubModeButtons.forEach((b) => b.addEventListener("click", () => { hubMode = b.dataset.hubMode; renderHubTab(); }));
  document.querySelectorAll("[data-close-dialog]").forEach((b) => b.addEventListener("click", () => $(b.dataset.closeDialog).close()));

  // Active Date Ribbon
  $("btn-date-prev").addEventListener("click", () => { selectedDate = shiftDateKey(selectedDate, -1); focusedTaskId = null; renderAll(); });
  $("btn-date-next").addEventListener("click", () => { selectedDate = shiftDateKey(selectedDate, 1); focusedTaskId = null; renderAll(); });
  $("btn-date-label").addEventListener("click", () => switchTab("cal"));
  elBtnBackToday.addEventListener("click", () => { selectedDate = getLocalToday(); focusedTaskId = null; renderAll(); });

  // DAY Toolbar
  elBtnToggleQuiet.addEventListener("click", () => { state.uiPrefs.collapseQuietHours = !state.uiPrefs.collapseQuietHours; touchAndSave(); renderDayTab(); });
  elBtnToggleSplit.addEventListener("click", () => { state.uiPrefs.hourSplitMin = state.uiPrefs.hourSplitMin === 30 ? 60 : 30; touchAndSave(); renderDayTab(); });
  $("btn-day-add-block").addEventListener("click", () => openBlockDialog());
  $("btn-day-apply-tpl").addEventListener("click", openDayTplPicker);
  $("btn-shift-rest").addEventListener("click", () => {
    const day = ensureDayMutable();
    const snap = deepClone(day.blocks);
    const nowM = new Date().getHours() * 60 + new Date().getMinutes();
    day.blocks.forEach((b) => {
      if (!b.done && !b.started && (selectedDate !== getLocalToday() || parseStartMinutes(b.startTime) >= nowM - 5)) {
        b.startTime = clampHHMM(parseStartMinutes(b.startTime) + 30);
      }
    });
    touchAndSave();
    pushUndo("Shifted rest +30m", () => { ensureDayMutable().blocks = snap; });
    renderAll();
  });
  elDayQuickNote.addEventListener("change", () => { ensureDayMutable().dayNote = elDayQuickNote.value.trim(); touchAndSave(); });
  $("btn-save-day-as-tpl").addEventListener("click", () => {
    const day = getActiveDay();
    if (day.blocks.length === 0) return;
    state.dayTemplates.push({ id: makeId("dt"), name: `Day ${selectedDate.slice(5)}`, blocks: deepClone(day.blocks) });
    touchAndSave(); showNowNotice("Saved day template."); renderHubTab();
  });

  // CAL Events
  $("btn-cal-prev").addEventListener("click", () => { calMonth -= 1; if (calMonth < 0) { calMonth = 11; calYear -= 1; } renderCalTab(); });
  $("btn-cal-next").addEventListener("click", () => { calMonth += 1; if (calMonth > 11) { calMonth = 0; calYear += 1; } renderCalTab(); });
  $("btn-cal-today").addEventListener("click", () => { const t = new Date(); calYear = t.getFullYear(); calMonth = t.getMonth(); selectedDate = getLocalToday(); renderAll(); });
  $("btn-cal-open-day").addEventListener("click", () => switchTab("day"));
  elCalDayNote.addEventListener("change", () => { ensureDayMutable().dayNote = elCalDayNote.value.trim(); touchAndSave(); });
  $("btn-cal-add-task").addEventListener("click", () => openTaskDialog());
  $("btn-cal-stamp-tpl").addEventListener("click", openDayTplPicker);
  $("btn-cal-copy-prev").addEventListener("click", () => {
    const prevKey = shiftDateKey(selectedDate, -1);
    const prevDay = state.days[prevKey];
    if (!prevDay || prevDay.blocks.length === 0) { showNowNotice("No blocks on previous day."); return; }
    const d = ensureDayMutable(selectedDate);
    const gIds = new Set(state.goals.map((g) => g.id));
    prevDay.blocks.forEach((b) => {
      const c = normalizeBlock(deepClone(b), gIds);
      c.id = makeId("b"); c.done = false; c.started = false; c.timerEndAt = null; c.media = [];
      d.blocks.push(c);
    });
    touchAndSave(); renderAll();
  });
  $("btn-cal-carry-over").addEventListener("click", () => {
    const d = getActiveDay();
    const unfinished = d.tasks.filter((t) => t.status === "active");
    if (unfinished.length === 0) return;
    const nextKey = shiftDateKey(selectedDate, 1);
    const nextD = ensureDayMutable(nextKey);
    const curD = ensureDayMutable(selectedDate);
    unfinished.forEach((t) => { t.started = false; t.timerEndAt = null; t.pinned = false; t.order = getNextOrder(nextD); nextD.tasks.push(t); });
    curD.tasks = curD.tasks.filter((t) => t.status !== "active");
    touchAndSave(); renderAll();
  });

  // NOW Events
  elInlineCrumbForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (inlineCrumbTaskId) {
      const t = ensureDayMutable().tasks.find((x) => x.id === inlineCrumbTaskId);
      if (t) { t.breadcrumb = elInlineCrumbInput.value.trim(); touchAndSave(); }
    }
    inlineCrumbTaskId = null; elInlineCrumbForm.hidden = true; renderNowTab();
  });
  elInlineCrumbSkip.addEventListener("click", () => { inlineCrumbTaskId = null; elInlineCrumbForm.hidden = true; renderNowTab(); });
  elParkTierToggle.addEventListener("click", () => {
    parkTier = parkTier === "better" ? "try" : "better";
    elParkTierToggle.dataset.parkTier = parkTier; elParkTierToggle.textContent = parkTier === "better" ? "Better" : "Try";
  });
  elParkForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = elParkInput.value.trim();
    if (!title) return;
    const d = ensureDayMutable();
    d.tasks.push(normalizeTask({ id: makeId("t"), title, tier: parkTier, order: getNextOrder(d) }, d.tasks.length, new Set(state.goals.map((g) => g.id))));
    elParkInput.value = ""; touchAndSave(); showNowNotice(`Parked in ${TIER_LABELS[parkTier]}.`); renderAll();
  });
  filterButtons.forEach((b) => b.addEventListener("click", () => { energyFilter = b.dataset.energy; renderNowTab(); }));
  $("btn-add").addEventListener("click", () => openTaskDialog());
  $("btn-hub-add-task").addEventListener("click", () => openTaskDialog());
  $("btn-drifted").addEventListener("click", () => { driftEndMs = Date.now() + DRIFT_DURATION_MS; updateTimers(); });
  $("drift-dismiss").addEventListener("click", () => { driftEndMs = 0; updateTimers(); });
  $("btn-fresh").addEventListener("click", () => {
    const d = ensureDayMutable();
    d.tasks.forEach((t) => { if (t.status === "active") { t.status = "later"; t.started = false; t.pinned = false; t.timerEndAt = null; } });
    focusedTaskId = null; touchAndSave(); renderAll(); openTaskDialog({ noteText: "Pending tasks moved to Later. Pick one small task." });
  });

  // Undo & Ctrl+Z
  $("btn-undo-done").addEventListener("click", triggerUndo);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sensoryActive) closeSensoryOverlay();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !["INPUT", "TEXTAREA", "SELECT"].includes((document.activeElement || {}).tagName)) {
      if (undoStack.length > 0) { e.preventDefault(); triggerUndo(); }
    }
  });

  // Clipboard Ctrl+V paste into focused/expanded block
  document.addEventListener("paste", async (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items || !lastFocusedBlockId) return;
    for (const it of Array.from(items)) {
      if (it.type.startsWith("image/")) {
        const f = it.getAsFile();
        if (f) {
          const c = await compressImageFile(f);
          await attachMediaBlob({ kind: "block", blockId: lastFocusedBlockId }, "image", c.blob, c.w, c.h, c.mime);
        }
      }
    }
  });

  // Media file inputs
  async function handlePickedFiles(files) {
    if (!mediaTarget || !files || files.length === 0) return;
    for (const f of Array.from(files)) {
      if (f.type.startsWith("image/")) {
        const c = await compressImageFile(f);
        await attachMediaBlob(mediaTarget, "image", c.blob, c.w, c.h, c.mime);
      }
    }
    elMediaFileInput.value = ""; elMediaCameraInput.value = "";
  }
  elMediaFileInput.addEventListener("change", (e) => handlePickedFiles(e.target.files));
  elMediaCameraInput.addEventListener("change", (e) => handlePickedFiles(e.target.files));

  // Sketch Pad buttons
  sketchPenBtns.forEach((b) => b.addEventListener("click", () => {
    sketchState.color = b.dataset.pen; sketchState.eraser = false;
    elSketchEraser.setAttribute("aria-pressed", "false");
    sketchPenBtns.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  }));
  elSketchEraser.addEventListener("click", () => { sketchState.eraser = !sketchState.eraser; elSketchEraser.setAttribute("aria-pressed", String(sketchState.eraser)); });
  $("sketch-undo").addEventListener("click", () => { const prev = sketchState.history.pop(); if (prev) sketchCtx.putImageData(prev, 0, 0); });
  $("sketch-clear").addEventListener("click", clearSketchCanvas);
  $("sketch-save").addEventListener("click", () => {
    elSketchCanvas.toBlob(async (blob) => {
      if (blob) await attachMediaBlob(mediaTarget, "sketch", blob, elSketchCanvas.width, elSketchCanvas.height, "image/png");
      dialogSketch.close();
    }, "image/png");
  });

  // Lightbox actions
  $("lightbox-zoom").addEventListener("click", () => elLightboxImg.classList.toggle("is-zoomed"));
  elLightboxCaption.addEventListener("change", () => {
    if (!lightboxTarget) return;
    const b = getActiveDay().blocks.find((x) => x.id === lightboxTarget.blockId);
    const m = b && b.media.find((x) => x.id === lightboxTarget.mediaId);
    if (m) { ensureDayMutable(); m.caption = elLightboxCaption.value.trim(); touchAndSave(); }
  });
  elLightboxPin.addEventListener("click", () => {
    if (!lightboxTarget) return;
    const b = ensureDayMutable().blocks.find((x) => x.id === lightboxTarget.blockId);
    const m = b && b.media.find((x) => x.id === lightboxTarget.mediaId);
    if (m) { m.pinnedRef = !m.pinnedRef; elLightboxPin.textContent = m.pinnedRef ? "Unpin Focus" : "Pin to Focus"; touchAndSave(); renderAll(); }
  });
  $("lightbox-delete").addEventListener("click", async () => {
    if (!lightboxTarget) return;
    const d = ensureDayMutable();
    const b = d.blocks.find((x) => x.id === lightboxTarget.blockId);
    if (b) b.media = b.media.filter((x) => x.id !== lightboxTarget.mediaId);
    await deleteMediaBlob(lightboxTarget.mediaId);
    dialogLightbox.close(); touchAndSave(); renderAll();
  });

  // Block / Task / Goal / Move / Pause / Med / Templates Forms
  blockTierBtns.forEach((b) => b.addEventListener("click", () => { dialogBlockTier = b.dataset.blockTier; blockTierBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.blockTier === dialogBlockTier))); }));
  blockEnergyBtns.forEach((b) => b.addEventListener("click", () => { dialogBlockEnergy = b.dataset.blockEnergy; blockEnergyBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.blockEnergy === dialogBlockEnergy))); }));
  elBtnBlockClockOpen.addEventListener("click", () => openClockPicker({
    title: "Block time", startTime: dialogBlockStart, durationMin: dialogBlockDur, date: selectedDate,
    onConfirm: ({ startTime, durationMin }) => { if (startTime) { dialogBlockStart = startTime; dialogBlockDur = durationMin || 60; elBtnBlockClockOpen.textContent = `🕒 ${dialogBlockStart} · ${formatDurationShort(dialogBlockDur)}`; } }
  }));
  formBlock.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = elInputBlockTitle.value.trim(); if (!title) return;
    const d = ensureDayMutable();
    if (editingBlockId) {
      const b = d.blocks.find((x) => x.id === editingBlockId);
      if (b) { b.title = title; b.startTime = dialogBlockStart; b.durationMin = dialogBlockDur; b.tier = dialogBlockTier; b.energy = dialogBlockEnergy; b.goalId = elInputBlockGoal.value || null; }
    } else {
      d.blocks.push(normalizeBlock({ id: makeId("b"), title, startTime: dialogBlockStart, durationMin: dialogBlockDur, tier: dialogBlockTier, energy: dialogBlockEnergy, goalId: elInputBlockGoal.value || null, collapsed: true }, new Set(state.goals.map((g) => g.id))));
    }
    editingBlockId = null; touchAndSave(); dialogBlock.close(); renderAll();
  });

  taskTierBtns.forEach((b) => b.addEventListener("click", () => { dialogTaskTier = b.dataset.taskTier; taskTierBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.taskTier === dialogTaskTier))); }));
  taskEnergyBtns.forEach((b) => b.addEventListener("click", () => { dialogTaskEnergy = b.dataset.taskEnergy; taskEnergyBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.taskEnergy === dialogTaskEnergy))); }));
  elBtnTaskClockOpen.addEventListener("click", () => openClockPicker({
    title: "Task time", startTime: dialogTaskStart, durationMin: dialogTaskDur || 30, date: selectedDate,
    onConfirm: ({ startTime, durationMin }) => { dialogTaskStart = startTime; dialogTaskDur = startTime ? durationMin || 30 : null; elBtnTaskClockOpen.textContent = dialogTaskStart ? `🕒 ${dialogTaskStart} · ${formatDurationShort(dialogTaskDur)}` : "🕒 Set time"; }
  }));
  formTask.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = elInputTaskTitle.value.trim(); if (!title) return;
    const d = ensureDayMutable();
    const tMin = elInputTaskTimer.value ? Math.min(180, Math.max(1, Math.round(Number(elInputTaskTimer.value)))) : null;
    if (editingTaskId) {
      const t = d.tasks.find((x) => x.id === editingTaskId);
      if (t) { t.title = title; t.tier = dialogTaskTier; t.energy = dialogTaskEnergy; t.firstStep = elInputTaskStep.value.trim(); t.whenCue = elInputTaskCue.value.trim(); t.goalId = elInputTaskGoal.value || null; t.timerDurationMin = tMin; t.startTime = dialogTaskStart; t.durationMin = dialogTaskStart ? dialogTaskDur || 30 : null; }
    } else {
      d.tasks.push(normalizeTask({ id: makeId("t"), title, tier: dialogTaskTier, energy: dialogTaskEnergy, firstStep: elInputTaskStep.value.trim(), whenCue: elInputTaskCue.value.trim(), goalId: elInputTaskGoal.value || null, timerDurationMin: tMin, startTime: dialogTaskStart, durationMin: dialogTaskStart ? dialogTaskDur || 30 : null, order: getNextOrder(d) }, d.tasks.length, new Set(state.goals.map((g) => g.id))));
    }
    editingTaskId = null; touchAndSave(); dialogTask.close(); renderAll();
  });

  $("btn-open-goal-dialog").addEventListener("click", () => openGoalDialog());
  goalColorBtns.forEach((b) => b.addEventListener("click", () => { selectedGoalColor = b.dataset.goalColor; goalColorBtns.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.goalColor === selectedGoalColor))); }));
  elBtnGoalClockOpen.addEventListener("click", () => openClockPicker({
    title: "Goal reminder", startTime: dialogGoalTime || "09:00", date: elInputGoalDate.value || selectedDate, showDuration: false,
    onConfirm: ({ date, startTime }) => { if (date) elInputGoalDate.value = date; dialogGoalTime = startTime || ""; elBtnGoalClockOpen.textContent = dialogGoalTime ? `🕒 ${dialogGoalTime}` : "🕒 Reminder"; }
  }));
  formGoal.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = elInputGoalTitle.value.trim(); if (!title) return;
    if (editingGoalId) {
      const g = state.goals.find((x) => x.id === editingGoalId);
      if (g) { g.title = title; g.targetDate = elInputGoalDate.value || ""; g.targetTime = dialogGoalTime; g.color = selectedGoalColor; }
    } else {
      state.goals.push({ id: makeId("g"), title, color: selectedGoalColor, targetDate: elInputGoalDate.value || "", targetTime: dialogGoalTime, archived: false, order: state.goals.length });
    }
    editingGoalId = null; touchAndSave(); dialogGoal.close(); renderAll();
  });

  $("btn-new-table-tpl").addEventListener("click", () => {
    state.tableTemplates.push({ id: makeId("tt"), name: `Custom ${state.tableTemplates.length + 1}`, columns: [{ id: makeId("c"), name: "Item", type: "text" }, { id: makeId("c"), name: "Done", type: "check" }], rows: [{ id: makeId("r"), cells: {} }] });
    touchAndSave(); renderHubTab();
  });
  $("btn-new-day-tpl").addEventListener("click", () => {
    const d = getActiveDay();
    if (d.blocks.length === 0) return;
    state.dayTemplates.push({ id: makeId("dt"), name: `Template ${state.dayTemplates.length + 1}`, blocks: deepClone(d.blocks) });
    touchAndSave(); renderHubTab();
  });

  $("form-move-date").addEventListener("submit", (e) => {
    e.preventDefault();
    if (moveDialogTaskId && elInputMoveDate.value) moveTaskToDate(moveDialogTaskId, elInputMoveDate.value);
    moveDialogTaskId = null; dialogMoveDate.close();
  });
  $("form-pause").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = ensureDayMutable().tasks.find((x) => x.id === pauseDialogTaskId);
    if (t) { t.breadcrumb = elInputBreadcrumb.value.trim(); t.started = false; t.timerEndAt = null; touchAndSave(); renderAll(); }
    pauseDialogTaskId = null; dialogPause.close();
  });

  // Tier drop zones (HUB Day Order)
  document.querySelectorAll("[data-tier-drop]").forEach((z) => {
    z.addEventListener("dragover", (e) => { if (draggedTaskId) { e.preventDefault(); z.classList.add("is-drag-over"); } });
    z.addEventListener("dragleave", () => z.classList.remove("is-drag-over"));
    z.addEventListener("drop", (e) => { if (draggedTaskId) { e.preventDefault(); z.classList.remove("is-drag-over"); reorderTaskInDay(draggedTaskId, z.dataset.tierDrop, null); } });
  });

  // Clock Picker pointer/button bindings
  elClockSvg.addEventListener("pointerdown", (e) => { clockState.dragging = true; try { elClockSvg.setPointerCapture(e.pointerId); } catch {} applyClockPointer(e.clientX, e.clientY); });
  elClockSvg.addEventListener("pointermove", (e) => { if (clockState.dragging) applyClockPointer(e.clientX, e.clientY); });
  elClockSvg.addEventListener("pointerup", (e) => { if (!clockState.dragging) return; clockState.dragging = false; applyClockPointer(e.clientX, e.clientY); if (clockState.step === "hour") { clockState.step = "minute"; renderClockPicker(); } });
  elClockSvg.addEventListener("pointercancel", () => { clockState.dragging = false; });
  elClockPickHour.addEventListener("click", () => { clockState.step = "hour"; renderClockPicker(); });
  elClockPickMin.addEventListener("click", () => { clockState.step = "minute"; renderClockPicker(); });
  elClockAmBtn.addEventListener("click", () => { if (clockState.hour24 >= 12) clockState.hour24 -= 12; renderClockPicker(); });
  elClockPmBtn.addEventListener("click", () => { if (clockState.hour24 < 12) clockState.hour24 += 12; renderClockPicker(); });
  elClockMode24h.addEventListener("click", () => { clockState.is24h = !clockState.is24h; renderClockPicker(); });
  elClockToggleKbd.addEventListener("click", () => { clockState.kbdMode = !clockState.kbdMode; renderClockPicker(); if (clockState.kbdMode) elClockKbdInput.focus(); });
  elClockKbdInput.addEventListener("input", () => { const p = parseHHMM(elClockKbdInput.value); if (p !== null) { clockState.hour24 = Math.floor(p / 60); clockState.minute = p % 60; elClockRangeLabel.textContent = formatRangeText(getClockStartHHMM(), clockState.durationMin); } });
  clockPresetBtns.forEach((b) => b.addEventListener("click", () => {
    const p = b.dataset.clockPreset;
    if (p === "clear") { const cb = clockState.onConfirm; dialogClock.close(); if (cb) cb({ date: elClockDateInput.value || null, startTime: null, durationMin: null }); return; }
    if (p === "now15") { const d = new Date(Date.now() + 15 * 60000); clockState.hour24 = d.getHours(); clockState.minute = d.getMinutes(); }
    else { const m = parseHHMM(p); if (m !== null) { clockState.hour24 = Math.floor(m / 60); clockState.minute = m % 60; } }
    clockState.step = "minute"; renderClockPicker();
  }));
  clockDurBtns.forEach((b) => b.addEventListener("click", () => { clockState.durationMin = Number(b.dataset.dur); renderClockPicker(); }));
  $("clock-confirm-btn").addEventListener("click", () => {
    if (clockState.kbdMode) { const p = parseHHMM(elClockKbdInput.value); if (p !== null) { clockState.hour24 = Math.floor(p / 60); clockState.minute = p % 60; } }
    const cb = clockState.onConfirm;
    dialogClock.close();
    if (cb) cb({ date: elClockDateInput.value || selectedDate, startTime: getClockStartHHMM(), durationMin: clockState.showDuration ? clockState.durationMin : null });
  });

  // Body / Wrap Up / Sync / Guardian / Sensory
  $("btn-water-add").addEventListener("click", () => { const d = ensureDayMutable(); d.body.waterMl += WATER_STEP_ML; touchAndSave(); renderSettingsTab(); });
  elBtnWaterSub.addEventListener("click", () => { const d = ensureDayMutable(); d.body.waterMl = Math.max(0, d.body.waterMl - WATER_STEP_ML); touchAndSave(); renderSettingsTab(); });
  mealButtons.forEach((b) => b.addEventListener("click", () => { const d = ensureDayMutable(); d.body.meals[b.dataset.meal] = !d.body.meals[b.dataset.meal]; touchAndSave(); renderSettingsTab(); }));
  $("btn-open-med-dialog").addEventListener("click", () => { elInputMedName.value = ""; elInputMedCooldown.value = "240"; dialogAddMed.showModal(); elInputMedName.focus(); });
  $("form-add-med").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = elInputMedName.value.trim(); if (!name) return;
    ensureDayMutable().body.meds.push({ id: makeId("m"), name, cooldownMin: Math.min(1440, Math.max(15, Number(elInputMedCooldown.value) || 240)), takenAt: null });
    touchAndSave(); dialogAddMed.close(); renderSettingsTab();
  });
  $("btn-wrap-up").addEventListener("click", () => {
    const d = ensureDayMutable();
    const doneTasks = d.tasks.filter((t) => t.status === "done");
    d.dailyWins.mustDone = Math.max(d.dailyWins.mustDone || 0, doneTasks.filter((t) => t.tier === "must").length);
    d.dailyWins.totalDone = Math.max(d.dailyWins.totalDone || 0, doneTasks.length);
    d.tasks = d.tasks.filter((t) => t.status !== "done");
    touchAndSave();
    const carryCount = d.tasks.filter((t) => t.status === "active" && (t.tier === "must" || t.tier === "try")).length;
    elBtnWrapCarry.hidden = carryCount === 0;
    elWrapUpStatus.hidden = false;
    elWrapUpStatus.textContent = `Day wrapped (${d.dailyWins.totalDone} wins, ${d.dailyWins.mustDone} MUST).`;
    renderAll();
  });
  elBtnWrapCarry.addEventListener("click", () => {
    const d = ensureDayMutable();
    const nextD = ensureDayMutable(shiftDateKey(selectedDate, 1));
    const toCarry = d.tasks.filter((t) => t.status === "active" && (t.tier === "must" || t.tier === "try"));
    toCarry.forEach((t) => { t.started = false; t.pinned = false; t.timerEndAt = null; t.order = getNextOrder(nextD); nextD.tasks.push(t); });
    d.tasks = d.tasks.filter((t) => !(t.status === "active" && (t.tier === "must" || t.tier === "try")));
    elBtnWrapCarry.hidden = true; touchAndSave(); renderAll();
  });

  elBtnAskHelp.addEventListener("click", async () => {
    const check = validateSyncUrl(syncConfig.url.trim());
    if (!check.ok || !syncConfig.secret.trim()) { elHelpStatus.hidden = false; elHelpStatus.textContent = "Connect sync bridge in Settings first."; return; }
    const act = getActiveDay().tasks.find((t) => t.started) || getActiveDay().tasks.find((t) => t.status === "active");
    elBtnAskHelp.disabled = true; elHelpStatus.hidden = false; elHelpStatus.textContent = "Sending…";
    try { await sendBridgeAction(check.url, syncConfig.secret.trim(), { action: "msg", kind: "help", text: act ? act.title : "Need a quick check-in" }); elHelpStatus.textContent = "Asked Guardian for help."; }
    catch (err) { elHelpStatus.textContent = `Failed (${err.message})`; }
    finally { elBtnAskHelp.disabled = false; }
  });

  $("btn-toggle-secret").addEventListener("click", (e) => { const p = elSyncSecret.type === "password"; elSyncSecret.type = p ? "text" : "password"; e.target.textContent = p ? "Hide" : "Show"; });
  $("btn-toggle-guardian-secret").addEventListener("click", (e) => { const p = elSyncGuardianSecret.type === "password"; elSyncGuardianSecret.type = p ? "text" : "password"; e.target.textContent = p ? "Hide" : "Show"; });
  elChkDriveMedia.addEventListener("change", () => { syncConfig.driveMediaEnabled = elChkDriveMedia.checked; saveSyncConfig(); });
  $("btn-sync-save").addEventListener("click", () => {
    syncConfig.url = elSyncUrl.value.trim(); syncConfig.secret = elSyncSecret.value.trim();
    syncConfig.guardianSecret = elSyncGuardianSecret.value.trim(); syncConfig.driveMediaEnabled = elChkDriveMedia.checked;
    saveSyncConfig(); elSyncStatus.textContent = "Saved on this device.";
  });
  $("btn-sync-now").addEventListener("click", () => handleSyncNow({ silent: false }));
  $("btn-copy-guardian-link").addEventListener("click", async () => {
    const check = validateSyncUrl(elSyncUrl.value.trim() || syncConfig.url);
    const gk = elSyncGuardianSecret.value.trim() || syncConfig.guardianSecret;
    if (!check.ok || !gk) { elGuardianLinkStatus.textContent = "Enter Web App URL and Guardian Secret first."; return; }
    const url = `${location.origin}${location.pathname}#watch?u=${encodeURIComponent(check.url)}&k=${encodeURIComponent(gk)}`;
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch { ok = false; }
    elGuardianLinkStatus.textContent = ok ? "Guardian Monitor link copied." : "Copy blocked by browser.";
  });

  $("btn-export-json").addEventListener("click", () => {
    syncRootMirrors(state);
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `thin-windows-v2-${getLocalToday()}.json`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(a.href);
    elBackupStatus.textContent = "Exported (no secrets or base64 media).";
  });
  $("btn-import-json").addEventListener("click", () => elImportInput.click());
  elImportInput.addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const parsed = JSON.parse(String(r.result || ""));
        if (!isValidStateObject(parsed)) { elBackupStatus.textContent = "Invalid backup format."; return; }
        state = normalizeState(parsed); touchAndSave(); renderAll(); elBackupStatus.textContent = "Backup imported.";
      } catch { elBackupStatus.textContent = "Could not read JSON."; }
      finally { elImportInput.value = ""; }
    };
    r.readAsText(f);
  });

  elBtnGuardianRefresh.addEventListener("click", () => fetchMonitorSnapshot({ silent: false }));
  $("btn-guardian-leave").addEventListener("click", () => { stopGuardianPolling(); syncConfig.role = "owner"; monitorState = null; saveSyncConfig(); renderAll(); });
  supportKindButtons.forEach((b) => b.addEventListener("click", () => { monitorSupportKind = b.dataset.supportKind; renderGuardianView(); }));
  $("guardian-support-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const txt = elGSupportInput.value.trim(); if (!txt) return;
    elBtnGuardianSend.disabled = true;
    try { await sendBridgeAction(syncConfig.url, syncConfig.secret, { action: "msg", kind: monitorSupportKind, text: txt }); elGSupportInput.value = ""; elGSupportStatus.textContent = "Sent."; await fetchMonitorSnapshot({ silent: true }); }
    catch (err) { elGSupportStatus.textContent = `Error: ${err.message}`; }
    finally { elBtnGuardianSend.disabled = false; }
  });

  $("btn-sensory-open").addEventListener("click", () => { sensoryActive = true; sensoryStartMs = Date.now(); sensoryEndMs = sensoryStartMs + SENSORY_DURATION_MS; elSensoryOverlay.hidden = false; updateTimers(); });
  $("btn-sensory-close").addEventListener("click", closeSensoryOverlay);
  elBtnBrownNoise.addEventListener("click", () => (noiseOn ? stopBrownNoise() : startBrownNoise()));

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (isGuardianMode()) { fetchMonitorSnapshot({ silent: true }); startGuardianPolling(); return; }
      renderAll();
      if (syncConfig.url.trim() && syncConfig.secret.trim()) handleSyncNow({ silent: true });
    } else stopGuardianPolling();
  });

  // 1s direct-DOM timer tick & 1m NOW beam update (zero full DOM re-render)
  let tickCount = 0;
  setInterval(() => {
    tickCount += 1;
    if (isGuardianMode()) { if (tickCount % 10 === 0) renderGuardianView(); return; }
    updateTimers();
    if (tickCount % 60 === 0) updateDayNowBeam();
  }, 1000);

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {}));
  }

  applyStartupHash();
  renderAll();
  if (isGuardianMode()) { fetchMonitorSnapshot({ silent: false }); startGuardianPolling(); }
  else if (syncConfig.url.trim() && syncConfig.secret.trim()) handleSyncNow({ silent: true });
})();
