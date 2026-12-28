import type { AnswerKeyEntry, ExamVariant, Question } from '../types/models';

export const VARIANT_CODES = ['01', '02', '03'] as const;

/** Deterministic seeded PRNG (Mulberry32) so shuffles are reproducible. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleArray<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

export function buildTemplateCode(mcCount: number, tfCount: number, saCount: number): string {
  const pad2 = (n: number) => String(Math.max(0, n)).padStart(2, '0');
  const base = `TPL-${pad2(mcCount)}MC-${pad2(tfCount)}TF`;
  return saCount > 0 ? `${base}-${pad2(saCount)}SA` : base;
}

/**
 * Generates up to 3 shuffled exam variants (01, 02, 03).
 * Variant 01 keeps original order (clean master order), Variants 02 & 03 shuffle within each section
 * and permute A/B/C/D options while recalculating exact answer keys.
 */
export function generateExamVariants(
  examId: string,
  ownerId: string,
  questions: Question[],
  variantCount: number,
  seedBase = 2026
): Omit<ExamVariant, 'createdAt'>[] {
  const count = Math.max(1, Math.min(3, Math.floor(variantCount)));
  const mcQuestions = questions.filter((q) => q.type === 'mc').sort((a, b) => a.order - b.order);
  const tfQuestions = questions.filter((q) => q.type === 'tf').sort((a, b) => a.order - b.order);
  const saQuestions = questions.filter((q) => q.type === 'sa').sort((a, b) => a.order - b.order);
  const templateId = buildTemplateCode(mcQuestions.length, tfQuestions.length, saQuestions.length);

  const variants: Omit<ExamVariant, 'createdAt'>[] = [];

  for (let idx = 0; idx < count; idx++) {
    const code = VARIANT_CODES[idx];
    const rng = createSeededRng(seedBase + idx * 7919);

    const orderedMc = idx === 0 ? mcQuestions : shuffleArray(mcQuestions, rng);
    const orderedTf = idx === 0 ? tfQuestions : shuffleArray(tfQuestions, rng);
    const orderedSa = idx === 0 ? saQuestions : shuffleArray(saQuestions, rng);

    const optionOrders: Record<string, number[]> = {};
    const answerKey: AnswerKeyEntry = { mc: {}, tf: {}, sa: {} };

    orderedMc.forEach((q, qIdx) => {
      const perm = idx === 0 ? [0, 1, 2, 3] : shuffleArray([0, 1, 2, 3], rng);
      optionOrders[q.id] = perm;
      const origCorrectIdx = Math.max(0, OPTION_LETTERS.indexOf(q.correctOption || 'A'));
      const newCorrectIdx = perm.indexOf(origCorrectIdx);
      answerKey.mc[String(qIdx + 1)] = OPTION_LETTERS[newCorrectIdx >= 0 ? newCorrectIdx : 0];
    });

    orderedTf.forEach((q, qIdx) => {
      const stMap: Record<'a' | 'b' | 'c' | 'd', 'Đ' | 'S'> = {
        a: 'S',
        b: 'S',
        c: 'S',
        d: 'S',
      };
      (q.tfStatements || []).forEach((st) => {
        stMap[st.key] = st.isTrue ? 'Đ' : 'S';
      });
      answerKey.tf[String(qIdx + 1)] = stMap;
    });

    orderedSa.forEach((q, qIdx) => {
      answerKey.sa[String(qIdx + 1)] = (q.shortAnswer || '').trim();
    });

    variants.push({
      variantCode: code,
      ownerId,
      examId,
      templateId,
      questionOrder: [...orderedMc, ...orderedTf, ...orderedSa].map((q) => q.id),
      optionOrders,
      answerKey,
    });
  }

  return variants;
}

/**
 * Reconstructs ordered questions for a specific variant with options already permuted.
 */
export function resolveVariantQuestions(questions: Question[], variant: ExamVariant): Question[] {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const result: Question[] = [];
  for (const id of variant.questionOrder) {
    const q = byId.get(id);
    if (!q) continue;
    if (q.type === 'mc' && q.options && q.options.length === 4) {
      const perm = variant.optionOrders[q.id] || [0, 1, 2, 3];
      const newOptions = perm.map((origIdx) => q.options?.[origIdx] ?? '');
      const origCorrectIdx = Math.max(0, OPTION_LETTERS.indexOf(q.correctOption || 'A'));
      const newCorrectIdx = perm.indexOf(origCorrectIdx);
      result.push({
        ...q,
        options: newOptions,
        correctOption: OPTION_LETTERS[newCorrectIdx >= 0 ? newCorrectIdx : 0],
      });
    } else {
      result.push(q);
    }
  }
  return result;
}

export interface DuplexPageSlot {
  globalPageNumber: number; // 1-indexed inside merged PDF
  variantCode: string;
  variantPageNumber: number; // 1-indexed inside variant (0 if blank)
  variantTotalPages: number;
  isBlank: boolean;
  isOddPage: boolean;
}

/**
 * Strict duplex printing rule (PDF-02):
 * Every new exam variant MUST start on an odd page (front side of a physical sheet).
 * If a variant has an odd number of pages (1, 3, 5, ...), insert 1 blank page immediately after it.
 */
export function computeDuplexPrintPlan(
  variants: Array<{ variantCode: string; pageCount: number }>
): { pages: DuplexPageSlot[]; blankPagesAdded: number; physicalSheets: number } {
  const pages: DuplexPageSlot[] = [];
  let blankPagesAdded = 0;

  variants.forEach((v, idx) => {
    const safeCount = Math.max(1, v.pageCount);
    for (let p = 1; p <= safeCount; p++) {
      const globalPageNumber = pages.length + 1;
      pages.push({
        globalPageNumber,
        variantCode: v.variantCode,
        variantPageNumber: p,
        variantTotalPages: safeCount,
        isBlank: false,
        isOddPage: globalPageNumber % 2 === 1,
      });
    }
    const isLastVariant = idx === variants.length - 1;
    // Always insert blank page after an odd-page variant when followed by another variant
    // (or optionally keep even page alignment across the entire stack)
    if (!isLastVariant && safeCount % 2 === 1) {
      const globalPageNumber = pages.length + 1;
      blankPagesAdded += 1;
      pages.push({
        globalPageNumber,
        variantCode: v.variantCode,
        variantPageNumber: 0,
        variantTotalPages: safeCount,
        isBlank: true,
        isOddPage: globalPageNumber % 2 === 1,
      });
    }
  });

  return {
    pages,
    blankPagesAdded,
    physicalSheets: Math.ceil(pages.length / 2),
  };
}
