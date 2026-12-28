import type { DifficultyLevel, QuestionType, TFStatement } from '../types/models';

export interface ParsedQuestion {
  type: QuestionType;
  difficulty: DifficultyLevel;
  stem: string;
  options?: string[];
  correctOption?: 'A' | 'B' | 'C' | 'D';
  tfStatements?: TFStatement[];
  shortAnswer?: string;
  explanation?: string;
  points: number;
  answerDetected: boolean;
}

export interface ParseQuestionsResult {
  questions: ParsedQuestion[];
  warnings: string[];
  summary: {
    total: number;
    mcCount: number;
    tfCount: number;
    saCount: number;
    missingAnswerCount: number;
  };
}

/**
 * Converts HTML produced by mammoth.convertToHtml(.docx) into structured plain text
 * while preserving underlined/bold answer markers (e.g. <u>A.</u> or <strong>A.</strong> -> *A.).
 */
export function extractTextFromDocxHtml(html: string): string {
  // Mark underlined or bold option letters like <u>A</u>. / <strong>A.</strong> / <b>*A.</b> with *
  let s = html
    .replace(/<(u|strong|b)\b[^>]*>\s*\*?\s*([ABCD])\s*([.):]?)\s*<\/\1>(\s*[.):])?/gi, (_m, _tag, letter: string, punct1: string, punct2: string) => {
      const p = punct1 || punct2 || '.';
      return `*${letter.toUpperCase()}${p}`;
    })
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<u\b[^>]*>([\s\S]*?)<\/u>/gi, '__$1__')
    .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, '^$1^')
    .replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, '~$1~')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  // Decode basic HTML entities
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

  return s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectSectionMode(line: string): QuestionType | null {
  const trimmed = line.trim();
  if (/^(?:Câu|Bai|Bài|\d{1,3})\s*[.)\-:]/i.test(trimmed)) return null;
  if (/^(?:Câu|Bai|Bài)\s+\d{1,3}/i.test(trimmed)) return null;

  const norm = trimmed
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toUpperCase();

  if (/^\[TN\]$/.test(norm) || /^PHAN\s*(I|1)\b/.test(norm)) {
    return 'mc';
  }
  if (/^\[DS\]$/.test(norm) || /^PHAN\s*(II|2)\b/.test(norm)) {
    return 'tf';
  }
  if (/^\[TLN\]$/.test(norm) || /^PHAN\s*(III|3)\b/.test(norm)) {
    return 'sa';
  }
  if (/^(TRAC NGHIEM\s+4|NHIEU PHUONG AN)/.test(norm)) return 'mc';
  if (/^(DUNG\s*[\/-]?\s*SAI)/.test(norm)) return 'tf';
  if (/^(TRA LOI NGAN)/.test(norm)) return 'sa';
  return null;
}

function parseAnswerKeyTail(lines: string[]): { bodyLines: string[]; keyMap: Record<number, string> } {
  const keyStartIdx = lines.findIndex((line) => {
    const norm = line
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toUpperCase()
      .trim();
    return /^(BANG\s+)?DAP\s+AN(\s+CHUNG|\s+CUOI\s+DE|\s+THAM\s+KHAO)?\s*[:.]?\s*$/.test(norm);
  });

  if (keyStartIdx === -1) return { bodyLines: lines, keyMap: {} };

  const keyText = lines.slice(keyStartIdx + 1).join(' ');
  const keyMap: Record<number, string> = {};
  const pairRegex = /(?:C[âa]u\s*)?(\d{1,3})\s*[\.\-:)\s]\s*([ABCD]|Đ|S|[+-]?\d+(?:[.,]\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = pairRegex.exec(keyText)) !== null) {
    keyMap[Number(m[1])] = m[2].toUpperCase();
  }

  return { bodyLines: lines.slice(0, keyStartIdx), keyMap };
}

function extractInlineDifficultyAndPoints(rawStem: string): {
  cleanStem: string;
  difficulty: DifficultyLevel;
  points?: number;
} {
  let stem = rawStem.trim();
  let difficulty: DifficultyLevel = 'thong_hieu';
  let points: number | undefined;

  const diffMatch = stem.match(/\[(NB|TH|VD|VDC)\]/i);
  if (diffMatch) {
    const tag = diffMatch[1].toUpperCase();
    if (tag === 'NB') difficulty = 'nhan_biet';
    else if (tag === 'VD' || tag === 'VDC') difficulty = 'van_dung';
    else difficulty = 'thong_hieu';
    stem = stem.replace(diffMatch[0], '').trim();
  }

  const ptsMatch = stem.match(/[\[(]\s*(\d+(?:[.,]\d+)?)\s*(?:đ|d|điểm|diem)\s*[\])]/i);
  if (ptsMatch) {
    const parsedPts = Number(ptsMatch[1].replace(',', '.'));
    if (Number.isFinite(parsedPts) && parsedPts >= 0 && parsedPts <= 20) {
      points = parsedPts;
    }
    stem = stem.replace(ptsMatch[0], '').trim();
  }

  return { cleanStem: stem, difficulty, points };
}

