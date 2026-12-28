import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, FileSpreadsheet, History, PencilLine, Search, Trash2, X } from 'lucide-react';
import type { AuditLog, Exam, ExamVariant, Submission, SubmissionAnswers } from '../types/models';
import { buildQuestionErrorStats, buildScoreDistribution, gradeSubmission } from '../utils/scoringEngine';
import { exportReportPdf, exportSubmissionsToCsv, exportSubmissionsToExcel } from '../utils/exportReports';
import { makeId } from '../firebase/service';

interface ReportsViewProps {
  ownerId: string;
  teacherName: string;
  exam: Exam | null;
  variants: ExamVariant[];
  submissions: Submission[];
  auditLogs: AuditLog[];
  onOverrideSubmission: (
    submission: Submission,
    updates: {
      answers: SubmissionAnswers;
      score: number;
      correctCount: number;
      wrongCount: number;
      blankCount: number;
      manualOverrides: number;
    },
    audit: Omit<AuditLog, 'createdAt'>
  ) => Promise<void>;
  onDeleteSubmission: (id: string) => Promise<void>;
}

export const ReportsView: React.FC<ReportsViewProps> = ({
  ownerId,
  teacherName,
  exam,
  variants,
  submissions,
  auditLogs,
  onOverrideSubmission,
  onDeleteSubmission,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [subTab, setSubTab] = useState<'list' | 'stats' | 'audit'>('list');
  const [reviewSub, setReviewSub] = useState<Submission | null>(null);
  const [overrideReason, setOverrideReason] = useState('Học sinh tô mờ — giáo viên xác nhận lại');
  const [busy, setBusy] = useState(false);

  const examSubs = useMemo(
    () => (exam ? submissions.filter((s) => s.examId === exam.id) : submissions),
    [exam, submissions]
  );

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return examSubs;
    return examSubs.filter(
      (s) =>
        (s.studentName || '').toLowerCase().includes(q) ||
        (s.studentSbd || '').toLowerCase().includes(q) ||
        s.variantCode.toLowerCase().includes(q)
    );
  }, [examSubs, searchTerm]);

  const answerKeysByVariant = useMemo(() => {
    const map: Record<string, ExamVariant['answerKey']> = {};
    variants.forEach((v) => {
      map[v.variantCode] = v.answerKey;
    });
    return map;
  }, [variants]);

  const scoreDist = useMemo(() => buildScoreDistribution(examSubs), [examSubs]);
  const errorStats = useMemo(
    () => buildQuestionErrorStats(examSubs, answerKeysByVariant),
    [examSubs, answerKeysByVariant]
  );

  const handleManualOverride = async (
    sub: Submission,
    section: 'mc' | 'tf',
    qKey: string,
    newVal: string,
    tfLetter?: 'a' | 'b' | 'c' | 'd'
  ) => {
    const key = answerKeysByVariant[sub.variantCode];
    if (!key || !exam) return;

    const oldVal =
      section === 'mc' ? sub.answers.mc?.[qKey] || '' : sub.answers.tf?.[qKey]?.[tfLetter!] || '';
    if (oldVal === newVal) return;

    const nextAnswers: SubmissionAnswers = {
      mc: { ...sub.answers.mc },
      tf: Object.fromEntries(
        Object.entries(sub.answers.tf).map(([k, v]) => [k, { ...v }])
      ),
      sa: { ...sub.answers.sa },
    };

    if (section === 'mc') {
      nextAnswers.mc[qKey] = newVal;
    } else if (tfLetter) {
      nextAnswers.tf[qKey] = { ...(nextAnswers.tf[qKey] || { a: '', b: '', c: '', d: '' }), [tfLetter]: newVal };
    }

    const bd = gradeSubmission(nextAnswers, key, {
      mcPoint: exam.mcPoint ?? 0.25,
      tfPoint: exam.tfPoint ?? 1.0,
      saPoint: exam.saPoint ?? 0.5,
    });

    setBusy(true);
    try {
      const updates = {
        answers: nextAnswers,
        score: bd.score,
        correctCount: bd.correctCount,
        wrongCount: bd.wrongCount,
        blankCount: bd.blankCount,
        manualOverrides: sub.manualOverrides + 1,
      };
      await onOverrideSubmission(sub, updates, {
        id: makeId('log'),
        ownerId,
        submissionId: sub.id,
        examId: sub.examId,
        changedBy: ownerId,
        changedByName: teacherName,
        questionKey: section === 'mc' ? `MC-${qKey}` : `TF-${qKey}.${tfLetter}`,
        oldValue: oldVal || 'trống',
        newValue: newVal,
        oldScore: sub.score,
        newScore: bd.score,
        reason: overrideReason,
      });
      setReviewSub({ ...sub, ...updates });
    } finally {
      setBusy(false);
    }
  };

  if (!exam) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
        Vui lòng chọn một đề thi để xem báo cáo và lịch sử chấm.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Báo cáo &amp; Hiệu chỉnh sau chấm</h1>
          <p className="mt-1 text-xs text-slate-500">
            {exam.title} · {examSubs.length} bài thi đã lưu trên Firebase Firestore
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={examSubs.length === 0}
            onClick={() => exportSubmissionsToExcel(exam, examSubs)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> Excel (.xlsx)
          </button>
          <button
            type="button"
            disabled={examSubs.length === 0}
            onClick={() => exportSubmissionsToCsv(exam, examSubs)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
          <button
            type="button"
            disabled={examSubs.length === 0}
            onClick={() => exportReportPdf(exam, examSubs)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0F2744] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" /> PDF Báo cáo
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => setSubTab('list')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
              subTab === 'list' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Danh sách bài ({examSubs.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('stats')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
              subTab === 'stats' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Phổ điểm &amp; Tỷ lệ sai
          </button>
          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
              subTab === 'audit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Lịch sử sửa điểm ({auditLogs.filter((l) => l.examId === exam.id).length})
          </button>
        </div>

        {subTab === 'list' && (
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tìm tên, SBD, mã đề..."
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-3 text-xs focus:border-[#0F2744] focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* LIST */}
      {subTab === 'list' && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">SBD</th>
                  <th className="px-4 py-3 font-semibold">Họ và tên</th>
                  <th className="px-4 py-3 font-semibold">Mã đề</th>
                  <th className="px-4 py-3 font-semibold">Đúng / Sai</th>
                  <th className="px-4 py-3 font-semibold text-right">Điểm</th>
                  <th className="px-4 py-3 font-semibold text-right">Sửa tay</th>
                  <th className="px-4 py-3 text-right font-semibold">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      Chưa có bài chấm nào. Hãy vào mục Quét OMR để quét và lưu bài đầu tiên.
                    </td>
                  </tr>
                ) : (
                  filtered.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-semibold text-[#0F2744] tabular-nums">{s.studentSbd || '—'}</td>
                      <td className="px-4 py-3 font-medium text-slate-900">{s.studentName || 'Chưa rõ tên'}</td>
                      <td className="px-4 py-3 font-mono">{s.variantCode}</td>
                      <td className="px-4 py-3 tabular-nums">
                        <span className="text-emerald-700 font-medium">{s.correctCount}</span> /{' '}
                        <span className="text-red-700 font-medium">{s.wrongCount}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-[#0F2744] tabular-nums">
                        {s.score} / {s.maxScore}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-500 tabular-nums">{s.manualOverrides}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setReviewSub(s)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            <PencilLine className="h-3.5 w-3.5" /> Xem / Sửa
                          </button>
                          <button
                            type="button"
                            aria-label={`Xóa bài ${s.studentName || s.studentSbd}`}
                            onClick={() => onDeleteSubmission(s.id)}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* STATS */}
      {subTab === 'stats' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
            <h2 className="text-sm font-semibold text-slate-900">Phổ điểm (quy đổi thang 10)</h2>
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={scoreDist}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="range" tick={{ fontSize: 11, fill: '#334155' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#334155' }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Số bài" fill="#0F2744" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
            <h2 className="text-sm font-semibold text-slate-900">Tỷ lệ sai theo từng câu</h2>
            <div className="mt-3 max-h-64 divide-y divide-slate-100 overflow-y-auto">
              {errorStats.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">Chưa có dữ liệu thống kê.</p>
              ) : (
                errorStats.slice(0, 12).map((st) => (
                  <div key={st.key} className="flex items-center justify-between py-2.5 text-xs">
                    <span className="font-medium text-slate-800">{st.label}</span>
                    <div className="flex items-center gap-3">
                      <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full bg-red-600" style={{ width: `${st.wrongRate}%` }} />
                      </div>
                      <span className="w-10 text-right font-mono font-semibold text-red-700 tabular-nums">{st.wrongRate}%</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOG */}
      {subTab === 'audit' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="divide-y divide-slate-100">
            {auditLogs.filter((l) => l.examId === exam.id).length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-slate-500">
                <History className="mb-2 h-7 w-7 text-slate-300" />
                Chưa có thao tác sửa điểm thủ công nào.
              </div>
            ) : (
              auditLogs
                .filter((l) => l.examId === exam.id)
                .map((log) => (
                  <div key={log.id} className="flex flex-col gap-1 px-5 py-3.5 text-xs sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {log.changedByName} sửa {log.questionKey}:{' '}
                        <span className="font-mono text-red-700">{log.oldValue}</span> →{' '}
                        <span className="font-mono text-emerald-700">{log.newValue}</span>
                      </p>
                      <p className="text-slate-500">Lý do: {log.reason || 'Hiệu chỉnh thủ công'}</p>
                    </div>
                    <p className="font-mono font-semibold text-[#0F2744] tabular-nums">
                      {log.oldScore} → {log.newScore} đ
                    </p>
                  </div>
                ))
            )}
          </div>
        </div>
      )}

      {/* Review & Manual Override Modal */}
      {reviewSub && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-xs sm:p-6" role="dialog" aria-modal="true" aria-label="Xem lại và sửa điểm bài thi">
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {reviewSub.studentName || 'Thí sinh'} — SBD {reviewSub.studentSbd || '—'} · Mã đề {reviewSub.variantCode}
                </h3>
                <p className="font-mono text-xs text-[#0F2744] tabular-nums">
                  Điểm hiện tại: <strong>{reviewSub.score} / {reviewSub.maxScore}</strong> · {reviewSub.manualOverrides} lần sửa tay
                </p>
              </div>
              <button type="button" onClick={() => setReviewSub(null)} aria-label="Đóng" className="rounded p-1.5 text-slate-400 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 md:grid-cols-12">
              <div className="md:col-span-5">
                {reviewSub.imageDataUrl ? (
                  <img
                    src={reviewSub.imageDataUrl}
                    alt="Ảnh phiếu quét của thí sinh"
                    className="w-full rounded-lg border border-slate-200"
                  />
                ) : (
                  <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-500">
                    Không có ảnh lưu kèm
                  </div>
                )}
              </div>

              <div className="space-y-4 md:col-span-7">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Lý do sửa tay (ghi vào Audit Log)</label>
                  <input
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>

                {Object.keys(reviewSub.answers.mc || {}).length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-semibold text-slate-700">Nhấn vào đáp án để sửa trực tiếp (Phần I):</p>
                    <div className="space-y-2">
                      {Object.entries(reviewSub.answers.mc).map(([qKey, current]) => {
                        const expected = answerKeysByVariant[reviewSub.variantCode]?.mc?.[qKey];
                        return (
                          <div key={qKey} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs">
                            <span className="font-mono font-semibold text-slate-700">
                              Câu {qKey} <span className="text-slate-400">(ĐA: {expected || '?'})</span>
                            </span>
                            <div className="flex gap-1.5">
                              {['A', 'B', 'C', 'D'].map((opt) => (
                                <button
                                  key={opt}
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleManualOverride(reviewSub, 'mc', qKey, opt)}
                                  className={`h-8 w-8 rounded-md font-mono text-xs font-bold transition-colors cursor-pointer ${
                                    current === opt
                                      ? opt === expected
                                        ? 'bg-emerald-700 text-white'
                                        : 'bg-red-600 text-white'
                                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                                  }`}
                                >
                                  {opt}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {Object.keys(reviewSub.answers.tf || {}).length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-semibold text-slate-700">Sửa Phần II (Đúng / Sai):</p>
                    {Object.entries(reviewSub.answers.tf).map(([qKey, row]) => (
                      <div key={qKey} className="mb-2 space-y-1.5 rounded-lg border border-slate-200 p-3 text-xs">
                        <p className="font-semibold text-slate-800">Câu {qKey}</p>
                        {(['a', 'b', 'c', 'd'] as const).map((lt) => {
                          const current = row[lt];
                          const expected = answerKeysByVariant[reviewSub.variantCode]?.tf?.[qKey]?.[lt];
                          return (
                            <div key={lt} className="flex items-center justify-between">
                              <span className="font-mono">Ý {lt}) (ĐA: {expected || '?'})</span>
                              <div className="flex gap-1.5">
                                {['Đ', 'S'].map((choice) => (
                                  <button
                                    key={choice}
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleManualOverride(reviewSub, 'tf', qKey, choice, lt)}
                                    className={`h-7 w-10 rounded font-mono text-xs font-bold cursor-pointer ${
                                      current === choice
                                        ? choice === expected
                                          ? 'bg-emerald-700 text-white'
                                          : 'bg-red-600 text-white'
                                        : 'border border-slate-300 bg-white text-slate-700'
                                    }`}
                                  >
                                    {choice}
                                  </button>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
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
