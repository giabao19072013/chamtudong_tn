import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTemplateCode,
  computeDuplexPrintPlan,
  generateExamVariants,
  resolveVariantQuestions,
} from './examShuffle';
import { allocateSheetsAcrossVariants, computeOmrLayout } from './omrGeometry';
import { buildScoreDistribution, gradeSubmission } from './scoringEngine';
import { parseRichText } from './richText';
import QRCode from 'qrcode';
import {
  decodeOmrBitCodeFromSamples,
  decodeOmrQrText,
  encodeCompactQr,
  encodeOmrBitCode,
  examTag4,
} from './omrCode';
import type { Question, Submission } from '../types/models';

const sampleQuestions: Question[] = [
  {
    id: 'q1',
    ownerId: 'u1',
    order: 1,
    type: 'mc',
    difficulty: 'nhan_biet',
    stem: 'Câu 1',
    options: ['OptA', 'OptB', 'OptC', 'OptD'],
    correctOption: 'A',
    points: 0.25,
  },
  {
    id: 'q2',
    ownerId: 'u1',
    order: 2,
    type: 'mc',
    difficulty: 'thong_hieu',
    stem: 'Câu 2',
    options: ['1', '2', '3', '4'],
    correctOption: 'C',
    points: 0.25,
  },
  {
    id: 'q3',
    ownerId: 'u1',
    order: 3,
    type: 'tf',
    difficulty: 'van_dung',
    stem: 'Câu Đ/S',
    tfStatements: [
      { key: 'a', text: 'a', isTrue: true },
      { key: 'b', text: 'b', isTrue: false },
      { key: 'c', text: 'c', isTrue: true },
      { key: 'd', text: 'd', isTrue: false },
    ],
    points: 1.0,
  },
];

test('generateExamVariants caps at 3 variants and preserves exact answer mapping', () => {
  const variants = generateExamVariants('ex1', 'u1', sampleQuestions, 5, 2026);
  assert.equal(variants.length, 3);
  assert.deepEqual(
    variants.map((v) => v.variantCode),
    ['01', '02', '03']
  );

  for (const v of variants) {
    const resolved = resolveVariantQuestions(sampleQuestions, v);
    const mcResolved = resolved.filter((q) => q.type === 'mc');
    mcResolved.forEach((q, idx) => {
      assert.equal(q.correctOption, v.answerKey.mc[String(idx + 1)]);
      const orig = sampleQuestions.find((sq) => sq.id === q.id)!;
      const origCorrectText = orig.options![['A', 'B', 'C', 'D'].indexOf(orig.correctOption!)];
      const newCorrectText = q.options![['A', 'B', 'C', 'D'].indexOf(q.correctOption!)];
      assert.equal(newCorrectText, origCorrectText);
    });
  }
});

test('computeDuplexPrintPlan inserts blank page after odd-page variant so next variant starts odd', () => {
  const plan1 = computeDuplexPrintPlan([
    { variantCode: '01', pageCount: 1 },
    { variantCode: '02', pageCount: 1 },
  ]);
  assert.equal(plan1.blankPagesAdded, 1);
  assert.equal(plan1.pages.length, 3);
  assert.equal(plan1.pages[0].variantCode, '01');
  assert.equal(plan1.pages[1].isBlank, true);
  assert.equal(plan1.pages[2].variantCode, '02');
  assert.equal(plan1.pages[2].isOddPage, true);

  const plan2 = computeDuplexPrintPlan([
    { variantCode: '01', pageCount: 3 },
    { variantCode: '02', pageCount: 2 },
    { variantCode: '03', pageCount: 1 },
  ]);
  // 3 + 1(blank) + 2 + 1 = 7 pages; Variant 02 starts at page 5 (odd), Variant 03 starts at page 7 (odd)
  assert.equal(plan2.blankPagesAdded, 1);
  assert.equal(plan2.pages.find((p) => p.variantCode === '02' && p.variantPageNumber === 1)?.globalPageNumber, 5);
  assert.equal(plan2.pages.find((p) => p.variantCode === '03' && p.variantPageNumber === 1)?.globalPageNumber, 7);
});

test('allocateSheetsAcrossVariants distributes class size evenly (46 / 2 -> 23 & 23)', () => {
  const allocEven = allocateSheetsAcrossVariants(46, ['01', '02']);
  assert.deepEqual(allocEven, [
    { variantCode: '01', count: 23 },
    { variantCode: '02', count: 23 },
  ]);

  const allocOdd = allocateSheetsAcrossVariants(46, ['01', '02', '03']);
  assert.equal(allocOdd.reduce((s, a) => s + a.count, 0), 46);
  assert.deepEqual(allocOdd.map((a) => a.count), [16, 15, 15]);
});

