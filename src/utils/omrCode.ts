import type { OmrQrPayload } from '../types/models';

export const OMR_BITCODE_CELL_COUNT = 21;
export const OMR_BITCODE_CELL_MM = 4.6;
export const OMR_BITCODE_TOTAL_W_MM = OMR_BITCODE_CELL_COUNT * OMR_BITCODE_CELL_MM; // 96.6mm

const BIT_START_GUARD = [1, 0, 1] as const;
const BIT_END_GUARD = [1, 0] as const;
const KNOWN_VARIANTS = ['01', '02', '03'] as const;

export interface CompactQrFields {
  examTag: string; // 4-char uppercase alphanumeric hash of examId
  variant: string; // e.g. "01", "02", "03", "101"
  index: number; // 1..999 student/sheet index
  pageIndex: number; // 1..9
  totalPages: number; // 1..9
}

export interface DecodedBitCode {
  variantCode: string | null; // "01" | "02" | "03" | null if custom
  variantSlot: number; // 0..3
  studentIndex: number; // 1..127 (0 if unset)
  pageIndex: number; // 1..3
  totalPages: number; // 1..3
}

/**
 * Deterministic 4-char uppercase alphanumeric tag for an examId.
 * Allows compact Version-1 QR codes to verify the scanned sheet belongs to the active exam.
 */
export function examTag4(examId: string): string {
  const s = String(examId || 'EX');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const base36 = (h >>> 0).toString(36).toUpperCase().replace(/[^0-9A-Z]/g, '');
  return base36.slice(0, 4).padStart(4, '0');
}

/**
 * Encodes sheet identity into an ultra-short QR Alphanumeric string (15–18 chars).
 * Fits in QR Version 1 (21×21 chunky modules) with ECC-M — scans easily from far away!
 * Example: "K1-9F4A-01-05-12"
 */
export function encodeCompactQr(fields: {
  examId: string;
  variant: string;
  index?: number;
  pageIndex?: number;
  totalPages?: number;
}): string {
  const tag = examTag4(fields.examId);
  const v = String(fields.variant || '01')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .slice(0, 3) || '01';
  const idxNum = Math.max(0, Math.min(999, Math.floor(fields.index ?? 0)));
  const idxStr = String(idxNum).padStart(2, '0');
  const p = Math.max(1, Math.min(9, Math.floor(fields.pageIndex ?? 1)));
  const t = Math.max(p, Math.min(9, Math.floor(fields.totalPages ?? 1)));
  return `K1-${tag}-${v}-${idxStr}-${p}${t}`;
}

/**
 * Decodes either the new ultra-compact alphanumeric format ("K1-TAG-V-IDX-PT")
 * or the legacy JSON QR payload format for full backwards compatibility.
 */
