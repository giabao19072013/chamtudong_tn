import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  FileText,
  Layers,
  Maximize2,
  Printer,
  ShieldCheck,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ClassRoom, Exam, ExamVariant, Question, Student } from '../types/models';
import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  allocateSheetsAcrossVariants,
  computeMultiPageOmrLayout,
  type OmrPaginationMode,
} from '../utils/omrGeometry';
import { buildTemplateCode, computeDuplexPrintPlan } from '../utils/examShuffle';
import {
  exportDuplexExamPdf,
  exportOmrSheetsPdf,
  renderOmrSheetAllPages,
  renderVariantExamCanvases,
  type RenderedOmrPageResult,
} from '../utils/pdfExporter';

interface PdfExportViewProps {
  exam: Exam | null;
  questions: Question[];
  variants: ExamVariant[];
  classes: ClassRoom[];
  studentsByClass: Record<string, Student[]>;
  onLoadStudents: (classId: string) => Promise<void>;
}

interface OmrPreviewPage {
  pageIndex: number;
  totalPages: number;
  pageLabel: string;
  sheetUid: string;
  url: string;
  overlaps: string[];
  markers: RenderedOmrPageResult['layout']['markers'];
  contentX: number;
  contentW: number;
  contentTopY: number;
  contentBottomY: number;
  mcRange: string;
  tfRange: string;
  saRange: string;
}