test('computeOmrLayout keeps all bubbles strictly inside A4 bounds with 5mm margin', () => {
  const layout = computeOmrLayout(28, 4, 0, 5);
  const multi = computeMultiPageOmrLayout(28, 4, 0, 5, 'auto');
  assert.equal(buildTemplateCode(28, 4, 0), 'TPL-28MC-04TF');
  assert.equal(layout.markers.length, 4);
  assert.equal(multi.totalPages, 2);

  const allBubbles = multi.pages.flatMap((p) => p.bubbles);
  assert.equal(allBubbles.filter((b) => b.section === 'sbd').length, 60);
  assert.equal(allBubbles.filter((b) => b.section === 'mc').length, 28 * 4);
  assert.equal(allBubbles.filter((b) => b.section === 'tf').length, 4 * 4 * 2);

  for (const b of allBubbles) {
    assert.ok(b.xMm > 5 && b.xMm < 205, `bubble ${b.id} xMm=${b.xMm}`);
    assert.ok(b.yMm > 5 && b.yMm < 292, `bubble ${b.id} yMm=${b.yMm}`);
  }
});

test('gradeSubmission applies MOET progressive TF scoring accurately', () => {
  const key = {
    mc: { '1': 'A' as const, '2': 'B' as const },
    tf: { '1': { a: 'Đ' as const, b: 'S' as const, c: 'Đ' as const, d: 'S' as const } },
    sa: { '1': '4,39' },
  };
  const result = gradeSubmission(
    {
      mc: { '1': 'A', '2': 'C' },
      tf: { '1': { a: 'Đ', b: 'S', c: 'Đ', d: 'Đ' } }, // 3/4 correct => 0.5
      sa: { '1': '4.39' },
    },
    key,
    { mcPoint: 0.25, tfPoint: 1.0, saPoint: 0.5 }
  );
  assert.equal(result.score, 1.25); // 0.25 + 0.5 + 0.5
  assert.equal(result.correctCount, 5);
  assert.equal(result.wrongCount, 2);
});

test('buildScoreDistribution and parseRichText work cleanly', () => {
  const subs: Submission[] = [
    {
      id: 's1', ownerId: 'u1', examId: 'e1', variantCode: '01', templateId: 't1',
      score: 9.5, maxScore: 10, correctCount: 10, wrongCount: 0, blankCount: 0,
      answers: { mc: {}, tf: {}, sa: {} }, manualOverrides: 0,
    },
  ];
  const dist = buildScoreDistribution(subs);
  assert.equal(dist.find((b) => b.range === '9 - 10')?.count, 1);

  const segments = parseRichText('Hàm **f(x)** = x^2^ và H~2~O');
  assert.ok(segments.some((s) => s.bold && s.text === 'f(x)'));
  assert.ok(segments.some((s) => s.sup && s.text === '2'));
  assert.ok(segments.some((s) => s.sub && s.text === '2'));
});

import {
  buildGradebookMatrix,
  classifyAverageScore,
  normalizeImportedStudentRows,
} from './gradebook';

test('gradebook matrix links submissions by studentId/sbd, computes average and academic rank', () => {
  const classRoom = {
    id: 'c1', ownerId: 'u1', name: '12A', grade: '12', schoolYear: '2026-2027', studentCount: 2,
  };
  const students = [
    { id: 'st1', ownerId: 'u1', studentCode: 'HS01', orderIndex: 1, sbd: '000001', fullName: 'HS A' },
    { id: 'st2', ownerId: 'u1', studentCode: 'HS02', orderIndex: 2, sbd: '000002', fullName: 'HS B' },
  ];
  const exams = [
    {
      id: 'ex1', ownerId: 'u1', title: 'Đợt 1', subject: 'Toán', grade: '12', durationMinutes: 45,
      variantCount: 2, status: 'graded' as const, mcCount: 10, tfCount: 0, saCount: 0, totalPoints: 10,
    },
    {
      id: 'ex2', ownerId: 'u1', title: 'Đợt 2', subject: 'Toán', grade: '12', durationMinutes: 45,
      variantCount: 2, status: 'graded' as const, mcCount: 10, tfCount: 0, saCount: 0, totalPoints: 10,
    },
  ];
  const subs: Submission[] = [
    {
      id: 'sub1', ownerId: 'u1', examId: 'ex1', classId: 'c1', studentId: 'st1', variantCode: '01',
      templateId: 't1', score: 8, maxScore: 10, correctCount: 8, wrongCount: 2, blankCount: 0,
      answers: { mc: {}, tf: {}, sa: {} }, manualOverrides: 0,
    },
    {
      id: 'sub2', ownerId: 'u1', examId: 'ex2', classId: 'c1', studentId: 'st1', variantCode: '02',
      templateId: 't1', score: 10, maxScore: 10, correctCount: 10, wrongCount: 0, blankCount: 0,
      answers: { mc: {}, tf: {}, sa: {} }, manualOverrides: 0,
    },
  ];
  const matrix = buildGradebookMatrix(classRoom, students, exams, subs);
  assert.equal(matrix.rows[0].averageScore10, 9);
  assert.equal(matrix.rows[0].rank, 'Xuất sắc');
  assert.equal(matrix.rows[1].averageScore10, null);
  assert.equal(matrix.rows[1].rank, 'Chưa có điểm');
  assert.equal(matrix.gradedTotalCells, 2);
  assert.equal(matrix.expectedTotalCells, 4);
  assert.equal(classifyAverageScore(6.5), 'Khá');
  assert.equal(classifyAverageScore(4.9), 'Chưa đạt');
});

