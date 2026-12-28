import type { AnswerKeyEntry, Submission, SubmissionAnswers } from '../types/models';

export interface ScoreBreakdown {
  score: number;
  maxScore: number;
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  mcResults: Record<string, 'correct' | 'wrong' | 'blank' | 'multi'>;
  tfResults: Record<string, Record<'a' | 'b' | 'c' | 'd', 'correct' | 'wrong' | 'blank'>>;
  saResults: Record<string, 'correct' | 'wrong' | 'blank'>;
}

export interface ScoringWeights {
  mcPoint: number; // default 0.25
  tfPoint: number; // max per TF question (default 1.0 using MOET progressive scale: 1=0.1, 2=0.25, 3=0.5, 4=1.0)
  saPoint: number; // default 0.5
}

const TF_PROGRESSIVE_SCALE = [0, 0.1, 0.25, 0.5, 1.0];

export function normalizeShortAnswer(value: string): string {
  return value.trim().replace(/\s+/g, '').replace(/,/g, '.').toLowerCase();
}

export function gradeSubmission(
  answers: SubmissionAnswers,
  answerKey: AnswerKeyEntry,
  weights: ScoringWeights = { mcPoint: 0.25, tfPoint: 1.0, saPoint: 0.5 }
): ScoreBreakdown {
  let score = 0;
  let maxScore = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;

  const mcResults: ScoreBreakdown['mcResults'] = {};
  const tfResults: ScoreBreakdown['tfResults'] = {};
  const saResults: ScoreBreakdown['saResults'] = {};

  // PHẦN I: Multiple Choice
  for (const [qKey, expected] of Object.entries(answerKey.mc || {})) {
    maxScore += weights.mcPoint;
    const given = (answers.mc?.[qKey] || '').trim().toUpperCase();
    if (!given) {
      mcResults[qKey] = 'blank';
      blankCount += 1;
    } else if (given === 'MULTI') {
      mcResults[qKey] = 'multi';
      wrongCount += 1;
    } else if (given === expected) {
      mcResults[qKey] = 'correct';
      correctCount += 1;
      score += weights.mcPoint;
    } else {
      mcResults[qKey] = 'wrong';
      wrongCount += 1;
    }
  }

  // PHẦN II: True/False (MOET progressive scoring)
  const letters: Array<'a' | 'b' | 'c' | 'd'> = ['a', 'b', 'c', 'd'];
  for (const [qKey, expectedMap] of Object.entries(answerKey.tf || {})) {
    maxScore += weights.tfPoint;
    const rowRes: Record<'a' | 'b' | 'c' | 'd', 'correct' | 'wrong' | 'blank'> = {
      a: 'blank',
      b: 'blank',
      c: 'blank',
      d: 'blank',
    };
    let subCorrect = 0;
    for (const letter of letters) {
      const expected = expectedMap[letter];
      const given = (answers.tf?.[qKey]?.[letter] || '').trim().toUpperCase();
      if (!given) {
        rowRes[letter] = 'blank';
        blankCount += 1;
      } else if (given === expected) {
        rowRes[letter] = 'correct';
        subCorrect += 1;
        correctCount += 1;
      } else {
        rowRes[letter] = 'wrong';
        wrongCount += 1;
      }
    }
    tfResults[qKey] = rowRes;
    score += weights.tfPoint * (TF_PROGRESSIVE_SCALE[subCorrect] ?? 0);
  }

  // PHẦN III: Short Answer
  for (const [qKey, expected] of Object.entries(answerKey.sa || {})) {
    maxScore += weights.saPoint;
    const given = answers.sa?.[qKey] || '';
    if (!given.trim()) {
      saResults[qKey] = 'blank';
      blankCount += 1;
    } else if (normalizeShortAnswer(given) === normalizeShortAnswer(expected)) {
      saResults[qKey] = 'correct';
      correctCount += 1;
      score += weights.saPoint;
    } else {
      saResults[qKey] = 'wrong';
      wrongCount += 1;
    }
  }

  return {
    score: Math.round(score * 100) / 100,
    maxScore: Math.round((maxScore || 10) * 100) / 100,
    correctCount,
    wrongCount,
    blankCount,
    mcResults,
    tfResults,
    saResults,
  };
}

export interface ScoreBucket {
  range: string;
  count: number;
}

export function buildScoreDistribution(submissions: Submission[]): ScoreBucket[] {
  const buckets = [
    { range: '0 - 2', min: 0, max: 2, count: 0 },
    { range: '2 - 4', min: 2, max: 4, count: 0 },
    { range: '4 - 5', min: 4, max: 5, count: 0 },
    { range: '5 - 6.5', min: 5, max: 6.5, count: 0 },
    { range: '6.5 - 8', min: 6.5, max: 8, count: 0 },
    { range: '8 - 9', min: 8, max: 9, count: 0 },
    { range: '9 - 10', min: 9, max: 10.01, count: 0 },
  ];

  for (const s of submissions) {
    const normalized = s.maxScore > 0 ? (s.score / s.maxScore) * 10 : s.score;
    const bucket = buckets.find((b) => normalized >= b.min && normalized < b.max) || buckets[buckets.length - 1];
    bucket.count += 1;
  }

  return buckets.map(({ range, count }) => ({ range, count }));
}

export interface QuestionErrorStat {
  key: string;
  label: string;
  section: 'MC' | 'TF';
  wrongRate: number;
  totalAttempts: number;
  wrongCount: number;
}

export function buildQuestionErrorStats(
  submissions: Submission[],
  answerKeysByVariant: Record<string, AnswerKeyEntry>
): QuestionErrorStat[] {
  const stats = new Map<string, { label: string; section: 'MC' | 'TF'; wrong: number; total: number }>();

  for (const sub of submissions) {
    const key = answerKeysByVariant[sub.variantCode];
    if (!key) continue;
    for (const [qNum, expected] of Object.entries(key.mc || {})) {
      const id = `mc-${qNum}`;
      const entry = stats.get(id) || { label: `Câu ${qNum}`, section: 'MC' as const, wrong: 0, total: 0 };
      entry.total += 1;
      if ((sub.answers.mc?.[qNum] || '').toUpperCase() !== expected) {
        entry.wrong += 1;
      }
      stats.set(id, entry);
    }
    for (const [qNum, expectedMap] of Object.entries(key.tf || {})) {
      for (const letter of ['a', 'b', 'c', 'd'] as const) {
        const id = `tf-${qNum}-${letter}`;
        const entry = stats.get(id) || {
          label: `Đ/S ${qNum}${letter}`,
          section: 'TF' as const,
          wrong: 0,
          total: 0,
        };
        entry.total += 1;
        if ((sub.answers.tf?.[qNum]?.[letter] || '').toUpperCase() !== expectedMap[letter]) {
          entry.wrong += 1;
        }
        stats.set(id, entry);
      }
    }
  }

  return Array.from(stats.entries())
    .map(([key, v]) => ({
      key,
      label: v.label,
      section: v.section,
      wrongRate: v.total > 0 ? Math.round((v.wrong / v.total) * 100) : 0,
      totalAttempts: v.total,
      wrongCount: v.wrong,
    }))
    .sort((a, b) => b.wrongRate - a.wrongRate);
}
