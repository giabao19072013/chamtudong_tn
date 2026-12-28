import type { OmrQrPayload, Student, SubmissionAnswers } from '../types/models';

export type StitchStatus = 'waiting_pages' | 'complete_graded' | 'partial_graded' | 'qr_error';

export interface ScannedPageRecord {
  pageIndex: number;
  totalPages: number;
  answers: SubmissionAnswers;
  studentSbd: string;
  cornersFound: boolean;
  elapsedMs: number;
  overlayDataUrl: string;
  thumbnailDataUrl: string;
  scannedAtIso: string;
}

export interface StitchedSheetRecord {
  sheetUid: string;
  examId: string;
  variantCode: string;
  templateId: string;
  classId?: string;
  studentId?: string;
  studentCode?: string;
  studentSbd: string;
  studentName: string;
  orderIndex?: number;
  totalPages: number;
  pages: Record<number, ScannedPageRecord>;
  status: StitchStatus;
  mergedAnswers: SubmissionAnswers;
  savedSubmissionId?: string;
  lastScore?: number;
  lastMaxScore?: number;
  lastCorrect?: number;
  lastWrong?: number;
  lastBlank?: number;
  updatedAtIso: string;
}

/**
 * Merges answers collected across multiple linked pages (e.g. Page 1 MC + Page 2 TF/SA)
 * without overwriting valid answers from other pages with blanks.
 */
export function mergePageAnswers(pages: Record<number, ScannedPageRecord>): SubmissionAnswers {
  const merged: SubmissionAnswers = { mc: {}, tf: {}, sa: {} };
  const orderedIndices = Object.keys(pages)
    .map(Number)
    .sort((a, b) => a - b);

  for (const idx of orderedIndices) {
    const p = pages[idx];
    if (!p?.answers) continue;
    for (const [qKey, val] of Object.entries(p.answers.mc || {})) {
      merged.mc[qKey] = val;
    }
    for (const [qKey, row] of Object.entries(p.answers.tf || {})) {
      merged.tf[qKey] = {
        a: row.a || merged.tf[qKey]?.a || '',
        b: row.b || merged.tf[qKey]?.b || '',
        c: row.c || merged.tf[qKey]?.c || '',
        d: row.d || merged.tf[qKey]?.d || '',
      };
    }
    for (const [qKey, val] of Object.entries(p.answers.sa || {})) {
      merged.sa[qKey] = val;
    }
  }
  return merged;
}

export function getMissingPages(record: Pick<StitchedSheetRecord, 'totalPages' | 'pages'>): number[] {
  const missing: number[] = [];
  const total = Math.max(1, record.totalPages);
  for (let i = 1; i <= total; i++) {
    if (!record.pages[i]) missing.push(i);
  }
  return missing;
}

/**
 * Pure auto-stitching state reducer supporting BOTH:
 * - Stream A (per-student): Front page -> Back page -> immediately completes same sheetUid
 * - Stream B (whole-class batch): All Front pages -> All Back pages -> stitches each pair by sheetUid
 */
export function upsertScannedPageToSession(
  session: Record<string, StitchedSheetRecord>,
  input: {
    qr: OmrQrPayload;
    pageRecord: ScannedPageRecord;
    fallbackVariant: string;
    studentMatch?: { classId: string; student: Student | null };
  }
): {
  nextSession: Record<string, StitchedSheetRecord>;
  record: StitchedSheetRecord;
  isNowComplete: boolean;
  missingPages: number[];
} {
  const { qr, pageRecord, fallbackVariant, studentMatch } = input;
  const pageIndex = Math.max(1, pageRecord.pageIndex || qr.pageIndex || 1);
  const totalPages = Math.max(pageIndex, pageRecord.totalPages || qr.totalPages || 1);
  const sheetUid =
    qr.sheetUid ||
    `SHEET_${qr.classId || 'NO_CLS'}_${qr.studentId || qr.index || pageRecord.studentSbd || 'UNK'}_V${qr.variant || fallbackVariant}`;

  const existing = session[sheetUid];
  const nextPages: Record<number, ScannedPageRecord> = {
    ...(existing?.pages || {}),
    [pageIndex]: {
      ...pageRecord,
      pageIndex,
      totalPages,
    },
  };

  const mergedAnswers = mergePageAnswers(nextPages);
  const finalTotal = Math.max(existing?.totalPages || 1, totalPages);
  const missingPages = getMissingPages({ totalPages: finalTotal, pages: nextPages });
  const isNowComplete = missingPages.length === 0;

  // Prefer SBD detected from Page 1 (front) if available, otherwise matched student SBD
  const frontSbd = nextPages[1]?.studentSbd;
  const resolvedStudent = studentMatch?.student;

  const updated: StitchedSheetRecord = {
    sheetUid,
    examId: qr.examId,
    variantCode: qr.variant || existing?.variantCode || fallbackVariant,
    templateId: qr.templateId || existing?.templateId || '',
    classId: studentMatch?.classId || qr.classId || existing?.classId,
    studentId: resolvedStudent?.id || qr.studentId || existing?.studentId,
    studentCode: resolvedStudent?.studentCode || existing?.studentCode,
    studentSbd: resolvedStudent?.sbd || frontSbd || existing?.studentSbd || pageRecord.studentSbd,
    studentName: resolvedStudent?.fullName || existing?.studentName || '',
    orderIndex: resolvedStudent?.orderIndex ?? qr.index ?? existing?.orderIndex,
    totalPages: finalTotal,
    pages: nextPages,
    status: isNowComplete ? 'complete_graded' : 'waiting_pages',
    mergedAnswers,
    savedSubmissionId: existing?.savedSubmissionId,
    lastScore: existing?.lastScore,
    lastMaxScore: existing?.lastMaxScore,
    lastCorrect: existing?.lastCorrect,
    lastWrong: existing?.lastWrong,
    lastBlank: existing?.lastBlank,
    updatedAtIso: new Date().toISOString(),
  };

  return {
    nextSession: {
      ...session,
      [sheetUid]: updated,
    },
    record: updated,
    isNowComplete,
    missingPages,
  };
}

/**
 * Counts session status buckets for the live Auto-Stitching dashboard.
 */
export function summarizeStitchSession(session: Record<string, StitchedSheetRecord>) {
  const list = Object.values(session);
  return {
    total: list.length,
    waiting: list.filter((r) => r.status === 'waiting_pages').length,
    complete: list.filter((r) => r.status === 'complete_graded').length,
    partial: list.filter((r) => r.status === 'partial_graded').length,
    qrErrors: list.filter((r) => r.status === 'qr_error').length,
  };
}