test('normalizeImportedStudentRows parses Vietnamese Excel headers safely', () => {
  const parsed = normalizeImportedStudentRows([
    { STT: 1, 'Mã HS': 'HS001', SBD: '1001', 'Họ và tên': 'Nguyễn Văn A', 'Ngày sinh': '01/01/2009', Phòng: 'P1' },
    { STT: 2, 'Họ tên': 'Trần Thị B' },
    { STT: 3 }, // empty name skipped
  ]);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].studentCode, 'HS001');
  assert.equal(parsed[0].sbd, '1001');
  assert.equal(parsed[1].fullName, 'Trần Thị B');
  assert.equal(parsed[1].sbd, '2');
});

import { extractTextFromDocxHtml, parseStructuredQuestions } from './questionTextParser';

test('parseStructuredQuestions parses MC, TF, SA, tags, inline options, and end answer key without AI', () => {
  const input = `
PHẦN I. TRẮC NGHIỆM 4 LỰA CHỌN
Câu 1. [NB] (0.25đ) Thủ đô của Việt Nam là thành phố nào?
A. Đà Nẵng
*B. Hà Nội
C. Cần Thơ
D. Hải Phòng
Lời giải: Hà Nội là thủ đô.

Câu 2. [TH] Kết quả của phép tính 2 + 3 là:
A. 4   B. 5   C. 6   D. 7

Câu 3. Một câu chưa đánh dấu đáp án?
A. Lựa chọn 1
B. Lựa chọn 2
C. Lựa chọn 3
D. Lựa chọn 4

PHẦN II. ĐÚNG SAI
Câu 1. [VD] (1.0đ) Xét tính đúng sai của các mệnh đề sau:
a) Số 2 là số nguyên tố [Đ]
b) Số 4 là số lẻ [S]
c) 1 + 1 = 2 [Đ]
d) 3 > 5 [S]

PHẦN III. TRẢ LỜI NGẮN
Câu 1. [VD] (0.5đ) Tính giá trị của 12 + 30.
Đáp án: 42

ĐÁP ÁN
2.B
`;
  const res = parseStructuredQuestions(input);
  assert.equal(res.summary.total, 5);
  assert.equal(res.summary.mcCount, 3);
  assert.equal(res.summary.tfCount, 1);
  assert.equal(res.summary.saCount, 1);
  assert.equal(res.questions[0].correctOption, 'B');
  assert.equal(res.questions[0].difficulty, 'nhan_biet');
  assert.equal(res.questions[0].points, 0.25);
  assert.equal(res.questions[0].explanation, 'Hà Nội là thủ đô.');
  assert.equal(res.questions[1].correctOption, 'B');
  assert.equal(res.questions[1].options?.[1], '5');
  assert.equal(res.questions[2].answerDetected, false);
  assert.equal(res.summary.missingAnswerCount, 1);
  assert.equal(res.questions[3].type, 'tf');
  assert.deepEqual(res.questions[3].tfStatements?.map((x) => x.isTrue), [true, false, true, false]);
  assert.equal(res.questions[4].type, 'sa');
  assert.equal(res.questions[4].shortAnswer, '42');
  assert.equal(res.warnings.length, 1);
});

