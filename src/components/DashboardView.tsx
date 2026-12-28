import React, { useState } from 'react';
import {
  Camera,
  FileOutput,
  FilePlus2,
  FileSpreadsheet,
  FolderOpen,
  Layers,
  Settings,
  Table2,
  Users,
  X,
} from 'lucide-react';
import type { ClassRoom, Exam, OmrTemplate, Submission, TeacherProfile } from '../types/models';

export type NavTab = 'dashboard' | 'editor' | 'pdf' | 'scanner' | 'gradebook' | 'reports' | 'classes';

interface DashboardViewProps {
  exams: Exam[];
  classes: ClassRoom[];
  templates: OmrTemplate[];
  submissions: Submission[];
  selectedExamId: string | null;
  onSelectExam: (examId: string) => void;
  onNavigate: (tab: NavTab) => void;
  onCreateNewExam: () => void;
  profile: TeacherProfile | null;
  onUpdateProfile: (updates: { displayName: string; schoolName: string; department: string }) => Promise<void>;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  exams,
  classes,
  templates,
  submissions,
  selectedExamId,
  onSelectExam,
  onNavigate,
  onCreateNewExam,
  profile,
  onUpdateProfile,
}) => {
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [schoolName, setSchoolName] = useState(profile?.schoolName || '');
  const [department, setDepartment] = useState(profile?.department || '');
  const [savingProfile, setSavingProfile] = useState(false);

  const avgScore =
    submissions.length > 0
      ? (
          submissions.reduce(
            (sum, s) => sum + (s.maxScore > 0 ? (s.score / s.maxScore) * 10 : s.score),
            0
          ) / submissions.length
        ).toFixed(2)
      : '—';

  const totalStudents = classes.reduce((sum, c) => sum + c.studentCount, 0);

  const openProfileModal = () => {
    setDisplayName(profile?.displayName || '');
    setSchoolName(profile?.schoolName || '');
    setDepartment(profile?.department || '');
    setShowProfileModal(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await onUpdateProfile({
        displayName: displayName.trim() || profile?.displayName || 'Giáo viên',
        schoolName: schoolName.trim(),
        department: department.trim(),
      });
      setShowProfileModal(false);
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header strip */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs text-slate-500">
            {profile?.schoolName
              ? `${profile.department ? `${profile.department} · ` : ''}${profile.schoolName}`
              : 'Chưa thiết lập thông tin trường học'}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#0F172A]">
            Bảng điều khiển khảo thí
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={openProfileModal}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>Thông tin trường</span>
          </button>
          <button
            type="button"
            onClick={onCreateNewExam}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1E3A5F] cursor-pointer whitespace-nowrap"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            <span>Tạo đề thi mới</span>
          </button>
        </div>
      </div>

      {/* Onboarding reminder if school name is blank */}
      {!profile?.schoolName && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-amber-950">
            <p className="font-semibold">Thiết lập thông tin đơn vị / trường học</p>
            <p className="mt-0.5 text-amber-900/80">
              Tên trường và cơ quan chủ quản sẽ được in tự động ở tiêu đề File PDF Đề thi và Báo cáo điểm.
            </p>
          </div>
          <button
            type="button"
            onClick={openProfileModal}
            className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg bg-amber-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-800 cursor-pointer whitespace-nowrap"
          >
            Cập nhật ngay
          </button>
        </div>
      )}

      {/* KPI summary row */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Đề thi đã lưu</p>
          <p className="mt-2 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">{exams.length}</p>
          <p className="mt-1 text-xs text-slate-500">{templates.length} cấu trúc phiếu động</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Lớp học quản lý</p>
          <p className="mt-2 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">{classes.length}</p>
          <p className="mt-1 text-xs text-slate-500">{totalStudents} học sinh</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Bài đã quét chấm</p>
          <p className="mt-2 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">{submissions.length}</p>
          <p className="mt-1 text-xs text-slate-500">Lưu đồng bộ Firestore</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Điểm trung bình (thang 10)</p>
          <p className="mt-2 font-mono text-2xl font-bold text-[#0F2744] tabular-nums">{avgScore}</p>
          <p className="mt-1 text-xs text-slate-500">Tính theo dữ liệu thực tế</p>
        </div>
      </div>

      {/* Quick workflow actions */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <button
          type="button"
          onClick={() => onNavigate('classes')}
          className="flex min-h-[76px] items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-[#0F2744]/40 hover:bg-slate-50 cursor-pointer"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-[#0F2744]">
            <Users className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900">Lớp &amp; Học sinh</p>
            <p className="text-xs text-slate-500 truncate">Nhập Excel/CSV</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('editor')}
          className="flex min-h-[76px] items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-[#0F2744]/40 hover:bg-slate-50 cursor-pointer"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#0F2744]/8 text-[#0F2744]">
            <FilePlus2 className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900">Soạn đề &amp; AI</p>
            <p className="text-xs text-slate-500 truncate">Trộn tối đa 3 mã</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('pdf')}
          className="flex min-h-[76px] items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-[#0F2744]/40 hover:bg-slate-50 cursor-pointer"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#1D4ED8]/10 text-[#1D4ED8]">
            <FileOutput className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900">Xuất 2 file PDF</p>
            <p className="text-xs text-slate-500 truncate">Phiếu QR &amp; đề in 2 mặt</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('scanner')}
          className="flex min-h-[76px] items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-[#0F2744]/40 hover:bg-slate-50 cursor-pointer"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
            <Camera className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900">Quét chấm OMR</p>
            <p className="text-xs text-slate-500 truncate">Tự khớp tên &amp; vào điểm</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('gradebook')}
          className="flex min-h-[76px] items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-[#0F2744]/40 hover:bg-slate-50 cursor-pointer"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
            <Table2 className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900">Bảng điểm lớp</p>
            <p className="text-xs text-slate-500 truncate">Ma trận đợt &amp; xếp loại</p>
          </div>
        </button>
      </div>

      {/* Main split: Exam list + OMR Sheet Bank */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-xl border border-slate-200 bg-white lg:col-span-8">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">Danh sách kỳ thi &amp; đề gốc</h2>
            <span className="text-xs text-slate-500 tabular-nums">{exams.length} đề</span>
          </div>

          {exams.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <FolderOpen className="h-8 w-8 text-slate-300" />
              <p className="mt-3 text-sm font-medium text-slate-700">Chưa có đề thi nào</p>
              <p className="mt-1 max-w-sm text-xs text-slate-500">
                Bắt đầu bằng việc tạo lớp học (nhập danh sách học sinh) và tạo đề thi đầu tiên của bạn.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => onNavigate('classes')}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>Tạo lớp học</span>
                </button>
                <button
                  type="button"
                  onClick={onCreateNewExam}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E3A5F] cursor-pointer"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  <span>Tạo đề thi mới</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {exams.map((exam) => {
                const isSelected = exam.id === selectedExamId;
                const examSubCount = submissions.filter((s) => s.examId === exam.id).length;
                return (
                  <div
                    key={exam.id}
                    className={`flex flex-col gap-3 px-5 py-4 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                      isSelected ? 'bg-blue-50/40' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectExam(exam.id)}
                          className="truncate text-left text-sm font-semibold text-slate-900 hover:text-[#1D4ED8] cursor-pointer"
                        >
                          {exam.title}
                        </button>
                        {isSelected && (
                          <span className="text-[11px] font-medium text-[#1D4ED8]">· Đang chọn</span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-500 tabular-nums">
                        {exam.subject} · Lớp {exam.grade} · {exam.durationMinutes} phút · {exam.mcCount} TN / {exam.tfCount} ĐS
                        {exam.saCount > 0 ? ` / ${exam.saCount} TLN` : ''} · {exam.variantCount} mã đề · {examSubCount} bài chấm
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectExam(exam.id);
                          onNavigate('editor');
                        }}
                        className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Soạn đề
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectExam(exam.id);
                          onNavigate('pdf');
                        }}
                        className="min-h-[34px] rounded-lg bg-[#0F2744] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] cursor-pointer"
                      >
                        Xuất PDF
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Dynamic OMR Sheet Bank + Classes */}
        <section className="space-y-6 lg:col-span-4">
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-[#0F2744]" />
                <h2 className="text-sm font-semibold text-slate-900">Ngân hàng phiếu động</h2>
              </div>
              <span className="text-xs text-slate-500 tabular-nums">{templates.length} cấu trúc</span>
            </div>
            {templates.length === 0 ? (
              <p className="px-4 py-5 text-xs text-slate-500">
                Cấu trúc phiếu OMR sẽ tự sinh và lưu tại đây khi bạn tạo đề và trộn mã đề.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {templates.slice(0, 5).map((tpl) => (
                  <div key={tpl.id} className="px-4 py-3">
                    <p className="font-mono text-xs font-semibold text-[#0F2744]">{tpl.code}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{tpl.name}</p>
                    <p className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                      A4 · Lề {tpl.marginMm}mm · {tpl.mcCount} TN / {tpl.tfCount} ĐS / {tpl.saCount} TLN
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-[#0F2744]" />
                <h2 className="text-sm font-semibold text-slate-900">Lớp học phụ trách</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('classes')}
                className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
              >
                Quản lý
              </button>
            </div>
            {classes.length === 0 ? (
              <p className="px-4 py-5 text-xs text-slate-500">Chưa có lớp học nào.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {classes.slice(0, 4).map((c) => (
                  <div key={c.id} className="flex items-center justify-between px-4 py-3 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900">{c.name}</p>
                      <p className="text-slate-500">Năm học {c.schoolYear}</p>
                    </div>
                    <span className="font-mono font-semibold text-slate-700 tabular-nums">{c.studentCount} HS</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3.5 text-left transition-colors hover:bg-slate-50 cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <FileSpreadsheet className="h-4 w-4 text-[#0F2744]" />
              <div>
                <p className="text-xs font-semibold text-slate-900">Phổ điểm &amp; Sửa điểm chi tiết</p>
                <p className="text-[11px] text-slate-500">Xuất báo cáo Excel / CSV / PDF theo đề</p>
              </div>
            </div>
          </button>
        </section>
      </div>

      {/* School / Teacher Profile Modal */}
      {showProfileModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Cập nhật thông tin trường học"
        >
          <form
            onSubmit={handleSaveProfile}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Thông tin giáo viên &amp; nhà trường</h3>
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                aria-label="Đóng"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label htmlFor="prof-name" className="mb-1 block text-xs font-medium text-slate-700">
                Tên giáo viên
              </label>
              <input
                id="prof-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                placeholder="Nhập họ tên giáo viên"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="prof-school" className="mb-1 block text-xs font-medium text-slate-700">
                Tên trường / đơn vị
              </label>
              <input
                id="prof-school"
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                placeholder="Nhập tên trường..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="prof-dept" className="mb-1 block text-xs font-medium text-slate-700">
                Cơ quan chủ quản / Tổ bộ môn
              </label>
              <input
                id="prof-dept"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="VD: Sở GD&ĐT hoặc Tổ chuyên môn..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={savingProfile}
                className="min-h-[38px] rounded-lg bg-[#0F2744] px-5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
              >
                {savingProfile ? 'Đang lưu...' : 'Lưu thông tin'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
