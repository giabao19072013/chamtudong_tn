import jsQR from 'jsqr';
import type { AnswerKeyEntry, OmrQrPayload, SubmissionAnswers } from '../types/models';
import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  computeMultiPageOmrLayout,
  type OmrLayoutSpec,
  type OmrPaginationMode,
  type RectMm,
} from './omrGeometry';
import {
  OMR_BITCODE_CELL_COUNT,
  decodeOmrBitCodeFromSamples,
  decodeOmrQrText,
  examTag4,
} from './omrCode';
import { gradeSubmission, type ScoreBreakdown, type ScoringWeights } from './scoringEngine';

export interface Point2D {
  x: number;
  y: number;
}

export interface FrameProbeResult {
  corners: [Point2D, Point2D, Point2D, Point2D];
  found: boolean;
  foundCount: number;
  matchedFlags: [boolean, boolean, boolean, boolean];
  width: number;
  height: number;
}

export interface ScanResult {
  rectifiedCanvas: HTMLCanvasElement;
  thumbnailDataUrl: string;
  detectedCorners: [Point2D, Point2D, Point2D, Point2D];
  cornersFound: boolean;
  qrPayload: OmrQrPayload | null;
  codeSource?: 'qr' | 'bitcode' | 'none';
  examTagMismatch?: boolean;
  pageIndex: number;
  totalPages: number;
  studentSbd: string;
  answers: SubmissionAnswers;
  breakdown: ScoreBreakdown | null;
  elapsedMs: number;
  fillDiagnostics: Record<string, number>;
}

let probeCanvas: HTMLCanvasElement | null = null;

/**
 * Solves an 8x8 linear system (Gaussian elimination with partial pivoting)
 * to obtain a projective homography mapping destination (A4) -> source (camera).
 */
function computeHomography(dst: Point2D[], src: Point2D[]): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const x = dst[i].x;
    const y = dst[i].y;
    const u = src[i].x;
    const v = src[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
    }
    if (Math.abs(A[pivot][col]) < 1e-8) return null;
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];

    const div = A[col][col];
    for (let j = col; j < n; j++) A[col][j] /= div;
    b[col] /= div;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = A[row][col];
      for (let j = col; j < n; j++) A[row][j] -= factor * A[col][j];
      b[row] -= factor * b[col];
    }
  }
  return [...b, 1];
}

function getGrayscale(data: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    gray[i] = Math.round(data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114);
  }
  return gray;
}

/**
 * Searches each quadrant for the dark corner fiducial marker square centroid.
 */
