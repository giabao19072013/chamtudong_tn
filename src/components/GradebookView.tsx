import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, History, Search, Table2 } from 'lucide-react';
import type { ClassRoom, Exam, Student, Submission } from '../types/models';
import { buildGradebookMatrix, type AcademicRank } from '../utils/gradebook';
import { exportGradebookToCsv, exportGradebookToExcel } from '../utils/exportReports';

interface GradebookViewProps {
  classes: ClassRoom[];
  studentsByClass: Record<string, Student[]>;
  exams: Exam[];
  submissions: Submission[];
  onLoadStudents: (classId: string) => Promise<void>;
  onOpenExamReport: (examId: string) => void;
}

const RANK_STYLE: Record<AcademicRank, string> = {
  'Xuất sắc': 'text-emerald-800 bg-emerald-50',
  'Giỏi': 'text-blue-800 bg-blue-50',
  'Khá': 'text-indigo-800 bg-indigo-50',
  'Đạt': 'text-amber-800 bg-amber-50',
  'Chưa đạt': 'text-red-800 bg-red-50',
  'Chưa có điểm': 'text-slate-500 bg-slate-50',
};

export const GradebookView: React.FC<GradebookViewProps> = ({
  classes,
  studentsByClass,
  exams,
  submissions,
  onLoadStudents,
  onOpenExamReport,
}) => {
  const [selectedClassId, setSelectedClassId] = useState<string>(classes[0]?.id || '');
  const [filterExamId, setFilterExamId] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    if (!selectedClassId && classes[0]?.id) {
      setSelectedClassId(classes[0].id);
    }
  }, [classes, selectedClassId]);

  useEffect(() => {
    if (selectedClassId) {
      onLoadStudents(selectedClassId);
    }
  }, [selectedClassId, onLoadStudents]);

  const activeClass = classes.find((c) => c.id === selectedClassId) || null;
  const students = activeClass ? studentsByClass[activeClass.id] || [] : [];

  const visibleExams = useMemo(() => {
    if (!activeClass) return [];
    const baseExams =
      filterExamId === 'all'
        ? exams.filter((e) => !e.classId || e.classId === activeClass.id || submissions.some((s) => s.examId === e.id && s.classId === activeClass.id))
        : exams.filter((e) => e.id === filterExamId);
    return baseExams.length > 0 ? baseExams : filterExamId === 'all' ? exams : [];
  }, [activeClass, exams, filterExamId, submissions]);

  const matrix = useMemo(() => {
    if (!activeClass) return null;
    return buildGradebookMatrix(activeClass, students, visibleExams, submissions);
  }, [activeClass, students, visibleExams, submissions]);

  const filteredRows = useMemo(() => {
    if (!matrix) return [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return matrix.rows;
    return matrix.rows.filter(
      (r) =>
        r.student.fullName.toLowerCase().includes(q) ||
        (r.student.studentCode || '').toLowerCase().includes(q) ||
        r.student.sbd.toLowerCase().includes(q)
    );
  }, [matrix, searchTerm]);

  if (classes.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <Table2 className="mx-auto h-8 w-8 text-slate-300" />
        <p className="mt-3 text-sm font-semibold text-slate-800">Chưa có lớp học nào để theo dõi điểm</p>
        <p className="mt-1 text-xs text-slate-500">
          Hãy vào mục <strong>Lớp học &amp; Sĩ số</strong> để tạo lớp và nhập danh sách học sinh.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Bảng điểm theo đợt kiểm tra</h1>
          <p className="mt-1 text-xs text-slate-500">
            Ma trận điểm theo lớp (học sinh × đợt kiểm tra), tự tính điểm trung bình quy đổi thang 10 và xếp loại.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!matrix || matrix.rows.length === 0}
            onClick={() => matrix && exportGradebookToExcel(matrix)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0F2744] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Xuất Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            disabled={!matrix || matrix.rows.length === 0}
            onClick={() => matrix && exportGradebookToCsv(matrix)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Xuất CSV</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-3">
        <div>
          <label htmlFor="gb-class" className="mb-1 block text-xs font-medium text-slate-700">
            Lớp học
          </label>
          <select
            id="gb-class"
            value={selectedClassId}
            onChange={(e) => setSelectedClassId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
          >
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} (Khối {c.grade} · {c.studentCount} HS)
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="gb-exam" className="mb-1 block text-xs font-medium text-slate-700">
            Lọc đợt kiểm tra
          </label>
          <select
            id="gb-exam"
            value={filterExamId}
            onChange={(e) => setFilterExamId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
          >
            <option value="all">Tất cả đợt kiểm tra ({exams.length})</option>
            {exams.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title} ({e.subject})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="gb-search" className="mb-1 block text-xs font-medium text-slate-700">
            Tìm học sinh
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              id="gb-search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tên, mã HS, SBD..."
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-3 text-sm focus:border-[#0F2744] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* KPI summary */}
      {matrix && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">Học sinh trong danh sách</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">{matrix.rows.length}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">Số đợt hiển thị</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">{matrix.exams.length}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">Ô điểm đã chấm</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">
              {matrix.gradedTotalCells} / {matrix.expectedTotalCells}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">Điểm TB cả lớp (thang 10)</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">
              {matrix.classAverage10 !== null ? matrix.classAverage10.toFixed(2) : '—'}
            </p>
          </div>
        </div>
      )}

      {/* Matrix Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-700">
              <tr>
                <th className="sticky left-0 z-10 bg-slate-50 px-3 py-3 font-semibold w-12">STT</th>
                <th className="px-3 py-3 font-semibold">Mã HS</th>
                <th className="px-3 py-3 font-semibold">SBD</th>
                <th className="sticky left-12 z-10 bg-slate-50 px-3 py-3 font-semibold min-w-[180px] border-r border-slate-200">
                  Họ và tên
                </th>
                {matrix?.exams.map((exam) => (
                  <th key={exam.id} className="px-3 py-3 text-center font-semibold min-w-[120px]">
                    <button
                      type="button"
                      onClick={() => onOpenExamReport(exam.id)}
                      className="hover:text-[#1D4ED8] hover:underline cursor-pointer"
                      title="Mở chi tiết & sửa điểm đề thi này"
                    >
                      {exam.title}
                    </button>
                    <p className="mt-0.5 text-[10px] font-normal text-slate-500">{exam.subject}</p>
                  </th>
                ))}
                <th className="px-3 py-3 text-center font-semibold border-l border-slate-200">TB (10)</th>
                <th className="px-3 py-3 text-center font-semibold">Xếp loại</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!matrix || matrix.rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={(matrix?.exams.length || 0) + 6}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    Lớp này chưa có danh sách học sinh. Hãy thêm thủ công hoặc import CSV/Excel trong mục <strong>Lớp học &amp; Sĩ số</strong>.
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={matrix.exams.length + 6}
                    className="px-4 py-8 text-center text-slate-500"
                  >
                    Không tìm thấy học sinh phù hợp từ khóa "{searchTerm}".
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr key={row.student.id} className="hover:bg-slate-50/70">
                    <td className="sticky left-0 z-10 bg-white px-3 py-2.5 font-mono text-slate-500 tabular-nums">
                      {row.orderIndex}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-slate-600">{row.student.studentCode || '—'}</td>
                    <td className="px-3 py-2.5 font-mono text-[#0F2744] font-semibold tabular-nums">
                      {row.student.sbd}
                    </td>
                    <td className="sticky left-12 z-10 bg-white px-3 py-2.5 font-medium text-slate-900 border-r border-slate-200">
                      {row.student.fullName}
                    </td>

                    {matrix.exams.map((exam) => {
                      const cell = row.cells[exam.id];
                      if (!cell || cell.status === 'missing' || !cell.submission) {
                        return (
                          <td key={exam.id} className="px-3 py-2.5 text-center text-slate-400">
                            Chưa chấm
                          </td>
                        );
                      }
                      return (
                        <td key={exam.id} className="px-3 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={() => onOpenExamReport(exam.id)}
                            className="inline-flex flex-col items-center rounded-md px-2 py-1 hover:bg-blue-50 cursor-pointer"
                            title="Bấm để xem bài quét hoặc sửa điểm"
                          >
                            <span className="font-mono font-bold text-[#0F2744] tabular-nums">
                              {cell.normalizedScore?.toFixed(2)}
                            </span>
                            <span className="mt-0.5 flex items-center gap-1 font-mono text-[10px] text-slate-500">
                              <span>Mã {cell.submission.variantCode}</span>
                              {cell.submission.manualOverrides > 0 && (
                                <span
                                  className="inline-flex items-center gap-0.5 text-amber-700"
                                  title={`${cell.submission.manualOverrides} lần sửa tay`}
                                >
                                  <History className="h-2.5 w-2.5" />
                                  {cell.submission.manualOverrides}
                                </span>
                              )}
                            </span>
                          </button>
                        </td>
                      );
                    })}

                    <td className="px-3 py-2.5 text-center font-mono font-bold text-[#0F2744] tabular-nums border-l border-slate-200">
                      {row.averageScore10 !== null ? row.averageScore10.toFixed(2) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${RANK_STYLE[row.rank]}`}
                      >
                        {row.rank}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
