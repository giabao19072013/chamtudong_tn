import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { AnswerKeyEntry, ChartBlock, ClassRoom, Exam, ExamVariant, OmrQrPayload, Question, Student } from '../types/models';
import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  allocateSheetsAcrossVariants,
  buildSheetUid,
  computeMultiPageOmrLayout,
  type OmrPageLayoutSpec,
  type OmrPaginationMode,
} from './omrGeometry';
import {
  OMR_BITCODE_CELL_COUNT,
  encodeCompactQr,
  encodeOmrBitCode,
} from './omrCode';
import { buildTemplateCode, computeDuplexPrintPlan, resolveVariantQuestions } from './examShuffle';
import { parseRichText, stripRichMarkers } from './richText';

const PX_PER_MM_SHEET = 6; // 1260 x 1782 (~152 DPI) — crisp print & instant generation
const PX_PER_MM_EXAM = 6;

async function drawQrToDataUrl(payload: OmrQrPayload): Promise<string> {
  // Ultra-compact uppercase alphanumeric string -> QR Version 1 (21x21 chunky modules)!
  const compactText = encodeCompactQr({
    examId: payload.examId,
    variant: payload.variant,
    index: payload.index,
    pageIndex: payload.pageIndex,
    totalPages: payload.totalPages,
  });
  return QRCode.toDataURL(compactText, {
    margin: 1,
    width: 360,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#FFFFFF' },
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/**
 * Truncates text cleanly with an ellipsis so it NEVER overflows its box.
 */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidthPx: number): string {
  if (ctx.measureText(text).width <= maxWidthPx) return text;
  let trimmed = text;
  while (trimmed.length > 4 && ctx.measureText(`${trimmed}…`).width > maxWidthPx) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

export interface OmrRenderOptions {
  exam: Exam;
  variantCode: string;
  sheetIndex: number; // 1-indexed student sheet number
  totalSheets: number; // total students in class
  allocationSummary: string;
  classRoom?: ClassRoom | null;
  student?: Student | null;
  prefillStudentInfo?: boolean;
  prefillSbdBubbles?: boolean;
  filledSample?: {
    sbd: string;
    answerKey: AnswerKeyEntry;
    introduceMistakes?: boolean;
  };
  marginMm?: number;
  paginationMode?: OmrPaginationMode;
}

export interface RenderedOmrPageResult {
  canvas: HTMLCanvasElement;
  layout: OmrPageLayoutSpec;
  sheetUid: string;
  qrPayload: OmrQrPayload;
}

/**
 * Renders ONE specific page (pageIndex: 1 = Mặt trước, 2 = Mặt sau, ...) of a multi-page linked OMR sheet.
 * Every text line, header box, bubble, and QR strictly respects marker safe zones with zero overlap.
 */
export async function renderOmrSheetPageCanvas(
  opts: OmrRenderOptions,
  pageLayout: OmrPageLayoutSpec,
  sheetUid: string
): Promise<RenderedOmrPageResult> {
  const { exam, variantCode, sheetIndex, totalSheets, allocationSummary, filledSample } = opts;
  const templateId = buildTemplateCode(exam.mcCount, exam.tfCount, exam.saCount);
  const px = PX_PER_MM_SHEET;
  const layout = pageLayout;

  const canvas = document.createElement('canvas');
  canvas.width = A4_WIDTH_MM * px;
  canvas.height = A4_HEIGHT_MM * px;
  const ctx = canvas.getContext('2d')!;

  // White paper background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 4 solid black corner fiducial markers
  ctx.fillStyle = '#000000';
  for (const mk of layout.markers) {
    ctx.fillRect(mk.x * px, mk.y * px, mk.w * px, mk.h * px);
  }

  // Top safe caption strictly between TL and TR markers
  const topSafeW = (layout.markerInnerRight - layout.markerInnerLeft) * px;
  ctx.fillStyle = '#334155';
  ctx.font = `bold ${Math.round(2.55 * px)}px "Plus Jakarta Sans", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const topCaption = fitText(
    ctx,
    `PHIẾU ĐỘNG ${templateId}  •  MÃ PHIẾU: ${sheetUid}  •  ${layout.pageLabel.toUpperCase()} (${layout.pageIndex}/${layout.totalPages})`,
    topSafeW
  );
  ctx.fillText(topCaption, (A4_WIDTH_MM / 2) * px, layout.topCaptionY * px);

  // Header 3-column bordered box
  const hb = layout.headerBox;
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 0.45 * px;
  ctx.strokeRect(hb.x * px, hb.y * px, hb.w * px, hb.h * px);

  const leftDivX = layout.codeBox.x + layout.codeBox.w;
  const rightDivX = layout.qrBox.x;
  ctx.beginPath();
  ctx.moveTo(leftDivX * px, hb.y * px);
  ctx.lineTo(leftDivX * px, (hb.y + hb.h) * px);
  ctx.moveTo(rightDivX * px, hb.y * px);
  ctx.lineTo(rightDivX * px, (hb.y + hb.h) * px);
  ctx.stroke();

  // Left: KÝ HIỆU MÃ ĐỀ (centered cleanly inside enlarged header box)
  const codeCx = (layout.codeBox.x + layout.codeBox.w / 2) * px;
  ctx.fillStyle = '#0F172A';
  ctx.font = `bold ${Math.round(2.55 * px)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText('KÝ HIỆU MÃ ĐỀ', codeCx, (hb.y + 6.5) * px);
  ctx.lineWidth = 0.45 * px;
  const badgeY = hb.y + 10.5;
  const badgeH = hb.h - 19;
  ctx.strokeRect((layout.codeBox.x + 4) * px, badgeY * px, (layout.codeBox.w - 8) * px, badgeH * px);
  ctx.font = `bold ${Math.round(6.0 * px)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText(`MÃ ${variantCode}`, codeCx, (badgeY + badgeH / 2 + 0.4) * px);
  ctx.fillStyle = '#334155';
  ctx.font = `bold ${Math.round(2.2 * px)}px "JetBrains Mono", monospace`;
  ctx.fillText(
    `TRANG ${layout.pageIndex}/${layout.totalPages}`,
    codeCx,
    (hb.y + hb.h - 4.0) * px
  );

  // Center: Main title + context (strictly above the giant OMR bit-code strip)
  const centerColW = (rightDivX - leftDivX - 6) * px;
  const midCx = ((leftDivX + rightDivX) / 2) * px;
  const showStudent = Boolean(opts.prefillStudentInfo && opts.student);
  const showClass = Boolean(opts.prefillStudentInfo && opts.classRoom);
  const studentOrderIdx = opts.student?.orderIndex ?? sheetIndex;

  if (layout.pageIndex === 1) {
    ctx.fillStyle = '#0F172A';
    ctx.font = `bold ${Math.round(4.6 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(fitText(ctx, 'PHIẾU TRẢ LỜI TRẮC NGHIỆM', centerColW), midCx, (hb.y + 7.2) * px);
    ctx.font = `${Math.round(2.65 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(
      fitText(ctx, `Kỳ thi: ${exam.title}  —  ${exam.academicYear || '2026–2027'}`, centerColW),
      midCx,
      (hb.y + 13.8) * px
    );
    ctx.font = `bold ${Math.round(2.6 * px)}px "Plus Jakarta Sans", sans-serif`;
    const subLine = [
      exam.subject ? `Môn: ${exam.subject}` : '',
      `Thời gian: ${exam.durationMinutes} phút`,
      `${layout.pageLabel}`,
    ]
      .filter(Boolean)
      .join('  |  ');
    ctx.fillText(fitText(ctx, subLine, centerColW), midCx, (hb.y + 18.6) * px);
    ctx.fillStyle = '#0F2744';
    ctx.font = `bold ${Math.round(2.3 * px)}px "JetBrains Mono", monospace`;
    ctx.fillText(fitText(ctx, `MÃ PHIẾU: ${sheetUid}`, centerColW), midCx, (hb.y + 23.4) * px);
  } else {
    ctx.fillStyle = '#0F172A';
    ctx.font = `bold ${Math.round(4.0 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(
      fitText(ctx, `PHIẾU TRẢ LỜI TRẮC NGHIỆM (${layout.pageLabel.toUpperCase()})`, centerColW),
      midCx,
      (hb.y + 7.0) * px
    );
    ctx.font = `bold ${Math.round(2.75 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(
      fitText(
        ctx,
        showStudent
          ? `Thí sinh: ${opts.student!.fullName}  |  SBD: ${opts.student!.sbd}${opts.classRoom?.name ? `  |  Lớp: ${opts.classRoom.name}` : ''}`
          : 'Thí sinh: ...........................................  |  SBD: ..................',
        centerColW
      ),
      midCx,
      (hb.y + 14.0) * px
    );
    ctx.fillStyle = '#334155';
    ctx.font = `bold ${Math.round(2.3 * px)}px "JetBrains Mono", monospace`;
    ctx.fillText(
      fitText(ctx, `LIÊN KẾT MẶT TRƯỚC  •  ${sheetUid}`, centerColW),
      midCx,
      (hb.y + 21.2) * px
    );
  }

  // Custom 21-block Giant High-Contrast OMR Bit-Code Strip (zero-QR backup readable from far away!)
  const bc = layout.bitCodeBox;
  const bits = encodeOmrBitCode({
    variantCode,
    studentIndex: studentOrderIdx,
    pageIndex: layout.pageIndex,
    totalPages: layout.totalPages,
  });
  const cellW = bc.w / OMR_BITCODE_CELL_COUNT;
  ctx.fillStyle = '#64748B';
  ctx.font = `bold ${Math.round(1.65 * px)}px "JetBrains Mono", monospace`;
  ctx.fillText('MÃ ĐỊNH DANH Ô ĐEN OMR', midCx, (bc.y - 1.9) * px);
  // Crisp white backing border so touching black squares pop clearly
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect((bc.x - 0.6) * px, (bc.y - 0.6) * px, (bc.w + 1.2) * px, (bc.h + 1.2) * px);
  for (let i = 0; i < OMR_BITCODE_CELL_COUNT; i++) {
    ctx.fillStyle = bits[i] === 1 ? '#000000' : '#FFFFFF';
    ctx.fillRect((bc.x + i * cellW) * px, bc.y * px, (cellW + 0.05) * px, bc.h * px);
  }
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 0.16 * px;
  ctx.strokeRect(bc.x * px, bc.y * px, bc.w * px, bc.h * px);

  // Right: GIANT Version-1 Ultra-Sparse QR Code (30–32mm square, 21x21 chunky dots!)
  const qrPayload: OmrQrPayload = {
    sheetUid,
    examId: exam.id,
    variant: variantCode,
    templateId,
    mc: exam.mcCount,
    tf: exam.tfCount,
    sa: exam.saCount,
    ...(opts.classRoom?.id ? { classId: opts.classRoom.id } : {}),
    ...(opts.student?.id ? { studentId: opts.student.id } : {}),
    index: studentOrderIdx,
    pageIndex: layout.pageIndex,
    totalPages: layout.totalPages,
  };
  const qrDataUrl = await drawQrToDataUrl(qrPayload);
  const qrImg = await loadImage(qrDataUrl);
  const qrSizeMm = Math.min(layout.qrBox.w - 4.0, layout.qrBox.h - 6.0);
  const qrX = layout.qrBox.x + (layout.qrBox.w - qrSizeMm) / 2;
  const qrY = hb.y + 1.2;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qrImg, qrX * px, qrY * px, qrSizeMm * px, qrSizeMm * px);
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = '#0F172A';
  ctx.font = `bold ${Math.round(2.15 * px)}px "JetBrains Mono", monospace`;
  ctx.fillText(
    `#${String(studentOrderIdx).padStart(2, '0')} · V${variantCode} · T${layout.pageIndex}/${layout.totalPages}`,
    (layout.qrBox.x + layout.qrBox.w / 2) * px,
    (hb.y + hb.h - 2.3) * px
  );

  // Student Info Box + SBD Bubble Grid (Front page only)
  if (layout.infoBox && layout.sbdBox) {
    const ib = layout.infoBox;
    const infoInnerW = (ib.w - 7) * px;
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 0.35 * px;
    ctx.strokeRect(ib.x * px, ib.y * px, ib.w * px, ib.h * px);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A';
    ctx.font = `bold ${Math.round(2.7 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(
      fitText(
        ctx,
        showStudent
          ? `Họ và tên thí sinh:  ${opts.student!.fullName}`
          : 'Họ và tên thí sinh:  ...............................................................',
        infoInnerW
      ),
      (ib.x + 3.5) * px,
      (ib.y + 6.8) * px
    );
    ctx.fillText(
      fitText(
        ctx,
        showClass || showStudent
          ? `Lớp: ${opts.classRoom?.name || '.......'}   Mã HS: ${opts.student?.studentCode || `#${opts.student?.orderIndex ?? sheetIndex}`}   Phòng: ${opts.student?.room || '......'}`
          : 'Lớp: ........................    Phòng thi: ..........................',
        infoInnerW
      ),
      (ib.x + 3.5) * px,
      (ib.y + 13.8) * px
    );
    ctx.fillText(
      fitText(
        ctx,
        showStudent && opts.student?.dateOfBirth
          ? `Ngày sinh: ${opts.student.dateOfBirth}   Chữ ký GT: ........................`
          : 'Ngày sinh: ....................    Chữ ký GT: ........................',
        infoInnerW
      ),
      (ib.x + 3.5) * px,
      (ib.y + 20.8) * px
    );

    // Instructions inner box
    const instX = ib.x + 3.5;
    const instY = ib.y + 25.5;
    const instW = ib.w - 7;
    const instH = ib.h - 28.5;
    ctx.lineWidth = 0.25 * px;
    ctx.strokeRect(instX * px, instY * px, instW * px, instH * px);
    ctx.font = `bold ${Math.round(2.35 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText('HƯỚNG DẪN TÔ PHIẾU:', (instX + 2.5) * px, (instY + 5.6) * px);
    ctx.font = `${Math.round(2.25 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(fitText(ctx, '• Dùng bút chì đen (2B/HB) tô kín vòng tròn đáp án.', (instW - 5) * px), (instX + 2.5) * px, (instY + 11.2) * px);
    ctx.fillText(fitText(ctx, '• Không gạch chéo, không tô mờ, không làm rách 4 ô vuông đen.', (instW - 5) * px), (instX + 2.5) * px, (instY + 16.5) * px);
    ctx.fillText(
      fitText(ctx, layout.totalPages > 1 ? `• Phiếu gồm ${layout.totalPages} trang liên kết — nộp đủ cả ${layout.totalPages} trang.` : '• Giữ phẳng phiếu khi nộp bài để máy quét chính xác.', (instW - 5) * px),
      (instX + 2.5) * px,
      (instY + 21.8) * px
    );

    // SBD Box (Right)
    const sb = layout.sbdBox;
    ctx.lineWidth = 0.35 * px;
    ctx.strokeRect(sb.x * px, sb.y * px, sb.w * px, sb.h * px);
    ctx.textAlign = 'center';
    ctx.font = `bold ${Math.round(2.4 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText('SỐ BÁO DANH (6 SỐ)', (sb.x + sb.w / 2) * px, (sb.y + 3.6) * px);

    const sbdDigitsToPrint =
      filledSample?.sbd ||
      (showStudent && opts.student?.sbd ? opts.student.sbd.padStart(6, '0').slice(-6) : '');
    const sbdColW = (sb.w - 4) / 6;
    ctx.lineWidth = 0.25 * px;
    for (let col = 0; col < 6; col++) {
      const bx = sb.x + 2 + col * sbdColW;
      ctx.strokeRect(bx * px, (sb.y + 6.4) * px, sbdColW * px, 5.4 * px);
      if (sbdDigitsToPrint[col]) {
        ctx.font = `bold ${Math.round(3.0 * px)}px "JetBrains Mono", monospace`;
        ctx.fillText(sbdDigitsToPrint[col], (bx + sbdColW / 2) * px, (sb.y + 9.2) * px);
      }
    }

    for (const b of layout.bubbles.filter((x) => x.section === 'sbd')) {
      const colIdx = Number(b.questionKey.replace('col', ''));
      const shouldFill = filledSample?.sbd
        ? filledSample.sbd[colIdx] === b.choice
        : Boolean(opts.prefillSbdBubbles && sbdDigitsToPrint[colIdx] === b.choice);
      drawBubble(ctx, b.xMm * px, b.yMm * px, b.radiusMm * px, b.choice, shouldFill, px);
    }
  }

  // PHẦN I: MC Banner & Blocks rendered on this page
  if (layout.mcBannerY !== null && layout.mcBlocks.length > 0) {
    drawSectionBanner(
      ctx,
      hb.x * px,
      layout.mcBannerY * px,
      hb.w * px,
      6.5 * px,
      layout.mcRangeLabel || 'PHẦN I. TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN',
      px
    );
    for (const blk of layout.mcBlocks) {
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 0.35 * px;
      ctx.strokeRect(blk.x * px, blk.y * px, blk.w * px, blk.h * px);
      const qLabelW = Math.min(10.5, blk.w * 0.22);
      const optStep = (blk.w - qLabelW - 2) / 4;
      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(blk.x * px, blk.y * px, blk.w * px, 6.2 * px);
      ctx.strokeRect(blk.x * px, blk.y * px, blk.w * px, 6.2 * px);
      ctx.fillStyle = '#0F172A';
      ctx.font = `bold ${Math.round(2.45 * px)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Câu', (blk.x + qLabelW / 2) * px, (blk.y + 3.2) * px);
      ['A', 'B', 'C', 'D'].forEach((opt, oi) => {
        ctx.fillText(opt, (blk.x + qLabelW + 1 + oi * optStep + optStep / 2) * px, (blk.y + 3.2) * px);
      });

      const rows = blk.endQ - blk.startQ + 1;
      const rowH = (blk.h - 6.2) / rows;
      for (let q = blk.startQ; q <= blk.endQ; q++) {
        const r = q - blk.startQ;
        const ry = blk.y + 6.2 + r * rowH;
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 0.22 * px;
        ctx.beginPath();
        ctx.moveTo(blk.x * px, ry * px);
        ctx.lineTo((blk.x + blk.w) * px, ry * px);
        ctx.stroke();
        ctx.fillStyle = '#0F172A';
        ctx.font = `bold ${Math.round(2.45 * px)}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillText(String(q), (blk.x + qLabelW / 2) * px, (ry + rowH / 2) * px);
      }
    }

    for (const b of layout.bubbles.filter((x) => x.section === 'mc')) {
      let isFilled = false;
      if (filledSample) {
        const qNum = Number(b.questionKey);
        const correct = filledSample.answerKey.mc[b.questionKey] || 'A';
        const makeWrong = filledSample.introduceMistakes && qNum % 4 === 0;
        const wrongChoice = correct === 'A' ? 'B' : 'A';
        isFilled = b.choice === (makeWrong ? wrongChoice : correct);
      }
      drawBubble(ctx, b.xMm * px, b.yMm * px, b.radiusMm * px, b.choice, isFilled, px);
    }
  }

  // PHẦN II: TF Banner & Blocks rendered on this page
  if (layout.tfBannerY !== null && layout.tfBlocks.length > 0) {
    const tfFirst = layout.tfQuestions[0];
    const tfLast = layout.tfQuestions[layout.tfQuestions.length - 1];
    drawSectionBanner(
      ctx,
      hb.x * px,
      layout.tfBannerY * px,
      hb.w * px,
      6.5 * px,
      `PHẦN II. TRẮC NGHIỆM ĐÚNG SAI (CÂU ${tfFirst} ĐẾN CÂU ${tfLast} — TÔ Đ HOẶC S CHO MỖI Ý a, b, c, d)`,
      px
    );
    const letters: Array<'a' | 'b' | 'c' | 'd'> = ['a', 'b', 'c', 'd'];
    for (const blk of layout.tfBlocks) {
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 0.35 * px;
      ctx.strokeRect(blk.x * px, blk.y * px, blk.w * px, blk.h * px);
      const labelW = blk.w * 0.38;
      const choiceW = (blk.w - labelW) / 2;

      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(blk.x * px, blk.y * px, blk.w * px, 6.5 * px);
      ctx.strokeRect(blk.x * px, blk.y * px, blk.w * px, 6.5 * px);
      ctx.fillStyle = '#0F172A';
      ctx.font = `bold ${Math.round(2.45 * px)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(`Câu ${blk.qNum}`, (blk.x + labelW / 2) * px, (blk.y + 3.3) * px);
      ctx.fillText('Đúng', (blk.x + labelW + choiceW / 2) * px, (blk.y + 3.3) * px);
      ctx.fillText('Sai', (blk.x + labelW + choiceW + choiceW / 2) * px, (blk.y + 3.3) * px);

      const rowH = (blk.h - 6.5) / 4;
      letters.forEach((lt, li) => {
        const ry = blk.y + 6.5 + li * rowH;
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 0.22 * px;
        ctx.beginPath();
        ctx.moveTo(blk.x * px, ry * px);
        ctx.lineTo((blk.x + blk.w) * px, ry * px);
        ctx.stroke();
        ctx.fillStyle = '#0F172A';
        ctx.font = `bold ${Math.round(2.4 * px)}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillText(`Ý ${lt})`, (blk.x + labelW / 2) * px, (ry + rowH / 2) * px);
      });
    }

    for (const b of layout.bubbles.filter((x) => x.section === 'tf')) {
      let isFilled = false;
      if (filledSample) {
        const [qNum, lt] = b.questionKey.split('.') as [string, 'a' | 'b' | 'c' | 'd'];
        const correct = filledSample.answerKey.tf[qNum]?.[lt] || 'Đ';
        const makeWrong = filledSample.introduceMistakes && lt === 'd' && Number(qNum) === 1;
        const chosen = makeWrong ? (correct === 'Đ' ? 'S' : 'Đ') : correct;
        isFilled = b.choice === chosen;
      }
      drawBubble(ctx, b.xMm * px, b.yMm * px, b.radiusMm * px, b.choice, isFilled, px);
    }
  }

  // PHẦN III: SA Banner & Blocks rendered on this page
  if (layout.saBannerY !== null && layout.saBlocks.length > 0) {
    const saFirst = layout.saQuestions[0];
    const saLast = layout.saQuestions[layout.saQuestions.length - 1];
    drawSectionBanner(
      ctx,
      hb.x * px,
      layout.saBannerY * px,
      hb.w * px,
      6.5 * px,
      `PHẦN III. TRẢ LỜI NGẮN (CÂU ${saFirst} ĐẾN CÂU ${saLast} — ĐIỀN SỐ HOẶC KÝ TỰ VÀO Ô)`,
      px
    );
    for (const blk of layout.saBlocks) {
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 0.35 * px;
      ctx.strokeRect(blk.x * px, blk.y * px, blk.w * px, blk.h * px);
      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(blk.x * px, blk.y * px, blk.w * px, 5.8 * px);
      ctx.strokeRect(blk.x * px, blk.y * px, blk.w * px, 5.8 * px);
      ctx.fillStyle = '#0F172A';
      ctx.font = `bold ${Math.round(2.4 * px)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(`Câu ${blk.qNum}`, (blk.x + blk.w / 2) * px, (blk.y + 2.95) * px);
      const cellW = (blk.w - 4) / 4;
      for (let c = 0; c < 4; c++) {
        ctx.strokeRect((blk.x + 2 + c * cellW) * px, (blk.y + 8) * px, cellW * px, Math.min(8, blk.h - 11) * px);
      }
    }
  }

  // Empty back page helpful note (only if duplex_2 forced a back page with no overflow questions)
  if (
    layout.pageIndex > 1 &&
    layout.mcBlocks.length === 0 &&
    layout.tfBlocks.length === 0 &&
    layout.saBlocks.length === 0
  ) {
    ctx.strokeStyle = '#CBD5E1';
    ctx.setLineDash([2 * px, 1.5 * px]);
    ctx.lineWidth = 0.3 * px;
    ctx.strokeRect(hb.x * px, 52 * px, hb.w * px, 190 * px);
    ctx.setLineDash([]);
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.font = `bold ${Math.round(3.1 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText('MẶT SAU PHIẾU TRẢ LỜI — PHẦN NHÁP / GHI CHÚ CỦA THÍ SINH', (A4_WIDTH_MM / 2) * px, 140 * px);
    ctx.font = `${Math.round(2.45 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText('Không ghi đè lên 4 ô vuông định vị góc hoặc mã QR phía trên.', (A4_WIDTH_MM / 2) * px, 148 * px);
  }

  // Footer strictly clear of BL and BR black corner markers!
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 0.25 * px;
  ctx.beginPath();
  ctx.moveTo(hb.x * px, layout.footerLineY * px);
  ctx.lineTo((hb.x + hb.w) * px, layout.footerLineY * px);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#475569';
  ctx.font = `${Math.round(2.25 * px)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText(
    fitText(
      ctx,
      `Tờ HS ${String(sheetIndex).padStart(2, '0')}/${totalSheets}  •  ${allocationSummary}`,
      hb.w * px
    ),
    (A4_WIDTH_MM / 2) * px,
    layout.footerTextY * px
  );

  // Bottom-most line centered strictly between BL and BR corner markers (zero marker collision!)
  const bottomSafeW = (layout.markerInnerRight - layout.markerInnerLeft) * px;
  ctx.fillStyle = '#0F172A';
  ctx.font = `bold ${Math.round(2.3 * px)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText(
    fitText(
      ctx,
      `KhảoThí AI — OMR Đa Trang  •  Mã phiếu: ${sheetUid}  •  ${layout.pageLabel} (Trang ${layout.pageIndex}/${layout.totalPages})`,
      bottomSafeW
    ),
    (A4_WIDTH_MM / 2) * px,
    layout.footerSubY * px
  );

  return { canvas, layout, sheetUid, qrPayload };
}

/**
 * Renders ALL linked pages (Front, Back, ...) for a single student sheet.
 */
export async function renderOmrSheetAllPages(opts: OmrRenderOptions): Promise<RenderedOmrPageResult[]> {
  const multi = computeMultiPageOmrLayout(
    opts.exam.mcCount,
    opts.exam.tfCount,
    opts.exam.saCount,
    opts.marginMm ?? 5,
    opts.paginationMode ?? 'auto'
  );
  const sheetUid = buildSheetUid(
    opts.classRoom?.name,
    opts.student?.orderIndex ?? opts.sheetIndex,
    opts.variantCode
  );
  const results: RenderedOmrPageResult[] = [];
  for (const pageLayout of multi.pages) {
    results.push(await renderOmrSheetPageCanvas(opts, pageLayout, sheetUid));
  }
  return results;
}

/**
 * Backwards-compatible helper returning Page 1 canvas.
 */
export async function renderOmrSheetCanvas(opts: OmrRenderOptions): Promise<HTMLCanvasElement> {
  const pages = await renderOmrSheetAllPages(opts);
  return pages[0].canvas;
}

function drawSectionBanner(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  px: number
) {
  ctx.fillStyle = '#0F2744';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold ${Math.round(2.65 * px)}px "Plus Jakarta Sans", sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(fitText(ctx, title, w - 5 * px), x + 2.5 * px, y + h / 2);
}

function drawBubble(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  label: string,
  filled: boolean,
  px: number
) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  if (filled) {
    ctx.fillStyle = '#111827';
    ctx.fill();
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 0.25 * px;
    ctx.stroke();
    ctx.fillStyle = '#334155';
    ctx.font = `bold ${Math.round(1.9 * px)}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + 0.1 * px);
  }
}

/**
 * Generates File 1: Dynamic Multi-Page Linked OMR Answer Sheet PDF.
 * Pages for the same student appear CONSECUTIVELY (Trang 1 -> Trang 2 -> ...)
 * for effortless duplex printing or paper separation.
 */
export async function exportOmrSheetsPdf(
  exam: Exam,
  variants: ExamVariant[],
  classSize: number,
  options?: {
    classRoom?: ClassRoom | null;
    students?: Student[];
    prefillStudentInfo?: boolean;
    prefillSbdBubbles?: boolean;
    marginMm?: number;
    paginationMode?: OmrPaginationMode;
    onProgress?: (current: number, total: number) => void;
  }
): Promise<{ totalPdfPages: number; pagesPerSheet: number }> {
  const variantCodes = variants.length > 0 ? variants.map((v) => v.variantCode) : ['01'];
  const effectiveStudents = options?.students || [];
  const totalSheets = Math.max(1, classSize);
  const allocation = allocateSheetsAcrossVariants(totalSheets, variantCodes);
  const allocationSummary = allocation.map((a) => `Mã ${a.variantCode}: ${a.count}`).join(' | ');

  const assignedVariants: string[] = [];
  for (const item of allocation) {
    for (let i = 0; i < item.count; i++) assignedVariants.push(item.variantCode);
  }

  const multi = computeMultiPageOmrLayout(
    exam.mcCount,
    exam.tfCount,
    exam.saCount,
    options?.marginMm ?? 5,
    options?.paginationMode ?? 'auto'
  );
  const totalPdfPages = totalSheets * multi.totalPages;
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });

  let emittedPages = 0;
  for (let idx = 0; idx < totalSheets; idx++) {
    const sheetNumber = idx + 1;
    const variantCode = assignedVariants[idx] || variantCodes[0];
    const student = effectiveStudents[idx] || null;
    const sheetUid = buildSheetUid(
      options?.classRoom?.name,
      student?.orderIndex ?? sheetNumber,
      variantCode
    );

    for (const pageLayout of multi.pages) {
      const rendered = await renderOmrSheetPageCanvas(
        {
          exam,
          variantCode,
          sheetIndex: sheetNumber,
          totalSheets,
          allocationSummary,
          classRoom: options?.classRoom,
          student,
          prefillStudentInfo: options?.prefillStudentInfo,
          prefillSbdBubbles: options?.prefillSbdBubbles,
          marginMm: options?.marginMm ?? 5,
          paginationMode: options?.paginationMode ?? 'auto',
        },
        pageLayout,
        sheetUid
      );
      const dataUrl = rendered.canvas.toDataURL('image/jpeg', 0.88);
      if (emittedPages > 0) pdf.addPage('a4', 'portrait');
      pdf.addImage(dataUrl, 'JPEG', 0, 0, A4_WIDTH_MM, A4_HEIGHT_MM, undefined, 'FAST');
      emittedPages += 1;
      options?.onProgress?.(emittedPages, totalPdfPages);
    }
  }

  const classSlug = options?.classRoom?.name ? `_${options.classRoom.name.replace(/\s+/g, '')}` : '';
  pdf.save(`Phieu_OMR_${exam.examCodeLabel || 'DE'}${classSlug}_${totalSheets}HS_${multi.totalPages}Trang.pdf`);
  return { totalPdfPages, pagesPerSheet: multi.totalPages };
}

// ---------- File 2: Formal Exam Paper with Duplex Odd-Page Blank Rule ----------

function drawChartOnCanvas(
  ctx: CanvasRenderingContext2D,
  chart: ChartBlock,
  x: number,
  y: number,
  w: number,
  h: number,
  px: number
) {
  ctx.save();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 0.25 * px;
  ctx.strokeRect(x, y, w, h);

  const padL = 12 * px;
  const padR = 6 * px;
  const padT = 8 * px;
  const padB = 10 * px;
  const plotX = x + padL;
  const plotY = y + padT;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...chart.data.map((d) => d.value));

  if (chart.type === 'pie') {
    const cx = x + w * 0.36;
    const cy = y + h * 0.52;
    const rad = Math.min(plotW * 0.26, plotH * 0.44);
    const total = Math.max(1, chart.data.reduce((s, d) => s + Math.max(0, d.value), 0));
    const palette = ['#0F2744', '#1D4ED8', '#3B82F6', '#64748B', '#94A3B8', '#0284C7'];
    let angle = -Math.PI / 2;
    chart.data.forEach((d, idx) => {
      const slice = (Math.max(0, d.value) / total) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rad, angle, angle + slice);
      ctx.closePath();
      ctx.fillStyle = palette[idx % palette.length];
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 0.3 * px;
      ctx.stroke();
      angle += slice;

      // Legend on right
      const lx = x + w * 0.65;
      const ly = y + padT + idx * 6 * px;
      ctx.fillStyle = palette[idx % palette.length];
      ctx.fillRect(lx, ly, 3.2 * px, 3.2 * px);
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'left';
      ctx.font = `${Math.round(2.5 * px)}px "Source Serif 4", serif`;
      ctx.fillText(`${d.label}: ${d.value}`, lx + 4.5 * px, ly + 1.8 * px);
    });
    ctx.restore();
    return;
  }

  // Axes
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 0.3 * px;
  ctx.beginPath();
  ctx.moveTo(plotX, plotY);
  ctx.lineTo(plotX, plotY + plotH);
  ctx.lineTo(plotX + plotW, plotY + plotH);
  ctx.stroke();

  // Gridlines
  ctx.font = `${Math.round(2.3 * px)}px "Source Serif 4", serif`;
  ctx.fillStyle = '#475569';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 3; i++) {
    const val = Math.round((maxVal * i) / 3);
    const gy = plotY + plotH - (plotH * i) / 3;
    ctx.fillText(String(val), plotX - 2 * px, gy + 0.6 * px);
    if (i > 0) {
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 0.18 * px;
      ctx.beginPath();
      ctx.moveTo(plotX, gy);
      ctx.lineTo(plotX + plotW, gy);
      ctx.stroke();
    }
  }

  const slotW = plotW / Math.max(1, chart.data.length);
  if (chart.type === 'bar') {
    const barW = slotW * 0.56;
    chart.data.forEach((d, idx) => {
      const barH = (d.value / maxVal) * plotH * 0.88;
      const bx = plotX + idx * slotW + (slotW - barW) / 2;
      const by = plotY + plotH - barH;
      ctx.fillStyle = idx % 2 === 0 ? '#0F2744' : '#475569';
      ctx.fillRect(bx, by, barW, barH);
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'center';
      ctx.font = `bold ${Math.round(2.35 * px)}px "Source Serif 4", serif`;
      ctx.fillText(String(d.value), bx + barW / 2, by - 2.3 * px);
      ctx.font = `${Math.round(2.3 * px)}px "Source Serif 4", serif`;
      ctx.fillText(d.label, bx + barW / 2, plotY + plotH + 4.2 * px);
    });
  } else if (chart.type === 'line') {
    ctx.strokeStyle = '#0F2744';
    ctx.lineWidth = 0.55 * px;
    ctx.beginPath();
    chart.data.forEach((d, idx) => {
      const cx = plotX + idx * slotW + slotW / 2;
      const cy = plotY + plotH - (d.value / maxVal) * plotH * 0.88;
      if (idx === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    });
    ctx.stroke();
    chart.data.forEach((d, idx) => {
      const cx = plotX + idx * slotW + slotW / 2;
      const cy = plotY + plotH - (d.value / maxVal) * plotH * 0.88;
      ctx.beginPath();
      ctx.arc(cx, cy, 1.3 * px, 0, Math.PI * 2);
      ctx.fillStyle = '#1D4ED8';
      ctx.fill();
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'center';
      ctx.fillText(String(d.value), cx, cy - 3 * px);
      ctx.fillText(d.label, cx, plotY + plotH + 4.2 * px);
    });
  }
  ctx.restore();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface RenderedExamVariantPages {
  variantCode: string;
  canvases: HTMLCanvasElement[];
}

export async function renderVariantExamCanvases(
  exam: Exam,
  questions: Question[],
  variant: ExamVariant
): Promise<RenderedExamVariantPages> {
  const ordered = resolveVariantQuestions(questions, variant);
  const mcList = ordered.filter((q) => q.type === 'mc');
  const tfList = ordered.filter((q) => q.type === 'tf');
  const saList = ordered.filter((q) => q.type === 'sa');

  const px = PX_PER_MM_EXAM;
  const marginX = 16;
  const contentW = A4_WIDTH_MM - marginX * 2;
  const maxY = A4_HEIGHT_MM - 20;

  const canvases: HTMLCanvasElement[] = [];

  const createPage = (): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
    const c = document.createElement('canvas');
    c.width = A4_WIDTH_MM * px;
    c.height = A4_HEIGHT_MM * px;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, c.width, c.height);
    canvases.push(c);
    return { canvas: c, ctx };
  };

  let { ctx } = createPage();
  let y = 16;

  // Header (first page only) — formal Vietnamese exam style matching mẫu_đề_thi_chuan.pdf
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0F172A';
  const leftCx = (marginX + contentW * 0.25) * px;
  const rightCx = (marginX + contentW * 0.75) * px;

  ctx.font = `${Math.round(3.1 * px)}px "Source Serif 4", serif`;
  ctx.fillText((exam.department || '').toUpperCase(), leftCx, y * px);
  ctx.font = `bold ${Math.round(3.2 * px)}px "Source Serif 4", serif`;
  ctx.fillText((exam.schoolName || 'ĐƠN VỊ TỔ CHỨC THI').toUpperCase(), leftCx, (y + 5) * px);

  ctx.font = `bold ${Math.round(3.2 * px)}px "Source Serif 4", serif`;
  ctx.fillText(exam.title.toUpperCase(), rightCx, y * px);
  ctx.fillText(`NĂM HỌC ${exam.academicYear || '2026–2027'}`, rightCx, (y + 5) * px);
  ctx.fillText(`Môn: ${exam.subject.toUpperCase()} — LỚP ${exam.grade}`, rightCx, (y + 10) * px);
  ctx.font = `italic ${Math.round(2.9 * px)}px "Source Serif 4", serif`;
  ctx.fillText(`Thời gian làm bài: ${exam.durationMinutes} phút, không kể thời gian phát đề`, rightCx, (y + 15) * px);

  // Reserve slot for "(Đề thi gồm có XX trang)" updated after pagination
  y += 22;
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 0.4 * px;
  ctx.beginPath();
  ctx.moveTo(marginX * px, y * px);
  ctx.lineTo((A4_WIDTH_MM - marginX) * px, y * px);
  ctx.stroke();

  y += 6;
  ctx.textAlign = 'left';
  ctx.font = `bold ${Math.round(3.1 * px)}px "Source Serif 4", serif`;
  ctx.fillText('Họ, tên thí sinh: ....................................................', marginX * px, y * px);
  ctx.fillText('Số báo danh: ........................', (marginX + 96) * px, y * px);

  // Exam code box on right
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 0.45 * px;
  ctx.strokeRect((A4_WIDTH_MM - marginX - 31) * px, (y - 4) * px, 31 * px, 8 * px);
  ctx.textAlign = 'center';
  ctx.font = `bold ${Math.round(3.2 * px)}px "Source Serif 4", serif`;
  ctx.fillText(`MÃ ĐỀ: ${variant.variantCode}`, (A4_WIDTH_MM - marginX - 15.5) * px, y * px);

  y += 7;
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 0.25 * px;
  ctx.beginPath();
  ctx.moveTo(marginX * px, y * px);
  ctx.lineTo((A4_WIDTH_MM - marginX) * px, y * px);
  ctx.stroke();
  y += 8;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > maxY) {
      ({ ctx } = createPage());
      y = 18;
    }
  };

  const renderQuestionMedia = async (q: Question) => {
    if (q.table) {
      const cols = q.table.headers.length;
      const rows = q.table.rows.length + 1;
      const tableH = rows * 8 + 4;
      ensureSpace(tableH + 4);
      const colW = contentW / Math.max(1, cols);
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 0.3 * px;
      for (let r = 0; r < rows; r++) {
        const ry = y + r * 8;
        ctx.fillStyle = r === 0 ? '#F1F5F9' : '#FFFFFF';
        ctx.fillRect(marginX * px, ry * px, contentW * px, 8 * px);
        for (let c = 0; c < cols; c++) {
          const cx = marginX + c * colW;
          ctx.strokeRect(cx * px, ry * px, colW * px, 8 * px);
          const text = r === 0 ? q.table.headers[c] : q.table.rows[r - 1]?.[c] || '';
          ctx.fillStyle = '#0F172A';
          ctx.textAlign = 'center';
          ctx.font = `${r === 0 || c === 0 ? 'bold ' : ''}${Math.round(2.7 * px)}px "Source Serif 4", serif`;
          ctx.fillText(text, (cx + colW / 2) * px, (ry + 4.1) * px);
        }
      }
      y += tableH + 2;
    }

    if (q.chart) {
      const chartH = 48;
      ensureSpace(chartH + 10);
      const chartW = contentW * 0.78;
      const chartX = marginX + (contentW - chartW) / 2;
      drawChartOnCanvas(ctx, q.chart, chartX * px, y * px, chartW * px, chartH * px, px);
      y += chartH + 4.5;
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'center';
      ctx.font = `italic ${Math.round(2.7 * px)}px "Source Serif 4", serif`;
      ctx.fillText(`Hình minh họa. ${q.chart.title}`, (A4_WIDTH_MM / 2) * px, y * px);
      y += 6;
    }

    if (q.imageUrl) {
      try {
        const img = await loadImage(q.imageUrl);
        const maxW = contentW * 0.65;
        const ratio = img.height / Math.max(1, img.width);
        const drawH = Math.min(55, maxW * ratio);
        const drawW = drawH / Math.max(0.1, ratio);
        ensureSpace(drawH + 6);
        ctx.drawImage(img, ((A4_WIDTH_MM - drawW) / 2) * px, y * px, drawW * px, drawH * px);
        y += drawH + 5;
      } catch {
        // Ignore unreadable image gracefully
      }
    }
  };

  // PHẦN I: MC
  if (mcList.length > 0) {
    ensureSpace(14);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A';
    ctx.font = `bold ${Math.round(3.15 * px)}px "Source Serif 4", serif`;
    ctx.fillText(`PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn. (Gồm ${mcList.length} câu)`, marginX * px, y * px);
    y += 6.5;

    for (let i = 0; i < mcList.length; i++) {
      const q = mcList[i];
      const stemPlain = stripRichMarkers(q.stem);
      ctx.font = `${Math.round(3.05 * px)}px "Source Serif 4", serif`;
      const lines = wrapText(ctx, `Câu ${i + 1}. ${stemPlain}`, contentW * px);
      ensureSpace(lines.length * 5.2 + 12);

      ctx.textAlign = 'left';
      ctx.fillStyle = '#0F172A';
      lines.forEach((line, li) => {
        ctx.font = li === 0 ? `bold ${Math.round(3.05 * px)}px "Source Serif 4", serif` : `${Math.round(3.05 * px)}px "Source Serif 4", serif`;
        if (li === 0) {
          const prefix = `Câu ${i + 1}. `;
          ctx.fillText(prefix, marginX * px, y * px);
          const pw = ctx.measureText(prefix).width;
          ctx.font = `${Math.round(3.05 * px)}px "Source Serif 4", serif`;
          ctx.fillText(line.slice(prefix.length), marginX * px + pw, y * px);
        } else {
          ctx.fillText(line, marginX * px, y * px);
        }
        y += 5.1;
      });

      y += 1.5;
      await renderQuestionMedia(q);

      const opts = q.options || ['', '', '', ''];
      const optLetters = ['A', 'B', 'C', 'D'];
      const colW = contentW / 2;
      for (let r = 0; r < 2; r++) {
        ensureSpace(6);
        for (let c = 0; c < 2; c++) {
          const idx = r * 2 + c;
          const ox = (marginX + c * colW) * px;
          ctx.fillStyle = '#0F172A';
          ctx.textAlign = 'left';
          ctx.font = `bold ${Math.round(3.0 * px)}px "Source Serif 4", serif`;
          ctx.fillText(`${optLetters[idx]}. `, ox, y * px);
          const lw = ctx.measureText(`${optLetters[idx]}. `).width;
          ctx.font = `${Math.round(3.0 * px)}px "Source Serif 4", serif`;
          const optText = stripRichMarkers(opts[idx] || '');
          ctx.fillText(optText.slice(0, 48), ox + lw, y * px);
        }
        y += 5.4;
      }
      y += 3.5;
    }
  }

  // PHẦN II: TF
  if (tfList.length > 0) {
    ensureSpace(16);
    y += 2;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A';
    ctx.font = `bold ${Math.round(3.15 * px)}px "Source Serif 4", serif`;
    ctx.fillText(`PHẦN II. Câu trắc nghiệm đúng sai. (Gồm ${tfList.length} câu, mỗi ý a/b/c/d chọn Đúng hoặc Sai)`, marginX * px, y * px);
    y += 6.5;

    for (let i = 0; i < tfList.length; i++) {
      const q = tfList[i];
      const stemPlain = stripRichMarkers(q.stem);
      ctx.font = `${Math.round(3.05 * px)}px "Source Serif 4", serif`;
      const lines = wrapText(ctx, `Câu ${i + 1}. ${stemPlain}`, contentW * px);
      ensureSpace(lines.length * 5.2 + 16);

      lines.forEach((line, li) => {
        if (li === 0) {
          const prefix = `Câu ${i + 1}. `;
          ctx.font = `bold ${Math.round(3.05 * px)}px "Source Serif 4", serif`;
          ctx.fillText(prefix, marginX * px, y * px);
          const pw = ctx.measureText(prefix).width;
          ctx.font = `${Math.round(3.05 * px)}px "Source Serif 4", serif`;
          ctx.fillText(line.slice(prefix.length), marginX * px + pw, y * px);
        } else {
          ctx.font = `${Math.round(3.05 * px)}px "Source Serif 4", serif`;
          ctx.fillText(line, marginX * px, y * px);
        }
        y += 5.1;
      });
      y += 1.5;
      await renderQuestionMedia(q);

      for (const st of q.tfStatements || []) {
        const sLines = wrapText(ctx, `${st.key}) ${stripRichMarkers(st.text)}`, (contentW - 4) * px);
        ensureSpace(sLines.length * 5 + 2);
        sLines.forEach((sl, sli) => {
          if (sli === 0) {
            ctx.font = `bold ${Math.round(2.95 * px)}px "Source Serif 4", serif`;
            ctx.fillText(`${st.key}) `, (marginX + 2) * px, y * px);
            const lw = ctx.measureText(`${st.key}) `).width;
            ctx.font = `${Math.round(2.95 * px)}px "Source Serif 4", serif`;
            ctx.fillText(sl.slice(3), (marginX + 2) * px + lw, y * px);
          } else {
            ctx.font = `${Math.round(2.95 * px)}px "Source Serif 4", serif`;
            ctx.fillText(sl, (marginX + 2) * px, y * px);
          }
          y += 5;
        });
      }
      y += 4;
    }
  }

  // PHẦN III: SA
  if (saList.length > 0) {
    ensureSpace(16);
    y += 2;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A';
    ctx.font = `bold ${Math.round(3.15 * px)}px "Source Serif 4", serif`;
    ctx.fillText(`PHẦN III. Câu trắc nghiệm trả lời ngắn. (Gồm ${saList.length} câu)`, marginX * px, y * px);
    y += 6.5;

    for (let i = 0; i < saList.length; i++) {
      const q = saList[i];
      const lines = wrapText(ctx, `Câu ${i + 1}. ${stripRichMarkers(q.stem)}`, contentW * px);
      ensureSpace(lines.length * 5.2 + 10);
      lines.forEach((line) => {
        ctx.font = `${Math.round(3.05 * px)}px "Source Serif 4", serif`;
        ctx.fillText(line, marginX * px, y * px);
        y += 5.1;
      });
      await renderQuestionMedia(q);
      y += 4;
    }
  }

  // End marker
  ensureSpace(12);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0F172A';
  ctx.font = `bold ${Math.round(3.0 * px)}px "Source Serif 4", serif`;
  ctx.fillText('—————— HẾT ——————', (A4_WIDTH_MM / 2) * px, (y + 3) * px);

  // Stamp exact page count on page 1 header + footer on every page
  const totalPages = canvases.length;
  const firstCtx = canvases[0].getContext('2d')!;
  firstCtx.textAlign = 'center';
  firstCtx.fillStyle = '#0F172A';
  firstCtx.font = `italic ${Math.round(2.7 * px)}px "Source Serif 4", serif`;
  firstCtx.fillText(`(Đề thi gồm có ${String(totalPages).padStart(2, '0')} trang)`, leftCx, 27 * px);

  canvases.forEach((c, idx) => {
    const pCtx = c.getContext('2d')!;
    pCtx.strokeStyle = '#CBD5E1';
    pCtx.lineWidth = 0.2 * px;
    pCtx.beginPath();
    pCtx.moveTo(marginX * px, (A4_HEIGHT_MM - 13) * px);
    pCtx.lineTo((A4_WIDTH_MM - marginX) * px, (A4_HEIGHT_MM - 13) * px);
    pCtx.stroke();
    pCtx.fillStyle = '#475569';
    pCtx.font = `${Math.round(2.6 * px)}px "Source Serif 4", serif`;
    pCtx.textAlign = 'left';
    pCtx.fillText(`Mã đề ${variant.variantCode} — Trang ${idx + 1}/${totalPages}`, marginX * px, (A4_HEIGHT_MM - 8.5) * px);
    pCtx.textAlign = 'right';
    pCtx.fillText(`Trang ${idx + 1} / ${totalPages}`, (A4_WIDTH_MM - marginX) * px, (A4_HEIGHT_MM - 8.5) * px);
  });

  // Also keep parseRichText imported cleanly (used for future styled runs)
  void parseRichText;

  return { variantCode: variant.variantCode, canvases };
}

/**
 * Generates File 2: Single merged Duplex Exam PDF across all variants (max 3),
 * strictly inserting a blank page whenever a variant has an odd page count so the
 * next variant ALWAYS begins on an odd page (front side of a new sheet).
 */
export async function exportDuplexExamPdf(
  exam: Exam,
  questions: Question[],
  variants: ExamVariant[],
  showBlankNotice = false
): Promise<{ totalPages: number; blankPagesAdded: number; physicalSheets: number }> {
  const rendered: RenderedExamVariantPages[] = [];
  for (const v of variants.slice(0, 3)) {
    rendered.push(await renderVariantExamCanvases(exam, questions, v));
  }
  const plan = computeDuplexPrintPlan(
    rendered.map((r) => ({ variantCode: r.variantCode, pageCount: r.canvases.length }))
  );

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });

  plan.pages.forEach((slot, idx) => {
    if (idx > 0) pdf.addPage('a4', 'portrait');
    if (slot.isBlank) {
      if (showBlankNotice) {
        pdf.setTextColor(180, 190, 205);
        pdf.setFontSize(9);
        pdf.text(
          'Trang trắng tự động (để mã đề tiếp theo bắt đầu ở trang lẻ — mặt trước tờ giấy mới)',
          A4_WIDTH_MM / 2,
          A4_HEIGHT_MM / 2,
          { align: 'center' }
        );
      }
      return;
    }
    const r = rendered.find((x) => x.variantCode === slot.variantCode);
    const canvas = r?.canvases[slot.variantPageNumber - 1];
    if (canvas) {
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, A4_WIDTH_MM, A4_HEIGHT_MM, undefined, 'FAST');
    }
  });

  pdf.save(`De_Thi_In_2_Mat_${exam.examCodeLabel || 'EX26'}_${rendered.length}MaDe.pdf`);
  return {
    totalPages: plan.pages.length,
    blankPagesAdded: plan.blankPagesAdded,
    physicalSheets: plan.physicalSheets,
  };
}