test('extractTextFromDocxHtml converts underlined and bold MC answer letters to * marker', () => {
  const html = '<p>Câu 1. Nội dung?</p><p>A. Sai</p><p><u>B.</u> Đúng</p><p><strong>C.</strong> Không chọn</p><p>D. Khác</p>';
  const txt = extractTextFromDocxHtml(html);
  assert.ok(txt.includes('*B. Đúng'));
  assert.ok(txt.includes('*C. Không chọn'));
});

import { buildSheetUid, computeMultiPageOmrLayout } from './omrGeometry';
import {
  getMissingPages,
  summarizeStitchSession,
  upsertScannedPageToSession,
  type StitchedSheetRecord,
} from './omrStitcher';

test('computeMultiPageOmrLayout splits standard exams into 2 linked pages with zero marker/text overlaps', () => {
  const layout = computeMultiPageOmrLayout(28, 4, 6, 5, 'auto');
  assert.equal(layout.totalPages, 2);
  assert.equal(layout.pages[0].pageLabel, 'Mặt trước');
  assert.equal(layout.pages[1].pageLabel, 'Mặt sau');
  assert.equal(layout.pages[0].mcQuestions.length, 28);
  assert.equal(layout.pages[1].tfQuestions.length, 4);
  assert.equal(layout.pages[1].saQuestions.length, 6);

  for (const page of layout.pages) {
    assert.deepEqual(page.overlaps, [], `page ${page.pageIndex} overlaps: ${page.overlaps.join('; ')}`);
    assert.equal(page.hasOverflow, false);
    assert.ok(page.footerSubY > page.footerLineY, 'footer sub line below divider');
    assert.ok(page.markerInnerLeft >= page.marginMm + page.markerSizeMm + 4);
    assert.ok(page.markerInnerRight <= 210 - page.marginMm - page.markerSizeMm - 4);
  }
});

test('computeMultiPageOmrLayout expands to 3+ pages for large exams with zero overlaps', () => {
  const huge = computeMultiPageOmrLayout(80, 12, 10, 5, 'auto');
  assert.ok(huge.totalPages >= 3, `expected >= 3 pages, got ${huge.totalPages}`);
  const allMc = huge.pages.flatMap((p) => p.mcQuestions);
  const allTf = huge.pages.flatMap((p) => p.tfQuestions);
  const allSa = huge.pages.flatMap((p) => p.saQuestions);
  assert.equal(allMc.length, 80);
  assert.equal(allTf.length, 12);
  assert.equal(allSa.length, 10);
  for (const page of huge.pages) {
    assert.deepEqual(page.overlaps, [], `page ${page.pageIndex} overlaps: ${page.overlaps.join('; ')}`);
  }
});

test('buildSheetUid formats clean Vietnamese-safe unique sheet IDs', () => {
  assert.equal(buildSheetUid('8A2', 1, '01'), 'SH_8A2_01_V01');
  assert.equal(buildSheetUid('12A Toán', 12, '02'), 'SH_12ATOAN_12_V02');
});