export function decodeOmrQrText(
  raw: string,
  context?: {
    examId?: string;
    templateId?: string;
    mc?: number;
    tf?: number;
    sa?: number;
    classId?: string;
  }
): (OmrQrPayload & { examTag?: string; isCompact?: boolean }) | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  // 1. Ultra-compact alphanumeric format: K1-XXXX-VV-II-PT
  const compact = /^K1-([0-9A-Z]{4})-([0-9A-Z]{1,3})-(\d{1,3})-(\d)(\d)$/.exec(text);
  if (compact) {
    const [, tag, variant, idxStr, pStr, tStr] = compact;
    const pageIndex = Math.max(1, Number(pStr));
    const totalPages = Math.max(pageIndex, Number(tStr));
    const idx = Number(idxStr);
    return {
      examTag: tag,
      isCompact: true,
      examId: context?.examId || `TAG:${tag}`,
      variant,
      templateId: context?.templateId || '',
      mc: context?.mc ?? 0,
      tf: context?.tf ?? 0,
      sa: context?.sa ?? 0,
      classId: context?.classId,
      index: idx > 0 ? idx : undefined,
      pageIndex,
      totalPages,
    };
  }

  // 2. Legacy JSON QR format fallback
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Partial<OmrQrPayload>;
      if (parsed.examId && parsed.variant && parsed.templateId) {
        return {
          sheetUid: parsed.sheetUid ? String(parsed.sheetUid) : undefined,
          examId: String(parsed.examId),
          variant: String(parsed.variant),
          templateId: String(parsed.templateId),
          mc: Number(parsed.mc || 0),
          tf: Number(parsed.tf || 0),
          sa: Number(parsed.sa || 0),
          classId: parsed.classId ? String(parsed.classId) : undefined,
          studentId: parsed.studentId ? String(parsed.studentId) : undefined,
          index: typeof parsed.index === 'number' ? parsed.index : undefined,
          pageIndex: typeof parsed.pageIndex === 'number' && parsed.pageIndex >= 1 ? parsed.pageIndex : 1,
          totalPages: typeof parsed.totalPages === 'number' && parsed.totalPages >= 1 ? parsed.totalPages : 1,
          isCompact: false,
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

function variantToSlot(variantCode: string): number {
  const clean = String(variantCode || '').trim();
  const idx = KNOWN_VARIANTS.indexOf(clean as (typeof KNOWN_VARIANTS)[number]);
  if (idx >= 0) return idx;
  const num = Number(clean);
  if (num >= 1 && num <= 3) return num - 1;
  return 3;
}

function pushBits(out: number[], value: number, width: number): void {
  for (let i = width - 1; i >= 0; i--) {
    out.push((value >> i) & 1);
  }
}

function readBits(bits: number[], start: number, width: number): number {
  let v = 0;
  for (let i = 0; i < width; i++) {
    v = (v << 1) | (bits[start + i] ? 1 : 0);
  }
  return v;
}

function computeChecksum3(dataBits: number[]): number {
  let acc = 0b101;
  for (let i = 0; i < dataBits.length; i++) {
    if (dataBits[i]) {
      acc = (acc + (i + 1) * 3) & 0b111;
    } else {
      acc = (acc ^ ((i + 1) & 0b111)) & 0b111;
    }
  }
  return acc;
}

/**
 * Encodes sheet metadata into 21 giant high-contrast black/white OMR marker blocks.
 * Format: [Start 101] [Var 2b] [StudentIdx 7b] [PageIdx 2b] [TotalPages 2b] [CRC 3b] [End 10]
 * Can be decoded directly from a perspective-warped image even when QR is blurry or distant!
 */
export function encodeOmrBitCode(params: {
  variantCode: string;
  studentIndex: number;
  pageIndex: number;
  totalPages: number;
}): number[] {
  const vSlot = variantToSlot(params.variantCode);
  const sIdx = Math.max(0, Math.min(127, Math.floor(params.studentIndex || 0)));
  const pIdx = Math.max(1, Math.min(3, Math.floor(params.pageIndex || 1)));
  const tPages = Math.max(pIdx, Math.min(3, Math.floor(params.totalPages || 1)));

  const data: number[] = [];
  pushBits(data, vSlot, 2); // 0..1
  pushBits(data, sIdx, 7); // 2..8
  pushBits(data, pIdx, 2); // 9..10
  pushBits(data, tPages, 2); // 11..12

  const crc = computeChecksum3(data);
  const bits: number[] = [...BIT_START_GUARD, ...data];
  pushBits(bits, crc, 3);
  bits.push(...BIT_END_GUARD);
  return bits; // length 21
}

/**
 * Decodes a 21-block OMR bit-code from sampled grayscale luminance values (0 = black, 255 = white).
 * Uses the built-in start/end guard blocks for automatic lighting calibration!
 */
export function decodeOmrBitCodeFromSamples(lumaSamples: number[]): DecodedBitCode | null {
  if (lumaSamples.length !== OMR_BITCODE_CELL_COUNT) return null;

  // Guard positions: black = 0, 2, 19; white = 1, 20
  const blackRef = (lumaSamples[0] + lumaSamples[2] + lumaSamples[19]) / 3;
  const whiteRef = (lumaSamples[1] + lumaSamples[20]) / 2;
  const contrast = whiteRef - blackRef;
  if (contrast < 32) return null;

  const threshold = (blackRef + whiteRef) / 2;

  // Verify every guard block clearly sits on the expected side of the threshold
  if (lumaSamples[0] >= threshold || lumaSamples[2] >= threshold || lumaSamples[19] >= threshold) {
    return null;
  }
  if (lumaSamples[1] <= threshold || lumaSamples[20] <= threshold) {
    return null;
  }

  // Convert to bits: darker than threshold => 1 (black square), brighter => 0 (white square)
  const bits = lumaSamples.map((v) => (v < threshold ? 1 : 0));
  const data = bits.slice(3, 16); // 13 data bits
  const crcRead = readBits(bits, 16, 3);
  if (crcRead !== computeChecksum3(data)) return null;

  const variantSlot = readBits(data, 0, 2);
  const studentIndex = readBits(data, 2, 7);
  const pageIndex = readBits(data, 9, 2);
  const totalPages = readBits(data, 11, 2);

  if (pageIndex < 1 || totalPages < pageIndex || totalPages > 3) return null;

  const variantCode = variantSlot < KNOWN_VARIANTS.length ? KNOWN_VARIANTS[variantSlot] : null;
  return {
    variantCode,
    variantSlot,
    studentIndex,
    pageIndex,
    totalPages,
  };
}
