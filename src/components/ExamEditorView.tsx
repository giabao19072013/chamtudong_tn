import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
import {
  AlertTriangle,
  BarChart3,
  Bold,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  FileUp,
  ImagePlus,
  Italic,
  Plus,
  Shuffle,
  Sparkles,
  Subscript,
  Superscript,
  Table2,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import type {
  ChartType,
  ClassRoom,
  DifficultyLevel,
  Exam,
  ExamVariant,
  Question,
  QuestionType,
} from '../types/models';
import { buildTemplateCode, generateExamVariants } from '../utils/examShuffle';
import { makeId } from '../firebase/service';
import {
  downloadQuestionFormatTemplate,
  extractTextFromDocxHtml,
  parseStructuredQuestions,
  QUESTION_FORMAT_GUIDE_TEMPLATE,
  type ParseQuestionsResult,
} from '../utils/questionTextParser';
import { RichTextView } from './RichTextView';
import { ChartPreview } from './ChartPreview';

interface ExamEditorViewProps {
  ownerId: string;
  exam: Exam | null;
  questions: Question[];
  variants: ExamVariant[];
  classes: ClassRoom[];
  onSaveExam: (exam: Omit<Exam, 'createdAt' | 'updatedAt'>, isNew: boolean) => Promise<void>;
  onSaveQuestion: (examId: string, q: Omit<Question, 'createdAt' | 'updatedAt'>, isNew: boolean) => Promise<void>;
  onDeleteQuestion: (examId: string, qId: string) => Promise<void>;
  onSaveVariants: (examId: string, variants: Omit<ExamVariant, 'createdAt'>[]) => Promise<void>;
  onEnsureTemplateForExam: (mc: number, tf: number, sa: number) => Promise<void>;
}

const DIFF_LABELS: Record<DifficultyLevel, string> = {
  nhan_biet: 'Nhận biết',
  thong_hieu: 'Thông hiểu',
  van_dung: 'Vận dụng',
};

const TYPE_LABELS: Record<QuestionType, string> = {
  mc: 'Trắc nghiệm 4 lựa chọn',
  tf: 'Đúng / Sai (4 ý)',
  sa: 'Trả lời ngắn',
};

export const ExamEditorView: React.FC<ExamEditorViewProps> = ({
  ownerId,
  exam,
  questions,
  variants,
  classes,
  onSaveExam,
  onSaveQuestion,
  onDeleteQuestion,
  onSaveVariants,
  onEnsureTemplateForExam,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'questions' | 'variants'>('questions');
  const [editingQ, setEditingQ] = useState<Omit<Question, 'createdAt' | 'updatedAt'> | null>(null);
  const [isNewQ, setIsNewQ] = useState(false);
  const stemRef = useRef<HTMLTextAreaElement>(null);
  const [draftTitle, setDraftTitle] = useState(exam?.title || '');
  const [draftSubject, setDraftSubject] = useState(exam?.subject || '');
  const [draftDuration, setDraftDuration] = useState(exam?.durationMinutes || 45);

  React.useEffect(() => {
    setDraftTitle(exam?.title || '');
    setDraftSubject(exam?.subject || '');
    setDraftDuration(exam?.durationMinutes || 45);
  }, [exam?.id, exam?.title, exam?.subject, exam?.durationMinutes]);

  // AI Modals
  const [showAiGen, setShowAiGen] = useState(false);
  const [aiTopic, setAiTopic] = useState('');
  const [aiDiff, setAiDiff] = useState<DifficultyLevel>('thong_hieu');
  const [aiType, setAiType] = useState<QuestionType>('mc');
  const [aiCount, setAiCount] = useState(3);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [showRuleImport, setShowRuleImport] = useState(false);
  const [importTab, setImportTab] = useState<'paste' | 'guide'>('paste');
  const [importText, setImportText] = useState('');
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSaving, setImportSaving] = useState(false);
  const [parsedPreview, setParsedPreview] = useState<ParseQuestionsResult | null>(null);
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [shuffling, setShuffling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (!exam) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-700">Vui lòng chọn hoặc tạo một đề thi mới từ Bảng điều khiển.</p>
      </div>
    );
  }

  const mcCount = questions.filter((q) => q.type === 'mc').length;
  const tfCount = questions.filter((q) => q.type === 'tf').length;
  const saCount = questions.filter((q) => q.type === 'sa').length;
  const totalPts = Math.round(questions.reduce((s, q) => s + (Number(q.points) || 0), 0) * 100) / 100;

  const syncExamMeta = async (overrides: Partial<Exam> = {}) => {
    await onSaveExam(
      {
        ...exam,
        ...overrides,
        mcCount,
        tfCount,
        saCount,
        totalPoints: totalPts,
      },
      false
    );
  };

  const openNewQuestion = (type: QuestionType) => {
    setIsNewQ(true);
    setEditingQ({
      id: makeId('q'),
      ownerId,
      order: questions.length + 1,
      type,
      difficulty: 'thong_hieu',
      stem: '',
      options: type === 'mc' ? ['', '', '', ''] : undefined,
      correctOption: type === 'mc' ? 'A' : undefined,
      tfStatements:
        type === 'tf'
          ? [
              { key: 'a', text: '', isTrue: true },
              { key: 'b', text: '', isTrue: false },
              { key: 'c', text: '', isTrue: true },
              { key: 'd', text: '', isTrue: false },
            ]
          : undefined,
      shortAnswer: type === 'sa' ? '' : undefined,
      points: type === 'tf' ? 1.0 : type === 'sa' ? 0.5 : 0.25,
    });
  };

  const applyFormat = (wrapLeft: string, wrapRight: string) => {
    if (!editingQ || !stemRef.current) return;
    const el = stemRef.current;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = editingQ.stem.slice(start, end) || 'văn bản';
    const next = editingQ.stem.slice(0, start) + wrapLeft + selected + wrapRight + editingQ.stem.slice(end);
    setEditingQ({ ...editingQ, stem: next });
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + wrapLeft.length, start + wrapLeft.length + selected.length);
    }, 10);
  };

  const handleImageUpload = (file: File) => {
    if (!editingQ) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 560;
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        if (dataUrl.length > 110000) {
          setNotice('Ảnh sau khi nén vẫn lớn hơn giới hạn 110KB. Hãy chọn ảnh nhẹ hơn.');
          return;
        }
        setEditingQ({ ...editingQ, imageUrl: dataUrl });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSaveEditingQ = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQ || !editingQ.stem.trim()) return;
    try {
      await onSaveQuestion(exam.id, editingQ, isNewQ);
      const nextQuestions = isNewQ
        ? [...questions, editingQ]
        : questions.map((item) => (item.id === editingQ.id ? editingQ : item));
      const nextMc = nextQuestions.filter((q) => q.type === 'mc').length;
      const nextTf = nextQuestions.filter((q) => q.type === 'tf').length;
      const nextSa = nextQuestions.filter((q) => q.type === 'sa').length;
      const nextTotal = Math.round(nextQuestions.reduce((s, q) => s + q.points, 0) * 100) / 100;
      await onSaveExam(
        {
          ...exam,
          mcCount: nextMc,
          tfCount: nextTf,
          saCount: nextSa,
          totalPoints: nextTotal,
        },
        false
      );
      await onEnsureTemplateForExam(nextMc, nextTf, nextSa);
      setEditingQ(null);
      setNotice('Đã lưu câu hỏi và cập nhật cấu trúc phiếu OMR. Nhấn "Trộn mã đề" để tạo bộ mã đề mới.');
    } catch (err) {
      setNotice(err instanceof Error ? `Không lưu được câu hỏi: ${err.message}` : 'Không lưu được câu hỏi.');
    }
  };

  const handleGenerateAiQuestions = async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const resp = await fetch('/api/ai/generate-questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: exam.subject,
          grade: exam.grade,
          topic: aiTopic,
          difficulty: aiDiff,
          questionType: aiType,
          count: aiCount,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Không thể sinh câu hỏi');
      const items = Array.isArray(data.questions) ? data.questions : [];
      if (items.length === 0) throw new Error('AI không trả về câu hỏi nào.');

      const savedCount = await saveParsedAiQuestions(items, aiType, aiDiff);
      setShowAiGen(false);
      setNotice(`Đã thêm ${savedCount} câu hỏi do AI tạo vào đề.`);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Lỗi kết nối AI');
    } finally {
      setAiLoading(false);
    }
  };

  const saveParsedAiQuestions = async (
    items: Array<Record<string, unknown>>,
    fallbackType: QuestionType = 'mc',
    fallbackDiff: DifficultyLevel = 'thong_hieu'
  ): Promise<number> => {
    let order = questions.length;
    let addedMc = 0;
    let addedTf = 0;
    let addedSa = 0;
    let addedPts = 0;
    let savedCount = 0;

    for (const raw of items) {
      const stem = String(raw.stem ?? '').trim().slice(0, 8000);
      if (!stem) continue;
      const type: QuestionType =
        raw.type === 'tf' || raw.type === 'sa' || raw.type === 'mc' ? raw.type : fallbackType;
      const difficulty: DifficultyLevel =
        raw.difficulty === 'nhan_biet' || raw.difficulty === 'thong_hieu' || raw.difficulty === 'van_dung'
          ? raw.difficulty
          : fallbackDiff;
      const ptsRaw = Number(raw.points);
      const points = Number.isFinite(ptsRaw) && ptsRaw >= 0 && ptsRaw <= 20
        ? ptsRaw
        : type === 'tf'
        ? 1.0
        : type === 'sa'
        ? 0.5
        : 0.25;
      const rawOpt = String(raw.correctOption ?? '').trim().toUpperCase().replace(/[^ABCD]/g, '').slice(0, 1);
      const tfRaw = Array.isArray(raw.tfStatements) ? raw.tfStatements : null;
      const validKeys: Array<'a' | 'b' | 'c' | 'd'> = ['a', 'b', 'c', 'd'];

      order += 1;
      await onSaveQuestion(
        exam.id,
        {
          id: makeId('q'),
          ownerId,
          order,
          type,
          difficulty,
          stem,
          options:
            type === 'mc'
              ? (Array.isArray(raw.options) ? raw.options : ['', '', '', ''])
                  .slice(0, 4)
                  .map((o) => String(o ?? ''))
              : undefined,
          correctOption: type === 'mc' ? ((rawOpt as 'A' | 'B' | 'C' | 'D') || 'A') : undefined,
          tfStatements:
            type === 'tf'
              ? (tfRaw || validKeys.map((k) => ({ key: k, text: '', isTrue: true })))
                  .slice(0, 4)
                  .map((st, idx) => {
                    const obj = st as Record<string, unknown>;
                    const k = String(obj?.key ?? validKeys[idx]);
                    return {
                      key: (validKeys.includes(k as 'a' | 'b' | 'c' | 'd') ? k : validKeys[idx]) as 'a' | 'b' | 'c' | 'd',
                      text: String(obj?.text ?? ''),
                      isTrue: Boolean(obj?.isTrue),
                    };
                  })
              : undefined,
          shortAnswer:
            type === 'sa' && raw.shortAnswer !== undefined && raw.shortAnswer !== null
              ? String(raw.shortAnswer).trim().slice(0, 120)
              : undefined,
          explanation:
            raw.explanation !== undefined && raw.explanation !== null && String(raw.explanation).trim()
              ? String(raw.explanation).trim().slice(0, 4000)
              : undefined,
          points,
        },
        true
      );
      savedCount += 1;
      if (type === 'mc') addedMc += 1;
      else if (type === 'tf') addedTf += 1;
      else addedSa += 1;
      addedPts += points;
    }

    if (savedCount > 0) {
      const nextMc = mcCount + addedMc;
      const nextTf = tfCount + addedTf;
      const nextSa = saCount + addedSa;
      await onSaveExam(
        {
          ...exam,
          mcCount: nextMc,
          tfCount: nextTf,
          saCount: nextSa,
          totalPoints: Math.round((totalPts + addedPts) * 100) / 100,
        },
        false
      );
      await onEnsureTemplateForExam(nextMc, nextTf, nextSa);
    }
    return savedCount;
  };

  const runRuleParse = (rawText: string) => {
    setImportError(null);
    const trimmed = rawText.trim();
    if (!trimmed) {
      setParsedPreview(null);
      setImportError('Vui lòng tải tệp .docx / .txt hoặc dán nội dung câu hỏi theo đúng quy định.');
      return;
    }
    const result = parseStructuredQuestions(trimmed);
    setParsedPreview(result);
    if (result.questions.length === 0) {
      setImportError(
        'Chưa nhận diện được câu hỏi nào. Hãy kiểm tra cú pháp (bắt đầu bằng "Câu 1.", "Câu 2."...) ở tab Quy định cú pháp.'
      );
      setImportStatus(null);
    } else {
      setImportStatus(
        `Đã kiểm tra theo quy định (không dùng AI): phát hiện ${result.summary.total} câu (${result.summary.mcCount} TN · ${result.summary.tfCount} Đ/S · ${result.summary.saCount} TLN).`
      );
    }
  };

  const handleFileImportChange = async (file: File) => {
    setImportError(null);
    setImportStatus(`Đang đọc tệp ${file.name}...`);
    const lowerName = file.name.toLowerCase();
    try {
      if (lowerName.endsWith('.docx')) {
        const buf = await file.arrayBuffer();
        const converted = await mammoth.convertToHtml({ arrayBuffer: buf });
        const structuredText = extractTextFromDocxHtml(converted.value);
        setImportText(structuredText);
        setImportTab('paste');
        runRuleParse(structuredText);
      } else if (file.type === 'text/plain' || lowerName.endsWith('.txt')) {
        const text = await file.text();
        setImportText(text);
        setImportTab('paste');
        runRuleParse(text);
      } else {
        setImportStatus(null);
        setImportError(
          'Nhập theo quy định hỗ trợ tệp Word (.docx), văn bản (.txt) hoặc dán trực tiếp. Với PDF/ảnh, hãy sao chép văn bản sang Word hoặc dán vào khung bên dưới.'
        );
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Không đọc được nội dung tệp.');
      setImportStatus(null);
    }
  };

  const handleSaveRuleImportedQuestions = async () => {
    if (!parsedPreview || parsedPreview.questions.length === 0) return;
    setImportSaving(true);
    setImportError(null);
    try {
      const payload = parsedPreview.questions.map((q) => ({
        type: q.type,
        difficulty: q.difficulty,
        stem: q.stem,
        options: q.options,
        correctOption: q.correctOption,
        tfStatements: q.tfStatements,
        shortAnswer: q.shortAnswer,
        explanation: q.explanation,
        points: q.points,
      }));
      const savedCount = await saveParsedAiQuestions(payload);
      setShowRuleImport(false);
      setImportText('');
      setParsedPreview(null);
      setImportStatus(null);
      setNotice(`Đã nhập thành công ${savedCount} câu hỏi theo quy định (không dùng AI).`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Không thể lưu câu hỏi vào Firestore.');
    } finally {
      setImportSaving(false);
    }
  };

  const handleCopyGuideTemplate = async () => {
    try {
      await navigator.clipboard.writeText(QUESTION_FORMAT_GUIDE_TEMPLATE);
      setCopiedGuide(true);
      setTimeout(() => setCopiedGuide(false), 1800);
    } catch {
      setImportError('Không thể sao chép tự động. Vui lòng bôi đen nội dung trong khung để sao chép.');
    }
  };

  const handleShuffleVariants = async (count: number) => {
    if (questions.length === 0) {
      setNotice('Cần có ít nhất 1 câu hỏi trước khi trộn mã đề.');
      return;
    }
    setShuffling(true);
    try {
      const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) & 0x7fffffff;
      const generated = generateExamVariants(exam.id, ownerId, questions, count, seed);
      await onSaveVariants(exam.id, generated);
      await onEnsureTemplateForExam(mcCount, tfCount, saCount);
      await onSaveExam(
        {
          ...exam,
          variantCount: count,
          mcCount,
          tfCount,
          saCount,
          totalPoints: totalPts,
          status: 'ready',
        },
        false
      );
      setActiveSubTab('variants');
      setNotice(`Đã trộn mới thành công ${count} mã đề (${generated.map((v) => v.variantCode).join(', ')}) và đồng bộ phiếu OMR.`);
    } catch (err) {
      setNotice(
        err instanceof Error
          ? `Không thể trộn lại mã đề: ${err.message}`
          : 'Không thể trộn lại mã đề. Vui lòng thử lại.'
      );
    } finally {
      setShuffling(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header metadata bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-5">
            <label className="mb-1 block text-[11px] font-medium text-slate-500" htmlFor="exam-title">Tên kỳ kiểm tra</label>
            <input
              id="exam-title"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={() => {
                const nextTitle = draftTitle.trim() || exam.title || 'Đề kiểm tra mới';
                setDraftTitle(nextTitle);
                if (nextTitle !== exam.title) {
                  syncExamMeta({ title: nextTitle });
                }
              }}
              placeholder="Nhập tên kỳ kiểm tra..."
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-900 focus:border-[#0F2744] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-slate-500" htmlFor="exam-subject">Môn thi</label>
            <input
              id="exam-subject"
              value={draftSubject}
              onChange={(e) => setDraftSubject(e.target.value)}
              onBlur={() => {
                const nextSubject = draftSubject.trim();
                setDraftSubject(nextSubject);
                if (nextSubject !== exam.subject) {
                  syncExamMeta({ subject: nextSubject });
                }
              }}
              placeholder="Nhập môn thi..."
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-[#0F2744] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-slate-500" htmlFor="exam-duration">Thời gian (phút)</label>
            <input
              id="exam-duration"
              type="number"
              min={5}
              max={300}
              value={draftDuration}
              onChange={(e) => setDraftDuration(Number(e.target.value))}
              onBlur={() => {
                const nextDur = Math.max(5, Math.min(300, Number(draftDuration) || 45));
                setDraftDuration(nextDur);
                if (nextDur !== exam.durationMinutes) {
                  syncExamMeta({ durationMinutes: nextDur });
                }
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm tabular-nums focus:border-[#0F2744] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="mb-1 block text-[11px] font-medium text-slate-500" htmlFor="exam-class">Lớp áp dụng</label>
            <select
              id="exam-class"
              value={exam.classId || ''}
              onChange={(e) => syncExamMeta({ classId: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-[#0F2744] focus:outline-none"
            >
              <option value="">-- Chưa chọn lớp --</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.studentCount} HS)
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
            <span>Cấu trúc: <strong>{mcCount} TN</strong> · <strong>{tfCount} Đ/S</strong> · <strong>{saCount} TLN</strong></span>
            <span aria-hidden="true">·</span>
            <span>Mã mẫu phiếu: <strong className="font-mono text-[#0F2744]">{buildTemplateCode(mcCount, tfCount, saCount)}</strong></span>
            <span aria-hidden="true">·</span>
            <span>Tổng: <strong>{totalPts} điểm</strong></span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setImportError(null);
                setImportStatus(null);
                setShowRuleImport(true);
              }}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <FileUp className="h-3.5 w-3.5" />
              <span>Nhập theo quy định</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAiError(null);
                setShowAiGen(true);
              }}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#1D4ED8]/30 bg-blue-50 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] hover:bg-blue-100 cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI tạo câu hỏi</span>
            </button>
            <button
              type="button"
              disabled={shuffling}
              onClick={() => handleShuffleVariants(Math.max(2, Math.min(3, exam.variantCount || 2)))}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#0F2744] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              <Shuffle className="h-3.5 w-3.5" />
              <span>{shuffling ? 'Đang trộn...' : 'Trộn mã đề'}</span>
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Đóng thông báo" className="text-emerald-700 hover:text-emerald-900">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => setActiveSubTab('questions')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              activeSubTab === 'questions' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Ngân hàng câu hỏi ({questions.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('variants')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              activeSubTab === 'variants' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Mã đề đã trộn ({variants.length}/3)
          </button>
        </div>

        {activeSubTab === 'questions' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openNewQuestion('mc')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Trắc nghiệm
            </button>
            <button
              type="button"
              onClick={() => openNewQuestion('tf')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Đúng / Sai
            </button>
            <button
              type="button"
              onClick={() => openNewQuestion('sa')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Trả lời ngắn
            </button>
          </div>
        )}
      </div>

      {/* QUESTIONS LIST */}
      {activeSubTab === 'questions' && (
        <div className="space-y-4">
          {questions.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-700">Đề thi chưa có câu hỏi nào</p>
              <p className="mt-1 text-xs text-slate-500">
                Nhấn nút thêm câu hỏi ở trên, nhập từ PDF/Word hoặc dùng AI tạo nhanh theo chủ đề.
              </p>
            </div>
          ) : (
            questions.map((q, idx) => (
              <article key={q.id} className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-xs text-slate-500">
                    <span className="font-semibold text-[#0F2744]">Câu {idx + 1}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{TYPE_LABELS[q.type]}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{DIFF_LABELS[q.difficulty]}</span>
                    <span aria-hidden="true"> · </span>
                    <span className="font-mono tabular-nums">{q.points} đ</span>
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setIsNewQ(false);
                        setEditingQ({ ...q });
                      }}
                      className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Chỉnh sửa
                    </button>
                    <button
                      type="button"
                      aria-label={`Xóa câu ${idx + 1}`}
                      onClick={async () => {
                        try {
                          await onDeleteQuestion(exam.id, q.id);
                          const remaining = questions.filter((item) => item.id !== q.id);
                          const nextMc = remaining.filter((item) => item.type === 'mc').length;
                          const nextTf = remaining.filter((item) => item.type === 'tf').length;
                          const nextSa = remaining.filter((item) => item.type === 'sa').length;
                          const nextTotal = Math.round(remaining.reduce((s, item) => s + item.points, 0) * 100) / 100;
                          await onSaveExam(
                            {
                              ...exam,
                              mcCount: nextMc,
                              tfCount: nextTf,
                              saCount: nextSa,
                              totalPoints: nextTotal,
                            },
                            false
                          );
                          await onEnsureTemplateForExam(nextMc, nextTf, nextSa);
                          setNotice('Đã xóa câu hỏi và cập nhật cấu trúc đề.');
                        } catch (err) {
                          setNotice(err instanceof Error ? `Không xóa được câu hỏi: ${err.message}` : 'Không xóa được câu hỏi.');
                        }
                      }}
                      className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="mt-2.5 font-serif text-[15px] leading-relaxed text-slate-900">
                  <RichTextView text={q.stem} />
                </div>

                {q.table && (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full max-w-2xl border-collapse border border-slate-400 text-center font-serif text-xs">
                      <thead>
                        <tr className="bg-slate-100">
                          {q.table.headers.map((h, hi) => (
                            <th key={hi} className="border border-slate-400 px-2.5 py-1.5 font-semibold text-slate-900">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {q.table.rows.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, ci) => (
                              <td key={ci} className={`border border-slate-400 px-2.5 py-1.5 ${ci === 0 ? 'font-semibold' : ''}`}>
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {q.chart && (
                  <div className="mt-3 max-w-xl">
                    <ChartPreview chart={q.chart} height={190} />
                  </div>
                )}

                {q.imageUrl && (
                  <img
                    src={q.imageUrl}
                    alt={`Hình minh họa câu ${idx + 1}`}
                    referrerPolicy="no-referrer"
                    className="mt-3 max-h-56 rounded-lg border border-slate-200 object-contain"
                  />
                )}

                {q.type === 'mc' && q.options && (
                  <div className="mt-3 grid grid-cols-1 gap-1.5 font-serif text-sm sm:grid-cols-2">
                    {['A', 'B', 'C', 'D'].map((lt, oi) => {
                      const isCorrect = q.correctOption === lt;
                      return (
                        <div
                          key={lt}
                          className={`rounded-md px-2.5 py-1 ${isCorrect ? 'bg-emerald-50 font-medium text-emerald-900' : 'text-slate-800'}`}
                        >
                          <strong className="mr-1.5">{lt}.</strong>
                          <RichTextView text={q.options?.[oi] || ''} />
                          {isCorrect && <span className="ml-2 font-sans text-[11px] font-semibold text-emerald-700">(Đáp án đúng)</span>}
                        </div>
                      );
                    })}
                  </div>
                )}

                {q.type === 'tf' && q.tfStatements && (
                  <div className="mt-3 space-y-1 font-serif text-sm">
                    {q.tfStatements.map((st) => (
                      <div key={st.key} className="flex items-start justify-between gap-3 rounded-md px-2 py-1 hover:bg-slate-50">
                        <span>
                          <strong className="mr-1.5">{st.key})</strong>
                          <RichTextView text={st.text} />
                        </span>
                        <span className={`shrink-0 font-sans text-xs font-semibold ${st.isTrue ? 'text-emerald-700' : 'text-red-700'}`}>
                          {st.isTrue ? 'Đúng' : 'Sai'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {q.type === 'sa' && (
                  <p className="mt-3 text-xs text-slate-700">
                    Đáp án chuẩn: <strong className="font-mono text-emerald-700">{q.shortAnswer || '—'}</strong>
                  </p>
                )}
              </article>
            ))
          )}
        </div>
      )}

      {/* VARIANTS MATRIX */}
      {activeSubTab === 'variants' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">
              Chọn số lượng mã đề cần trộn (tối đa 3 mã theo quy định):
            </p>
            <div className="flex items-center gap-2">
              {[1, 2, 3].map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={shuffling}
                  onClick={() => handleShuffleVariants(n)}
                  className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    variants.length === n
                      ? 'bg-[#0F2744] text-white'
                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {n} mã đề
                </button>
              ))}
            </div>
          </div>

          {variants.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
              Chưa trộn mã đề. Nhấn nút "2 mã đề" hoặc "3 mã đề" ở trên để sinh ma trận đáp án.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {variants.map((v) => (
                <div key={v.variantCode} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="flex items-center justify-between bg-[#0F2744] px-4 py-2.5 text-white">
                    <span className="font-mono text-sm font-bold">MÃ ĐỀ {v.variantCode}</span>
                    <span className="font-mono text-[11px] opacity-85">{v.templateId}</span>
                  </div>
                  <div className="p-4 space-y-3 text-xs">
                    {Object.keys(v.answerKey.mc || {}).length > 0 && (
                      <div>
                        <p className="mb-1.5 font-semibold text-slate-700">Phần I — Trắc nghiệm</p>
                        <div className="grid grid-cols-4 gap-1.5 font-mono tabular-nums">
                          {Object.entries(v.answerKey.mc).map(([k, ans]) => (
                            <div key={k} className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-center">
                              <span className="text-slate-500">{k}:</span>{' '}
                              <strong className="text-[#0F2744]">{ans}</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {Object.keys(v.answerKey.tf || {}).length > 0 && (
                      <div>
                        <p className="mb-1.5 font-semibold text-slate-700">Phần II — Đúng / Sai</p>
                        <div className="space-y-1 font-mono">
                          {Object.entries(v.answerKey.tf).map(([k, map]) => (
                            <div key={k} className="flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2.5 py-1">
                              <span className="text-slate-600">Câu {k}</span>
                              <span className="font-semibold text-[#0F2744]">
                                a:{map.a} · b:{map.b} · c:{map.c} · d:{map.d}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {Object.keys(v.answerKey.sa || {}).length > 0 && (
                      <div>
                        <p className="mb-1.5 font-semibold text-slate-700">Phần III — Trả lời ngắn</p>
                        <div className="space-y-1 font-mono">
                          {Object.entries(v.answerKey.sa).map(([k, val]) => (
                            <div key={k} className="flex justify-between rounded border border-slate-200 bg-slate-50 px-2.5 py-1">
                              <span>Câu {k}</span>
                              <strong>{val || '—'}</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Question Editor Modal */}
      {editingQ && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-xs sm:p-6" role="dialog" aria-modal="true" aria-label="Biên soạn câu hỏi">
          <form
            onSubmit={handleSaveEditingQ}
            className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                {isNewQ ? 'Thêm câu hỏi mới' : 'Chỉnh sửa câu hỏi'} — {TYPE_LABELS[editingQ.type]}
              </h3>
              <button type="button" onClick={() => setEditingQ(null)} aria-label="Đóng" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Mức độ</label>
                  <select
                    value={editingQ.difficulty}
                    onChange={(e) => setEditingQ({ ...editingQ, difficulty: e.target.value as DifficultyLevel })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  >
                    <option value="nhan_biet">Nhận biết</option>
                    <option value="thong_hieu">Thông hiểu</option>
                    <option value="van_dung">Vận dụng</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Điểm số</label>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="10"
                    value={editingQ.points}
                    onChange={(e) => setEditingQ({ ...editingQ, points: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs tabular-nums"
                  />
                </div>
              </div>

              {/* Formatting toolbar */}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="q-stem">Nội dung câu hỏi</label>
                <div className="flex flex-wrap items-center gap-1 rounded-t-lg border border-b-0 border-slate-300 bg-slate-50 px-2 py-1.5">
                  <button type="button" onClick={() => applyFormat('**', '**')} aria-label="In đậm" className="rounded p-1.5 hover:bg-slate-200 cursor-pointer"><Bold className="h-3.5 w-3.5" /></button>
                  <button type="button" onClick={() => applyFormat('*', '*')} aria-label="In nghiêng" className="rounded p-1.5 hover:bg-slate-200 cursor-pointer"><Italic className="h-3.5 w-3.5" /></button>
                  <button type="button" onClick={() => applyFormat('__', '__')} aria-label="Gạch chân" className="rounded p-1.5 hover:bg-slate-200 cursor-pointer"><Underline className="h-3.5 w-3.5" /></button>
                  <button type="button" onClick={() => applyFormat('^', '^')} aria-label="Chỉ số trên" className="rounded p-1.5 hover:bg-slate-200 cursor-pointer"><Superscript className="h-3.5 w-3.5" /></button>
                  <button type="button" onClick={() => applyFormat('~', '~')} aria-label="Chỉ số dưới" className="rounded p-1.5 hover:bg-slate-200 cursor-pointer"><Subscript className="h-3.5 w-3.5" /></button>
                  <span className="mx-1 h-4 w-px bg-slate-300" />
                  <button
                    type="button"
                    onClick={() =>
                      setEditingQ({
                        ...editingQ,
                        table: editingQ.table
                          ? undefined
                          : { headers: ['Nhóm', '[0; 3)', '[3; 6)', '[6; 9)'], rows: [['Tần số', '4', '10', '14']] },
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer ${editingQ.table ? 'bg-[#0F2744] text-white' : 'hover:bg-slate-200'}`}
                  >
                    <Table2 className="h-3.5 w-3.5" /> Bảng
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingQ({
                        ...editingQ,
                        chart: editingQ.chart
                          ? undefined
                          : {
                              type: 'bar',
                              title: 'Biểu đồ minh họa',
                              data: [
                                { label: 'T1', value: 120 },
                                { label: 'T2', value: 90 },
                                { label: 'T3', value: 150 },
                              ],
                            },
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer ${editingQ.chart ? 'bg-[#0F2744] text-white' : 'hover:bg-slate-200'}`}
                  >
                    <BarChart3 className="h-3.5 w-3.5" /> Biểu đồ
                  </button>
                  <label className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium hover:bg-slate-200 cursor-pointer">
                    <ImagePlus className="h-3.5 w-3.5" /> Chèn ảnh
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/svg+xml"
                      className="hidden"
                      onChange={(e) => e.target.files?.[0] && handleImageUpload(e.target.files[0])}
                    />
                  </label>
                </div>
                <textarea
                  ref={stemRef}
                  id="q-stem"
                  rows={3}
                  required
                  value={editingQ.stem}
                  onChange={(e) => setEditingQ({ ...editingQ, stem: e.target.value })}
                  placeholder="Nhập đề bài... (Hỗ trợ **đậm**, *nghiêng*, __gạch chân__, x^2^, H~2~O)"
                  className="w-full rounded-b-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
                />
              </div>

              {/* Dynamic Table Editor */}
              {editingQ.table && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                    <span>Bảng số liệu ghép nhóm</span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const t = editingQ.table!;
                          setEditingQ({
                            ...editingQ,
                            table: {
                              ...t,
                              headers: [...t.headers, `Cột ${t.headers.length + 1}`],
                              rows: t.rows.map((r) => [...r, '0']),
                            },
                          });
                        }}
                        className="text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        + Cột
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const t = editingQ.table!;
                          setEditingQ({
                            ...editingQ,
                            table: { ...t, rows: [...t.rows, t.headers.map(() => '0')] },
                          });
                        }}
                        className="text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        + Hàng
                      </button>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr>
                          {editingQ.table.headers.map((h, hi) => (
                            <th key={hi} className="p-0.5">
                              <input
                                value={h}
                                onChange={(e) => {
                                  const next = [...editingQ.table!.headers];
                                  next[hi] = e.target.value;
                                  setEditingQ({ ...editingQ, table: { ...editingQ.table!, headers: next } });
                                }}
                                className="w-full min-w-[70px] rounded border border-slate-300 bg-white px-2 py-1 text-center font-semibold"
                              />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {editingQ.table.rows.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, ci) => (
                              <td key={ci} className="p-0.5">
                                <input
                                  value={cell}
                                  onChange={(e) => {
                                    const nextRows = editingQ.table!.rows.map((r) => [...r]);
                                    nextRows[ri][ci] = e.target.value;
                                    setEditingQ({ ...editingQ, table: { ...editingQ.table!, rows: nextRows } });
                                  }}
                                  className="w-full min-w-[70px] rounded border border-slate-300 bg-white px-2 py-1 text-center"
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Dynamic Chart Editor */}
              {editingQ.chart && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={editingQ.chart.type}
                      onChange={(e) => setEditingQ({ ...editingQ, chart: { ...editingQ.chart!, type: e.target.value as ChartType } })}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    >
                      <option value="bar">Biểu đồ cột (Bar)</option>
                      <option value="line">Biểu đồ đường (Line)</option>
                      <option value="pie">Biểu đồ tròn (Pie)</option>
                    </select>
                    <input
                      value={editingQ.chart.title}
                      onChange={(e) => setEditingQ({ ...editingQ, chart: { ...editingQ.chart!, title: e.target.value } })}
                      placeholder="Chú thích biểu đồ"
                      className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setEditingQ({
                          ...editingQ,
                          chart: {
                            ...editingQ.chart!,
                            data: [...editingQ.chart!.data, { label: `M${editingQ.chart!.data.length + 1}`, value: 100 }],
                          },
                        })
                      }
                      className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      + Điểm dữ liệu
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {editingQ.chart.data.map((pt, pi) => (
                      <div key={pi} className="flex items-center gap-1 rounded border border-slate-200 bg-white p-1">
                        <input
                          value={pt.label}
                          onChange={(e) => {
                            const next = [...editingQ.chart!.data];
                            next[pi] = { ...pt, label: e.target.value };
                            setEditingQ({ ...editingQ, chart: { ...editingQ.chart!, data: next } });
                          }}
                          className="w-16 px-1 text-xs"
                        />
                        <input
                          type="number"
                          value={pt.value}
                          onChange={(e) => {
                            const next = [...editingQ.chart!.data];
                            next[pi] = { ...pt, value: Number(e.target.value) };
                            setEditingQ({ ...editingQ, chart: { ...editingQ.chart!, data: next } });
                          }}
                          className="w-full px-1 text-right font-mono text-xs tabular-nums"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Answer options */}
              {editingQ.type === 'mc' && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-slate-700">4 phương án trả lời (chọn đáp án đúng)</p>
                  {(['A', 'B', 'C', 'D'] as const).map((lt, idx) => (
                    <div key={lt} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="correct-opt"
                        checked={editingQ.correctOption === lt}
                        onChange={() => setEditingQ({ ...editingQ, correctOption: lt })}
                        className="h-4 w-4 accent-[#0F2744]"
                      />
                      <span className="w-5 text-xs font-bold text-slate-700">{lt}.</span>
                      <input
                        required
                        value={editingQ.options?.[idx] || ''}
                        onChange={(e) => {
                          const next = [...(editingQ.options || ['', '', '', ''])];
                          next[idx] = e.target.value;
                          setEditingQ({ ...editingQ, options: next });
                        }}
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                      />
                    </div>
                  ))}
                </div>
              )}

              {editingQ.type === 'tf' && editingQ.tfStatements && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-slate-700">4 mệnh đề Đúng / Sai</p>
                  {editingQ.tfStatements.map((st, idx) => (
                    <div key={st.key} className="flex items-center gap-2">
                      <span className="w-5 text-xs font-bold">{st.key})</span>
                      <input
                        required
                        value={st.text}
                        onChange={(e) => {
                          const next = [...editingQ.tfStatements!];
                          next[idx] = { ...st, text: e.target.value };
                          setEditingQ({ ...editingQ, tfStatements: next });
                        }}
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const next = [...editingQ.tfStatements!];
                          next[idx] = { ...st, isTrue: !st.isTrue };
                          setEditingQ({ ...editingQ, tfStatements: next });
                        }}
                        className={`min-w-[60px] rounded-md px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                          st.isTrue ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {st.isTrue ? 'Đúng' : 'Sai'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {editingQ.type === 'sa' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Đáp án ngắn chuẩn</label>
                  <input
                    required
                    value={editingQ.shortAnswer || ''}
                    onChange={(e) => setEditingQ({ ...editingQ, shortAnswer: e.target.value })}
                    placeholder="VD: 4.39"
                    className="w-48 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setEditingQ(null)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="min-h-[38px] rounded-lg bg-[#0F2744] px-5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] cursor-pointer"
              >
                Lưu câu hỏi
              </button>
            </div>
          </form>
        </div>
      )}

      {/* AI Generate Questions Modal */}
      {showAiGen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs" role="dialog" aria-modal="true" aria-label="AI sinh câu hỏi">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">AI tạo câu hỏi theo chủ đề</h3>
              <button type="button" onClick={() => setShowAiGen(false)} aria-label="Đóng" className="rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Chủ đề kiến thức</label>
              <input value={aiTopic} onChange={(e) => setAiTopic(e.target.value)} placeholder="Nhập chủ đề hoặc nội dung bài học..." required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Dạng câu</label>
                <select value={aiType} onChange={(e) => setAiType(e.target.value as QuestionType)} className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs">
                  <option value="mc">4 lựa chọn</option>
                  <option value="tf">Đúng / Sai</option>
                  <option value="sa">Trả lời ngắn</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Mức độ</label>
                <select value={aiDiff} onChange={(e) => setAiDiff(e.target.value as DifficultyLevel)} className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs">
                  <option value="nhan_biet">Nhận biết</option>
                  <option value="thong_hieu">Thông hiểu</option>
                  <option value="van_dung">Vận dụng</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Số lượng</label>
                <input type="number" min={1} max={10} value={aiCount} onChange={(e) => setAiCount(Number(e.target.value))} className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs tabular-nums" />
              </div>
            </div>
            {aiError && <p className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">{aiError}</p>}
            <button
              type="button"
              disabled={aiLoading}
              onClick={handleGenerateAiQuestions}
              className="flex w-full min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              <span>{aiLoading ? 'AI đang biên soạn...' : 'Sinh câu hỏi & đưa vào đề'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Deterministic Rule-Based Import Modal (NO AI) */}
      {showRuleImport && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Nhập câu hỏi theo quy định"
        >
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Nhập câu hỏi theo quy định định dạng</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Phân tích cú pháp chính xác ngay trên máy, hoàn toàn không dùng AI. Hỗ trợ tệp Word (.docx), .txt hoặc dán trực tiếp.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRuleImport(false)}
                aria-label="Đóng"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5">
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
                <button
                  type="button"
                  onClick={() => setImportTab('paste')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    importTab === 'paste' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Nhập &amp; Xem trước
                </button>
                <button
                  type="button"
                  onClick={() => setImportTab('guide')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    importTab === 'guide' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Quy định cú pháp
                </button>
              </div>

              <button
                type="button"
                onClick={downloadQuestionFormatTemplate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Tải tệp mẫu (.txt)</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {importTab === 'paste' ? (
                <>
                  <label className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-center hover:bg-slate-100 cursor-pointer">
                    <div className="flex items-center gap-2 text-xs font-medium text-slate-800">
                      <FileUp className="h-4 w-4 text-[#0F2744]" />
                      <span>Chọn tệp Word (.docx) hoặc văn bản (.txt)</span>
                    </div>
                    <span className="text-[11px] text-slate-500">
                      Tự giữ dấu đáp án đúng khi in đậm/gạch chân chữ cái (A., B., C., D.) trong Word
                    </span>
                    <input
                      type="file"
                      accept=".docx,.txt,text/plain"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleFileImportChange(f);
                        e.target.value = '';
                      }}
                    />
                  </label>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label htmlFor="rule-import-textarea" className="text-xs font-medium text-slate-700">
                        Nội dung câu hỏi theo quy định
                      </label>
                      <button
                        type="button"
                        onClick={() => setImportTab('guide')}
                        className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        Xem quy tắc nhập
                      </button>
                    </div>
                    <textarea
                      id="rule-import-textarea"
                      rows={6}
                      value={importText}
                      onChange={(e) => {
                        setImportText(e.target.value);
                        setParsedPreview(null);
                      }}
                      placeholder={'PHẦN I. TRẮC NGHIỆM 4 LỰA CHỌN\nCâu 1. [NB] (0.25đ) <Nội dung câu hỏi>\nA. ...\n*B. ... (đặt dấu * trước đáp án đúng)\nC. ...\nD. ...'}
                      className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs leading-relaxed text-slate-800 focus:border-[#0F2744] focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => runRuleParse(importText)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0F2744] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E3A5F] cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>Kiểm tra &amp; Xem trước</span>
                      </button>
                      {importText && (
                        <button
                          type="button"
                          onClick={() => {
                            setImportText('');
                            setParsedPreview(null);
                            setImportStatus(null);
                            setImportError(null);
                          }}
                          className="inline-flex min-h-[38px] items-center rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                        >
                          Xóa trắng
                        </button>
                      )}
                    </div>
                    {importStatus && <span className="text-xs font-medium text-emerald-700">{importStatus}</span>}
                  </div>

                  {importError && (
                    <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{importError}</span>
                    </div>
                  )}

                  {parsedPreview && parsedPreview.questions.length > 0 && (
                    <div className="space-y-3 border-t border-slate-200 pt-4">
                      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 tabular-nums">
                        <span>
                          Tổng: <strong className="text-[#0F2744]">{parsedPreview.summary.total} câu</strong>
                        </span>
                        <span>
                          Trắc nghiệm: <strong>{parsedPreview.summary.mcCount}</strong>
                        </span>
                        <span>
                          Đúng/Sai: <strong>{parsedPreview.summary.tfCount}</strong>
                        </span>
                        <span>
                          Trả lời ngắn: <strong>{parsedPreview.summary.saCount}</strong>
                        </span>
                        {parsedPreview.summary.missingAnswerCount > 0 && (
                          <span className="font-medium text-amber-700">
                            Thiếu đáp án: {parsedPreview.summary.missingAnswerCount} câu
                          </span>
                        )}
                      </div>

                      {parsedPreview.warnings.length > 0 && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1">
                          <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            Lưu ý cần kiểm tra lại ({parsedPreview.warnings.length})
                          </p>
                          <ul className="list-disc pl-5 text-[11px] text-amber-800 space-y-0.5">
                            {parsedPreview.warnings.slice(0, 8).map((w, i) => (
                              <li key={i}>{w}</li>
                            ))}
                            {parsedPreview.warnings.length > 8 && (
                              <li>...và {parsedPreview.warnings.length - 8} lưu ý khác.</li>
                            )}
                          </ul>
                        </div>
                      )}

                      <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                        {parsedPreview.questions.map((q, idx) => (
                          <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-xs space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 font-medium text-slate-700">
                                <span className="font-mono font-semibold text-[#0F2744]">Câu {idx + 1}</span>
                                <span className="text-slate-400">·</span>
                                <span>{TYPE_LABELS[q.type]}</span>
                                <span className="text-slate-400">·</span>
                                <span>{DIFF_LABELS[q.difficulty]}</span>
                                <span className="text-slate-400">·</span>
                                <span className="font-mono tabular-nums">{q.points}đ</span>
                              </div>
                              {q.answerDetected ? (
                                <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Đã có đáp án
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                  Thiếu đáp án
                                </span>
                              )}
                            </div>

                            <p className="text-slate-900 font-medium">{q.stem}</p>

                            {q.type === 'mc' && q.options && (
                              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 pt-0.5">
                                {(['A', 'B', 'C', 'D'] as const).map((lt, oIdx) => {
                                  const isRight = q.correctOption === lt;
                                  return (
                                    <div
                                      key={lt}
                                      className={`rounded border px-2 py-1 ${
                                        isRight
                                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900 font-medium'
                                          : 'border-slate-200 bg-white text-slate-700'
                                      }`}
                                    >
                                      <strong className="mr-1">{lt}.</strong>
                                      {q.options?.[oIdx] || '—'}
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {q.type === 'tf' && q.tfStatements && (
                              <div className="space-y-1 pt-0.5">
                                {q.tfStatements.map((st) => (
                                  <div
                                    key={st.key}
                                    className="flex items-start justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1"
                                  >
                                    <span className="text-slate-700">
                                      <strong>{st.key})</strong> {st.text || '—'}
                                    </span>
                                    <span
                                      className={`shrink-0 font-mono font-semibold ${
                                        st.isTrue ? 'text-emerald-700' : 'text-red-700'
                                      }`}
                                    >
                                      {st.isTrue ? 'Đúng' : 'Sai'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {q.type === 'sa' && (
                              <p className="text-slate-700">
                                Đáp án:{' '}
                                <strong className="font-mono text-emerald-800">{q.shortAnswer || 'Chưa nhập'}</strong>
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                      <p className="font-semibold text-[#0F2744]">Trắc nghiệm 4 lựa chọn</p>
                      <p className="text-slate-600">
                        Mở đầu bằng <code>PHẦN I</code> hoặc <code>[TN]</code>. Đặt dấu <code>*</code> trước phương án đúng (hoặc in đậm/gạch chân chữ cái trong Word), hoặc thêm dòng <code>Đáp án: B</code> / bảng <code>ĐÁP ÁN</code> cuối tệp.
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                      <p className="font-semibold text-[#0F2744]">Đúng / Sai (4 ý)</p>
                      <p className="text-slate-600">
                        Mở đầu bằng <code>PHẦN II</code> hoặc <code>[DS]</code>. Ghi <code>a) ... [Đ]</code>, <code>b) ... [S]</code> hoặc dòng <code>Đáp án: Đ-S-Đ-S</code>.
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                      <p className="font-semibold text-[#0F2744]">Trả lời ngắn &amp; tùy chọn</p>
                      <p className="text-slate-600">
                        Mở đầu bằng <code>PHẦN III</code> hoặc <code>[TLN]</code> kèm dòng <code>Đáp án: &lt;giá trị&gt;</code>. Có thể gắn <code>[NB]</code>/<code>[TH]</code>/<code>[VD]</code>, <code>(0.5đ)</code> và <code>Lời giải:</code>.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-800">Khung cú pháp chuẩn để sao chép</p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleCopyGuideTemplate}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          {copiedGuide ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                          <span>{copiedGuide ? 'Đã sao chép' : 'Sao chép khung'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setImportText(QUESTION_FORMAT_GUIDE_TEMPLATE);
                            setParsedPreview(null);
                            setImportTab('paste');
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F2744] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] cursor-pointer"
                        >
                          <span>Dán khung vào ô nhập</span>
                        </button>
                      </div>
                    </div>
                    <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-900 p-4 font-mono text-[11px] leading-relaxed text-slate-100 whitespace-pre-wrap">
                      {QUESTION_FORMAT_GUIDE_TEMPLATE}
                    </pre>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setShowRuleImport(false)}
                className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Đóng
              </button>
              {importTab === 'paste' && (
                <button
                  type="button"
                  disabled={importSaving || !parsedPreview || parsedPreview.questions.length === 0}
                  onClick={handleSaveRuleImportedQuestions}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-emerald-700 px-5 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    {importSaving
                      ? 'Đang lưu câu hỏi...'
                      : parsedPreview && parsedPreview.questions.length > 0
                      ? `Lưu ${parsedPreview.questions.length} câu hỏi vào đề`
                      : 'Lưu câu hỏi vào đề'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