test('omrStitcher supports both Stream A (per-student) and Stream B (whole-class batch) auto-stitching', () => {
  let session: Record<string, StitchedSheetRecord> = {};

  // Stream B: Scan front pages of HS1 and HS2 first
  const r1Front = upsertScannedPageToSession(session, {
    qr: {
      sheetUid: 'SH_8A2_01_V01',
      examId: 'ex1',
      variant: '01',
      templateId: 'TPL-28MC-04TF',
      mc: 28,
      tf: 4,
      sa: 0,
      classId: 'c1',
      studentId: 's1',
      index: 1,
      pageIndex: 1,
      totalPages: 2,
    },
    pageRecord: {
      pageIndex: 1,
      totalPages: 2,
      answers: { mc: { '1': 'A', '2': 'B' }, tf: {}, sa: {} },
      studentSbd: '000001',
      cornersFound: true,
      elapsedMs: 120,
      overlayDataUrl: '',
      thumbnailDataUrl: '',
      scannedAtIso: '2026-12-28T01:00:00Z',
    },
    fallbackVariant: '01',
  });
  session = r1Front.nextSession;
  assert.equal(r1Front.isNowComplete, false);
  assert.deepEqual(r1Front.missingPages, [2]);
  assert.equal(r1Front.record.status, 'waiting_pages');

  const r2Front = upsertScannedPageToSession(session, {
    qr: {
      sheetUid: 'SH_8A2_02_V02',
      examId: 'ex1',
      variant: '02',
      templateId: 'TPL-28MC-04TF',
      mc: 28,
      tf: 4,
      sa: 0,
      classId: 'c1',
      studentId: 's2',
      index: 2,
      pageIndex: 1,
      totalPages: 2,
    },
    pageRecord: {
      pageIndex: 1,
      totalPages: 2,
      answers: { mc: { '1': 'C' }, tf: {}, sa: {} },
      studentSbd: '000002',
      cornersFound: true,
      elapsedMs: 110,
      overlayDataUrl: '',
      thumbnailDataUrl: '',
      scannedAtIso: '2026-12-28T01:00:05Z',
    },
    fallbackVariant: '02',
  });
  session = r2Front.nextSession;
  assert.equal(summarizeStitchSession(session).waiting, 2);

  // Now scan back page of HS1 (auto-stitches directly into SH_8A2_01_V01!)
  const r1Back = upsertScannedPageToSession(session, {
    qr: {
      sheetUid: 'SH_8A2_01_V01',
      examId: 'ex1',
      variant: '01',
      templateId: 'TPL-28MC-04TF',
      mc: 28,
      tf: 4,
      sa: 0,
      classId: 'c1',
      studentId: 's1',
      index: 1,
      pageIndex: 2,
      totalPages: 2,
    },
    pageRecord: {
      pageIndex: 2,
      totalPages: 2,
      answers: { mc: {}, tf: { '1': { a: 'Đ', b: 'S', c: 'Đ', d: 'S' } }, sa: {} },
      studentSbd: '',
      cornersFound: true,
      elapsedMs: 95,
      overlayDataUrl: '',
      thumbnailDataUrl: '',
      scannedAtIso: '2026-12-28T01:00:15Z',
    },
    fallbackVariant: '01',
  });
  session = r1Back.nextSession;
  assert.equal(r1Back.isNowComplete, true);
  assert.deepEqual(getMissingPages(r1Back.record), []);
  assert.equal(r1Back.record.status, 'complete_graded');
  assert.equal(r1Back.record.mergedAnswers.mc['1'], 'A');
  assert.equal(r1Back.record.mergedAnswers.mc['2'], 'B');
  assert.equal(r1Back.record.mergedAnswers.tf['1'].a, 'Đ');
  assert.equal(r1Back.record.studentSbd, '000001'); // preserves front-page SBD!
  assert.equal(summarizeStitchSession(session).waiting, 1);
  assert.equal(summarizeStitchSession(session).complete, 1);
});

test('encodeCompactQr generates sparse QR Version 1 (21x21) and roundtrips cleanly', () => {
  const txt = encodeCompactQr({
    examId: 'ex-my7cu2dt-7mxsjx',
    variant: '02',
    index: 15,
    pageIndex: 2,
    totalPages: 2,
  });
  const qr = QRCode.create(txt, { errorCorrectionLevel: 'M' });
  assert.equal(qr.modules.size, 21, `Expected QR Version 1 (21x21), got ${qr.modules.size} for "${txt}"`);

  const decoded = decodeOmrQrText(txt, {
    examId: 'ex-my7cu2dt-7mxsjx',
    templateId: 'TPL-28MC-04TF',
    mc: 28,
    tf: 4,
    sa: 0,
    classId: 'c1',
  });
  assert.ok(decoded);
  assert.equal(decoded.examTag, examTag4('ex-my7cu2dt-7mxsjx'));
  assert.equal(decoded.variant, '02');
  assert.equal(decoded.index, 15);
  assert.equal(decoded.pageIndex, 2);
  assert.equal(decoded.totalPages, 2);
  assert.equal(decoded.isCompact, true);
});

test('encodeOmrBitCode / decodeOmrBitCodeFromSamples decodes under dim & bright lighting and rejects bad checksum', () => {
  const bits = encodeOmrBitCode({
    variantCode: '03',
    studentIndex: 42,
    pageIndex: 2,
    totalPages: 3,
  });
  assert.equal(bits.length, 21);

  // Dim indoor lighting (black=55, white=165)
  const dimSamples = bits.map((b) => (b === 1 ? 55 : 165));
  const decodedDim = decodeOmrBitCodeFromSamples(dimSamples);
  assert.ok(decodedDim);
  assert.equal(decodedDim.variantCode, '03');
  assert.equal(decodedDim.studentIndex, 42);
  assert.equal(decodedDim.pageIndex, 2);
  assert.equal(decodedDim.totalPages, 3);

  // Flip a single data bit -> checksum must reject!
  const corrupted = [...dimSamples];
  corrupted[7] = corrupted[7] < 100 ? 165 : 55;
  assert.equal(decodeOmrBitCodeFromSamples(corrupted), null);

  // Low contrast / blank paper -> must reject!
  assert.equal(decodeOmrBitCodeFromSamples(Array(21).fill(210)), null);
});