export const PdfExportView: React.FC<PdfExportViewProps> = ({
  exam,
  questions,
  variants,
  classes,
  studentsByClass,
  onLoadStudents,
}) => {
  const [selectedClassId, setSelectedClassId] = useState<string>(exam?.classId || classes[0]?.id || '');
  const selectedClass = classes.find((c) => c.id === selectedClassId) || null;
  const students = selectedClass ? studentsByClass[selectedClass.id] || [] : [];

  const [classSize, setClassSize] = useState<number>(selectedClass?.studentCount || 1);
  const [marginMm, setMarginMm] = useState(5);
  const [paginationMode, setPaginationMode] = useState<OmrPaginationMode>('auto');
  const [prefillStudentInfo, setPrefillStudentInfo] = useState(true);
  const [prefillSbdBubbles, setPrefillSbdBubbles] = useState(false);
  const [showBlankNotice, setShowBlankNotice] = useState(true);

  const [previewStudentIdx, setPreviewStudentIdx] = useState(0);
  const [omrPreviewPages, setOmrPreviewPages] = useState<OmrPreviewPage[]>([]);
  const [activeOmrPageIdx, setActiveOmrPageIdx] = useState(0);
  const [zoomModalOpen, setZoomModalOpen] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(115);
  const [showSafeZoneOverlay, setShowSafeZoneOverlay] = useState(true);

  const [examPreviewPages, setExamPreviewPages] = useState<
    Array<{ variantCode: string; url: string; pageInVariant: number; totalInVariant: number }>
  >([]);
  const [exportingOmr, setExportingOmr] = useState(false);
  const [omrProgress, setOmrProgress] = useState('');
  const [exportingExam, setExportingExam] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (exam?.classId && classes.some((c) => c.id === exam.classId)) {
      setSelectedClassId(exam.classId);
    } else if (!selectedClassId && classes[0]?.id) {
      setSelectedClassId(classes[0].id);
    }
  }, [exam?.classId, classes, selectedClassId]);

  useEffect(() => {
    if (selectedClassId) {
      onLoadStudents(selectedClassId);
    }
  }, [selectedClassId, onLoadStudents]);

  useEffect(() => {
    setPreviewStudentIdx(0);
    if (!selectedClass) return;
    if (students.length > 0) {
      setClassSize(students.length);
    } else if (selectedClass.studentCount > 0) {
      setClassSize(selectedClass.studentCount);
    }
  }, [selectedClass, students.length]);

  useEffect(() => {
    if (!exam) return;
    let cancelled = false;
    const activeCodes = variants.length > 0 ? variants.map((v) => v.variantCode) : ['01'];
    const alloc = allocateSheetsAcrossVariants(classSize, activeCodes);
    const allocText = alloc.map((a) => `Mã ${a.variantCode}: ${a.count}`).join(' | ');
    const safeStudentIdx = students.length > 0 ? Math.min(previewStudentIdx, students.length - 1) : 0;

    renderOmrSheetAllPages({
      exam,
      variantCode: activeCodes[0],
      sheetIndex: safeStudentIdx + 1,
      totalSheets: classSize,
      allocationSummary: allocText,
      classRoom: selectedClass,
      student: students[safeStudentIdx] || null,
      prefillStudentInfo: prefillStudentInfo && students.length > 0,
      prefillSbdBubbles: prefillSbdBubbles && students.length > 0,
      marginMm,
      paginationMode,
    }).then((results) => {
      if (cancelled) return;
      const mapped: OmrPreviewPage[] = results.map((res) => ({
        pageIndex: res.layout.pageIndex,
        totalPages: res.layout.totalPages,
        pageLabel: res.layout.pageLabel,
        sheetUid: res.sheetUid,
        url: res.canvas.toDataURL('image/png'),
        overlaps: res.layout.overlaps,
        markers: res.layout.markers,
        contentX: res.layout.contentX,
        contentW: res.layout.contentW,
        contentTopY: res.layout.contentTopY,
        contentBottomY: res.layout.contentBottomY,
        mcRange:
          res.layout.mcQuestions.length > 0
            ? `TN ${res.layout.mcQuestions[0]}–${res.layout.mcQuestions[res.layout.mcQuestions.length - 1]}`
            : '',
        tfRange:
          res.layout.tfQuestions.length > 0
            ? `Đ/S ${res.layout.tfQuestions[0]}–${res.layout.tfQuestions[res.layout.tfQuestions.length - 1]}`
            : '',
        saRange:
          res.layout.saQuestions.length > 0
            ? `TLN ${res.layout.saQuestions[0]}–${res.layout.saQuestions[res.layout.saQuestions.length - 1]}`
            : '',
      }));
      setOmrPreviewPages(mapped);
      setActiveOmrPageIdx((prev) => Math.min(prev, Math.max(0, mapped.length - 1)));
    });

    const loadExamPreview = async () => {
      const list: Array<{ variantCode: string; url: string; pageInVariant: number; totalInVariant: number }> = [];
      const activeVariants = variants.length > 0 ? variants : [];
      for (const v of activeVariants.slice(0, 3)) {
        const rendered = await renderVariantExamCanvases(exam, questions, v);
        rendered.canvases.forEach((c, idx) => {
          list.push({
            variantCode: v.variantCode,
            url: c.toDataURL('image/jpeg', 0.78),
            pageInVariant: idx + 1,
            totalInVariant: rendered.canvases.length,
          });
        });
      }
      if (!cancelled) setExamPreviewPages(list);
    };
    loadExamPreview();

    return () => {
      cancelled = true;
    };
  }, [
    exam,
    questions,
    variants,
    classSize,
    marginMm,
    paginationMode,
    selectedClass,
    students,
    previewStudentIdx,
    prefillStudentInfo,
    prefillSbdBubbles,
  ]);

  if (!exam) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
        Vui lòng chọn một đề thi trước khi xuất PDF.
      </div>
    );
  }

  const activeVariantCodes = variants.length > 0 ? variants.map((v) => v.variantCode) : ['01'];
  const allocation = allocateSheetsAcrossVariants(classSize, activeVariantCodes);
  const templateCode = buildTemplateCode(exam.mcCount, exam.tfCount, exam.saCount);
  const multiMeta = computeMultiPageOmrLayout(exam.mcCount, exam.tfCount, exam.saCount, marginMm, paginationMode);
  const totalOmrPdfPages = classSize * multiMeta.totalPages;
  const totalOverlapIssues = omrPreviewPages.reduce((sum, p) => sum + p.overlaps.length, 0);
  const activePage = omrPreviewPages[activeOmrPageIdx] || omrPreviewPages[0] || null;

  const variantPageCounts = activeVariantCodes.map((code) => ({
    variantCode: code,
    pageCount: Math.max(1, examPreviewPages.filter((p) => p.variantCode === code).length),
  }));
  const duplexPlan = computeDuplexPrintPlan(variantPageCounts);

  const handleExportOmr = async () => {
    setExportingOmr(true);
    setStatusMsg(null);
    try {
      const res = await exportOmrSheetsPdf(exam, variants, classSize, {
        classRoom: selectedClass,
        students,
        prefillStudentInfo: prefillStudentInfo && students.length > 0,
        prefillSbdBubbles: prefillSbdBubbles && students.length > 0,
        marginMm,
        paginationMode,
        onProgress: (cur, tot) => setOmrProgress(`${cur}/${tot} trang`),
      });
      setStatusMsg(
        `Đã xuất File 1 (Phiếu OMR đa trang liên kết): ${classSize} HS × ${res.pagesPerSheet} trang/phiếu = ${res.totalPdfPages} trang A4${
          selectedClass ? ` cho lớp ${selectedClass.name}` : ''
        }. Các trang cùng 1 HS nằm liền nhau kèm QR liên kết.`
      );
    } finally {
      setExportingOmr(false);
      setOmrProgress('');
    }
  };

  const handleExportExam = async () => {
    if (variants.length === 0) {
      setStatusMsg('Hãy vào mục "Soạn đề" và nhấn "Trộn mã đề" trước khi xuất File 2.');
      return;
    }
    setExportingExam(true);
    setStatusMsg(null);
    try {
      const res = await exportDuplexExamPdf(exam, questions, variants, showBlankNotice);
      setStatusMsg(
        `Đã xuất File 2 (Đề in 2 mặt) gồm ${res.totalPages} trang (${res.blankPagesAdded} trang trắng chèn tự động, ${res.physicalSheets} tờ A4 in 2 mặt).`
      );
    } finally {
      setExportingExam(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Xuất 2 File PDF Chuẩn In Ấn</h1>
        <p className="mt-1 text-xs text-slate-500">
          {exam.title} · Cấu trúc <span className="font-mono font-semibold text-[#0F2744]">{templateCode}</span> ·{' '}
          <strong>{multiMeta.totalPages} trang/phiếu OMR</strong> · {variants.length} mã đề đã trộn
        </p>
      </div>

      {statusMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          <FileCheck2 className="h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Controls row */}
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700" htmlFor="pdf-class-select">
              <Users className="h-3.5 w-3.5 text-[#0F2744]" />
              <span>Chọn lớp xuất phiếu</span>
            </label>
            <select
              id="pdf-class-select"
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
            >
              <option value="">-- Không gắn lớp cụ thể --</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.studentCount} HS)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="pdf-class-size">
              Số bộ phiếu (sĩ số lớp)
            </label>
            <input
              id="pdf-class-size"
              type="number"
              min={1}
              max={500}
              value={classSize}
              onChange={(e) => setClassSize(Math.max(1, Math.min(500, Number(e.target.value) || 1)))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-semibold tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="pdf-pagination-mode">
              Phân trang phiếu OMR
            </label>
            <select
              id="pdf-pagination-mode"
              value={paginationMode}
              onChange={(e) => setPaginationMode(e.target.value as OmrPaginationMode)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="auto">Tự động tối ưu ({multiMeta.totalPages} trang/phiếu)</option>
              <option value="duplex_2">Luôn tách 2 mặt liên kết (Trước / Sau)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="pdf-margin">
              Lề &amp; vùng an toàn 4 góc
            </label>
            <select
              id="pdf-margin"
              value={marginMm}
              onChange={(e) => setMarginMm(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value={5}>5 mm (Mỏng chuẩn — Vùng an toàn rộng)</option>
              <option value={6}>6 mm (Chuẩn máy in văn phòng)</option>
              <option value={7}>7 mm (Lề rộng an toàn cao)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-slate-100 pt-3">
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={prefillStudentInfo}
              onChange={(e) => setPrefillStudentInfo(e.target.checked)}
              className="h-4 w-4 accent-[#0F2744]"
            />
            <span>In sẵn thông tin HS &amp; mã hóa QR liên kết</span>
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={prefillSbdBubbles}
              onChange={(e) => setPrefillSbdBubbles(e.target.checked)}
              className="h-4 w-4 accent-[#0F2744]"
            />
            <span>Tô sẵn vòng tròn SBD</span>
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={showBlankNotice}
              onChange={(e) => setShowBlankNotice(e.target.checked)}
              className="h-4 w-4 accent-[#0F2744]"
            />
            <span>In ghi chú mờ trên trang trắng tự chèn</span>
          </label>
        </div>

        {selectedClass && students.length === 0 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Lớp <strong>{selectedClass.name}</strong> chưa có danh sách học sinh chi tiết (chỉ có sĩ số khai báo{' '}
            {selectedClass.studentCount} HS). Bạn có thể nhập CSV/Excel ở mục <strong>Lớp học</strong> để in sẵn tên và đối chiếu QR tự động.
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* FILE 1: Multi-Page Linked OMR Answer Sheet */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#0F2744]" />
              <h2 className="text-sm font-semibold text-slate-900">File 1: Phiếu OMR Đa Trang Liên Kết</h2>
            </div>
            <span className="font-mono text-xs font-semibold text-[#0F2744] tabular-nums">
              {classSize} HS × {multiMeta.totalPages} trang = {totalOmrPdfPages} trang
            </span>
          </div>

          <div className="flex-1 space-y-4 p-5">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 space-y-1.5 tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-slate-900">
                  Phân bổ: {allocation.map((a) => `Mã ${a.variantCode}: ${a.count} bộ`).join(' · ')}
                </p>
                {totalOverlapIssues === 0 ? (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Bố cục an toàn 0 chồng lấn
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-red-700">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Cần kiểm tra {totalOverlapIssues} lỗi tràn
                  </span>
                )}
              </div>
              <p className="text-slate-500">
                Mỗi HS có 1 mã <code className="font-mono text-[#0F2744]">sheet_uid</code> duy nhất. Các trang cùng 1 HS xuất liền nhau (Trang 1 → Trang 2) kèm QR góc phải mã hóa trang &amp; thông tin HS.
              </p>
            </div>

            {/* Page selector tabs + Zoom button */}
            {omrPreviewPages.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                  {omrPreviewPages.map((p, idx) => (
                    <button
                      key={p.pageIndex}
                      type="button"
                      onClick={() => setActiveOmrPageIdx(idx)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        activeOmrPageIdx === idx
                          ? 'bg-white text-[#0F2744] shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Trang {p.pageIndex} ({p.pageLabel})
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setZoomPercent(120);
                    setZoomModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span>Kiểm tra &amp; Phóng to</span>
                </button>
              </div>
            )}

            {/* Active Page Preview */}
            {activePage ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                  <span className="font-mono font-semibold text-[#0F2744]">Mã phiếu mẫu: {activePage.sheetUid}</span>
                  <span>
                    {[activePage.mcRange, activePage.tfRange, activePage.saRange].filter(Boolean).join(' · ') || 'Trang nháp / ghi chú'}
                  </span>
                </div>
                <div
                  onClick={() => {
                    setZoomPercent(125);
                    setZoomModalOpen(true);
                  }}
                  className="group relative overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm cursor-zoom-in"
                >
                  <img
                    src={activePage.url}
                    alt={`Xem trước phiếu OMR ${activePage.pageLabel} (Trang ${activePage.pageIndex}/${activePage.totalPages})`}
                    className="w-full h-auto"
                  />
                  <div className="pointer-events-none absolute right-2 bottom-2 flex items-center gap-1 rounded bg-slate-900/70 px-2 py-1 text-[10px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                    <ZoomIn className="h-3 w-3" />
                    <span>Nhấn để phóng to kiểm tra</span>
                  </div>
                </div>
                {activePage.overlaps.length > 0 && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-800 space-y-0.5">
                    {activePage.overlaps.map((msg, i) => (
                      <p key={i}>• {msg}</p>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="aspect-[210/297] w-full animate-pulse rounded-lg bg-slate-100" />
            )}

            {/* Mini thumbnail strip when multi-page */}
            {omrPreviewPages.length > 1 && (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 pt-1">
                {omrPreviewPages.map((p, idx) => (
                  <button
                    key={p.pageIndex}
                    type="button"
                    onClick={() => setActiveOmrPageIdx(idx)}
                    className={`rounded-lg border p-1.5 text-left transition-colors cursor-pointer ${
                      activeOmrPageIdx === idx
                        ? 'border-[#0F2744] bg-blue-50/40 ring-1 ring-[#0F2744]'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <img src={p.url} alt={`Trang ${p.pageIndex}`} className="w-full h-auto rounded border border-slate-100" />
                    <p className="mt-1 text-center text-[10px] font-semibold text-slate-700">
                      Trang {p.pageIndex}/{p.totalPages} · {p.pageLabel}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-slate-200 p-4">
            <button
              type="button"
              disabled={exportingOmr || totalOverlapIssues > 0}
              onClick={handleExportOmr}
              className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
            >
              <Download className="h-4 w-4" />
              <span>
                {exportingOmr
                  ? `Đang xuất PDF (${omrProgress})...`
                  : `Xuất PDF Phiếu OMR (${totalOmrPdfPages} trang)`}
              </span>
            </button>
          </div>
        </section>

        {/* FILE 2: Duplex Exam Paper */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white lg:col-span-6">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Printer className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-sm font-semibold text-slate-900">File 2: Đề Thi Chuẩn In 2 Mặt</h2>
            </div>
            <span className="font-mono text-xs font-semibold text-[#1D4ED8] tabular-nums">
              {duplexPlan.pages.length} trang · {duplexPlan.physicalSheets} tờ A4
            </span>
          </div>

          <div className="flex-1 space-y-4 p-5">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <p className="font-semibold text-slate-900">Quy tắc bắt đầu mã đề mới ở trang lẻ (mặt trước):</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {duplexPlan.pages.map((slot) => (
                  <div
                    key={slot.globalPageNumber}
                    className={`rounded-md border px-2.5 py-1.5 font-mono text-[11px] tabular-nums ${
                      slot.isBlank
                        ? 'border-dashed border-amber-400 bg-amber-50 text-amber-800'
                        : 'border-slate-300 bg-white text-slate-900'
                    }`}
                  >
                    <p className="font-bold">
                      Trang {slot.globalPageNumber} ({slot.isOddPage ? 'Lẻ · Trước' : 'Chẵn · Sau'})
                    </p>
                    <p className="text-[10px]">
                      {slot.isBlank
                        ? 'Trang trắng chèn tự động'
                        : `Mã ${slot.variantCode} (${slot.variantPageNumber}/${slot.variantTotalPages})`}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {examPreviewPages.length > 0 ? (
              <div className="overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm">
                <img src={examPreviewPages[0].url} alt="Xem trước trang 1 đề thi in 2 mặt" className="w-full h-auto" />
              </div>
            ) : (
              <div className="flex aspect-[210/297] w-full flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-500">
                <FileText className="mb-2 h-8 w-8 text-slate-300" />
                Hãy vào mục <strong>Soạn đề</strong> và nhấn <strong>Trộn mã đề</strong> để tạo xem trước File 2.
              </div>
            )}
          </div>

          <div className="border-t border-slate-200 p-4">
            <button
              type="button"
              disabled={exportingExam || variants.length === 0}
              onClick={handleExportExam}
              className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50 cursor-pointer"
            >
              <Printer className="h-4 w-4" />
              <span>
                {exportingExam
                  ? 'Đang gộp PDF in 2 mặt...'
                  : `Xuất PDF Đề In 2 Mặt (${duplexPlan.pages.length} trang)`}
              </span>
            </button>
          </div>
        </section>
      </div>

      {/* Full-Screen Zoomable OMR Sheet Inspector Modal */}
      {zoomModalOpen && activePage && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-slate-950/85 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Kiểm tra phóng to phiếu OMR trước khi xuất PDF"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-4 py-3 text-white">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-800 p-1">
                {omrPreviewPages.map((p, idx) => (
                  <button
                    key={p.pageIndex}
                    type="button"
                    onClick={() => setActiveOmrPageIdx(idx)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      activeOmrPageIdx === idx ? 'bg-white text-slate-900' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Trang {p.pageIndex}: {p.pageLabel}
                  </button>
                ))}
              </div>

              {students.length > 1 && (
                <select
                  value={previewStudentIdx}
                  onChange={(e) => setPreviewStudentIdx(Number(e.target.value))}
                  aria-label="Chọn học sinh xem thử"
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-white"
                >
                  {students.slice(0, 20).map((s, idx) => (
                    <option key={s.id} value={idx}>
                      HS #{s.orderIndex ?? idx + 1}: {s.fullName}
                    </option>
                  ))}
                </select>
              )}

              <label className="flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showSafeZoneOverlay}
                  onChange={(e) => setShowSafeZoneOverlay(e.target.checked)}
                  className="h-3.5 w-3.5 accent-emerald-400"
                />
                <span>Hiện vùng an toàn</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZoomPercent((z) => Math.max(60, z - 20))}
                aria-label="Thu nhỏ"
                className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="min-w-[48px] text-center font-mono text-xs tabular-nums">{zoomPercent}%</span>
              <button
                type="button"
                onClick={() => setZoomPercent((z) => Math.min(240, z + 20))}
                aria-label="Phóng to"
                className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoomModalOpen(false)}
                aria-label="Đóng xem trước"
                className="ml-2 rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-red-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto p-6">
            <div className="mx-auto flex flex-col items-center gap-3">
              <div className="flex items-center gap-3 text-xs text-slate-200">
                <span className="font-mono font-semibold text-white">{activePage.sheetUid}</span>
                <span>·</span>
                {activePage.overlaps.length === 0 ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Không chồng lấn, không cắt 4 ô định vị góc
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-red-400">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Phát hiện {activePage.overlaps.length} cảnh báo bố cục
                  </span>
                )}
              </div>

              <div
                className="relative bg-white shadow-2xl"
                style={{ width: `${Math.round(620 * (zoomPercent / 100))}px` }}
              >
                <img
                  src={activePage.url}
                  alt={`Xem phóng to trang ${activePage.pageIndex}`}
                  className="block w-full h-auto"
                />

                {/* Optional HTML safe-zone & marker check overlay (never printed in PDF!) */}
                {showSafeZoneOverlay && (
                  <div className="pointer-events-none absolute inset-0">
                    {/* Inner content safe zone dashed green border */}
                    <div
                      className="absolute border border-dashed border-emerald-500/80"
                      style={{
                        left: `${(activePage.contentX / A4_WIDTH_MM) * 100}%`,
                        width: `${(activePage.contentW / A4_WIDTH_MM) * 100}%`,
                        top: `${(activePage.contentTopY / A4_HEIGHT_MM) * 100}%`,
                        height: `${((activePage.contentBottomY - activePage.contentTopY) / A4_HEIGHT_MM) * 100}%`,
                      }}
                    />
                    {/* 4 Corner marker protected boxes */}
                    {activePage.markers.map((mk, idx) => (
                      <div
                        key={idx}
                        className="absolute border-2 border-blue-500/90"
                        style={{
                          left: `${((mk.x - 1.5) / A4_WIDTH_MM) * 100}%`,
                          top: `${((mk.y - 1.5) / A4_HEIGHT_MM) * 100}%`,
                          width: `${((mk.w + 3) / A4_WIDTH_MM) * 100}%`,
                          height: `${((mk.h + 3) / A4_HEIGHT_MM) * 100}%`,
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