function findCornerFiducials(
  gray: Uint8Array,
  w: number,
  h: number
): {
  corners: [Point2D, Point2D, Point2D, Point2D];
  found: boolean;
  foundCount: number;
  matchedFlags: [boolean, boolean, boolean, boolean];
} {
  // Compute adaptive dark threshold from global image statistics
  let sum = 0;
  const step = Math.max(1, Math.floor((w * h) / 20000));
  let count = 0;
  for (let i = 0; i < gray.length; i += step) {
    sum += gray[i];
    count++;
  }
  const meanLum = sum / Math.max(1, count);
  const darkThreshold = Math.min(115, Math.max(55, meanLum * 0.52));

  const qW = Math.floor(w * 0.26);
  const qH = Math.floor(h * 0.24);
  const quads = [
    { x0: 0, y0: 0, x1: qW, y1: qH, name: 'TL' },
    { x0: w - qW, y0: 0, x1: w, y1: qH, name: 'TR' },
    { x0: w - qW, y0: h - qH, x1: w, y1: h, name: 'BR' },
    { x0: 0, y0: h - qH, x1: qW, y1: h, name: 'BL' },
  ];

  const foundPoints: Point2D[] = [];
  const matchedFlags: boolean[] = [];
  let matchedCount = 0;

  // Use a sliding window matching expected corner marker size (~2% to 4% of width)
  const win = Math.max(6, Math.round(Math.min(w, h) * 0.022));
  const half = Math.floor(win / 2);
  const minCentroidPixels = Math.max(8, Math.round((w * h) / 14000));

  for (const q of quads) {
    let bestScore = -1;
    let bestX = (q.x0 + q.x1) / 2;
    let bestY = (q.y0 + q.y1) / 2;

    for (let y = q.y0 + half; y < q.y1 - half; y += 2) {
      for (let x = q.x0 + half; x < q.x1 - half; x += 2) {
        let darkCount = 0;
        let samples = 0;
        for (let dy = -half; dy <= half; dy += 2) {
          const rowOff = (y + dy) * w;
          for (let dx = -half; dx <= half; dx += 2) {
            if (gray[rowOff + x + dx] < darkThreshold) darkCount++;
            samples++;
          }
        }
        const ratio = darkCount / Math.max(1, samples);
        if (ratio > 0.72) {
          // Prefer candidates closer to the actual corner when density is equally high
          const cx = q.name.includes('L') ? x : w - x;
          const cy = q.name.includes('T') ? y : h - y;
          const distPenalty = (cx + cy) / (w + h);
          const score = ratio - distPenalty * 0.12;
          if (score > bestScore) {
            bestScore = score;
            bestX = x;
            bestY = y;
          }
        }
      }
    }

    if (bestScore > 0.55) {
      // Refine exact centroid around best match
      let sx = 0;
      let sy = 0;
      let n = 0;
      const r = Math.round(win * 0.85);
      for (let y = Math.max(q.y0, bestY - r); y < Math.min(q.y1, bestY + r); y++) {
        const rowOff = y * w;
        for (let x = Math.max(q.x0, bestX - r); x < Math.min(q.x1, bestX + r); x++) {
          if (gray[rowOff + x] < darkThreshold) {
            sx += x;
            sy += y;
            n++;
          }
        }
      }
      if (n >= minCentroidPixels) {
        foundPoints.push({ x: sx / n, y: sy / n });
        matchedFlags.push(true);
        matchedCount++;
        continue;
      }
    }
    foundPoints.push({
      x: q.name.includes('L') ? w * 0.04 : w * 0.96,
      y: q.name.includes('T') ? h * 0.03 : h * 0.97,
    });
    matchedFlags.push(false);
  }

  return {
    corners: foundPoints as [Point2D, Point2D, Point2D, Point2D],
    found: matchedCount === 4,
    foundCount: matchedCount,
    matchedFlags: matchedFlags as [boolean, boolean, boolean, boolean],
  };
}

/**
 * Lightweight real-time probe for hands-free camera auto-scan.
 * Detects the 4 corner fiducial squares on a downscaled video frame (~420px).
 */
export function probeOmrFrame(video: HTMLVideoElement): FrameProbeResult | null {
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH || video.readyState < 2) return null;

  const scale = Math.min(1, 420 / Math.max(srcW, srcH));
  const w = Math.max(160, Math.round(srcW * scale));
  const h = Math.max(160, Math.round(srcH * scale));

  if (!probeCanvas) {
    probeCanvas = document.createElement('canvas');
  }
  if (probeCanvas.width !== w || probeCanvas.height !== h) {
    probeCanvas.width = w;
    probeCanvas.height = h;
  }

  const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const gray = getGrayscale(img.data, w, h);
  const res = findCornerFiducials(gray, w, h);

  // Sanity geometry check so random dark blobs don't falsely lock
  let geometryOk = res.found;
  if (geometryOk) {
    const [tl, tr, br, bl] = res.corners;
    const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
    const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
    const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
    const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);
    const minSpanW = w * 0.42;
    const minSpanH = h * 0.45;
    if (topW < minSpanW || botW < minSpanW || leftH < minSpanH || rightH < minSpanH) {
      geometryOk = false;
    }
    const widthRatio = Math.max(topW, botW) / Math.max(1, Math.min(topW, botW));
    const heightRatio = Math.max(leftH, rightH) / Math.max(1, Math.min(leftH, rightH));
    if (widthRatio > 1.45 || heightRatio > 1.45) {
      geometryOk = false;
    }
  }

  return {
    corners: res.corners,
    found: geometryOk,
    foundCount: res.foundCount,
    matchedFlags: res.matchedFlags,
    width: w,
    height: h,
  };
}

function drawCheckBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#15803D';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx - r * 0.42, cy + r * 0.04);
  ctx.lineTo(cx - r * 0.1, cy + r * 0.36);
  ctx.lineTo(cx + r * 0.44, cy - r * 0.3);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = Math.max(1.8, r * 0.28);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawCrossBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#DC2626';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  const d = r * 0.38;
  ctx.beginPath();
  ctx.moveTo(cx - d, cy - d);
  ctx.lineTo(cx + d, cy + d);
  ctx.moveTo(cx + d, cy - d);
  ctx.lineTo(cx - d, cy + d);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = Math.max(1.8, r * 0.28);
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawTopScoreStamp(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  breakdown: ScoreBreakdown
) {
  const label = `${breakdown.score} / ${breakdown.maxScore} đ   ·   Đúng ${breakdown.correctCount}   ·   Sai ${breakdown.wrongCount}${
    breakdown.blankCount > 0 ? `   ·   Trống ${breakdown.blankCount}` : ''
  }`;
  ctx.save();
  ctx.font = 'bold 20px "Inter", "Segoe UI", Arial, sans-serif';
  const textW = ctx.measureText(label).width;
  const padX = 18;
  const boxW = Math.min(canvasWidth - 180, textW + padX * 2);
  const boxH = 34;
  const x = (canvasWidth - boxW) / 2;
  const y = 10;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.strokeStyle = '#0F2744';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(x, y, boxW, boxH, 8);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#0F2744';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvasWidth / 2, y + boxH / 2 + 1, boxW - 12);
  ctx.restore();
}

function warpToCanonicalA4(
  sourceCanvas: HTMLCanvasElement,
  srcCorners: [Point2D, Point2D, Point2D, Point2D],
  layout: OmrLayoutSpec
): HTMLCanvasElement {
  const outW = 1050; // 5 px/mm on A4 (210 * 5 = 1050)
  const outH = 1485; // 5 px/mm on A4 (297 * 5 = 1485)
  const pxPerMm = outW / A4_WIDTH_MM;

  const dstCorners = layout.markers.map((m) => ({
    x: (m.x + m.w / 2) * pxPerMm,
    y: (m.y + m.h / 2) * pxPerMm,
  }));

  const H = computeHomography(dstCorners, srcCorners);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d')!;

  if (!H) {
    outCtx.drawImage(sourceCanvas, 0, 0, outW, outH);
    return outCanvas;
  }

  const sCtx = sourceCanvas.getContext('2d')!;
  const sW = sourceCanvas.width;
  const sH = sourceCanvas.height;
  const sData = sCtx.getImageData(0, 0, sW, sH).data;
  const dImg = outCtx.createImageData(outW, outH);
  const dData = dImg.data;

  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;
  for (let y = 0; y < outH; y++) {
    const h1y = h1 * y + h2;
    const h4y = h4 * y + h5;
    const h7y = h7 * y + h8;
    for (let x = 0; x < outW; x++) {
      const denom = h6 * x + h7y;
      const sx = Math.round((h0 * x + h1y) / denom);
      const sy = Math.round((h3 * x + h4y) / denom);
      const di = (y * outW + x) * 4;
      if (sx >= 0 && sx < sW && sy >= 0 && sy < sH) {
        const si = (sy * sW + sx) * 4;
        dData[di] = sData[si];
        dData[di + 1] = sData[si + 1];
        dData[di + 2] = sData[si + 2];
        dData[di + 3] = 255;
      } else {
        dData[di] = 255;
        dData[di + 1] = 255;
        dData[di + 2] = 255;
        dData[di + 3] = 255;
      }
    }
  }
  outCtx.putImageData(dImg, 0, 0);
  return outCanvas;
}

function sampleCircleDarkness(
  gray: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  rPx: number
): number {
  const innerR = rPx * 0.65;
  const innerR2 = innerR * innerR;
  let sum = 0;
  let count = 0;
  const x0 = Math.max(0, Math.floor(cx - innerR));
  const x1 = Math.min(w - 1, Math.ceil(cx + innerR));
  const y0 = Math.max(0, Math.floor(cy - innerR));
  const y1 = Math.min(h - 1, Math.ceil(cy + innerR));

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= innerR2) {
        sum += 255 - gray[rowOff + x];
        count++;
      }
    }
  }
  return count > 0 ? sum / (count * 255) : 0; // 0 = white, 1 = solid black
}

