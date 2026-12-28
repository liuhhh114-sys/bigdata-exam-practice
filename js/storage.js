// LocalStorage persistence for progress, wrong questions, bookmarks, saved sessions, and theme

const KEYS = {
  STATS: "bdquiz_v1_stats",        // { [qid]: { attempts, correct, lastCorrect, lastSeen } }
  WRONG: "bdquiz_v1_wrong",        // { [qid]: { count, updatedAt } }
  BOOKMARKS: "bdquiz_v1_bookmarks",// string[]
  HISTORY: "bdquiz_v1_history",    // [{ id, modeLabel, date, score, maxScore, correct, total, elapsedSec }]
  ACTIVE: "bdquiz_v1_active",      // unfinished exam/practice session snapshot
  PREFS: "bdquiz_v1_prefs",        // { theme, autoRemoveWrong }
};

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export const storage = {
  getStats() {
    return readJSON(KEYS.STATS, {});
  },

  recordAttempt(qid, isCorrect, autoRemoveWrong = false) {
    const stats = this.getStats();
    const cur = stats[qid] || { attempts: 0, correct: 0, lastCorrect: false, lastSeen: 0 };
    cur.attempts += 1;
    if (isCorrect) cur.correct += 1;
    cur.lastCorrect = isCorrect;
    cur.lastSeen = Date.now();
    stats[qid] = cur;
    writeJSON(KEYS.STATS, stats);

    const wrong = this.getWrongMap();
    if (!isCorrect) {
      wrong[qid] = { count: (wrong[qid]?.count || 0) + 1, updatedAt: Date.now() };
      writeJSON(KEYS.WRONG, wrong);
    } else if (autoRemoveWrong && wrong[qid]) {
      delete wrong[qid];
      writeJSON(KEYS.WRONG, wrong);
    }
  },

  getWrongMap() {
    return readJSON(KEYS.WRONG, {});
  },

  removeWrong(qid) {
    const wrong = this.getWrongMap();
    if (wrong[qid]) {
      delete wrong[qid];
      writeJSON(KEYS.WRONG, wrong);
    }
  },

  clearWrong() {
    writeJSON(KEYS.WRONG, {});
  },

  getBookmarks() {
    return new Set(readJSON(KEYS.BOOKMARKS, []));
  },

  toggleBookmark(qid) {
    const set = this.getBookmarks();
    if (set.has(qid)) set.delete(qid);
    else set.add(qid);
    writeJSON(KEYS.BOOKMARKS, [...set]);
    return set.has(qid);
  },

  getHistory() {
    return readJSON(KEYS.HISTORY, []);
  },

  addHistory(entry) {
    const list = this.getHistory();
    list.unshift(entry);
    writeJSON(KEYS.HISTORY, list.slice(0, 30));
  },

  getActiveSession() {
    return readJSON(KEYS.ACTIVE, null);
  },

  saveActiveSession(session) {
    if (!session) {
      localStorage.removeItem(KEYS.ACTIVE);
      return;
    }
    writeJSON(KEYS.ACTIVE, session);
  },

  getPrefs() {
    return {
      theme: "light",
      autoRemoveWrong: true,
      ...readJSON(KEYS.PREFS, {}),
    };
  },

  setPref(key, value) {
    const prefs = this.getPrefs();
    prefs[key] = value;
    writeJSON(KEYS.PREFS, prefs);
    return prefs;
  },

  resetAll() {
    localStorage.removeItem(KEYS.STATS);
    localStorage.removeItem(KEYS.WRONG);
    localStorage.removeItem(KEYS.BOOKMARKS);
    localStorage.removeItem(KEYS.HISTORY);
    localStorage.removeItem(KEYS.ACTIVE);
  },
};
