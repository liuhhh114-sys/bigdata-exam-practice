// Lenient, textbook-aligned grading & scoring helpers

const FULLWIDTH_OFFSET = 0xfee0;

function toHalfWidth(str) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0x3000) {
      out += " ";
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - FULLWIDTH_OFFSET);
    } else {
      out += str[i];
    }
  }
  return out;
}

export function normalizeTextAnswer(val) {
  if (val == null) return "";
  return toHalfWidth(String(val))
    .trim()
    .toLowerCase()
    .replace(/[\s\-_'"`“”‘’。，、；;：:（）()《》]/g, "");
}

export function normalizeCodeAnswer(val) {
  if (val == null) return "";
  return toHalfWidth(String(val))
    .trim()
    .replace(/\s+/g, "")
    .replace(/^['"]|['"]$/g, "");
}

export function isAnswered(question, userAns) {
  if (userAns === undefined || userAns === null) return false;
  if (question.type === "single") return typeof userAns === "string" && userAns.length > 0;
  if (question.type === "tf") return typeof userAns === "boolean";
  if (question.type === "fill") return typeof userAns === "string" && userAns.trim().length > 0;
  if (question.type === "code") {
    return Array.isArray(userAns) && userAns.some((v) => typeof v === "string" && v.trim().length > 0);
  }
  return false;
}

export function isFullyAnswered(question, userAns) {
  if (question.type === "code") {
    return (
      Array.isArray(userAns) &&
      userAns.length === question.blanks.length &&
      userAns.every((v) => typeof v === "string" && v.trim().length > 0)
    );
  }
  return isAnswered(question, userAns);
}

export function gradeQuestion(question, userAns) {
  if (question.type === "single") {
    const answered = isAnswered(question, userAns);
    const correct = answered && userAns === question.answer;
    return { answered, correct, partial: false, earnedRatio: correct ? 1 : 0 };
  }

  if (question.type === "tf") {
    const answered = isAnswered(question, userAns);
    const correct = answered && userAns === question.answer;
    return { answered, correct, partial: false, earnedRatio: correct ? 1 : 0 };
  }

  if (question.type === "fill") {
    const answered = isAnswered(question, userAns);
    if (!answered) return { answered: false, correct: false, partial: false, earnedRatio: 0 };
    const normUser = normalizeTextAnswer(userAns);
    const accepted = (question.acceptedAnswers || [question.answer]).map(normalizeTextAnswer);
    const correct = accepted.includes(normUser);
    return { answered: true, correct, partial: false, earnedRatio: correct ? 1 : 0 };
  }

  if (question.type === "code") {
    const arr = Array.isArray(userAns) ? userAns : [];
    const totalBlanks = question.blanks.length;
    const blankResults = question.blanks.map((canon, idx) => {
      const raw = arr[idx] || "";
      const filled = raw.trim().length > 0;
      if (!filled) return { filled: false, correct: false };
      const acceptedList = (question.acceptedBlanks && question.acceptedBlanks[idx]) || [canon];
      // For code blanks: match exact normalized (case-sensitive first, then case-insensitive fallback for symbols/methods)
      const uNorm = normalizeCodeAnswer(raw);
      const exactMatch = acceptedList.some((a) => normalizeCodeAnswer(a) === uNorm);
      const ciMatch = acceptedList.some((a) => normalizeCodeAnswer(a).toLowerCase() === uNorm.toLowerCase());
      return { filled: true, correct: exactMatch || ciMatch };
    });
    const correctCount = blankResults.filter((r) => r.correct).length;
    const answered = blankResults.some((r) => r.filled);
    const correct = correctCount === totalBlanks;
    const partial = answered && !correct && correctCount > 0;
    return {
      answered,
      correct,
      partial,
      correctCount,
      totalBlanks,
      blankResults,
      earnedRatio: totalBlanks > 0 ? correctCount / totalBlanks : 0,
    };
  }

  return { answered: false, correct: false, partial: false, earnedRatio: 0 };
}

// 100-point mock rubric for the 62-question CourseGrading blueprint:
// 30 single * 2 + 15 fill * 1 + 15 tf * 1 + 2 code (5 blanks * 1) = 60 + 15 + 15 + 10 = 100
export const TYPE_WEIGHTS = {
  single: 2,
  fill: 1,
  tf: 1,
  code: 5, // 1 point per blank
};

export function summarizeSession(questions, answers) {
  const byType = {
    single: { total: 0, answered: 0, correct: 0, earnedPts: 0, maxPts: 0 },
    fill: { total: 0, answered: 0, correct: 0, earnedPts: 0, maxPts: 0 },
    tf: { total: 0, answered: 0, correct: 0, earnedPts: 0, maxPts: 0 },
    code: { total: 0, answered: 0, correct: 0, partial: 0, earnedPts: 0, maxPts: 0, blanksCorrect: 0, blanksTotal: 0 },
  };

  let totalAnswered = 0;
  let totalCorrect = 0;
  let totalEarnedPts = 0;
  let totalMaxPts = 0;
  const results = {};

  for (const q of questions) {
    const res = gradeQuestion(q, answers[q.id]);
    results[q.id] = res;
    const w = TYPE_WEIGHTS[q.type] || 1;
    const earned = res.earnedRatio * w;
    const bucket = byType[q.type];
    bucket.total += 1;
    bucket.maxPts += w;
    bucket.earnedPts += earned;
    if (res.answered) {
      bucket.answered += 1;
      totalAnswered += 1;
    }
    if (res.correct) {
      bucket.correct += 1;
      totalCorrect += 1;
    }
    if (q.type === "code") {
      if (res.partial) bucket.partial += 1;
      bucket.blanksCorrect += res.correctCount || 0;
      bucket.blanksTotal += res.totalBlanks || q.blanks.length;
    }
    totalEarnedPts += earned;
    totalMaxPts += w;
  }

  const percent = totalMaxPts > 0 ? Math.round((totalEarnedPts / totalMaxPts) * 100) : 0;
  return {
    total: questions.length,
    totalAnswered,
    totalCorrect,
    totalEarnedPts: Math.round(totalEarnedPts * 10) / 10,
    totalMaxPts,
    percent,
    byType,
    results,
  };
}