function normalizeMcChoiceMarker(raw: string): { isMarked: boolean; text: string } {
  let text = raw.trim();
  let isMarked = false;
  if (/^\*/.test(text)) {
    isMarked = true;
    text = text.replace(/^\*\s*/, '');
  }
  return { isMarked, text: text.trim() };
}

/**
 * Deterministic rule-based parser for Vietnamese exam questions (NO AI required).
 * Supports MC (4 choices), TF (4 statements a/b/c/d), and SA (short answer).
 */
export function parseStructuredQuestions(inputText: string): ParseQuestionsResult {
  const normalizedLines = inputText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim());

  const { bodyLines, keyMap } = parseAnswerKeyTail(normalizedLines);

  interface RawBlock {
    num: number;
    sectionHint: QuestionType | null;
    lines: string[];
  }

  const blocks: RawBlock[] = [];
  let currentSection: QuestionType | null = null;
  let currentBlock: RawBlock | null = null;

  const questionStartRe = /^(?:Câu|Bai|Bài)\s*(\d{1,3})\s*[:.)\-]\s*(.*)$/i;
  const numericStartRe = /^(\d{1,3})\s*[.)]\s+(.+)$/;

  for (const rawLine of bodyLines) {
    if (!rawLine) continue;

    // Skip divider lines
    if (/^[-_=]{3,}$/.test(rawLine)) continue;

    const sec = detectSectionMode(rawLine);
    if (sec && rawLine.length < 140) {
      if (currentBlock) {
        blocks.push(currentBlock);
        currentBlock = null;
      }
      currentSection = sec;
      continue;
    }

    const qMatch = rawLine.match(questionStartRe);
    const nMatch = !qMatch && !/^[ABCDabcd]\s*[.)]/.test(rawLine) ? rawLine.match(numericStartRe) : null;

    if (qMatch) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = {
        num: Number(qMatch[1]),
        sectionHint: currentSection,
        lines: qMatch[2].trim() ? [qMatch[2].trim()] : [],
      };
      continue;
    }

    if (nMatch && currentBlock === null) {
      currentBlock = {
        num: Number(nMatch[1]),
        sectionHint: currentSection,
        lines: [nMatch[2].trim()],
      };
      continue;
    }

    if (currentBlock) {
      currentBlock.lines.push(rawLine);
    }
  }
  if (currentBlock) blocks.push(currentBlock);

  const questions: ParsedQuestion[] = [];
  const warnings: string[] = [];

  for (const blk of blocks) {
    const stemLines: string[] = [];
    const mcOptions: Record<string, { text: string; marked: boolean }> = {};
    const tfItems: Record<string, { text: string; isTrue: boolean | null }> = {};
    let explicitAnswer = '';
    let explanation = '';
    let readingExplanation = false;

    for (const line of blk.lines) {
      // Explanation line
      const expMatch = line.match(/^(?:Lời\s+giải|Giải\s+thích|Hướng\s+dẫn|HDG)\s*[:.]\s*(.*)$/i);
      if (expMatch) {
        readingExplanation = true;
        explanation = expMatch[1].trim();
        continue;
      }
      if (readingExplanation) {
        explanation = `${explanation} ${line}`.trim();
        continue;
      }

      // Explicit answer line
      const ansMatch = line.match(/^(?:Đáp\s+án|Dap\s+an|ĐA|Answer|Key)\s*[:.]\s*(.+)$/i);
      if (ansMatch) {
        explicitAnswer = ansMatch[1].trim();
        continue;
      }

      // Check TF statement lines: "*a) ..." or "a) ... [Đ]" or "a. ..."
      const tfLineMatch = line.match(/^(\*)?\s*([abcd])\s*[).]\s+(.+)$/);
      if (tfLineMatch && (blk.sectionHint === 'tf' || !mcOptions.A)) {
        const isStarred = Boolean(tfLineMatch[1]);
        const key = tfLineMatch[2].toLowerCase();
        let text = tfLineMatch[3].trim();
        let flag: boolean | null = isStarred ? true : null;

        const tagMatch = text.match(/[\[(]\s*(Đ|Đúng|D|Dung|S|Sai)\s*[\])]\s*$/i);
        if (tagMatch) {
          const val = tagMatch[1].toUpperCase();
          flag = val.startsWith('Đ') || val.startsWith('D');
          text = text.replace(tagMatch[0], '').trim();
        }
        tfItems[key] = { text, isTrue: flag };
        continue;
      }

      // Check inline multiple MC options on one single line: "A. ... B. ... C. ... D. ..."
      const inlineOptionStarts = line.match(/(?:^|\s)\*?([ABCD])\s*[.)]\s+/g);
      if (inlineOptionStarts && inlineOptionStarts.length >= 2) {
        const parts = line.split(/(?=(?:^|\s)(?:\*\s*)?(?:__|(?:\*\*))?[ABCD](?:__|(?:\*\*))?\s*[.)]\s+)/).filter((p) => p.trim());
        let matchedAny = false;
        for (const part of parts) {
          const om = part.trim().match(/^(\*\s*)?(?:__|\*\*)?([ABCD])(?:__|\*\*)?\s*[.)]\s*(.*)$/);
          if (om) {
            matchedAny = true;
            const marked = Boolean(om[1]) || /^(__|\*\*)[ABCD]/.test(part.trim());
            mcOptions[om[2].toUpperCase()] = { text: om[3].trim(), marked };
          }
        }
        if (matchedAny) continue;
      }

      // Single MC option per line: "A. ..." or "*A. ..." or "__A.__ ..." or "**A.** ..."
      const mcMatch = line.match(/^(\*\s*)?(?:(__|\*\*))?([ABCD])(?:__|\*\*)?\s*[.)]\s*(.*)$/);
      if (mcMatch) {
        const marked = Boolean(mcMatch[1]) || Boolean(mcMatch[2]);
        const letter = mcMatch[3].toUpperCase();
        const inner = normalizeMcChoiceMarker(mcMatch[4]);
        mcOptions[letter] = { text: inner.text, marked: marked || inner.isMarked };
        continue;
      }

      // Otherwise belongs to stem (if options haven't started yet)
      if (Object.keys(mcOptions).length === 0 && Object.keys(tfItems).length === 0) {
        stemLines.push(line);
      } else {
        // Continuation of last option/statement
        if (Object.keys(tfItems).length > 0) {
          const keys = Object.keys(tfItems);
          const lastKey = keys[keys.length - 1];
          tfItems[lastKey].text = `${tfItems[lastKey].text} ${line}`.trim();
        } else if (Object.keys(mcOptions).length > 0) {
          const keys = Object.keys(mcOptions);
          const lastKey = keys[keys.length - 1];
          mcOptions[lastKey].text = `${mcOptions[lastKey].text} ${line}`.trim();
        }
      }
    }

    const { cleanStem, difficulty, points: inlinePts } = extractInlineDifficultyAndPoints(stemLines.join(' '));
    if (!cleanStem) {
      warnings.push(`Câu ${blk.num}: không tìm thấy nội dung câu hỏi, đã bỏ qua.`);
      continue;
    }

    const hasTf = Object.keys(tfItems).length >= 2;
    const hasMc = Object.keys(mcOptions).length >= 2;
    const type: QuestionType =
      blk.sectionHint === 'tf' || hasTf
        ? 'tf'
        : blk.sectionHint === 'sa' || (!hasMc && !hasTf && Boolean(explicitAnswer))
        ? 'sa'
        : hasMc
        ? 'mc'
        : 'sa';

    const answerFromTail = type === 'mc' ? (keyMap[blk.num] || '') : '';
    const finalAnsHint = explicitAnswer || answerFromTail;

    if (type === 'mc') {
      const letters: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
      const options = letters.map((lt) => mcOptions[lt]?.text || '');
      let correct: 'A' | 'B' | 'C' | 'D' | null = null;

      // 1. Marked with * / bold / underline
      const starred = letters.find((lt) => mcOptions[lt]?.marked);
      if (starred) correct = starred;

      // 2. Explicit "Đáp án: X" or tail table
      if (!correct && finalAnsHint) {
        const cleanLetter = finalAnsHint.trim().toUpperCase().replace(/[^ABCD]/g, '').slice(0, 1);
        if (letters.includes(cleanLetter as 'A' | 'B' | 'C' | 'D')) {
          correct = cleanLetter as 'A' | 'B' | 'C' | 'D';
        }
      }

      if (!correct) {
        warnings.push(`Câu ${blk.num} (Trắc nghiệm): chưa đánh dấu đáp án đúng (* hoặc dòng "Đáp án: A/B/C/D"). Tạm gán A để bạn chỉnh lại.`);
      }

      questions.push({
        type: 'mc',
        difficulty,
        stem: cleanStem,
        options,
        correctOption: correct || 'A',
        explanation: explanation || undefined,
        points: inlinePts ?? 0.25,
        answerDetected: Boolean(correct),
      });
    } else if (type === 'tf') {
      const keys: Array<'a' | 'b' | 'c' | 'd'> = ['a', 'b', 'c', 'd'];
      let detectedAny = false;

      // Parse explicit TF answer line like "Đ-S-Đ-S" or "a-Đ, b-S, c-Đ, d-S"
      const parsedExplicitMap: Record<string, boolean> = {};
      if (finalAnsHint) {
        const pairHits = Array.from(finalAnsHint.matchAll(/([abcd])\s*[:\-–=]\s*(Đ|Đúng|D|S|Sai)/gi));
        if (pairHits.length > 0) {
          for (const ph of pairHits) {
            const val = ph[2].toUpperCase();
            parsedExplicitMap[ph[1].toLowerCase()] = val.startsWith('Đ') || val.startsWith('D');
          }
          detectedAny = true;
        } else {
          const seq = finalAnsHint
            .toUpperCase()
            .replace(/ĐÚNG/g, 'Đ')
            .replace(/SAI/g, 'S')
            .match(/[ĐDS]/g);
          if (seq && seq.length >= 2) {
            keys.forEach((k, idx) => {
              if (seq[idx]) parsedExplicitMap[k] = seq[idx] === 'Đ' || seq[idx] === 'D';
            });
            detectedAny = true;
          }
        }
      }

      const hasInlineTrueFalse = keys.some((k) => tfItems[k]?.isTrue !== null && tfItems[k]?.isTrue !== undefined);
      if (hasInlineTrueFalse) detectedAny = true;

      const tfStatements: TFStatement[] = keys.map((k) => ({
        key: k,
        text: tfItems[k]?.text || '',
        isTrue:
          parsedExplicitMap[k] !== undefined
            ? parsedExplicitMap[k]
            : tfItems[k]?.isTrue !== null && tfItems[k]?.isTrue !== undefined
            ? Boolean(tfItems[k]?.isTrue)
            : false,
      }));

      if (!detectedAny) {
        warnings.push(`Câu ${blk.num} (Đúng/Sai): chưa rõ đáp án từng ý (dùng [Đ]/[S], dấu * hoặc dòng "Đáp án: Đ-S-Đ-S").`);
      }

      questions.push({
        type: 'tf',
        difficulty,
        stem: cleanStem,
        tfStatements,
        explanation: explanation || undefined,
        points: inlinePts ?? 1.0,
        answerDetected: detectedAny,
      });
    } else {
      const saVal = finalAnsHint.trim().slice(0, 120);
      if (!saVal) {
        warnings.push(`Câu ${blk.num} (Trả lời ngắn): thiếu dòng "Đáp án: <giá trị>".`);
      }
      questions.push({
        type: 'sa',
        difficulty,
        stem: cleanStem,
        shortAnswer: saVal,
        explanation: explanation || undefined,
        points: inlinePts ?? 0.5,
        answerDetected: Boolean(saVal),
      });
    }
  }

  return {
    questions,
    warnings,
    summary: {
      total: questions.length,
      mcCount: questions.filter((q) => q.type === 'mc').length,
      tfCount: questions.filter((q) => q.type === 'tf').length,
      saCount: questions.filter((q) => q.type === 'sa').length,
      missingAnswerCount: questions.filter((q) => !q.answerDetected).length,
    },
  };
}