function tryDecodeQr(
  canvas: HTMLCanvasElement,
  cropMm?: { x: number; y: number; w: number; h: number },
  qrCtx?: { examId?: string; templateId?: string; mc: number; tf: number; sa: number; classId?: string }
): (OmrQrPayload & { examTag?: string; isCompact?: boolean }) | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let imgData: ImageData;
  if (cropMm) {
    const px = canvas.width / A4_WIDTH_MM;
    const sx = Math.max(0, Math.floor((cropMm.x - 6) * px));
    const sy = Math.max(0, Math.floor((cropMm.y - 6) * px));
    const sw = Math.min(canvas.width - sx, Math.ceil((cropMm.w + 12) * px));
    const sh = Math.min(canvas.height - sy, Math.ceil((cropMm.h + 12) * px));
    imgData = ctx.getImageData(sx, sy, sw, sh);
  } else {
    imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  }
  const decoded = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
  if (!decoded?.data) return null;
  return decodeOmrQrText(decoded.data, qrCtx);
}

/**
 * Samples the 21 giant black/white OMR bit-code squares on the rectified A4 canvas.
 * Works purely from pixel luminance + built-in guard calibration — no QR library needed!
 */
function tryDecodeBitCode(
  rectifiedCanvas: HTMLCanvasElement,
  bitCodeBox: RectMm,
  qrCtx?: { examId?: string; templateId?: string; mc: number; tf: number; sa: number; classId?: string }
): OmrQrPayload | null {
  const ctx = rectifiedCanvas.getContext('2d');
  if (!ctx) return null;
  const pxPerMm = rectifiedCanvas.width / A4_WIDTH_MM;
  const imgData = ctx.getImageData(0, 0, rectifiedCanvas.width, rectifiedCanvas.height);
  const gray = getGrayscale(imgData.data, rectifiedCanvas.width, rectifiedCanvas.height);

  const cellW = bitCodeBox.w / OMR_BITCODE_CELL_COUNT;
  // Probe slight vertical offsets (-0.6, 0, +0.6 mm) in case perspective warp slightly shifts Y
  for (const dyMm of [0, -0.5, 0.5]) {
    const samples: number[] = [];
    for (let i = 0; i < OMR_BITCODE_CELL_COUNT; i++) {
      const cx = (bitCodeBox.x + (i + 0.5) * cellW) * pxPerMm;
      const cy = (bitCodeBox.y + bitCodeBox.h / 2 + dyMm) * pxPerMm;
      const halfW = Math.max(1, cellW * 0.24 * pxPerMm);
      const halfH = Math.max(1, bitCodeBox.h * 0.24 * pxPerMm);
      const x0 = Math.max(0, Math.floor(cx - halfW));
      const x1 = Math.min(rectifiedCanvas.width - 1, Math.ceil(cx + halfW));
      const y0 = Math.max(0, Math.floor(cy - halfH));
      const y1 = Math.min(rectifiedCanvas.height - 1, Math.ceil(cy + halfH));
      let sum = 0;
      let count = 0;
      for (let y = y0; y <= y1; y++) {
        const rowOffset = y * rectifiedCanvas.width;
        for (let x = x0; x <= x1; x++) {
          sum += gray[rowOffset + x];
          count++;
        }
      }
      samples.push(count > 0 ? sum / count : 255);
    }
    const decoded = decodeOmrBitCodeFromSamples(samples);
    if (decoded) {
      return {
        examId: qrCtx?.examId || 'BITCODE',
        variant: decoded.variantCode || '01',
        templateId: qrCtx?.templateId || '',
        mc: qrCtx?.mc ?? 0,
        tf: qrCtx?.tf ?? 0,
        sa: qrCtx?.sa ?? 0,
        classId: qrCtx?.classId,
        index: decoded.studentIndex > 0 ? decoded.studentIndex : undefined,
        pageIndex: decoded.pageIndex,
        totalPages: decoded.totalPages,
      };
    }
  }
  return null;
}

