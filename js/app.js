import { icon } from "./icons.js";
import {
  gradeQuestion,
  isAnswered,
  isFullyAnswered,
  summarizeSession,
  TYPE_WEIGHTS,
} from "./grading.js";
import { storage } from "./storage.js";

const TYPE_META = {
  single: { order: 0, label: "单选题", full: "一、单选题", icon: "checkCircle", unit: "题" },
  fill: { order: 1, label: "填空题", full: "二、填空题", icon: "edit", unit: "题" },
  tf: { order: 2, label: "判断题", full: "三、判断题", icon: "layers", unit: "题" },
  code: { order: 3, label: "程序填空题", full: "四、程序填空题", icon: "code", unit: "题" },
};
const TYPE_ORDER = ["single", "fill", "tf", "code"];
const CHOICE_KEYS = ["A", "B", "C", "D"];

const state = {
  meta: null,
  questions: [],
  qMap: new Map(),
  view: "home", // home | workspace | bank | wrong | bookmarks
  theme: storage.getPrefs().theme,
  autoRemoveWrong: storage.getPrefs().autoRemoveWrong,

  // Home launcher options
  launcher: {
    mode: "exam",        // exam | practice
    viewPref: "auto",    // auto | full | focus
    pool: "all",         // all | hot | weak
  },

  // Home focused practice filters
  filterTopic: "ALL",
  filterBatch: "ALL",    // ALL | D1 | D2 | D3 | D3NEW | HOT3 | UNSEEN

  // Bank / Wrong / Bookmarks view filters
  bankQuery: "",
  bankType: "ALL",
  bankTopic: "ALL",
  bankShowAns: true,
  wrongType: "ALL",
  bookmarkType: "ALL",

  // Active workspace session
  session: null,
  drawerOpen: false,
  modal: null, // { title, desc, confirmLabel, danger, onConfirm }
  timerHandle: null,
};

const appEl = document.getElementById("app");
const toastRoot = document.getElementById("toast-root");

/* ==========================================================================
   Utilities
   ========================================================================== */
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatRichText(text) {
  const safe = escapeHtml(text);
  return safe.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function formatDate(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.2s ease";
    setTimeout(() => el.remove(), 220);
  }, 2100);
}

function isDesktop() {
  return window.innerWidth >= 1024;
}