export const QUESTION_FORMAT_GUIDE_TEMPLATE = `PHẦN I. TRẮC NGHIỆM 4 LỰA CHỌN
Câu 1. [NB] (0.25đ) <Nội dung câu hỏi>
A. <Phương án A>
*B. <Phương án B đúng — đặt dấu * trước đáp án đúng hoặc gạch chân/in đậm chữ cái trong Word>
C. <Phương án C>
D. <Phương án D>
Lời giải: <Tùy chọn — giải thích đáp án>

Câu 2. [TH] <Nội dung câu hỏi dùng dòng Đáp án>
A. <Phương án A>
B. <Phương án B>
C. <Phương án C>
D. <Phương án D>
Đáp án: C

PHẦN II. ĐÚNG SAI
Câu 1. [VD] (1.0đ) <Nội dung câu hỏi Đúng/Sai>
a) <Mệnh đề a> [Đ]
b) <Mệnh đề b> [S]
c) <Mệnh đề c> [Đ]
d) <Mệnh đề d> [S]

(Hoặc dùng dòng Đáp án: Đ-S-Đ-S hoặc đặt dấu * trước mệnh đề Đúng)

PHẦN III. TRẢ LỜI NGẮN
Câu 1. [VD] (0.5đ) <Nội dung câu hỏi trả lời ngắn>
Đáp án: <Giá trị đáp án>

(Tùy chọn: có thể đặt mục "ĐÁP ÁN" ở cuối tệp theo dạng: 1.A 2.C 3.D)
`;

export function downloadQuestionFormatTemplate(): void {
  const blob = new Blob(['\uFEFF' + QUESTION_FORMAT_GUIDE_TEMPLATE], {
    type: 'text/plain;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Quy_Dinh_Nhap_Cau_Hoi.txt';
  a.click();
  URL.revokeObjectURL(url);
}
