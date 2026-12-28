export const A4_WIDTH_MM = 210;
export const A4_HEIGHT_MM = 297;
export const DEFAULT_MARGIN_MM = 5;
export const CORNER_MARKER_SIZE_MM = 7;

import { OMR_BITCODE_CELL_MM, OMR_BITCODE_TOTAL_W_MM } from './omrCode';

export type OmrPaginationMode = 'auto' | 'duplex_2';

export interface BubbleCoord {
  id: string;
  section: 'sbd' | 'mc' | 'tf' | 'sa';
  questionKey: string; // e.g., "1", "1.a", "col0"
  choice: string; // e.g., "A", "Đ", "S", "0".."9"
  xMm: number; // center X on A4 (0..210)
  yMm: number; // center Y on A4 (0..297)
  radiusMm: number;
}

export interface RectMm {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OmrLayoutSpec {
  marginMm: number;
  markerSizeMm: number;
  markers: [RectMm, RectMm, RectMm, RectMm]; // TL, TR, BR, BL
  qrBox: RectMm;
  codeBox: RectMm;
  bitCodeBox: RectMm;
  headerBox: RectMm;
  infoBox: RectMm | null;
  sbdBox: RectMm | null;
  mcBannerY: number | null;
  mcRangeLabel: string | null;
  mcBlocks: Array<{ x: number; y: number; w: number; h: number; startQ: number; endQ: number }>;
  tfBannerY: number | null;
  tfBlocks: Array<{ x: number; y: number; w: number; h: number; qNum: number }>;
  saBannerY: number | null;
  saBlocks: Array<{ x: number; y: number; w: number; h: number; qNum: number }>;
  bubbles: BubbleCoord[];
  mcCount: number;
  tfCount: number;
  saCount: number;
  // Safe zone metrics (strictly clear of corner markers & footer)
  contentX: number;
  contentW: number;
  contentTopY: number;
  contentBottomY: number;
  markerInnerLeft: number;
  markerInnerRight: number;
  topCaptionY: number;
  footerLineY: number;
  footerTextY: number;
  footerSubY: number;
}

export interface OmrPageLayoutSpec extends OmrLayoutSpec {
  pageIndex: number; // 1-indexed
  totalPages: number;
  pageRole: 'front' | 'back' | 'extra';
  pageLabel: string; // "Mặt trước" | "Mặt sau" | "Trang 3"
  safeMarkerQuietZoneMm: number;
  mcQuestions: number[]; // exact question numbers rendered on this page
  tfQuestions: number[];
  saQuestions: number[];
  hasOverflow: boolean;
  overlaps: string[];
}

export interface MultiPageOmrLayout {
  totalPages: number;
  pages: OmrPageLayoutSpec[];
  mcCount: number;
  tfCount: number;
  saCount: number;
  marginMm: number;
}

function rectsIntersect(a: RectMm, b: RectMm, pad = 0): boolean {
  return (
    a.x - pad < b.x + b.w &&
    a.x + a.w + pad > b.x &&
    a.y - pad < b.y + b.h &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Sanitizes Vietnamese text into an ASCII-safe slug for Sheet UID generation.
 */
function slugifyClass(raw: string): string {
  const clean = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/[^a-zA-Z0-9]+/g, '')
    .toUpperCase()
    .slice(0, 10);
  return clean || 'LOP';
}

/**
 * Builds a unique, human-readable Sheet UID shared across all pages of a student's sheet.
 * Example: SH_8A2_01_V01
 */
export function buildSheetUid(
  className: string | undefined,
  orderIndex: number,
  variantCode: string
): string {
  const cls = slugifyClass(className || '');
  const idx = String(Math.max(1, Math.floor(orderIndex))).padStart(2, '0');
  const v = (variantCode || '01').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || '01';
  return `SH_${cls}_${idx}_V${v}`;
}

/**
 * Verifies mathematically that a page layout has zero overlaps, zero overflow,
 * and respects the quiet zone around all 4 black corner fiducial markers.
 */
export function checkOmrPageOverlaps(page: OmrLayoutSpec): string[] {
  const issues: string[] = [];
  const quiet = 1.5;

  // 1. Check markers strictly inside A4
  page.markers.forEach((mk, i) => {
    if (mk.x < 2 || mk.y < 2 || mk.x + mk.w > A4_WIDTH_MM - 2 || mk.y + mk.h > A4_HEIGHT_MM - 2) {
      issues.push(`Dấu định vị góc #${i + 1} quá sát mép giấy A4.`);
    }
  });

  const namedBoxes: Array<{ label: string; rect: RectMm }> = [
    { label: 'Khung tiêu đề', rect: page.headerBox },
    { label: 'Ô mã đề', rect: page.codeBox },
    { label: 'Ô mã QR', rect: page.qrBox },
    { label: 'Thanh mã ô đen OMR', rect: page.bitCodeBox },
  ];
  if (page.infoBox) namedBoxes.push({ label: 'Thông tin thí sinh', rect: page.infoBox });
  if (page.sbdBox) namedBoxes.push({ label: 'Khung SBD', rect: page.sbdBox });
  page.mcBlocks.forEach((b) => namedBoxes.push({ label: `Bảng TN ${b.startQ}-${b.endQ}`, rect: b }));
  page.tfBlocks.forEach((b) => namedBoxes.push({ label: `Bảng Đ/S Câu ${b.qNum}`, rect: b }));
  page.saBlocks.forEach((b) => namedBoxes.push({ label: `Ô TLN Câu ${b.qNum}`, rect: b }));

  for (const nb of namedBoxes) {
    if (nb.rect.y < page.contentTopY - 0.5) {
      issues.push(`${nb.label} lấn lên vùng an toàn phía trên (y=${nb.rect.y.toFixed(1)}mm).`);
    }
    if (nb.rect.y + nb.rect.h > page.contentBottomY + 0.5) {
      issues.push(`${nb.label} tràn xuống vùng chân trang (y2=${(nb.rect.y + nb.rect.h).toFixed(1)}mm).`);
    }
    if (nb.rect.x < page.contentX - 0.5 || nb.rect.x + nb.rect.w > page.contentX + page.contentW + 0.5) {
      issues.push(`${nb.label} vượt lề ngang an toàn.`);
    }
    page.markers.forEach((mk, mi) => {
      if (rectsIntersect(nb.rect, mk, quiet)) {
        issues.push(`${nb.label} chồng lấn vùng an toàn của dấu định vị góc #${mi + 1}.`);
      }
    });
  }

  // 2. Check section vertical order
  const mcMaxY = page.mcBlocks.reduce((acc, b) => Math.max(acc, b.y + b.h), 0);
  const tfMaxY = page.tfBlocks.reduce((acc, b) => Math.max(acc, b.y + b.h), 0);
  if (page.mcBannerY !== null && page.tfBannerY !== null && mcMaxY + 2 > page.tfBannerY) {
    issues.push('Phần I (Trắc nghiệm) chạm hoặc chồng lên tiêu đề Phần II (Đúng/Sai).');
  }
  if (page.tfBannerY !== null && page.saBannerY !== null && tfMaxY + 2 > page.saBannerY) {
    issues.push('Phần II (Đúng/Sai) chạm hoặc chồng lên tiêu đề Phần III (Trả lời ngắn).');
  }
  if (page.mcBannerY !== null && page.tfBannerY === null && page.saBannerY !== null && mcMaxY + 2 > page.saBannerY) {
    issues.push('Phần I (Trắc nghiệm) chạm hoặc chồng lên tiêu đề Phần III (Trả lời ngắn).');
  }

  // 3. Check bubbles inside safe bounds and clear of markers
  for (const b of page.bubbles) {
    if (
      b.xMm - b.radiusMm < page.contentX ||
      b.xMm + b.radiusMm > page.contentX + page.contentW ||
      b.yMm - b.radiusMm < page.contentTopY ||
      b.yMm + b.radiusMm > page.contentBottomY
    ) {
      issues.push(`Vòng tròn tô ${b.id} vượt ngoài vùng an toàn trang.`);
      break;
    }
  }

  return issues;
}

interface PageContentPlan {
  isFrontPage: boolean;
  mcNumbers: number[];
  tfNumbers: number[];
  saNumbers: number[];
}

function buildSinglePageLayout(
  plan: PageContentPlan,
  pageIndex: number,
  totalPages: number,
  safeMcTotal: number,
  safeTfTotal: number,
  safeSaTotal: number,
  marginMm: number
): OmrPageLayoutSpec {
  const m = Math.max(5, Math.min(10, marginMm));
  const markerSize = CORNER_MARKER_SIZE_MM;
  const safeQuiet = 3.5;

  const markers: [RectMm, RectMm, RectMm, RectMm] = [
    { x: m, y: m, w: markerSize, h: markerSize }, // TL
    { x: A4_WIDTH_MM - m - markerSize, y: m, w: markerSize, h: markerSize }, // TR
    { x: A4_WIDTH_MM - m - markerSize, y: A4_HEIGHT_MM - m - markerSize, w: markerSize, h: markerSize }, // BR
    { x: m, y: A4_HEIGHT_MM - m - markerSize, w: markerSize, h: markerSize }, // BL
  ];

  // Safe inner bounds strictly clear of all 4 black corner fiducial squares
  const markerInnerLeft = m + markerSize + 5;
  const markerInnerRight = A4_WIDTH_MM - m - markerSize - 5;
  const topCaptionY = m + markerSize / 2; // centered between TL & TR markers horizontally bounded by markerInnerLeft..Right
  const contentX = m + 3;
  const contentW = A4_WIDTH_MM - 2 * contentX; // 194mm at m=5
  const contentTopY = m + markerSize + safeQuiet; // 15.5mm at m=5
  const footerLineY = A4_HEIGHT_MM - m - markerSize - 11; // 274mm at m=5
  const contentBottomY = footerLineY - 3; // 271mm at m=5 (generous breathing room above footer)
  const footerTextY = footerLineY + 4; // 278mm at m=5
  const footerSubY = A4_HEIGHT_MM - m - markerSize / 2; // centered strictly between BL & BR markers!

  const headerH = plan.isFrontPage ? 38 : 36;
  const headerBox: RectMm = { x: contentX, y: contentTopY, w: contentW, h: headerH };
  const codeBox: RectMm = { x: contentX, y: headerBox.y, w: 36, h: headerH };
  const qrSizeBox = headerH; // Square 38x38mm (front) / 36x36mm (back) for HUGE easily-scannable QR!
  const qrBox: RectMm = { x: contentX + contentW - qrSizeBox, y: headerBox.y, w: qrSizeBox, h: headerH };

  // Custom 21-block high-contrast OMR bit-code strip centered at bottom of center header column
  const centerLeft = codeBox.x + codeBox.w;
  const centerRight = qrBox.x;
  const bitW = Math.min(OMR_BITCODE_TOTAL_W_MM, centerRight - centerLeft - 6);
  const bitH = OMR_BITCODE_CELL_MM;
  const bitCodeBox: RectMm = {
    x: centerLeft + (centerRight - centerLeft - bitW) / 2,
    y: headerBox.y + headerBox.h - bitH - 2.2,
    w: bitW,
    h: bitH,
  };

  let infoBox: RectMm | null = null;
  let sbdBox: RectMm | null = null;
  const bubbles: BubbleCoord[] = [];
  let cursorY = headerBox.y + headerBox.h + 4;

  if (plan.isFrontPage) {
    const infoY = cursorY;
    const infoH = 52;
    const sbdW = 64;
    infoBox = { x: contentX, y: infoY, w: contentW - sbdW - 3, h: infoH };
    sbdBox = { x: contentX + contentW - sbdW, y: infoY, w: sbdW, h: infoH };

    // SBD 6-digit bubble grid (spacious & zero border overlap)
    const sbdGridTop = sbdBox.y + 12.5;
    const sbdRowStep = (sbdBox.h - 14) / 10;
    const sbdColW = (sbdBox.w - 4) / 6;
    for (let col = 0; col < 6; col++) {
      const cx = sbdBox.x + 2 + col * sbdColW + sbdColW / 2;
      for (let digit = 0; digit <= 9; digit++) {
        const cy = sbdGridTop + digit * sbdRowStep + sbdRowStep / 2;
        bubbles.push({
          id: `sbd-${col}-${digit}`,
          section: 'sbd',
          questionKey: `col${col}`,
          choice: String(digit),
          xMm: cx,
          yMm: cy,
          radiusMm: Math.min(1.65, sbdRowStep * 0.4),
        });
      }
    }
    cursorY = infoY + infoH + 5;
  }

  // ---- PHẦN I: MC ----
  let mcBannerY: number | null = null;
  let mcRangeLabel: string | null = null;
  const mcBlocks: OmrLayoutSpec['mcBlocks'] = [];

  if (plan.mcNumbers.length > 0) {
    mcBannerY = cursorY;
    const firstQ = plan.mcNumbers[0];
    const lastQ = plan.mcNumbers[plan.mcNumbers.length - 1];
    mcRangeLabel = `PHẦN I. TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN (CÂU ${firstQ} ĐẾN CÂU ${lastQ})`;

    const count = plan.mcNumbers.length;
    const cols = count <= 10 ? 2 : count <= 24 ? 3 : 4;
    const rowsPerCol = Math.ceil(count / cols);
    const bannerH = 6.5;
    const headerRowH = 6.2;
    const gap = 2.5;
    const blockW = (contentW - gap * (cols - 1)) / cols;

    // Roomy row height (6.5–8.2mm), shrinking gracefully only if needed to fit contentBottomY
    const hasOtherOnPage = plan.tfNumbers.length > 0 || plan.saNumbers.length > 0;
    const remainingBudget = contentBottomY - cursorY - bannerH - 1.5;
    const tfReserve = plan.tfNumbers.length > 0 ? Math.ceil(plan.tfNumbers.length / 4) * 34 + 14 : 0;
    const saReserve = plan.saNumbers.length > 0 ? Math.ceil(plan.saNumbers.length / 5) * 24 + 12 : 0;
    const mcBudget = hasOtherOnPage
      ? Math.max(30, remainingBudget - tfReserve - saReserve - 6)
      : remainingBudget;
    const rowH = Math.min(8.2, Math.max(5.5, (mcBudget - headerRowH) / Math.max(1, rowsPerCol)));
    const blockH = headerRowH + rowsPerCol * rowH;

    for (let c = 0; c < cols; c++) {
      const slice = plan.mcNumbers.slice(c * rowsPerCol, (c + 1) * rowsPerCol);
      if (slice.length === 0) break;
      const bx = contentX + c * (blockW + gap);
      const by = cursorY + bannerH + 1.5;
      mcBlocks.push({
        x: bx,
        y: by,
        w: blockW,
        h: blockH,
        startQ: slice[0],
        endQ: slice[slice.length - 1],
      });

      const qLabelW = Math.min(10.5, blockW * 0.22);
      const optStep = (blockW - qLabelW - 2) / 4;
      const opts = ['A', 'B', 'C', 'D'];
      slice.forEach((q, r) => {
        const cy = by + headerRowH + r * rowH + rowH / 2;
        opts.forEach((opt, oi) => {
          const cx = bx + qLabelW + 1 + oi * optStep + optStep / 2;
          bubbles.push({
            id: `mc-${q}-${opt}`,
            section: 'mc',
            questionKey: String(q),
            choice: opt,
            xMm: cx,
            yMm: cy,
            radiusMm: Math.min(2.15, rowH * 0.36),
          });
        });
      });
    }
    cursorY += bannerH + 1.5 + blockH + 6;
  }

  // ---- PHẦN II: TF ----
  let tfBannerY: number | null = null;
  const tfBlocks: OmrLayoutSpec['tfBlocks'] = [];

  if (plan.tfNumbers.length > 0) {
    tfBannerY = cursorY;
    const bannerH = 6.5;
    const cols = Math.min(4, Math.max(2, plan.tfNumbers.length));
    const blockGap = 2.5;
    const blockW = (contentW - blockGap * (cols - 1)) / cols;
    const rowH = 6.8;
    const headerRowH = 6.5;
    const blockH = headerRowH + 4 * rowH; // 33.7mm
    const rowsOfBlocks = Math.ceil(plan.tfNumbers.length / cols);
    const letters: Array<'a' | 'b' | 'c' | 'd'> = ['a', 'b', 'c', 'd'];

    plan.tfNumbers.forEach((qNum, i) => {
      const rBlock = Math.floor(i / cols);
      const cBlock = i % cols;
      const bx = contentX + cBlock * (blockW + blockGap);
      const by = cursorY + bannerH + 1.5 + rBlock * (blockH + 3.5);
      tfBlocks.push({ x: bx, y: by, w: blockW, h: blockH, qNum });

      const labelW = blockW * 0.38;
      const choiceW = (blockW - labelW) / 2;
      letters.forEach((letter, li) => {
        const cy = by + headerRowH + li * rowH + rowH / 2;
        bubbles.push({
          id: `tf-${qNum}-${letter}-D`,
          section: 'tf',
          questionKey: `${qNum}.${letter}`,
          choice: 'Đ',
          xMm: bx + labelW + choiceW / 2,
          yMm: cy,
          radiusMm: 2.15,
        });
        bubbles.push({
          id: `tf-${qNum}-${letter}-S`,
          section: 'tf',
          questionKey: `${qNum}.${letter}`,
          choice: 'S',
          xMm: bx + labelW + choiceW + choiceW / 2,
          yMm: cy,
          radiusMm: 2.15,
        });
      });
    });

    cursorY += bannerH + 1.5 + rowsOfBlocks * (blockH + 3.5) + 4;
  }

  // ---- PHẦN III: SA ----
  let saBannerY: number | null = null;
  const saBlocks: OmrLayoutSpec['saBlocks'] = [];

  if (plan.saNumbers.length > 0) {
    saBannerY = cursorY;
    const bannerH = 6.5;
    const cols = Math.min(5, Math.max(3, plan.saNumbers.length));
    const blockGap = 2.5;
    const blockW = (contentW - blockGap * (cols - 1)) / cols;
    const rowsOfBlocks = Math.ceil(plan.saNumbers.length / cols);
    const maxBlockH = Math.min(28, Math.max(19, (contentBottomY - cursorY - bannerH - 2) / rowsOfBlocks - 3));

    plan.saNumbers.forEach((qNum, i) => {
      const rBlock = Math.floor(i / cols);
      const cBlock = i % cols;
      const bx = contentX + cBlock * (blockW + blockGap);
      const by = cursorY + bannerH + 1.5 + rBlock * (maxBlockH + 3);
      saBlocks.push({ x: bx, y: by, w: blockW, h: maxBlockH, qNum });
    });
  }

  const pageRole: OmrPageLayoutSpec['pageRole'] =
    pageIndex === 1 ? 'front' : pageIndex === 2 ? 'back' : 'extra';
  const pageLabel =
    totalPages === 1
      ? 'Trang duy nhất'
      : pageIndex === 1
      ? 'Mặt trước'
      : pageIndex === 2
      ? 'Mặt sau'
      : `Trang ${pageIndex}`;

  const spec: OmrPageLayoutSpec = {
    marginMm: m,
    markerSizeMm: markerSize,
    markers,
    qrBox,
    codeBox,
    bitCodeBox,
    headerBox,
    infoBox,
    sbdBox,
    mcBannerY,
    mcRangeLabel,
    mcBlocks,
    tfBannerY,
    tfBlocks,
    saBannerY,
    saBlocks,
    bubbles,
    mcCount: safeMcTotal,
    tfCount: safeTfTotal,
    saCount: safeSaTotal,
    contentX,
    contentW,
    contentTopY,
    contentBottomY,
    markerInnerLeft,
    markerInnerRight,
    topCaptionY,
    footerLineY,
    footerTextY,
    footerSubY,
    pageIndex,
    totalPages,
    pageRole,
    pageLabel,
    safeMarkerQuietZoneMm: safeQuiet,
    mcQuestions: plan.mcNumbers,
    tfQuestions: plan.tfNumbers,
    saQuestions: plan.saNumbers,
    hasOverflow: false,
    overlaps: [],
  };

  spec.overlaps = checkOmrPageOverlaps(spec);
  spec.hasOverflow = spec.overlaps.length > 0;
  return spec;
}

function range(start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = start; i <= end; i++) out.push(i);
  return out;
}

/**
 * Computes a collision-free multi-page A4 OMR layout.
 * - Never cramps excessive questions onto 1 page.
 * - Defaults to 2 linked pages (Trang 1 = Mặt trước, Trang 2 = Mặt sau) for standard/full exams.
 * - Expands automatically to 3+ pages if question volume exceeds 2 comfortable pages.
 */
export function computeMultiPageOmrLayout(
  mcCount: number,
  tfCount: number,
  saCount: number,
  marginMm = DEFAULT_MARGIN_MM,
  mode: OmrPaginationMode = 'auto'
): MultiPageOmrLayout {
  const safeMc = Math.max(0, Math.min(120, Math.floor(mcCount)));
  const safeTf = Math.max(0, Math.min(24, Math.floor(tfCount)));
  const safeSa = Math.max(0, Math.min(24, Math.floor(saCount)));
  const m = Math.max(5, Math.min(10, marginMm));

  const plans: PageContentPlan[] = [];

  // Only use 1 single page for very short MC-only quizzes when mode === 'auto'
  const canFitComfortablySinglePage =
    mode === 'auto' &&
    safeTf === 0 &&
    safeSa === 0 &&
    safeMc <= 20;

  if (canFitComfortablySinglePage) {
    plans.push({
      isFrontPage: true,
      mcNumbers: range(1, safeMc),
      tfNumbers: [],
      saNumbers: [],
    });
  } else {
    // Page 1 (Mặt trước): Header + Info + SBD + MC (up to 60 cleanly; 15 rows × 4 cols = ~100mm at roomy height)
    const frontMcCap = safeMc <= 60 ? safeMc : 60;
    plans.push({
      isFrontPage: true,
      mcNumbers: range(1, frontMcCap),
      tfNumbers: [],
      saNumbers: [],
    });

    // Spill remaining MC + TF + SA cleanly onto Page 2, 3, ... within generous vertical budget (216mm)
    const mcRest = range(frontMcCap + 1, safeMc);
    const tfAll = range(1, safeTf);
    const saAll = range(1, safeSa);

    let mcIdx = 0;
    let tfIdx = 0;
    let saIdx = 0;
    const CONT_BUDGET_MM = 196; // strictly below footer reserve with larger 36mm header (271 - 56.5 = 214.5mm)

    // Ensure at least Page 2 (Mặt sau) exists for duplex_2 or when there are questions left
    while (mcIdx < mcRest.length || tfIdx < tfAll.length || saIdx < saAll.length || plans.length < 2) {
      let usedMm = 0;
      const pageMc: number[] = [];
      const pageTf: number[] = [];
      const pageSa: number[] = [];

      // Remaining MC (4 cols, 7.2mm row height + 14mm header)
      if (mcIdx < mcRest.length) {
        const rowsFit = Math.max(1, Math.floor((CONT_BUDGET_MM - usedMm - 20) / 7.2));
        const take = Math.min(mcRest.length - mcIdx, rowsFit * 4);
        pageMc.push(...mcRest.slice(mcIdx, mcIdx + take));
        mcIdx += take;
        const rowsUsed = Math.ceil(pageMc.length / 4);
        usedMm += 14 + rowsUsed * 7.2 + 8;
      }

      // TF blocks (4 cols per row, ~37.5mm per row of blocks + 12mm banner)
      if (tfIdx < tfAll.length && CONT_BUDGET_MM - usedMm >= 48) {
        const rowsFit = Math.max(1, Math.floor((CONT_BUDGET_MM - usedMm - 14) / 38));
        const take = Math.min(tfAll.length - tfIdx, rowsFit * 4);
        pageTf.push(...tfAll.slice(tfIdx, tfIdx + take));
        tfIdx += take;
        const rowsUsed = Math.ceil(pageTf.length / 4);
        usedMm += 12 + rowsUsed * 37.5 + 6;
      }

      // SA blocks (5 cols per row, ~26mm per row + 12mm banner)
      if (saIdx < saAll.length && CONT_BUDGET_MM - usedMm >= 38) {
        const rowsFit = Math.max(1, Math.floor((CONT_BUDGET_MM - usedMm - 14) / 26));
        const take = Math.min(saAll.length - saIdx, rowsFit * 5);
        pageSa.push(...saAll.slice(saIdx, saIdx + take));
        saIdx += take;
        const rowsUsed = Math.ceil(pageSa.length / 5);
        usedMm += 12 + rowsUsed * 26 + 4;
      }

      // Avoid infinite loop if nothing could fit
      if (plans.length >= 2 && pageMc.length === 0 && pageTf.length === 0 && pageSa.length === 0) {
        break;
      }
      plans.push({
        isFrontPage: false,
        mcNumbers: pageMc,
        tfNumbers: pageTf,
        saNumbers: pageSa,
      });
    }
  }

  const totalPages = plans.length;
  const pages = plans.map((p, idx) =>
    buildSinglePageLayout(p, idx + 1, totalPages, safeMc, safeTf, safeSa, m)
  );

  return {
    totalPages,
    pages,
    mcCount: safeMc,
    tfCount: safeTf,
    saCount: safeSa,
    marginMm: m,
  };
}

/**
 * Legacy helper returning Page 1 (front page) layout for backwards compatibility.
 */
export function computeOmrLayout(
  mcCount: number,
  tfCount: number,
  saCount: number,
  marginMm = DEFAULT_MARGIN_MM
): OmrLayoutSpec {
  const multi = computeMultiPageOmrLayout(mcCount, tfCount, saCount, marginMm, 'auto');
  return multi.pages[0];
}

export interface SheetAllocationItem {
  variantCode: string;
  count: number;
}

/**
 * Splits class size evenly across active exam variants (PDF-01 rule).
 * Example: 46 students across ["01", "02"] -> 23 sheets of 01, 23 sheets of 02.
 */
export function allocateSheetsAcrossVariants(
  classSize: number,
  variantCodes: string[]
): SheetAllocationItem[] {
  const safeSize = Math.max(1, Math.floor(classSize));
  const codes = variantCodes.length > 0 ? variantCodes.slice(0, 3) : ['01'];
  const base = Math.floor(safeSize / codes.length);
  const remainder = safeSize % codes.length;
  return codes.map((code, i) => ({
    variantCode: code,
    count: base + (i < remainder ? 1 : 0),
  }));
}