export async function scanOmrImage(
  source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
  fallbackConfig: {
    mcCount: number;
    tfCount: number;
    saCount: number;
    marginMm?: number;
    paginationMode?: OmrPaginationMode;
    pageIndexHint?: number;
    examId?: string;
    templateId?: string;
    classId?: string;
  },
  getAnswerKey?: (qr: OmrQrPayload | null) => { answerKey: AnswerKeyEntry; weights?: ScoringWeights } | null
): Promise<ScanResult> {
  const t0 = performance.now();

  const qrContext = {
    examId: fallbackConfig.examId,
    templateId: fallbackConfig.templateId,
    mc: fallbackConfig.mcCount,
    tf: fallbackConfig.tfCount,
    sa: fallbackConfig.saCount,
    classId: fallbackConfig.classId,
  };

  // Draw source onto normalized working canvas
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const scale = Math.min(1, 1400 / Math.max(srcW, srcH));
  const workCanvas = document.createElement('canvas');
  workCanvas.width = Math.max(300, Math.round(srcW * scale));
  workCanvas.height = Math.max(300, Math.round(srcH * scale));
  const wCtx = workCanvas.getContext('2d')!;
  wCtx.drawImage(source, 0, 0, workCanvas.width, workCanvas.height);

  // Attempt giant Version-1 QR decode from full frame first
  let qrPayload = tryDecodeQr(workCanvas, undefined, qrContext);
  let codeSource: 'qr' | 'bitcode' | 'none' = qrPayload ? 'qr' : 'none';
  let examTagMismatch = false;
  if (qrPayload?.isCompact && qrPayload.examTag && fallbackConfig.examId) {
    if (qrPayload.examTag !== examTag4(fallbackConfig.examId)) {
      examTagMismatch = true;
    }
  }

  const mcCount = qrPayload && qrPayload.mc > 0 ? qrPayload.mc : fallbackConfig.mcCount;
  const tfCount = qrPayload && qrPayload.tf > 0 ? qrPayload.tf : fallbackConfig.tfCount;
  const saCount = qrPayload && qrPayload.sa > 0 ? qrPayload.sa : fallbackConfig.saCount;
  const marginMm = fallbackConfig.marginMm ?? 5;
  const inferredMode: OmrPaginationMode =
    qrPayload?.totalPages && qrPayload.totalPages >= 2
      ? 'duplex_2'
      : fallbackConfig.paginationMode ?? 'auto';

  const initialMulti = computeMultiPageOmrLayout(mcCount, tfCount, saCount, marginMm, inferredMode);
  const initialPageIdx = Math.max(
    1,
    Math.min(initialMulti.totalPages, qrPayload?.pageIndex || fallbackConfig.pageIndexHint || 1)
  );
  const layout = initialMulti.pages[initialPageIdx - 1];

  const workImg = wCtx.getImageData(0, 0, workCanvas.width, workCanvas.height);
  const gray = getGrayscale(workImg.data, workCanvas.width, workCanvas.height);
  const { corners, found } = findCornerFiducials(gray, workCanvas.width, workCanvas.height);

  const rectifiedCanvas = found
    ? warpToCanonicalA4(workCanvas, corners, layout)
    : (() => {
        const c = document.createElement('canvas');
        c.width = 1050;
        c.height = 1485;
        c.getContext('2d')!.drawImage(workCanvas, 0, 0, c.width, c.height);
        return c;
      })();

  if (!qrPayload) {
    qrPayload = tryDecodeQr(rectifiedCanvas, layout.qrBox, qrContext);
    if (qrPayload) {
      codeSource = 'qr';
      if (qrPayload.isCompact && qrPayload.examTag && fallbackConfig.examId) {
        if (qrPayload.examTag !== examTag4(fallbackConfig.examId)) {
          examTagMismatch = true;
        }
      }
    }
  }

  // Fallback to our custom 21-block Giant OMR Bit-Code strip (works even when QR is blurry or distant!)
  if (!qrPayload && found) {
    const bitPayload = tryDecodeBitCode(rectifiedCanvas, layout.bitCodeBox, qrContext);
    if (bitPayload) {
      qrPayload = bitPayload;
      codeSource = 'bitcode';
    }
  }

  // Re-evaluate exact multi-page layout after rectified QR / bit-code decode
  const finalMc = qrPayload && qrPayload.mc > 0 ? qrPayload.mc : mcCount;
  const finalTf = qrPayload && qrPayload.tf > 0 ? qrPayload.tf : tfCount;
  const finalSa = qrPayload && qrPayload.sa > 0 ? qrPayload.sa : saCount;
  const finalMode: OmrPaginationMode =
    qrPayload?.totalPages && qrPayload.totalPages >= 2
      ? 'duplex_2'
      : fallbackConfig.paginationMode ?? 'auto';
  const finalMulti = computeMultiPageOmrLayout(finalMc, finalTf, finalSa, marginMm, finalMode);
  const finalPageIndex = Math.max(
    1,
    Math.min(finalMulti.totalPages, qrPayload?.pageIndex || fallbackConfig.pageIndexHint || 1)
  );
  const finalTotalPages = qrPayload?.totalPages ? Math.max(qrPayload.totalPages, finalMulti.totalPages) : finalMulti.totalPages;
  const finalLayout = finalMulti.pages[finalPageIndex - 1];

  const rCtx = rectifiedCanvas.getContext('2d')!;
  const rData = rCtx.getImageData(0, 0, rectifiedCanvas.width, rectifiedCanvas.height).data;
  const rGray = getGrayscale(rData, rectifiedCanvas.width, rectifiedCanvas.height);
  const pxPerMm = rectifiedCanvas.width / A4_WIDTH_MM;

  const fillDiagnostics: Record<string, number> = {};
  const answers: SubmissionAnswers = { mc: {}, tf: {}, sa: {} };

  const measureBubble = (xMm: number, yMm: number, rMm: number) =>
    sampleCircleDarkness(rGray, rectifiedCanvas.width, rectifiedCanvas.height, xMm * pxPerMm, yMm * pxPerMm, rMm * pxPerMm);

  // SBD 6 digits (only when this page actually contains the SBD box — typically Page 1)
  let studentSbd = '';
  if (finalLayout.sbdBox) {
    const sbdDigits: string[] = [];
    for (let col = 0; col < 6; col++) {
      const colBubbles = finalLayout.bubbles.filter((b) => b.section === 'sbd' && b.questionKey === `col${col}`);
      let bestD = '';
      let bestFill = 0.24;
      for (const b of colBubbles) {
        const fill = measureBubble(b.xMm, b.yMm, b.radiusMm);
        fillDiagnostics[b.id] = Math.round(fill * 100);
        if (fill > bestFill) {
          bestFill = fill;
          bestD = b.choice;
        }
      }
      sbdDigits.push(bestD || '0');
    }
    studentSbd = sbdDigits.join('');
  }

  // MC Bubbles present on THIS physical page only
  for (const q of finalLayout.mcQuestions) {
    const qKey = String(q);
    const qBubbles = finalLayout.bubbles.filter((b) => b.section === 'mc' && b.questionKey === qKey);
    if (qBubbles.length === 0) continue;
    const readings = qBubbles.map((b) => {
      const fill = measureBubble(b.xMm, b.yMm, b.radiusMm);
      fillDiagnostics[b.id] = Math.round(fill * 100);
      return { choice: b.choice, fill };
    });
    const filled = readings.filter((r) => r.fill > 0.34).sort((a, b) => b.fill - a.fill);
    if (filled.length === 0) {
      const soft = readings.sort((a, b) => b.fill - a.fill)[0];
      answers.mc[qKey] = soft && soft.fill > 0.26 ? soft.choice : '';
    } else if (filled.length >= 2 && filled[1].fill > filled[0].fill * 0.82 && filled[1].fill > 0.4) {
      answers.mc[qKey] = 'MULTI';
    } else {
      answers.mc[qKey] = filled[0].choice;
    }
  }

  // TF Bubbles present on THIS physical page only
  for (const q of finalLayout.tfQuestions) {
    const qKey = String(q);
    answers.tf[qKey] = { a: '', b: '', c: '', d: '' };
    for (const letter of ['a', 'b', 'c', 'd'] as const) {
      const subKey = `${q}.${letter}`;
      const dBubble = finalLayout.bubbles.find((b) => b.section === 'tf' && b.questionKey === subKey && b.choice === 'Đ');
      const sBubble = finalLayout.bubbles.find((b) => b.section === 'tf' && b.questionKey === subKey && b.choice === 'S');
      if (!dBubble || !sBubble) continue;
      const dFill = measureBubble(dBubble.xMm, dBubble.yMm, dBubble.radiusMm);
      const sFill = measureBubble(sBubble.xMm, sBubble.yMm, sBubble.radiusMm);
      fillDiagnostics[dBubble.id] = Math.round(dFill * 100);
      fillDiagnostics[sBubble.id] = Math.round(sFill * 100);
      if (Math.max(dFill, sFill) < 0.28) {
        answers.tf[qKey][letter] = '';
      } else {
        answers.tf[qKey][letter] = dFill >= sFill ? 'Đ' : 'S';
      }
    }
  }

  // Grade & draw visual overlays directly on rectifiedCanvas
  const keyInfo = getAnswerKey ? getAnswerKey(qrPayload) : null;
  const breakdown = keyInfo ? gradeSubmission(answers, keyInfo.answerKey, keyInfo.weights) : null;

  // Draw corner detection verification markers
  rCtx.save();
  rCtx.strokeStyle = found ? '#16A34A' : '#D97706';
  rCtx.lineWidth = 4;
  for (const mk of finalLayout.markers) {
    rCtx.strokeRect(
      (mk.x - 1) * pxPerMm,
      (mk.y - 1) * pxPerMm,
      (mk.w + 2) * pxPerMm,
      (mk.h + 2) * pxPerMm
    );
  }

  // Draw QR highlight
  rCtx.strokeStyle = qrPayload ? '#1D4ED8' : '#D97706';
  rCtx.lineWidth = 3;
  rCtx.strokeRect(
    finalLayout.qrBox.x * pxPerMm,
    finalLayout.qrBox.y * pxPerMm,
    finalLayout.qrBox.w * pxPerMm,
    finalLayout.qrBox.h * pxPerMm
  );

  // Draw MC overlays (pro style: filled ring + crisp checkmark / cross + dashed right answer)
  for (const q of finalLayout.mcQuestions) {
    const qKey = String(q);
    const chosen = answers.mc[qKey];
    const expected = keyInfo?.answerKey.mc?.[qKey];
    const qBubbles = finalLayout.bubbles.filter((b) => b.section === 'mc' && b.questionKey === qKey);
    for (const b of qBubbles) {
      const cx = b.xMm * pxPerMm;
      const cy = b.yMm * pxPerMm;
      const rad = b.radiusMm * pxPerMm + 2.5;

      if (b.choice === chosen) {
        const isCorrect = expected ? b.choice === expected : true;
        rCtx.beginPath();
        rCtx.arc(cx, cy, rad, 0, Math.PI * 2);
        rCtx.fillStyle = isCorrect ? 'rgba(22, 163, 74, 0.34)' : 'rgba(220, 38, 38, 0.34)';
        rCtx.fill();
        rCtx.strokeStyle = isCorrect ? '#15803D' : '#DC2626';
        rCtx.lineWidth = 4.5;
        rCtx.stroke();

        const badgeR = Math.max(7.5, rad * 0.56);
        if (isCorrect) {
          drawCheckBadge(rCtx, cx + rad * 0.72, cy - rad * 0.65, badgeR);
        } else {
          drawCrossBadge(rCtx, cx + rad * 0.72, cy - rad * 0.65, badgeR);
        }
      } else if (expected && b.choice === expected && chosen !== expected) {
        rCtx.beginPath();
        rCtx.arc(cx, cy, rad + 1, 0, Math.PI * 2);
        rCtx.fillStyle = 'rgba(22, 163, 74, 0.16)';
        rCtx.fill();
        rCtx.strokeStyle = '#15803D';
        rCtx.lineWidth = 3.5;
        rCtx.setLineDash([5, 3]);
        rCtx.stroke();
        rCtx.setLineDash([]);
        drawCheckBadge(rCtx, cx + rad * 0.78, cy - rad * 0.7, Math.max(6, rad * 0.44));
      } else if (chosen === 'MULTI' && (fillDiagnostics[b.id] ?? 0) > 34) {
        rCtx.beginPath();
        rCtx.arc(cx, cy, rad, 0, Math.PI * 2);
        rCtx.fillStyle = 'rgba(220, 38, 38, 0.28)';
        rCtx.fill();
        rCtx.strokeStyle = '#DC2626';
        rCtx.lineWidth = 3.5;
        rCtx.stroke();
        drawCrossBadge(rCtx, cx + rad * 0.72, cy - rad * 0.65, Math.max(6.5, rad * 0.5));
      }
    }
  }

  // Draw TF overlays (pro style)
  for (const q of finalLayout.tfQuestions) {
    const qKey = String(q);
    for (const letter of ['a', 'b', 'c', 'd'] as const) {
      const chosen = answers.tf[qKey]?.[letter];
      const expected = keyInfo?.answerKey.tf?.[qKey]?.[letter];
      const subBubbles = finalLayout.bubbles.filter((b) => b.section === 'tf' && b.questionKey === `${q}.${letter}`);
      for (const b of subBubbles) {
        const cx = b.xMm * pxPerMm;
        const cy = b.yMm * pxPerMm;
        const rad = b.radiusMm * pxPerMm + 2.2;
        if (b.choice === chosen) {
          const isCorrect = expected ? b.choice === expected : true;
          rCtx.beginPath();
          rCtx.arc(cx, cy, rad, 0, Math.PI * 2);
          rCtx.fillStyle = isCorrect ? 'rgba(22, 163, 74, 0.34)' : 'rgba(220, 38, 38, 0.34)';
          rCtx.fill();
          rCtx.strokeStyle = isCorrect ? '#15803D' : '#DC2626';
          rCtx.lineWidth = 4;
          rCtx.stroke();

          const badgeR = Math.max(6.5, rad * 0.52);
          if (isCorrect) {
            drawCheckBadge(rCtx, cx + rad * 0.7, cy - rad * 0.62, badgeR);
          } else {
            drawCrossBadge(rCtx, cx + rad * 0.7, cy - rad * 0.62, badgeR);
          }
        } else if (expected && b.choice === expected && chosen !== expected) {
          rCtx.beginPath();
          rCtx.arc(cx, cy, rad + 1, 0, Math.PI * 2);
          rCtx.fillStyle = 'rgba(22, 163, 74, 0.16)';
          rCtx.fill();
          rCtx.strokeStyle = '#15803D';
          rCtx.lineWidth = 3;
          rCtx.setLineDash([4, 3]);
          rCtx.stroke();
          rCtx.setLineDash([]);
        }
      }
    }
  }

  // Draw crisp score stamp neatly inside the top clear header band
  if (breakdown) {
    drawTopScoreStamp(rCtx, rectifiedCanvas.width, breakdown);
  }
  rCtx.restore();

  // Generate compact thumbnail JPEG well under Firestore 180KB field budget
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = 480;
  thumbCanvas.height = Math.round(480 * (A4_HEIGHT_MM / A4_WIDTH_MM));
  thumbCanvas.getContext('2d')!.drawImage(rectifiedCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  let thumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.68);
  if (thumbnailDataUrl.length > 170000) {
    thumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.5);
  }

  return {
    rectifiedCanvas,
    thumbnailDataUrl,
    detectedCorners: corners,
    cornersFound: found,
    qrPayload,
    codeSource,
    examTagMismatch,
    pageIndex: finalPageIndex,
    totalPages: finalTotalPages,
    studentSbd,
    answers,
    breakdown,
    elapsedMs: Math.round(performance.now() - t0),
    fillDiagnostics,
  };
}