function applyTheme(theme) {
  state.theme = theme;
  if (theme === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  storage.setPref("theme", theme);
}

function toggleTheme() {
  applyTheme(state.theme === "dark" ? "light" : "dark");
  render();
}

/* ==========================================================================
   Filtering & Session Generation
   ========================================================================== */
function matchesBatch(q, batch, stats) {
  if (batch === "ALL") return true;
  if (batch === "D1") return q.days.includes("D1");
  if (batch === "D2") return q.days.includes("D2");
  if (batch === "D3") return q.days.includes("D3");
  if (batch === "D4") return q.days.includes("D4");
  if (batch === "D5") return q.days.includes("D5");
  if (batch === "D5NEW") return q.days.length === 1 && q.days[0] === "D5";
  if (batch === "HOT4") return q.days.length >= 4;
  if (batch === "UNSEEN") return !stats[q.id];
  return true;
}

function getFilteredQuestions(topic, batch, type = "ALL") {
  const stats = storage.getStats();
  return state.questions.filter((q) => {
    if (type !== "ALL" && q.type !== type) return false;
    if (topic !== "ALL" && q.topic !== topic) return false;
    if (!matchesBatch(q, batch, stats)) return false;
    return true;
  });
}

function drawFromPool(pool, count, strategy, stats, wrongMap) {
  if (pool.length <= count) return shuffle(pool);
  if (strategy === "hot") {
    const tier1 = shuffle(pool.filter((q) => q.days.length >= 3));
    const tier2 = shuffle(pool.filter((q) => q.days.length === 2));
    const tier3 = shuffle(pool.filter((q) => q.days.length < 2));
    return [...tier1, ...tier2, ...tier3].slice(0, count);
  }
  if (strategy === "weak") {
    const wrong = shuffle(pool.filter((q) => wrongMap[q.id]));
    const unseen = shuffle(pool.filter((q) => !wrongMap[q.id] && !stats[q.id]));
    const rest = shuffle(pool.filter((q) => !wrongMap[q.id] && stats[q.id]));
    return [...wrong, ...unseen, ...rest].slice(0, count);
  }
  return shuffle(pool).slice(0, count);
}

function createMockExam(kind = "full62") {
  const stats = storage.getStats();
  const wrongMap = storage.getWrongMap();
  const strategy = state.launcher.pool;
  const counts =
    kind === "quick20"
      ? { single: 10, fill: 4, tf: 5, code: 1 }
      : { single: 30, fill: 15, tf: 15, code: 2 };

  const picked = [];
  for (const t of TYPE_ORDER) {
    const pool = state.questions.filter((q) => q.type === t);
    picked.push(...drawFromPool(pool, counts[t], strategy, stats, wrongMap));
  }

  const label = kind === "quick20" ? "20 题快速模拟小测" : "62 题全真随机模拟卷";
  const viewMode =
    state.launcher.viewPref === "auto"
      ? isDesktop()
        ? "full"
        : "focus"
      : state.launcher.viewPref;

  startSession({
    kind,
    title: label,
    mode: state.launcher.mode, // exam | practice
    viewMode,
    questionIds: picked.map((q) => q.id),
    isMockBlueprint: kind === "full62" || kind === "quick20",
  });
}

function startFocusedPractice({ type = "ALL", order = "random", mode = "practice", questionIds = null, customTitle = null }) {
  let list;
  if (questionIds) {
    list = questionIds.map((id) => state.qMap.get(id)).filter(Boolean);
  } else {
    list = getFilteredQuestions(state.filterTopic, state.filterBatch, type);
  }

  if (!list.length) {
    toast("当前筛选条件下暂无题目，请切换筛选范围");
    return;
  }

  const ordered = order === "random" ? shuffle(list) : [...list];
  const typeLabel = type === "ALL" ? "综合专项" : TYPE_META[type].label;
  const modeSuffix = mode === "recite" ? " · 背题模式" : order === "random" ? " · 随机刷题" : " · 顺序刷题";
  const title = customTitle || `${typeLabel}${modeSuffix}`;

  const viewMode =
    mode === "recite" ? (isDesktop() ? "full" : "focus") : isDesktop() && ordered.length <= 20 ? "full" : "focus";

  startSession({
    kind: "practice",
    title,
    mode, // practice | recite | exam
    viewMode,
    questionIds: ordered.map((q) => q.id),
    isMockBlueprint: false,
  });
}

function startSession({ kind, title, mode, viewMode, questionIds, isMockBlueprint }) {
  stopTimer();
  state.session = {
    id: `sess_${Date.now()}`,
    kind,
    title,
    mode, // exam | practice | recite
    viewMode, // full | focus
    questionIds,
    isMockBlueprint,
    currentIndex: 0,
    answers: {},
    checked: {}, // { [qid]: true } for instant-feedback practice mode
    flags: {},
    submitted: false,
    reviewFilter: "all", // all | wrong | unanswered | flagged
    elapsedSec: 0,
    startedAt: Date.now(),
    summary: null,
  };
  state.drawerOpen = false;
  state.view = "workspace";
  persistActiveIfNeeded();
  startTimerIfNeeded();
  window.scrollTo({ top: 0, behavior: "instant" });
  render();
}

function resumeSavedSession() {
  const saved = storage.getActiveSession();
  if (!saved || !Array.isArray(saved.questionIds) || !saved.questionIds.length) {
    storage.saveActiveSession(null);
    render();
    return;
  }
  stopTimer();
  state.session = saved;
  state.drawerOpen = false;
  state.view = "workspace";
  startTimerIfNeeded();
  window.scrollTo({ top: 0, behavior: "instant" });
  render();
}

function persistActiveIfNeeded() {
  if (!state.session || state.session.submitted || state.session.mode === "recite") {
    return;
  }
  storage.saveActiveSession(state.session);
}

function startTimerIfNeeded() {
  stopTimer();
  if (!state.session || state.session.submitted || state.session.mode === "recite") return;
  state.timerHandle = setInterval(() => {
    if (!state.session || state.session.submitted || state.view !== "workspace") return;
    state.session.elapsedSec += 1;
    const text = formatClock(state.session.elapsedSec);
    document.querySelectorAll("[data-timer-display]").forEach((el) => {
      el.textContent = text;
    });
    if (state.session.elapsedSec % 10 === 0) {
      persistActiveIfNeeded();
    }
  }, 1000);
}

function stopTimer() {
  if (state.timerHandle) {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }
}

/* ==========================================================================
   Session Actions (Answer, Check, Submit, Navigate)
   ========================================================================== */
function getSessionQuestions() {
  if (!state.session) return [];
  return state.session.questionIds.map((id) => state.qMap.get(id)).filter(Boolean);
}

function getVisibleSessionItems() {
  const qs = getSessionQuestions();
  const s = state.session;
  const items = qs.map((q, idx) => ({ q, idx }));
  if (!s || !s.submitted || s.reviewFilter === "all") return items;
  return items.filter(({ q }) => {
    const res = s.summary?.results?.[q.id] || gradeQuestion(q, s.answers[q.id]);
    if (s.reviewFilter === "wrong") return !res.correct;
    if (s.reviewFilter === "unanswered") return !res.answered;
    if (s.reviewFilter === "flagged") return !!s.flags[q.id];
    return true;
  });
}

function setAnswer(qid, value, { autoCheckIfPractice = false, skipFullRender = false } = {}) {
  const s = state.session;
  if (!s || s.submitted || s.mode === "recite") return;
  if (s.mode === "practice" && s.checked[qid]) return;

  s.answers[qid] = value;

  if (autoCheckIfPractice && s.mode === "practice") {
    checkSingleQuestion(qid, { silentRender: skipFullRender });
    return;
  }

  persistActiveIfNeeded();
  if (skipFullRender) {
    updateLiveIndicators(qid);
  } else {
    render();
  }
}

function checkSingleQuestion(qid, { silentRender = false } = {}) {
  const s = state.session;
  if (!s || s.submitted || s.mode !== "practice") return;
  const q = state.qMap.get(qid);
  if (!q) return;

  s.checked[qid] = true;
  const res = gradeQuestion(q, s.answers[qid]);
  storage.recordAttempt(qid, res.correct, state.autoRemoveWrong);
  persistActiveIfNeeded();
  if (!silentRender) render();
}

function revealAnswerInPractice(qid) {
  const s = state.session;
  if (!s || s.submitted || s.mode !== "practice") return;
  if (!s.checked[qid]) {
    s.checked[qid] = true;
    const q = state.qMap.get(qid);
    if (q) {
      const res = gradeQuestion(q, s.answers[qid]);
      storage.recordAttempt(qid, res.correct, state.autoRemoveWrong);
    }
    persistActiveIfNeeded();
    render();
  }
}

function promptSubmitSession() {
  const s = state.session;
  if (!s || s.submitted) return;
  const qs = getSessionQuestions();
  let unanswered = 0;
  for (const q of qs) {
    if (!isFullyAnswered(q, s.answers[q.id])) unanswered += 1;
  }
  state.drawerOpen = false;
  if (unanswered > 0) {
    state.modal = {
      title: "确认交卷判分？",
      desc: `当前还有 ${unanswered} 道题未填写完整（含未答或程序题未填满）。交卷后将立即生成成绩单与逐题解析。`,
      confirmLabel: "确认交卷",
      danger: false,
      onConfirm: () => finalizeSubmitSession(),
    };
    render();
  } else {
    finalizeSubmitSession();
  }
}

function finalizeSubmitSession() {
  const s = state.session;
  if (!s || s.submitted) return;
  stopTimer();
  const qs = getSessionQuestions();
  const summary = summarizeSession(qs, s.answers);
  s.submitted = true;
  s.summary = summary;
  s.reviewFilter = "all";

  for (const q of qs) {
    // Avoid double-counting questions already checked in practice mode
    if (!s.checked[q.id]) {
      const res = summary.results[q.id];
      if (res.answered || s.mode === "exam") {
        storage.recordAttempt(q.id, res.correct, state.autoRemoveWrong);
      }
    }
  }

  if (s.isMockBlueprint || s.mode === "exam") {
    storage.addHistory({
      id: s.id,
      title: s.title,
      date: Date.now(),
      score: summary.totalEarnedPts,
      maxScore: summary.totalMaxPts,
      percent: summary.percent,
      correct: summary.totalCorrect,
      total: summary.total,
      elapsedSec: s.elapsedSec,
    });
  }

  storage.saveActiveSession(null);
  state.modal = null;
  state.drawerOpen = false;
  window.scrollTo({ top: 0, behavior: "smooth" });
  render();
  toast(`已交卷：得分 ${summary.totalEarnedPts} / ${summary.totalMaxPts}（答对 ${summary.totalCorrect}/${summary.total} 题）`);
}

function jumpToQuestion(idx) {
  const s = state.session;
  if (!s) return;
  const maxIdx = s.questionIds.length - 1;
  s.currentIndex = Math.max(0, Math.min(maxIdx, idx));
  state.drawerOpen = false;

  if (s.viewMode === "full") {
    // If filtered out during review, reset filter to "all" so jump target is always visible
    const targetId = s.questionIds[s.currentIndex];
    const targetEl = document.getElementById(`q-card-${targetId}`);
    if (!targetEl && s.submitted && s.reviewFilter !== "all") {
      s.reviewFilter = "all";
      render();
      requestAnimationFrame(() => {
        document.getElementById(`q-card-${targetId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }
    render();
    requestAnimationFrame(() => {
      document.getElementById(`q-card-${targetId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  } else {
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

function updateLiveIndicators(changedQid) {
  const s = state.session;
  if (!s) return;
  const qs = getSessionQuestions();
  let answeredCount = 0;
  for (const q of qs) {
    if (isAnswered(q, s.answers[q.id])) answeredCount += 1;
  }
  const pct = qs.length ? Math.round((answeredCount / qs.length) * 100) : 0;

  document.querySelectorAll("[data-answered-count]").forEach((el) => {
    el.textContent = `${answeredCount} / ${qs.length}`;
  });
  document.querySelectorAll("[data-progress-bar]").forEach((el) => {
    el.style.width = `${pct}%`;
  });

  if (changedQid) {
    const q = state.qMap.get(changedQid);
    const ans = isAnswered(q, s.answers[changedQid]);
    document.querySelectorAll(`.sheet-cell[data-qid="${changedQid}"]`).forEach((cell) => {
      cell.classList.toggle("is-answered", ans);
    });
  }
}

/* ==========================================================================
   Render: Top Navigation (Home / Bank / Wrong / Bookmarks)
   ========================================================================== */
function renderTopShell(contentHtml) {
  const wrongCount = Object.keys(storage.getWrongMap()).length;
  const bookmarkCount = storage.getBookmarks().size;

  const navItems = [
    { id: "home", label: "模拟考与专项", iconName: "home", badge: null },
    { id: "bank", label: "全库搜题背题", iconName: "search", badge: null },
    { id: "wrong", label: "错题本", iconName: "alert", badge: wrongCount || null, warn: true },
    { id: "bookmarks", label: "收藏夹", iconName: "bookmark", badge: bookmarkCount || null },
  ];

  const desktopTabs = navItems
    .map(
      (n) => `
      <button type="button" class="nav-tab ${state.view === n.id ? "is-active" : ""}" data-nav="${n.id}">
        ${icon(n.iconName, 16)}
        <span>${n.label}</span>
        ${n.badge ? `<span class="nav-badge ${n.warn ? "is-warn" : ""}">${n.badge}</span>` : ""}
      </button>`
    )
    .join("");

  const mobileTabs = navItems
    .map(
      (n) => `
      <button type="button" class="mobile-nav-btn ${state.view === n.id ? "is-active" : ""}" data-nav="${n.id}">
        ${icon(n.iconName, 20)}
        <span>${n.id === "home" ? "刷题" : n.id === "bank" ? "搜题" : n.label}</span>
        ${n.badge ? `<span class="mobile-nav-count ${n.warn ? "" : "is-accent"}">${n.badge > 99 ? "99+" : n.badge}</span>` : ""}
      </button>`
    )
    .join("");

  return `
    <header class="top-nav">
      <div class="top-nav-inner">
        <button type="button" class="brand-btn" data-nav="home">
          <span class="brand-mark">${icon("book", 16)}</span>
          <span>
            <span class="brand-title">大数据技术原理与应用</span>
            <span class="brand-sub">2026下 · 第 3 版教材核对 ${state.questions.length} 题</span>
          </span>
        </button>

        <nav class="nav-tabs" aria-label="主导航">${desktopTabs}</nav>

        <div class="top-actions">
          <button type="button" class="icon-btn" data-action="toggle-theme" aria-label="切换日间或夜间主题" title="切换主题">
            ${icon(state.theme === "dark" ? "sun" : "moon", 17)}
          </button>
        </div>
      </div>
    </header>

    <main class="page-shell">${contentHtml}</main>

    <nav class="mobile-nav" aria-label="底部导航">${mobileTabs}</nav>
  `;
}

/* ==========================================================================
   Render: Home View (Operate Workbench)
   ========================================================================== */
function renderHome() {
  const stats = storage.getStats();
  const wrongMap = storage.getWrongMap();
  const bookmarks = storage.getBookmarks();
  const history = storage.getHistory();
  const activeSaved = storage.getActiveSession();

  const totalQ = state.questions.length;
  const covered = Object.keys(stats).length;
  let totalAttempts = 0;
  let totalCorrectAttempts = 0;
  Object.values(stats).forEach((st) => {
    totalAttempts += st.attempts;
    totalCorrectAttempts += st.correct;
  });
  const accPct = totalAttempts ? Math.round((totalCorrectAttempts / totalAttempts) * 100) : 0;

  // Resume unfinished exam banner
  let resumeHtml = "";
  if (activeSaved && activeSaved.questionIds?.length) {
    let ansN = 0;
    for (const id of activeSaved.questionIds) {
      const q = state.qMap.get(id);
      if (q && isAnswered(q, activeSaved.answers?.[id])) ansN += 1;
    }
    resumeHtml = `
      <div class="resume-strip" role="region" aria-label="继续未完成练习">
        <div class="resume-info">
          <span class="resume-title">上次练习尚未结束：${escapeHtml(activeSaved.title)}</span>
          <span class="resume-meta tabular">已作答 ${ansN} / ${activeSaved.questionIds.length} 题 · 已用时 ${formatClock(activeSaved.elapsedSec || 0)}</span>
        </div>
        <div class="resume-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="resume-session">${icon("play", 15)}继续作答</button>
          <button type="button" class="btn btn-sm" data-action="discard-session">放弃进度</button>
        </div>
      </div>
    `;
  }

  // Batch counts (computed dynamically over active topic)
  const batchDefs = [
    { id: "ALL", label: "全部批次" },
    { id: "D1", label: "D1" },
    { id: "D2", label: "D2" },
    { id: "D3", label: "D3" },
    { id: "D4", label: "D4" },
    { id: "D5", label: "D5" },
    { id: "D5NEW", label: "D5 新增" },
    { id: "HOT4", label: "高频必考(≥4天)" },
    { id: "UNSEEN", label: "未做" },
  ];

  const topicChips = [
    { id: "ALL", label: "全部模块", count: getFilteredQuestions("ALL", state.filterBatch).length },
    ...state.meta.topics.map((t) => ({
      id: t,
      label: t,
      count: getFilteredQuestions(t, state.filterBatch).length,
    })),
  ]
    .map(
      (c) => `
      <button type="button" class="chip ${state.filterTopic === c.id ? "is-active" : ""}" data-filter-topic="${escapeHtml(c.id)}">
        <span>${escapeHtml(c.label)}</span>
        <span class="chip-num">${c.count}</span>
      </button>`
    )
    .join("");

  const batchChips = batchDefs
    .map((b) => {
      const cnt = getFilteredQuestions(state.filterTopic, b.id).length;
      return `
        <button type="button" class="chip ${state.filterBatch === b.id ? "is-active" : ""}" data-filter-batch="${b.id}">
          <span>${b.label}</span>
          <span class="chip-num">${cnt}</span>
        </button>`;
    })
    .join("");

  // Four question-type rows
  const filteredAllCount = getFilteredQuestions(state.filterTopic, state.filterBatch).length;
  const typeRowsHtml = TYPE_ORDER.map((t) => {
    const meta = TYPE_META[t];
    const items = getFilteredQuestions(state.filterTopic, state.filterBatch, t);
    const doneCount = items.filter((q) => stats[q.id]).length;
    const masteredCount = items.filter((q) => stats[q.id]?.lastCorrect).length;
    const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0;
    const disabled = items.length === 0 ? "disabled" : "";

    return `
      <div class="type-row">
        <div class="type-row-main">
          <div class="type-row-title-wrap">
            <span class="type-icon-box">${icon(meta.icon, 18)}</span>
            <div>
              <h3 class="type-row-name">${meta.full}</h3>
              <div class="type-row-meta">
                共 ${items.length} 题 · 已刷 ${doneCount} 题 · 最近掌握 ${masteredCount} 题
              </div>
            </div>
          </div>
          <div class="type-bar-wrap">
            <div class="mini-bar-head">
              <span>进度</span>
              <span class="tabular">${pct}%</span>
            </div>
            <div class="mini-bar" aria-hidden="true">
              <div class="mini-bar-fill" style="width:${pct}%"></div>
            </div>
          </div>
        </div>
        <div class="type-row-actions">
          <button type="button" class="btn btn-soft btn-sm" ${disabled} data-start-type="${t}" data-order="random" data-mode="practice">
            ${icon("shuffle", 15)}随机练习
          </button>
          <button type="button" class="btn btn-sm" ${disabled} data-start-type="${t}" data-order="seq" data-mode="practice">
            ${icon("list", 15)}顺序刷题
          </button>
          <button type="button" class="btn btn-ghost btn-sm" ${disabled} data-start-type="${t}" data-order="seq" data-mode="recite">
            ${icon("eye", 15)}背题
          </button>
        </div>
      </div>
    `;
  }).join("");

  // History table (if any)
  let historyHtml = "";
  if (history.length > 0) {
    const rows = history
      .slice(0, 8)
      .map(
        (h) => `
        <tr>
          <td>${escapeHtml(h.title)}</td>
          <td class="tabular"><strong>${h.score}</strong> / ${h.maxScore}（${h.percent}%）</td>
          <td class="tabular">${h.correct} / ${h.total} 题</td>
          <td class="tabular">${formatClock(h.elapsedSec)}</td>
          <td class="tabular">${formatDate(h.date)}</td>
        </tr>`
      )
      .join("");
    historyHtml = `
      <div class="section-head">
        <h2 class="section-title">最近模拟考记录</h2>
        <p class="section-sub">本地浏览器自动保留最近 ${history.length} 次成绩</p>
      </div>
      <div class="history-box">
        <table class="data-table">
          <thead>
            <tr>
              <th>试卷名称</th>
              <th>得分</th>
              <th>答对题数</th>
              <th>用时</th>
              <th>交卷时间</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  return renderTopShell(`
    ${resumeHtml}

    <section class="workbench-panel" aria-label="全真随机模拟卷">
      <div class="exam-launcher">
        <div class="launcher-head">
          <h1 class="launcher-title">全真机考随机组卷</h1>
          <p class="launcher-desc">按课程机考（CourseGrading）真实题型配比从 ${state.questions.length} 道教材核对题库中随机抽题；电脑端保留左侧答题卡导航，手机端自动切换单题专注与底部抽屉答题卡。</p>
        </div>

        <div class="blueprint-strip">
          <span class="blueprint-item">单选题 <strong>30</strong>（每题 2 分）</span>
          <span class="blueprint-item">填空题 <strong>15</strong>（每题 1 分）</span>
          <span class="blueprint-item">判断题 <strong>15</strong>（每题 1 分）</span>
          <span class="blueprint-item">程序填空 <strong>2</strong>（共 10 空 · 每空 1 分）</span>
          <span class="blueprint-item">合计 <strong>62 题 / 100 分</strong></span>
        </div>

        <div class="launcher-options">
          <div class="opt-group">
            <span class="opt-group-label">判分方式</span>
            <div class="seg-control">
              <button type="button" class="seg-btn ${state.launcher.mode === "exam" ? "is-active" : ""}" data-launcher-key="mode" data-launcher-val="exam">考场模式（交卷判分）</button>
              <button type="button" class="seg-btn ${state.launcher.mode === "practice" ? "is-active" : ""}" data-launcher-key="mode" data-launcher-val="practice">练习模式（即答即判）</button>
            </div>
          </div>

          <div class="opt-group">
            <span class="opt-group-label">抽题侧重</span>
            <div class="seg-control">
              <button type="button" class="seg-btn ${state.launcher.pool === "all" ? "is-active" : ""}" data-launcher-key="pool" data-launcher-val="all">全库随机</button>
              <button type="button" class="seg-btn ${state.launcher.pool === "hot" ? "is-active" : ""}" data-launcher-key="pool" data-launcher-val="hot">高频原题优先</button>
              <button type="button" class="seg-btn ${state.launcher.pool === "weak" ? "is-active" : ""}" data-launcher-key="pool" data-launcher-val="weak">未做与错题优先</button>
            </div>
          </div>

          <div class="opt-group">
            <span class="opt-group-label">卷面视图</span>
            <div class="seg-control">
              <button type="button" class="seg-btn ${state.launcher.viewPref === "auto" ? "is-active" : ""}" data-launcher-key="viewPref" data-launcher-val="auto">自动适配</button>
              <button type="button" class="seg-btn ${state.launcher.viewPref === "full" ? "is-active" : ""}" data-launcher-key="viewPref" data-launcher-val="full">整卷浏览</button>
              <button type="button" class="seg-btn ${state.launcher.viewPref === "focus" ? "is-active" : ""}" data-launcher-key="viewPref" data-launcher-val="focus">单题专注</button>
            </div>
          </div>
        </div>

        <div class="launcher-cta-row">
          <button type="button" class="btn btn-primary" data-action="start-mock-62">
            ${icon("play", 17)}开始 62 题随机模拟卷
          </button>
          <button type="button" class="btn" data-action="start-mock-20">
            ${icon("clock", 16)}20 题快速小测
          </button>
          ${
            Object.keys(wrongMap).length > 0
              ? `<button type="button" class="btn btn-danger" data-action="practice-wrong-all">${icon("alert", 16)}重做错题（${Object.keys(wrongMap).length}）</button>`
              : ""
          }
        </div>
      </div>

      <div class="progress-strip">
        <div class="progress-metrics">
          <span class="progress-metric">已覆盖题库 <strong>${covered} / ${totalQ}</strong></span>
          <span class="progress-metric">累计正确率 <strong>${totalAttempts ? accPct + "%" : "—"}</strong></span>
          <span class="progress-metric">待攻克错题 <strong>${Object.keys(wrongMap).length}</strong></span>
          <span class="progress-metric">已收藏 <strong>${bookmarks.size}</strong></span>
        </div>
        ${
          covered > 0 || Object.keys(wrongMap).length > 0 || history.length > 0
            ? `<button type="button" class="btn btn-ghost btn-sm" data-action="prompt-reset">${icon("trash", 14)}清空本地记录</button>`
            : `<span>依据《大数据技术原理与应用（第 3 版）》校验</span>`
        }
      </div>
    </section>

    <div class="section-head">
      <div>
        <h2 class="section-title">题型专项练习</h2>
        <p class="section-sub">先按知识点或批次筛选，再按题型随机刷题、顺序刷题或直接背题</p>
      </div>
      ${
        state.filterTopic !== "ALL" || state.filterBatch !== "ALL"
          ? `<button type="button" class="btn btn-soft btn-sm" ${filteredAllCount === 0 ? "disabled" : ""} data-start-type="ALL" data-order="random" data-mode="practice">
               ${icon("shuffle", 15)}刷当前筛选全部（${filteredAllCount} 题）
             </button>`
          : ""
      }
    </div>

    <div class="filter-panel">
      <div class="filter-row">
        <span class="filter-label">知识模块</span>
        <div class="chip-bar">${topicChips}</div>
      </div>
      <div class="filter-row">
        <span class="filter-label">来源批次与掌握状态</span>
        <div class="chip-bar">${batchChips}</div>
      </div>
    </div>

    <section class="type-list" aria-label="四大题型专项列表">
      ${typeRowsHtml}
    </section>

    ${historyHtml}
  `);
}

/* ==========================================================================
   Render: Single Question Card (Used in Workspace & Bank Browser)
   ========================================================================== */
function renderFillWithBlanks(q, opts) {
  const { interactive, reveal, userVal, gradeRes } = opts;
  const makeBlankHtml = () => {
    if (reveal && !interactive) {
      return `<span class="blank-recite-ans">${escapeHtml(q.answer)}</span>`;
    }
    const cls = gradeRes
      ? gradeRes.correct
        ? "is-correct"
        : "is-wrong"
      : "";
    const disabled = !interactive ? "disabled" : "";
    const val = userVal || "";
    const ch = Math.max(10, Math.min(28, val.length + 4));
    const correction =
      gradeRes && !gradeRes.correct
        ? `<span class="blank-correction">${escapeHtml(q.answer)}</span>`
        : "";
    return `<input type="text" class="blank-input ${cls}" data-fill-qid="${q.id}" value="${escapeHtml(val)}" placeholder="填写答案" autocomplete="off" autocapitalize="off" spellcheck="false" style="width:${ch}ch" ${disabled}>${correction}`;
  };

  let stemHtml;
  let codeHtml = "";
  if (q.code) {
    stemHtml = formatRichText(q.stem);
    const safeCode = escapeHtml(q.code);
    const renderedCode = safeCode.replace("____", makeBlankHtml());
    codeHtml = `<div class="code-scroll"><pre class="code-pre">${renderedCode}</pre></div>`;
  } else {
    const rich = formatRichText(q.stem);
    stemHtml = rich.replace("____", makeBlankHtml());
  }
  return `<p class="q-stem">${stemHtml}</p>${codeHtml}`;
}

function renderCodeWithBlanks(q, opts) {
  const { interactive, reveal, userArr, gradeRes } = opts;
  const safeCode = escapeHtml(q.code);
  let blankIdx = 0;
  const renderedCode = safeCode.replace(/____/g, () => {
    const idx = blankIdx++;
    const canon = q.blanks[idx] || "";
    if (reveal && !interactive) {
      return `<span class="code-blank-wrap"><span class="code-blank-idx">(${idx + 1})</span><span class="code-recite-ans">${escapeHtml(canon)}</span></span>`;
    }
    const val = Array.isArray(userArr) ? userArr[idx] || "" : "";
    const bRes = gradeRes?.blankResults?.[idx];
    const cls = bRes ? (bRes.correct ? "is-correct" : "is-wrong") : "";
    const disabled = !interactive ? "disabled" : "";
    const ch = Math.max(7, Math.min(20, Math.max(val.length, canon.length) + 1));
    const correction =
      bRes && !bRes.correct
        ? `<span class="blank-correction">${escapeHtml(canon)}</span>`
        : "";
    return `<span class="code-blank-wrap"><span class="code-blank-idx">(${idx + 1})</span><input type="text" class="code-blank-input ${cls}" data-code-qid="${q.id}" data-blank-idx="${idx}" value="${escapeHtml(val)}" placeholder="代码空${idx + 1}" autocomplete="off" autocapitalize="off" spellcheck="false" style="width:${ch}ch" ${disabled}>${correction}</span>`;
  });

  return `
    <p class="q-stem">${escapeHtml(q.stem)}</p>
    <div class="code-scroll"><pre class="code-pre">${renderedCode}</pre></div>
  `;
}

function renderFeedbackBlock(q, gradeRes, isRecite = false) {
  let verdictHtml = "";
  let boxCls = "";

  if (!isRecite && gradeRes) {
    if (gradeRes.correct) {
      boxCls = "is-ok";
      verdictHtml = `<div class="fb-verdict is-ok">${icon("check", 16)}回答正确</div>`;
    } else if (gradeRes.partial) {
      boxCls = "is-partial";
      verdictHtml = `<div class="fb-verdict is-partial">${icon("alert", 16)}部分正确（答对 ${gradeRes.correctCount} / ${gradeRes.totalBlanks} 空）</div>`;
    } else {
      boxCls = "is-err";
      verdictHtml = `<div class="fb-verdict is-err">${icon("x", 16)}${gradeRes.answered ? "回答有误" : "未作答"}</div>`;
    }
  }

  let ansText = "";
  if (q.type === "single") {
    const optIdx = CHOICE_KEYS.indexOf(q.answer);
    const optTxt = optIdx >= 0 ? q.options[optIdx] : "";
    ansText = `${q.answer}. ${optTxt}`;
  } else if (q.type === "tf") {
    ansText = q.answer ? "√ 正确" : "× 错误";
  } else if (q.type === "fill") {
    ansText = q.answer;
  } else if (q.type === "code") {
    ansText = q.blanks.map((b, i) => `(${i + 1}) ${b}`).join("  ·  ");
  }

  const expHtml =
    q.type === "code"
      ? `<ul class="fb-code-details">${q.details.map((d) => `<li>${formatRichText(d)}</li>`).join("")}</ul>`
      : `<p class="fb-exp">${formatRichText(q.explanation)}</p>`;

  return `
    <div class="q-feedback ${boxCls}">
      ${verdictHtml}
      <div class="fb-ans-line">教材标准答案：${escapeHtml(ansText)}</div>
      ${expHtml}
    </div>
  `;
}

function renderWorkspaceQuestion(q, globalIdx, displayNum) {
  const s = state.session;
  const bookmarks = storage.getBookmarks();
  const isRecite = s.mode === "recite";
  const isChecked = s.submitted || (s.mode === "practice" && !!s.checked[q.id]);
  const interactive = !isRecite && !isChecked;
  const userAns = s.answers[q.id];
  const gradeRes = isChecked ? (s.summary?.results?.[q.id] || gradeQuestion(q, userAns)) : null;

  let sheetCls = "";
  if (s.viewMode === "full" && s.currentIndex === globalIdx) sheetCls += " is-current";
  if (gradeRes) {
    if (gradeRes.correct) sheetCls += " is-correct";
    else if (gradeRes.partial) sheetCls += " is-partial";
    else sheetCls += " is-wrong";
  }

  const isFlagged = !!s.flags[q.id];
  const isBookmarked = bookmarks.has(q.id);
  const daysBadge =
    q.days.length >= 5
      ? `<span class="q-tag is-hot">5天全考</span>`
      : q.days.length >= 4
        ? `<span class="q-tag is-hot">高频(${q.days.length}天)</span>`
        : `<span class="q-tag">${q.days.join(" / ")}</span>`;

  let bodyInner = "";

  if (q.type === "single") {
    const optsHtml = q.options
      .map((opt, idx) => {
        const key = CHOICE_KEYS[idx];
        let cls = "";
        if (isRecite) {
          if (key === q.answer) cls = "is-correct";
        } else if (isChecked) {
          if (key === q.answer) cls = "is-correct";
          else if (userAns === key) cls = "is-wrong";
        } else if (userAns === key) {
          cls = "is-selected";
        }
        return `
          <button type="button" class="choice-btn ${cls}" data-pick-single="${q.id}" data-choice="${key}" ${interactive ? "" : "disabled"}>
            <span class="choice-key">${key}</span>
            <span class="choice-text">${escapeHtml(opt)}</span>
          </button>`;
      })
      .join("");
    bodyInner = `<p class="q-stem">${formatRichText(q.stem)}</p><div class="choice-list">${optsHtml}</div>`;
  } else if (q.type === "tf") {
    const makeTfBtn = (val, label, icoName) => {
      let cls = "";
      if (isRecite) {
        if (val === q.answer) cls = "is-correct";
      } else if (isChecked) {
        if (val === q.answer) cls = "is-correct";
        else if (userAns === val) cls = "is-wrong";
      } else if (userAns === val) {
        cls = "is-selected";
      }
      return `
        <button type="button" class="tf-btn ${cls}" data-pick-tf="${q.id}" data-val="${val}" ${interactive ? "" : "disabled"}>
          ${icon(icoName, 17)}<span>${label}</span>
        </button>`;
    };
    bodyInner = `
      <p class="q-stem">${formatRichText(q.stem)}</p>
      <div class="tf-group">
        ${makeTfBtn(true, "正确", "check")}
        ${makeTfBtn(false, "错误", "x")}
      </div>`;
  } else if (q.type === "fill") {
    bodyInner = renderFillWithBlanks(q, {
      interactive,
      reveal: isRecite,
      userVal: userAns,
      gradeRes,
    });
  } else if (q.type === "code") {
    bodyInner = renderCodeWithBlanks(q, {
      interactive,
      reveal: isRecite,
      userArr: userAns,
      gradeRes,
    });
  }

  // Practice mode explicit check action for fill / code (or "show answer" for any)
  let actionRow = "";
  if (s.mode === "practice" && !isChecked) {
    if (q.type === "fill" || q.type === "code") {
      actionRow = `
        <div class="q-action-row">
          <button type="button" class="btn btn-primary btn-sm" data-check-qid="${q.id}">${icon("check", 15)}核对本题</button>
          <button type="button" class="btn btn-ghost btn-sm" data-reveal-qid="${q.id}">${icon("eye", 15)}直接看答案</button>
        </div>`;
    } else {
      actionRow = `
        <div class="q-action-row">
          <button type="button" class="btn btn-ghost btn-sm" data-reveal-qid="${q.id}">${icon("eye", 15)}查看答案与解析</button>
        </div>`;
    }
  }

  const feedbackHtml = isRecite
    ? renderFeedbackBlock(q, null, true)
    : isChecked
      ? renderFeedbackBlock(q, gradeRes, false)
      : "";

  return `
    <article id="q-card-${q.id}" class="q-sheet ${sheetCls}" data-q-card="${globalIdx}">
      <div class="q-head">
        <div class="q-head-left">
          <span class="q-index">第 ${displayNum} 题</span>
          <span class="q-tag">${TYPE_META[q.type].label}</span>
          <span class="q-tag">${escapeHtml(q.topic)}</span>
          ${daysBadge}
        </div>
        <div class="q-head-actions">
          ${
            !isRecite
              ? `<button type="button" class="q-tool-btn ${isFlagged ? "is-flagged" : ""}" data-toggle-flag="${q.id}" title="标记待查">
                   ${icon(isFlagged ? "flagSolid" : "flag", 14)}<span>${isFlagged ? "已标记" : "标记"}</span>
                 </button>`
              : ""
          }
          <button type="button" class="q-tool-btn ${isBookmarked ? "is-bookmarked" : ""}" data-toggle-bookmark="${q.id}" title="收藏本题">
            ${icon(isBookmarked ? "bookmarkSolid" : "bookmark", 14)}<span>${isBookmarked ? "已收藏" : "收藏"}</span>
          </button>
        </div>
      </div>
      <div class="q-body">
        ${bodyInner}
        ${actionRow}
        ${feedbackHtml}
      </div>
    </article>
  `;
}

/* ==========================================================================
   Render: Answer-Sheet Matrix (Shared by Desktop Rail & Mobile Drawer)
   ========================================================================== */
function renderAnswerSheetBody() {
  const s = state.session;
  const qs = getSessionQuestions();

  // Group indices by question type preserving order
  const groups = [];
  const seen = new Map();
  qs.forEach((q, idx) => {
    if (!seen.has(q.type)) {
      const grp = { type: q.type, items: [] };
      seen.set(q.type, grp);
      groups.push(grp);
    }
    seen.get(q.type).items.push({ q, idx, localNum: seen.get(q.type).items.length + 1 });
  });

  const isGradedMode = s.submitted || s.mode === "practice";
  const legendHtml = isGradedMode
    ? `
      <div class="sheet-legend">
        <span class="legend-item"><span class="legend-dot" style="background:var(--ok)"></span>正确</span>
        <span class="legend-item"><span class="legend-dot" style="background:var(--err)"></span>错误</span>
        <span class="legend-item"><span class="legend-dot" style="background:var(--warn)"></span>部分对</span>
        <span class="legend-item"><span class="legend-dot" style="background:var(--border-strong)"></span>未答</span>
      </div>`
    : `
      <div class="sheet-legend">
        <span class="legend-item"><span class="legend-dot" style="background:#2563eb"></span>已作答</span>
        <span class="legend-item"><span class="legend-dot" style="background:var(--border-strong)"></span>未作答</span>
        <span class="legend-item"><span class="legend-dot" style="background:#f59e0b"></span>已标记</span>
      </div>`;

  const groupsHtml = groups
    .map((g) => {
      const cells = g.items
        .map(({ q, idx, localNum }) => {
          let cls = "";
          const checked = s.submitted || (s.mode === "practice" && !!s.checked[q.id]);
          if (checked) {
            const res = s.summary?.results?.[q.id] || gradeQuestion(q, s.answers[q.id]);
            if (res.correct) cls += " is-correct";
            else if (res.partial) cls += " is-partial";
            else cls += " is-wrong";
          } else if (isAnswered(q, s.answers[q.id])) {
            cls += " is-answered";
          }
          if (s.currentIndex === idx) cls += " is-current";
          if (s.flags[q.id]) cls += " is-flagged";
          return `<button type="button" class="sheet-cell ${cls}" data-jump-idx="${idx}" data-qid="${q.id}" aria-label="${TYPE_META[g.type].label} 第 ${localNum} 题">${localNum}</button>`;
        })
        .join("");

      return `
        <div class="sheet-group">
          <div class="sheet-group-title">
            <span>${TYPE_META[g.type].label}</span>
            <span class="tabular">${g.items.length} 题</span>
          </div>
          <div class="sheet-grid">${cells}</div>
        </div>
      `;
    })
    .join("");

  return `${legendHtml}${groupsHtml}`;
}

/* ==========================================================================
   Render: Result Panel (After Submission)
   ========================================================================== */
function renderResultPanel() {
  const s = state.session;
  const sum = s.summary;
  if (!sum) return "";

  const wrongCount = sum.total - sum.totalCorrect;
  const unansweredCount = sum.total - sum.totalAnswered;
  const flaggedCount = Object.values(s.flags).filter(Boolean).length;

  const rows = TYPE_ORDER.filter((t) => sum.byType[t].total > 0)
    .map((t) => {
      const b = sum.byType[t];
      const extra = t === "code" ? `（答对 ${b.blanksCorrect}/${b.blanksTotal} 空）` : "";
      const acc = b.maxPts > 0 ? Math.round((b.earnedPts / b.maxPts) * 100) : 0;
      return `
        <tr>
          <td>${TYPE_META[t].label}</td>
          <td class="tabular">${b.correct} / ${b.total} 题${extra}</td>
          <td class="tabular"><strong>${Math.round(b.earnedPts * 10) / 10}</strong> / ${b.maxPts} 分</td>
          <td class="tabular">${acc}%</td>
        </tr>`;
    })
    .join("");

  const scoreCls = sum.percent >= 60 ? "is-pass" : "is-fail";

  return `
    <section class="result-panel" aria-label="交卷成绩单">
      <div class="result-top">
        <div>
          <div class="result-score-line">
            <span class="result-score-val ${scoreCls}">${sum.totalEarnedPts}</span>
            <span class="result-score-meta tabular">/ ${sum.totalMaxPts} 分（得分率 ${sum.percent}%）</span>
          </div>
          <div class="result-score-meta tabular" style="margin-top:4px;">
            答对 ${sum.totalCorrect} / ${sum.total} 题 · 已答 ${sum.totalAnswered} 题 · 用时 ${formatClock(s.elapsedSec)}
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${
            wrongCount > 0
              ? `<button type="button" class="btn btn-danger btn-sm" data-action="retry-session-wrong">${icon("refresh", 15)}重做本次错题（${wrongCount}）</button>`
              : ""
          }
          ${
            s.isMockBlueprint
              ? `<button type="button" class="btn btn-primary btn-sm" data-action="restart-same-mock">${icon("shuffle", 15)}再来一套随机卷</button>`
              : ""
          }
          <button type="button" class="btn btn-sm" data-action="exit-workspace">返回首页</button>
        </div>
      </div>

      <div class="result-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>题型</th>
              <th>正确情况</th>
              <th>参考分值</th>
              <th>得分率</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>

      <div class="result-actions">
        <div class="chip-bar">
          <button type="button" class="chip ${s.reviewFilter === "all" ? "is-active" : ""}" data-review-filter="all">全部题目 <span class="chip-num">${sum.total}</span></button>
          <button type="button" class="chip ${s.reviewFilter === "wrong" ? "is-active" : ""}" data-review-filter="wrong">只看错题 <span class="chip-num">${wrongCount}</span></button>
          <button type="button" class="chip ${s.reviewFilter === "unanswered" ? "is-active" : ""}" data-review-filter="unanswered">只看未答 <span class="chip-num">${unansweredCount}</span></button>
          <button type="button" class="chip ${s.reviewFilter === "flagged" ? "is-active" : ""}" data-review-filter="flagged">只看标记 <span class="chip-num">${flaggedCount}</span></button>
        </div>
      </div>
    </section>
  `;
}

/* ==========================================================================
   Render: Exam & Practice Workspace
   ========================================================================== */
function renderWorkspace() {
  const s = state.session;
  const qs = getSessionQuestions();
  let answeredCount = 0;
  for (const q of qs) {
    if (isAnswered(q, s.answers[q.id])) answeredCount += 1;
  }
  const pct = qs.length ? Math.round((answeredCount / qs.length) * 100) : 0;
  const modeLabel =
    s.mode === "recite" ? "背题模式" : s.mode === "practice" ? "即答即判" : s.submitted ? "已交卷复盘" : "考场模拟";

  // Build question area depending on full vs focus view
  let canvasBody = "";
  if (s.submitted) {
    canvasBody += renderResultPanel();
  }

  const visibleItems = getVisibleSessionItems();

  if (visibleItems.length === 0) {
    canvasBody += `
      <div class="empty-state">
        ${icon("checkCircle", 28)}
        <h3>该筛选下没有题目</h3>
        <p>可切换回“全部题目”查看完整解析。</p>
        <button type="button" class="btn btn-soft btn-sm" data-review-filter="all">查看全部题目</button>
      </div>
    `;
  } else if (s.viewMode === "full") {
    let lastType = null;
    const typeCounters = { single: 0, fill: 0, tf: 0, code: 0 };
    const typeTotals = { single: 0, fill: 0, tf: 0, code: 0 };
    visibleItems.forEach(({ q }) => {
      typeTotals[q.type] += 1;
    });

    canvasBody += visibleItems
      .map(({ q, idx }) => {
        typeCounters[q.type] += 1;
        let banner = "";
        if (q.type !== lastType) {
          lastType = q.type;
          const weightNote =
            s.isMockBlueprint
              ? q.type === "code"
                ? `每空 1 分`
                : `每题 ${TYPE_WEIGHTS[q.type]} 分`
              : "";
          banner = `
            <div class="paper-sec-banner">
              <span>${TYPE_META[q.type].full}</span>
              <span class="paper-sec-meta">共 ${typeTotals[q.type]} 题${weightNote ? " · " + weightNote : ""}</span>
            </div>`;
        }
        return banner + renderWorkspaceQuestion(q, idx, typeCounters[q.type]);
      })
      .join("");
  } else {
    // Focus mode: locate currentIndex (or clamp to visibleItems during review filtering)
    let targetPos = visibleItems.findIndex((it) => it.idx === s.currentIndex);
    if (targetPos < 0) {
      targetPos = 0;
      s.currentIndex = visibleItems[0].idx;
    }
    const { q, idx } = visibleItems[targetPos];
    // Local number within same type
    const localNum =
      qs.slice(0, idx + 1).filter((item) => item.type === q.type).length;
    const hasPrev = targetPos > 0;
    const hasNext = targetPos < visibleItems.length - 1;
    const prevIdx = hasPrev ? visibleItems[targetPos - 1].idx : idx;
    const nextIdx = hasNext ? visibleItems[targetPos + 1].idx : idx;

    canvasBody += renderWorkspaceQuestion(q, idx, localNum);
    canvasBody += `
      <div class="focus-footer">
        <button type="button" class="btn" ${hasPrev ? "" : "disabled"} data-jump-idx="${prevIdx}">
          ${icon("chevronLeft", 17)}上一题
        </button>
        <span class="kbd-hint">
          快捷键 <span class="kbd">←</span><span class="kbd">→</span> 切题 · <span class="kbd">A–D</span> 单选 · <span class="kbd">1/2</span> 判断 · <span class="kbd">M</span> 标记
        </span>
        ${
          hasNext
            ? `<button type="button" class="btn btn-primary" data-jump-idx="${nextIdx}">下一题${icon("chevronRight", 17)}</button>`
            : !s.submitted && s.mode !== "recite"
              ? `<button type="button" class="btn btn-primary" data-action="submit-session">${icon("send", 15)}交卷判分</button>`
              : `<button type="button" class="btn" data-action="exit-workspace">完成并返回</button>`
        }
      </div>
    `;
  }

  // Current question info for mobile thumb bar
  const curQ = qs[s.currentIndex] || qs[0];
  const curFlagged = curQ && !!s.flags[curQ.id];
  const canPrev = s.currentIndex > 0;
  const canNext = s.currentIndex < qs.length - 1;

  const railSubmitBtn =
    s.mode === "recite"
      ? ""
      : s.submitted
        ? s.isMockBlueprint
          ? `<button type="button" class="btn btn-primary" data-action="restart-same-mock">${icon("shuffle", 15)}再来一套随机卷</button>`
          : s.summary && s.summary.total - s.summary.totalCorrect > 0
            ? `<button type="button" class="btn btn-primary" data-action="retry-session-wrong">${icon("refresh", 15)}重做本次错题</button>`
            : ""
        : `<button type="button" class="btn btn-primary" data-action="submit-session">${icon("send", 15)}交卷判分</button>`;

  const sheetHtml = renderAnswerSheetBody();

  return `
    <div class="workspace-layout">
      <!-- Desktop CourseGrading Left Exam Rail -->
      <aside class="exam-rail" aria-label="答题卡导航">
        <div class="rail-head">
          <h2 class="rail-course">大数据技术原理与应用<br>(2026下)</h2>
          <div class="rail-mode-line">
            <span>${escapeHtml(s.title)}</span>
            <span>${modeLabel}</span>
          </div>
        </div>

        <div class="rail-progress-box">
          <div class="rail-progress-row">
            <span>答题进度</span>
            <strong data-answered-count>${answeredCount} / ${qs.length}</strong>
          </div>
          <div class="rail-bar">
            <div class="rail-bar-fill" data-progress-bar style="width:${pct}%"></div>
          </div>
        </div>

        <div class="rail-scroll">
          ${sheetHtml}
        </div>

        <div class="rail-foot">
          ${
            s.mode !== "recite"
              ? `<div class="rail-clock"><span>${icon("clock", 14)} 已用时间</span><span data-timer-display>${formatClock(s.elapsedSec)}</span></div>`
              : ""
          }
          ${railSubmitBtn}
          <button type="button" class="btn btn-sm" style="background:var(--rail-surface);border-color:var(--rail-border);color:var(--rail-ink);" data-action="exit-workspace">
            ${icon("arrowLeft", 15)}返回主页
          </button>
        </div>
      </aside>

      <!-- Main Workspace Column -->
      <div class="ws-content-col">
        <header class="ws-header">
          <div class="ws-header-inner">
            <div class="ws-header-left">
              <button type="button" class="icon-btn icon-btn-light" data-action="exit-workspace" aria-label="返回主页" title="返回主页">
                ${icon("arrowLeft", 17)}
              </button>
              <span class="ws-title">${escapeHtml(s.title)}</span>
            </div>

            <div class="ws-header-right">
              ${
                s.mode !== "recite"
                  ? `<span class="ws-pill is-timer" title="用时">${icon("clock", 13)}<span data-timer-display>${formatClock(s.elapsedSec)}</span></span>`
                  : ""
              }
              <button type="button" class="icon-btn icon-btn-light" data-action="toggle-view-mode" title="切换整卷/单题视图">
                ${icon(s.viewMode === "full" ? "singleView" : "list", 16)}
                <span>${s.viewMode === "full" ? "单题" : "整卷"}</span>
              </button>
              <button type="button" class="icon-btn icon-btn-light" data-action="toggle-theme" aria-label="切换主题">
                ${icon(state.theme === "dark" ? "sun" : "moon", 16)}
              </button>
            </div>
          </div>
        </header>

        <main class="ws-main">
          <div class="ws-canvas">${canvasBody}</div>
        </main>
      </div>
    </div>

    <!-- Mobile Thumb-Zone Bottom Bar -->
    <div class="ws-mobile-bar" role="region" aria-label="移动端答题操作栏">
      <button type="button" class="btn" ${canPrev ? "" : "disabled"} data-jump-idx="${Math.max(0, s.currentIndex - 1)}" aria-label="上一题">
        ${icon("chevronLeft", 18)}
      </button>
      <button type="button" class="btn ws-sheet-trigger" data-action="open-drawer">
        ${icon("grid", 16)}
        <span class="tabular">答题卡 <span data-answered-count>${answeredCount} / ${qs.length}</span></span>
      </button>
      ${
        !s.submitted && s.mode !== "recite" && curQ
          ? `<button type="button" class="btn ${curFlagged ? "btn-soft" : ""}" data-toggle-flag="${curQ.id}" aria-label="标记本题">
               ${icon(curFlagged ? "flagSolid" : "flag", 17)}
             </button>`
          : ""
      }
      ${
        canNext
          ? `<button type="button" class="btn btn-primary" data-jump-idx="${s.currentIndex + 1}" aria-label="下一题">
               ${icon("chevronRight", 18)}
             </button>`
          : !s.submitted && s.mode !== "recite"
            ? `<button type="button" class="btn btn-primary" data-action="submit-session">交卷</button>`
            : `<button type="button" class="btn" data-action="exit-workspace">完成</button>`
      }
    </div>

    <!-- Mobile Answer-Sheet Bottom Sheet Drawer -->
    <div class="drawer-backdrop ${state.drawerOpen ? "is-open" : ""}" data-action="close-drawer"></div>
    <div class="drawer-sheet ${state.drawerOpen ? "is-open" : ""}" role="dialog" aria-modal="true" aria-label="答题卡">
      <div class="drawer-handle"></div>
      <div class="drawer-head">
        <h3 class="drawer-title">答题卡（<span class="tabular" data-answered-count>${answeredCount} / ${qs.length}</span>）</h3>
        <button type="button" class="icon-btn icon-btn-light" data-action="close-drawer" aria-label="关闭答题卡">
          ${icon("x", 18)}
        </button>
      </div>
      <div class="drawer-body">${sheetHtml}</div>
      <div class="drawer-foot">
        <button type="button" class="btn" data-action="close-drawer">继续作答</button>
        ${
          !s.submitted && s.mode !== "recite"
            ? `<button type="button" class="btn btn-primary" data-action="submit-session">${icon("send", 15)}交卷判分</button>`
            : ""
        }
      </div>
    </div>
  `;
}

/* ==========================================================================
   Render: Bank Search / Wrong Book / Bookmarks
   ========================================================================== */
function renderReadOnlyQuestionCard(q, idx, extraActionHtml = "") {
  const bookmarks = storage.getBookmarks();
  const isBookmarked = bookmarks.has(q.id);
  const showAns = state.view === "bank" ? state.bankShowAns : true;

  let bodyHtml = "";
  if (q.type === "single") {
    const opts = q.options
      .map((o, i) => {
        const k = CHOICE_KEYS[i];
        const cls = showAns && k === q.answer ? "is-correct" : "";
        return `
          <div class="choice-btn ${cls}" style="cursor:default;">
            <span class="choice-key">${k}</span>
            <span class="choice-text">${escapeHtml(o)}</span>
          </div>`;
      })
      .join("");
    bodyHtml = `<p class="q-stem">${formatRichText(q.stem)}</p><div class="choice-list">${opts}</div>`;
  } else if (q.type === "tf") {
    bodyHtml = `
      <p class="q-stem">${formatRichText(q.stem)}</p>
      ${
        showAns
          ? `<div class="tf-group">
               <div class="tf-btn ${q.answer ? "is-correct" : ""}" style="cursor:default;">${icon("check", 16)}正确</div>
               <div class="tf-btn ${!q.answer ? "is-correct" : ""}" style="cursor:default;">${icon("x", 16)}错误</div>
             </div>`
          : ""
      }`;
  } else if (q.type === "fill") {
    bodyHtml = renderFillWithBlanks(q, { interactive: false, reveal: showAns, userVal: "", gradeRes: null });
  } else if (q.type === "code") {
    bodyHtml = renderCodeWithBlanks(q, { interactive: false, reveal: showAns, userArr: [], gradeRes: null });
  }

  return `
    <article class="q-sheet">
      <div class="q-head">
        <div class="q-head-left">
          <span class="q-index">#${idx + 1}</span>
          <span class="q-tag">${TYPE_META[q.type].label}</span>
          <span class="q-tag">${escapeHtml(q.topic)}</span>
          <span class="q-tag">${q.days.join(" / ")}</span>
        </div>
        <div class="q-head-actions">
          ${extraActionHtml}
          <button type="button" class="q-tool-btn ${isBookmarked ? "is-bookmarked" : ""}" data-toggle-bookmark="${q.id}">
            ${icon(isBookmarked ? "bookmarkSolid" : "bookmark", 14)}<span>${isBookmarked ? "已收藏" : "收藏"}</span>
          </button>
        </div>
      </div>
      <div class="q-body">
        ${bodyHtml}
        ${showAns ? renderFeedbackBlock(q, null, true) : ""}
      </div>
    </article>
  `;
}

function getBankMatches() {
  const kw = state.bankQuery.trim().toLowerCase();
  return state.questions.filter((q) => {
    if (state.bankType !== "ALL" && q.type !== state.bankType) return false;
    if (state.bankTopic !== "ALL" && q.topic !== state.bankTopic) return false;
    if (!kw) return true;
    const hay = [
      q.stem,
      q.name || "",
      q.topic,
      ...(q.options || []),
      q.code || "",
      typeof q.answer === "string" ? q.answer : "",
      ...(q.blanks || []),
      q.explanation || "",
      ...(q.details || []),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(kw);
  });
}

function renderBankResultsInner() {
  const list = getBankMatches();
  if (!list.length) {
    return `
      <div class="empty-state">
        ${icon("search", 28)}
        <h3>未检索到匹配题目</h3>
        <p>尝试换一个关键词，如 HDFS、Region、Hive、MapReduce、CAP 或代码类名。</p>
      </div>
    `;
  }
  return list.map((q, idx) => renderReadOnlyQuestionCard(q, idx)).join("");
}

function renderBank() {
  const list = getBankMatches();
  const typeChips = [
    { id: "ALL", label: "全部题型" },
    ...TYPE_ORDER.map((t) => ({ id: t, label: TYPE_META[t].label })),
  ]
    .map(
      (c) => `
      <button type="button" class="chip ${state.bankType === c.id ? "is-active" : ""}" data-bank-type="${c.id}">
        ${c.label}
      </button>`
    )
    .join("");

  const topicChips = [
    { id: "ALL", label: "全部模块" },
    ...state.meta.topics.map((t) => ({ id: t, label: t })),
  ]
    .map(
      (c) => `
      <button type="button" class="chip ${state.bankTopic === c.id ? "is-active" : ""}" data-bank-topic="${escapeHtml(c.id)}">
        ${escapeHtml(c.label)}
      </button>`
    )
    .join("");

  return renderTopShell(`
    <div class="section-head" style="margin-top:0;">
      <div>
        <h1 class="section-title" style="font-size:20px;">全库检索与背题</h1>
        <p class="section-sub tabular">匹配 <strong id="bank-match-count">${list.length}</strong> / ${state.questions.length} 题（关键词实时匹配题干、选项、代码与教材解析）</p>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" class="btn btn-sm" data-action="toggle-bank-ans">
          ${icon(state.bankShowAns ? "eyeOff" : "eye", 15)}${state.bankShowAns ? "隐藏答案解析" : "显示答案解析"}
        </button>
        <button type="button" class="btn btn-primary btn-sm" ${list.length === 0 ? "disabled" : ""} data-action="practice-bank-filtered">
          ${icon("play", 15)}刷当前筛选题目
        </button>
      </div>
    </div>

    <div class="toolbar-panel">
      <div class="search-row">
        <div class="search-box">
          ${icon("search", 17)}
          <input id="bank-search-input" class="search-input" type="search" value="${escapeHtml(state.bankQuery)}" placeholder="搜索题干、命令、关键字（如 NameNode、Region、cascade、WriteFile）…">
        </div>
      </div>
      <div class="chip-bar">${typeChips}</div>
      <div class="chip-bar">${topicChips}</div>
    </div>

    <div id="bank-results">${renderBankResultsInner()}</div>
  `);
}

function renderWrongBook() {
  const wrongMap = storage.getWrongMap();
  const allWrong = Object.keys(wrongMap)
    .map((id) => ({ q: state.qMap.get(id), meta: wrongMap[id] }))
    .filter((x) => x.q)
    .sort((a, b) => (b.meta.count - a.meta.count) || (b.meta.updatedAt - a.meta.updatedAt));

  const filtered = allWrong.filter((x) => state.wrongType === "ALL" || x.q.type === state.wrongType);

  const typeChips = [
    { id: "ALL", label: "全部", count: allWrong.length },
    ...TYPE_ORDER.map((t) => ({
      id: t,
      label: TYPE_META[t].label,
      count: allWrong.filter((x) => x.q.type === t).length,
    })),
  ]
    .map(
      (c) => `
      <button type="button" class="chip ${state.wrongType === c.id ? "is-active" : ""}" data-wrong-type="${c.id}">
        <span>${c.label}</span><span class="chip-num">${c.count}</span>
      </button>`
    )
    .join("");

  const listHtml = filtered.length
    ? filtered
        .map(({ q, meta }, idx) =>
          renderReadOnlyQuestionCard(
            q,
            idx,
            `<span class="q-tag is-hot tabular">错 ${meta.count} 次</span>
             <button type="button" class="q-tool-btn" data-remove-wrong="${q.id}">${icon("check", 14)}<span>移出</span></button>`
          )
        )
        .join("")
    : `
      <div class="empty-state">
        ${icon("checkCircle", 30)}
        <h3>${allWrong.length === 0 ? "错题本目前为空" : "该题型暂无错题"}</h3>
        <p>做模拟卷或专项练习时，答错的题目会自动收录到这里，方便考前集中消灭盲区。</p>
        <button type="button" class="btn btn-primary btn-sm" data-nav="home">去刷一套模拟卷</button>
      </div>`;

  return renderTopShell(`
    <div class="section-head" style="margin-top:0;">
      <div>
        <h1 class="section-title" style="font-size:20px;">错题本</h1>
        <p class="section-sub tabular">当前共收录 ${allWrong.length} 道错题</p>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" class="btn btn-sm ${state.autoRemoveWrong ? "btn-soft" : ""}" data-action="toggle-auto-remove">
          ${icon("check", 14)}答对自动移出：${state.autoRemoveWrong ? "开" : "关"}
        </button>
        ${
          filtered.length > 0
            ? `<button type="button" class="btn btn-primary btn-sm" data-action="practice-wrong-filtered">${icon("play", 15)}重练当前错题（${filtered.length}）</button>`
            : ""
        }
        ${
          allWrong.length > 0
            ? `<button type="button" class="btn btn-ghost btn-sm" data-action="prompt-clear-wrong">${icon("trash", 14)}清空</button>`
            : ""
        }
      </div>
    </div>

    ${allWrong.length > 0 ? `<div class="toolbar-panel"><div class="chip-bar">${typeChips}</div></div>` : ""}
    ${listHtml}
  `);
}

function renderBookmarks() {
  const bmSet = storage.getBookmarks();
  const allBm = [...bmSet].map((id) => state.qMap.get(id)).filter(Boolean);
  const filtered = allBm.filter((q) => state.bookmarkType === "ALL" || q.type === state.bookmarkType);

  const typeChips = [
    { id: "ALL", label: "全部", count: allBm.length },
    ...TYPE_ORDER.map((t) => ({
      id: t,
      label: TYPE_META[t].label,
      count: allBm.filter((q) => q.type === t).length,
    })),
  ]
    .map(
      (c) => `
      <button type="button" class="chip ${state.bookmarkType === c.id ? "is-active" : ""}" data-bookmark-type="${c.id}">
        <span>${c.label}</span><span class="chip-num">${c.count}</span>
      </button>`
    )
    .join("");

  const listHtml = filtered.length
    ? filtered.map((q, idx) => renderReadOnlyQuestionCard(q, idx)).join("")
    : `
      <div class="empty-state">
        ${icon("bookmark", 30)}
        <h3>${allBm.length === 0 ? "还没有收藏题目" : "该题型暂无收藏"}</h3>
        <p>在刷题、模拟考或全库背题时点击右上角“收藏”，即可把易混题和常考代码题加入这里。</p>
        <button type="button" class="btn btn-primary btn-sm" data-nav="bank">去全库挑题收藏</button>
      </div>`;

  return renderTopShell(`
    <div class="section-head" style="margin-top:0;">
      <div>
        <h1 class="section-title" style="font-size:20px;">收藏夹</h1>
        <p class="section-sub tabular">已收藏 ${allBm.length} 道重点题</p>
      </div>
      ${
        filtered.length > 0
          ? `<div style="display:flex;gap:8px;">
               <button type="button" class="btn btn-primary btn-sm" data-action="practice-bookmarks">${icon("play", 15)}刷收藏题（${filtered.length}）</button>
               <button type="button" class="btn btn-sm" data-action="recite-bookmarks">${icon("eye", 15)}背题模式</button>
             </div>`
          : ""
      }
    </div>

    ${allBm.length > 0 ? `<div class="toolbar-panel"><div class="chip-bar">${typeChips}</div></div>` : ""}
    ${listHtml}
  `);
}

function renderModal() {
  if (!state.modal) return "";
  const m = state.modal;
  return `
    <div class="modal-backdrop">
      <div class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="modal-title">
        <h3 id="modal-title" class="modal-title">${escapeHtml(m.title)}</h3>
        <p class="modal-desc">${escapeHtml(m.desc)}</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-sm" data-action="close-modal">取消</button>
          <button type="button" class="btn btn-sm ${m.danger ? "btn-danger" : "btn-primary"}" data-action="confirm-modal">${escapeHtml(m.confirmLabel)}</button>
        </div>
      </div>
    </div>
  `;
}

/* ==========================================================================
   Main Render Loop
   ========================================================================== */
function render() {
  if (!state.meta) return;
  let html = "";
  if (state.view === "workspace" && state.session) {
    html = renderWorkspace();
  } else if (state.view === "bank") {
    html = renderBank();
  } else if (state.view === "wrong") {
    html = renderWrongBook();
  } else if (state.view === "bookmarks") {
    html = renderBookmarks();
  } else {
    state.view = "home";
    html = renderHome();
  }
  appEl.innerHTML = html + renderModal();
}

/* ==========================================================================
   Delegated Event Handlers (Zero lost focus on text inputs!)
   ========================================================================== */
appEl.addEventListener("click", (e) => {
  if (e.target.classList && e.target.classList.contains("modal-backdrop")) {
    state.modal = null;
    render();
    return;
  }

  const btn = e.target.closest("button, [data-action], [data-nav]");
  if (!btn) return;

  // Navigation
  if (btn.dataset.nav) {
    if (state.view === "workspace") {
      persistActiveIfNeeded();
      stopTimer();
    }
    state.view = btn.dataset.nav;
    state.drawerOpen = false;
    window.scrollTo({ top: 0, behavior: "instant" });
    render();
    return;
  }

  // Launcher option buttons
  if (btn.dataset.launcherKey) {
    state.launcher[btn.dataset.launcherKey] = btn.dataset.launcherVal;
    render();
    return;
  }

  // Home filters
  if (btn.dataset.filterTopic !== undefined) {
    state.filterTopic = btn.dataset.filterTopic;
    render();
    return;
  }
  if (btn.dataset.filterBatch !== undefined) {
    state.filterBatch = btn.dataset.filterBatch;
    render();
    return;
  }

  // Start focused type practice
  if (btn.dataset.startType) {
    startFocusedPractice({
      type: btn.dataset.startType,
      order: btn.dataset.order || "random",
      mode: btn.dataset.mode || "practice",
    });
    return;
  }

  // Bank / Wrong / Bookmark filters
  if (btn.dataset.bankType !== undefined) {
    state.bankType = btn.dataset.bankType;
    render();
    return;
  }
  if (btn.dataset.bankTopic !== undefined) {
    state.bankTopic = btn.dataset.bankTopic;
    render();
    return;
  }
  if (btn.dataset.wrongType !== undefined) {
    state.wrongType = btn.dataset.wrongType;
    render();
    return;
  }
  if (btn.dataset.bookmarkType !== undefined) {
    state.bookmarkType = btn.dataset.bookmarkType;
    render();
    return;
  }

  // Answer picks in workspace
  if (btn.dataset.pickSingle) {
    setAnswer(btn.dataset.pickSingle, btn.dataset.choice, { autoCheckIfPractice: true });
    return;
  }
  if (btn.dataset.pickTf) {
    setAnswer(btn.dataset.pickTf, btn.dataset.val === "true", { autoCheckIfPractice: true });
    return;
  }
  if (btn.dataset.checkQid) {
    checkSingleQuestion(btn.dataset.checkQid);
    return;
  }
  if (btn.dataset.revealQid) {
    revealAnswerInPractice(btn.dataset.revealQid);
    return;
  }

  // Jump in answer sheet
  if (btn.dataset.jumpIdx !== undefined) {
    jumpToQuestion(Number(btn.dataset.jumpIdx));
    return;
  }

  // Flag & Bookmark
  if (btn.dataset.toggleFlag) {
    const qid = btn.dataset.toggleFlag;
    if (state.session) {
      state.session.flags[qid] = !state.session.flags[qid];
      persistActiveIfNeeded();
      render();
    }
    return;
  }
  if (btn.dataset.toggleBookmark) {
    const added = storage.toggleBookmark(btn.dataset.toggleBookmark);
    toast(added ? "已加入收藏夹" : "已取消收藏");
    render();
    return;
  }
  if (btn.dataset.removeWrong) {
    storage.removeWrong(btn.dataset.removeWrong);
    toast("已从错题本移出");
    render();
    return;
  }

  // Review filter
  if (btn.dataset.reviewFilter) {
    if (state.session) {
      state.session.reviewFilter = btn.dataset.reviewFilter;
      state.session.currentIndex = 0;
      render();
    }
    return;
  }

  // Named actions
  const action = btn.dataset.action;
  if (!action) return;

  switch (action) {
    case "toggle-theme":
      toggleTheme();
      break;
    case "start-mock-62":
      createMockExam("full62");
      break;
    case "start-mock-20":
      createMockExam("quick20");
      break;
    case "resume-session":
      resumeSavedSession();
      break;
    case "discard-session":
      storage.saveActiveSession(null);
      toast("已放弃上次未完成进度");
      render();
      break;
    case "exit-workspace":
      persistActiveIfNeeded();
      stopTimer();
      state.drawerOpen = false;
      state.view = "home";
      window.scrollTo({ top: 0, behavior: "instant" });
      render();
      break;
    case "toggle-view-mode":
      if (state.session) {
        state.session.viewMode = state.session.viewMode === "full" ? "focus" : "full";
        persistActiveIfNeeded();
        render();
        if (state.session.viewMode === "full") {
          const id = state.session.questionIds[state.session.currentIndex];
          requestAnimationFrame(() => {
            document.getElementById(`q-card-${id}`)?.scrollIntoView({ behavior: "instant", block: "start" });
          });
        }
      }
      break;
    case "open-drawer":
      state.drawerOpen = true;
      render();
      break;
    case "close-drawer":
      state.drawerOpen = false;
      render();
      break;
    case "submit-session":
      promptSubmitSession();
      break;
    case "retry-session-wrong":
      if (state.session?.summary) {
        const wrongIds = state.session.questionIds.filter(
          (id) => !state.session.summary.results[id]?.correct
        );
        startFocusedPractice({
          questionIds: wrongIds,
          order: "seq",
          mode: "practice",
          customTitle: "本次错题重练",
        });
      }
      break;
    case "restart-same-mock":
      if (state.session) {
        createMockExam(state.session.kind === "quick20" ? "quick20" : "full62");
      }
      break;
    case "toggle-bank-ans":
      state.bankShowAns = !state.bankShowAns;
      render();
      break;
    case "practice-bank-filtered": {
      const ids = getBankMatches().map((q) => q.id);
      startFocusedPractice({
        questionIds: ids,
        order: "random",
        mode: "practice",
        customTitle: `筛选题库练习（${ids.length} 题）`,
      });
      break;
    }
    case "practice-wrong-all": {
      const ids = Object.keys(storage.getWrongMap()).filter((id) => state.qMap.has(id));
      startFocusedPractice({
        questionIds: ids,
        order: "random",
        mode: "practice",
        customTitle: `错题专项重练（${ids.length} 题）`,
      });
      break;
    }
    case "practice-wrong-filtered": {
      const wrongMap = storage.getWrongMap();
      const ids = Object.keys(wrongMap).filter((id) => {
        const q = state.qMap.get(id);
        return q && (state.wrongType === "ALL" || q.type === state.wrongType);
      });
      startFocusedPractice({
        questionIds: ids,
        order: "random",
        mode: "practice",
        customTitle: `错题重练（${ids.length} 题）`,
      });
      break;
    }
    case "toggle-auto-remove":
      state.autoRemoveWrong = !state.autoRemoveWrong;
      storage.setPref("autoRemoveWrong", state.autoRemoveWrong);
      render();
      break;
    case "practice-bookmarks": {
      const ids = [...storage.getBookmarks()].filter((id) => {
        const q = state.qMap.get(id);
        return q && (state.bookmarkType === "ALL" || q.type === state.bookmarkType);
      });
      startFocusedPractice({
        questionIds: ids,
        order: "random",
        mode: "practice",
        customTitle: `收藏题练习（${ids.length} 题）`,
      });
      break;
    }
    case "recite-bookmarks": {
      const ids = [...storage.getBookmarks()].filter((id) => {
        const q = state.qMap.get(id);
        return q && (state.bookmarkType === "ALL" || q.type === state.bookmarkType);
      });
      startFocusedPractice({
        questionIds: ids,
        order: "seq",
        mode: "recite",
        customTitle: `收藏夹背题（${ids.length} 题）`,
      });
      break;
    }
    case "prompt-reset":
      state.modal = {
        title: "清空所有本地刷题记录？",
        desc: "这将清除做题进度、错题本、收藏夹和历史模拟考成绩（不会影响题库本身），且无法恢复。",
        confirmLabel: "确认清空",
        danger: true,
        onConfirm: () => {
          storage.resetAll();
          state.modal = null;
          render();
          toast("已清空本地记录");
        },
      };
      render();
      break;
    case "prompt-clear-wrong":
      state.modal = {
        title: "清空错题本？",
        desc: "确定要移除错题本中的全部题目吗？",
        confirmLabel: "确认清空",
        danger: true,
        onConfirm: () => {
          storage.clearWrong();
          state.modal = null;
          render();
          toast("已清空错题本");
        },
      };
      render();
      break;
    case "close-modal":
      state.modal = null;
      render();
      break;
    case "confirm-modal":
      if (state.modal?.onConfirm) state.modal.onConfirm();
      break;
  }
});

// Live text inputs (Fill blanks, Code blanks, Bank search) — ZERO full re-render so focus stays rock solid
appEl.addEventListener("input", (e) => {
  const target = e.target;

  if (target.id === "bank-search-input") {
    state.bankQuery = target.value;
    const resEl = document.getElementById("bank-results");
    const cntEl = document.getElementById("bank-match-count");
    if (resEl) resEl.innerHTML = renderBankResultsInner();
    if (cntEl) cntEl.textContent = String(getBankMatches().length);
    return;
  }

  if (target.dataset.fillQid) {
    const qid = target.dataset.fillQid;
    const val = target.value;
    target.style.width = `${Math.max(10, Math.min(30, val.length + 4))}ch`;
    setAnswer(qid, val, { skipFullRender: true });
    return;
  }

  if (target.dataset.codeQid) {
    const qid = target.dataset.codeQid;
    const idx = Number(target.dataset.blankIdx);
    const q = state.qMap.get(qid);
    if (!q || !state.session) return;
    const existing = Array.isArray(state.session.answers[qid])
      ? [...state.session.answers[qid]]
      : Array(q.blanks.length).fill("");
    existing[idx] = target.value;
    const canonLen = (q.blanks[idx] || "").length;
    target.style.width = `${Math.max(9, Math.min(24, Math.max(target.value.length, canonLen) + 2))}ch`;
    setAnswer(qid, existing, { skipFullRender: true });
  }
});

// Enter key navigation inside blank inputs + desktop keyboard shortcuts
document.addEventListener("keydown", (e) => {
  if (state.modal && e.key === "Escape") {
    state.modal = null;
    render();
    return;
  }
  if (state.drawerOpen && e.key === "Escape") {
    state.drawerOpen = false;
    render();
    return;
  }
  if (state.view !== "workspace" || !state.session) return;

  const target = e.target;
  const isTyping = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

  // Inside fill/code inputs: Enter advances to next blank or grades in practice mode
  if (isTyping && e.key === "Enter") {
    if (target.dataset.fillQid) {
      e.preventDefault();
      if (state.session.mode === "practice" && !state.session.checked[target.dataset.fillQid]) {
        checkSingleQuestion(target.dataset.fillQid);
      }
      return;
    }
    if (target.dataset.codeQid) {
      e.preventDefault();
      const qid = target.dataset.codeQid;
      const idx = Number(target.dataset.blankIdx);
      const nextInput = document.querySelector(
        `input[data-code-qid="${qid}"][data-blank-idx="${idx + 1}"]`
      );
      if (nextInput) {
        nextInput.focus();
      } else if (state.session.mode === "practice" && !state.session.checked[qid]) {
        checkSingleQuestion(qid);
      }
      return;
    }
    return;
  }

  if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;

  const s = state.session;
  if (s.viewMode !== "focus") return;
  const visible = getVisibleSessionItems();
  const pos = visible.findIndex((it) => it.idx === s.currentIndex);
  if (pos < 0) return;
  const curQ = visible[pos].q;

  if (e.key === "ArrowLeft" && pos > 0) {
    e.preventDefault();
    jumpToQuestion(visible[pos - 1].idx);
    return;
  }
  if (e.key === "ArrowRight" && pos < visible.length - 1) {
    e.preventDefault();
    jumpToQuestion(visible[pos + 1].idx);
    return;
  }

  const upper = e.key.toUpperCase();
  if (upper === "M" && s.mode !== "recite") {
    e.preventDefault();
    s.flags[curQ.id] = !s.flags[curQ.id];
    persistActiveIfNeeded();
    render();
    return;
  }

  if (s.submitted || s.mode === "recite") return;
  if (s.mode === "practice" && s.checked[curQ.id]) return;

  if (curQ.type === "single" && CHOICE_KEYS.includes(upper)) {
    const idx = CHOICE_KEYS.indexOf(upper);
    if (idx < curQ.options.length) {
      e.preventDefault();
      setAnswer(curQ.id, upper, { autoCheckIfPractice: true });
    }
  } else if (curQ.type === "tf") {
    if (e.key === "1" || upper === "T") {
      e.preventDefault();
      setAnswer(curQ.id, true, { autoCheckIfPractice: true });
    } else if (e.key === "2" || upper === "F") {
      e.preventDefault();
      setAnswer(curQ.id, false, { autoCheckIfPractice: true });
    }
  }
});

/* ==========================================================================
   Boot
   ========================================================================== */
async function boot() {
  try {
    const resp = await fetch("./data/questions.json", { cache: "no-cache" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    state.meta = data.meta;
    state.questions = data.questions;
    state.qMap = new Map(data.questions.map((q) => [q.id, q]));
    render();
  } catch (err) {
    appEl.innerHTML = `
      <div class="boot-screen">
        <p style="color:var(--err);font-weight:600;">题库数据加载失败（${escapeHtml(err.message)}）</p>
        <p style="font-size:13px;color:var(--ink-muted);">请确认通过 HTTP 服务或 GitHub Pages 访问，而非直接双击本地 HTML 文件。</p>
        <button type="button" class="btn btn-primary btn-sm" onclick="location.reload()">重新加载</button>
      </div>
    `;
  }
}

boot();
