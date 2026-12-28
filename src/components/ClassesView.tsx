import React, { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Check,
  Download,
  FileSpreadsheet,
  PencilLine,
  Plus,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { ClassRoom, Student } from '../types/models';
import { makeId } from '../firebase/service';
import { normalizeImportedStudentRows, type ParsedStudentRow } from '../utils/gradebook';
import { downloadStudentImportTemplate } from '../utils/exportReports';

interface ClassesViewProps {
  ownerId: string;
  classes: ClassRoom[];
  studentsByClass: Record<string, Student[]>;
  onLoadStudents: (classId: string) => Promise<void>;
  onSaveClass: (cls: Omit<ClassRoom, 'createdAt' | 'updatedAt'>, isNew: boolean) => Promise<void>;
  onDeleteClass: (classId: string) => Promise<void>;
  onSaveStudent: (classId: string, stu: Omit<Student, 'createdAt'>, isNew?: boolean) => Promise<void>;
  onImportStudents: (classId: string, students: Omit<Student, 'createdAt'>[]) => Promise<void>;
  onDeleteStudent: (classId: string, studentId: string) => Promise<void>;
}

export const ClassesView: React.FC<ClassesViewProps> = ({
  ownerId,
  classes,
  studentsByClass,
  onLoadStudents,
  onSaveClass,
  onDeleteClass,
  onSaveStudent,
  onImportStudents,
  onDeleteStudent,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(classes[0]?.id || null);

  // Add class form
  const [newClassName, setNewClassName] = useState('');
  const [newClassGrade, setNewClassGrade] = useState('12');
  const [newClassYear, setNewClassYear] = useState('2026–2027');
  const [newClassCount, setNewClassCount] = useState(40);

  // Edit class modal
  const [editingClass, setEditingClass] = useState<ClassRoom | null>(null);

  // Add student form
  const [newStuOrder, setNewStuOrder] = useState('');
  const [newStuCode, setNewStuCode] = useState('');
  const [newStuSbd, setNewStuSbd] = useState('');
  const [newStuName, setNewStuName] = useState('');
  const [newStuDob, setNewStuDob] = useState('');
  const [newStuRoom, setNewStuRoom] = useState('');

  // Edit student inline modal
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);

  // Import state
  const [pendingImport, setPendingImport] = useState<ParsedStudentRow[] | null>(null);
  const [importFileName, setImportFileName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeClass = classes.find((c) => c.id === selectedClassId) || classes[0] || null;
  const students = activeClass ? studentsByClass[activeClass.id] || [] : [];

  const handleSelectClass = async (classId: string) => {
    setSelectedClassId(classId);
    setPendingImport(null);
    setErrorMsg(null);
    setNotice(null);
    await onLoadStudents(classId);
  };

  const handleAddClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClassName.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const id = makeId('cls');
      await onSaveClass(
        {
          id,
          ownerId,
          name: newClassName.trim(),
          grade: newClassGrade,
          schoolYear: newClassYear.trim() || '2026–2027',
          studentCount: Math.max(1, Math.min(500, Number(newClassCount) || 1)),
        },
        true
      );
      setNewClassName('');
      setSelectedClassId(id);
      setNotice(`Đã tạo lớp "${newClassName.trim()}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không tạo được lớp.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEditClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingClass || !editingClass.name.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await onSaveClass(
        {
          ...editingClass,
          name: editingClass.name.trim(),
          schoolYear: editingClass.schoolYear.trim() || '2026–2027',
          studentCount: Math.max(1, Math.min(500, Number(editingClass.studentCount) || 1)),
        },
        false
      );
      setEditingClass(null);
      setNotice('Đã cập nhật thông tin lớp học.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không cập nhật được lớp.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteClassSafe = async (cls: ClassRoom) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await onDeleteClass(cls.id);
      if (selectedClassId === cls.id) {
        const remaining = classes.filter((c) => c.id !== cls.id);
        setSelectedClassId(remaining[0]?.id || null);
      }
      setNotice(`Đã xóa lớp "${cls.name}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không xóa được lớp.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClass || !newStuName.trim()) return;
    const rawSbd = newStuSbd.replace(/\D/g, '');
    const nextOrder = Number(newStuOrder) > 0 ? Math.floor(Number(newStuOrder)) : students.length + 1;
    const finalSbd = (rawSbd || String(nextOrder)).slice(-12);
    setBusy(true);
    setErrorMsg(null);
    try {
      await onSaveStudent(
        activeClass.id,
        {
          id: makeId('stu'),
          ownerId,
          orderIndex: nextOrder,
          studentCode: newStuCode.trim() || undefined,
          sbd: finalSbd,
          fullName: newStuName.trim(),
          dateOfBirth: newStuDob.trim() || undefined,
          room: newStuRoom.trim() || undefined,
        },
        true
      );
      const nextCount = Math.max(activeClass.studentCount, students.length + 1);
      if (nextCount !== activeClass.studentCount) {
        await onSaveClass({ ...activeClass, studentCount: nextCount }, false);
      }
      setNewStuOrder('');
      setNewStuCode('');
      setNewStuSbd('');
      setNewStuName('');
      setNewStuDob('');
      setNotice(`Đã thêm học sinh "${newStuName.trim()}" vào lớp ${activeClass.name}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thêm được học sinh.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEditStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClass || !editingStudent || !editingStudent.fullName.trim()) return;
    const cleanSbd = (editingStudent.sbd || '').replace(/\D/g, '') || String(editingStudent.orderIndex || 1);
    setBusy(true);
    setErrorMsg(null);
    try {
      await onSaveStudent(
        activeClass.id,
        {
          ...editingStudent,
          sbd: cleanSbd.slice(-12),
          studentCode: editingStudent.studentCode?.trim() || undefined,
          fullName: editingStudent.fullName.trim(),
          dateOfBirth: editingStudent.dateOfBirth?.trim() || undefined,
          room: editingStudent.room?.trim() || undefined,
          orderIndex: Number(editingStudent.orderIndex) > 0 ? Math.floor(Number(editingStudent.orderIndex)) : 1,
        },
        false
      );
      setEditingStudent(null);
      setNotice('Đã cập nhật thông tin học sinh.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không cập nhật được học sinh.');
    } finally {
      setBusy(false);
    }
  };

  const handleParseImportFile = async (file: File) => {
    setErrorMsg(null);
    setNotice(null);
    setPendingImport(null);
    try {
      const buf = await file.arrayBuffer();
      const workbook = XLSX.read(buf, { type: 'array' });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!firstSheet) {
        setErrorMsg('Không tìm thấy trang tính dữ liệu trong tệp.');
        return;
      }
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, { defval: '' });
      const normalized = normalizeImportedStudentRows(rawRows);
      if (normalized.length === 0) {
        setErrorMsg(
          'Không nhận diện được cột họ tên học sinh. Vui lòng dùng file mẫu hoặc đảm bảo có cột "Họ và tên", "SBD", "Mã HS", "STT".'
        );
        return;
      }
      setImportFileName(file.name);
      setPendingImport(normalized);
    } catch (err) {
      setErrorMsg(err instanceof Error ? `Lỗi đọc file: ${err.message}` : 'Không đọc được tệp CSV/Excel.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (!activeClass || !pendingImport || pendingImport.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const batch: Omit<Student, 'createdAt'>[] = pendingImport.map((row) => ({
        id: makeId('stu'),
        ownerId,
        orderIndex: row.orderIndex,
        studentCode: row.studentCode || undefined,
        sbd: row.sbd,
        fullName: row.fullName,
        dateOfBirth: row.dateOfBirth,
        room: row.room,
      }));
      await onImportStudents(activeClass.id, batch);
      const totalAfter = students.length + batch.length;
      if (totalAfter !== activeClass.studentCount) {
        await onSaveClass({ ...activeClass, studentCount: Math.min(500, totalAfter) }, false);
      }
      setNotice(`Đã nhập thành công ${batch.length} học sinh từ "${importFileName}" vào lớp ${activeClass.name}.`);
      setPendingImport(null);
      setImportFileName('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi lưu danh sách học sinh vào Firebase.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Quản lý lớp học &amp; danh sách học sinh</h1>
        <p className="mt-1 text-xs text-slate-500">
          Dữ liệu lưu đồng bộ trên Firebase Firestore, tự động dùng để chia mã đề, in sẵn tên/SBD/QR trên phiếu OMR và ghép điểm sau khi quét.
        </p>
      </div>

      {notice && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Đóng" className="cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-900">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} aria-label="Đóng" className="cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Class list & add class form */}
        <div className="space-y-4 lg:col-span-4">
          <form onSubmit={handleAddClass} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Tạo lớp mới</h2>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="cls-name">
                Tên lớp
              </label>
              <input
                id="cls-name"
                value={newClassName}
                onChange={(e) => setNewClassName(e.target.value)}
                placeholder="Nhập tên lớp..."
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="cls-grade">
                  Khối
                </label>
                <select
                  id="cls-grade"
                  value={newClassGrade}
                  onChange={(e) => setNewClassGrade(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs focus:border-[#0F2744] focus:outline-none"
                >
                  <option value="1">Khối 1</option>
                  <option value="2">Khối 2</option>
                  <option value="3">Khối 3</option>
                  <option value="4">Khối 4</option>
                  <option value="5">Khối 5</option>
                  <option value="6">Khối 6</option>
                  <option value="7">Khối 7</option>
                  <option value="8">Khối 8</option>
                  <option value="9">Khối 9</option>
                  <option value="10">Khối 10</option>
                  <option value="11">Khối 11</option>
                  <option value="12">Khối 12</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="cls-count">
                  Sĩ số
                </label>
                <input
                  id="cls-count"
                  type="number"
                  min={1}
                  max={500}
                  value={newClassCount}
                  onChange={(e) => setNewClassCount(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs tabular-nums focus:border-[#0F2744] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="cls-year">
                  Năm học
                </label>
                <input
                  id="cls-year"
                  value={newClassYear}
                  onChange={(e) => setNewClassYear(e.target.value)}
                  placeholder="2026–2027"
                  className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs focus:border-[#0F2744] focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="flex w-full min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[#0F2744] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Thêm lớp học</span>
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {classes.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">Chưa có lớp học nào. Hãy tạo lớp đầu tiên ở biểu mẫu trên.</p>
            ) : (
              classes.map((c) => {
                const loadedCount = studentsByClass[c.id]?.length;
                return (
                  <div
                    key={c.id}
                    className={`flex items-center justify-between gap-1 px-4 py-3 ${
                      activeClass?.id === c.id ? 'bg-blue-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectClass(c.id)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <p className="truncate text-sm font-semibold text-slate-900">{c.name}</p>
                      <p className="text-xs text-slate-500 tabular-nums">
                        Khối {c.grade} · {c.studentCount} HS
                        {loadedCount !== undefined && loadedCount > 0 ? ` (${loadedCount} chi tiết)` : ''}
                      </p>
                    </button>
                    <button
                      type="button"
                      aria-label={`Sửa lớp ${c.name}`}
                      onClick={() => setEditingClass(c)}
                      className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                    >
                      <PencilLine className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Xóa lớp ${c.name}`}
                      disabled={busy}
                      onClick={() => handleDeleteClassSafe(c)}
                      className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Student roster + Import CSV/Excel */}
        <div className="rounded-xl border border-slate-200 bg-white lg:col-span-8">
          <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <Users className="h-4 w-4 shrink-0 text-[#0F2744]" />
              <h2 className="truncate text-sm font-semibold text-slate-900">
                {activeClass ? `Danh sách học sinh — ${activeClass.name}` : 'Chọn lớp để quản lý học sinh'}
              </h2>
            </div>

            {activeClass && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={downloadStudentImportTemplate}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Tải file Excel mẫu</span>
                </button>
                <label className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#1D4ED8]/30 bg-blue-50 px-3 py-1 text-xs font-medium text-[#1D4ED8] hover:bg-blue-100 cursor-pointer whitespace-nowrap">
                  <Upload className="h-3.5 w-3.5" />
                  <span>Import CSV / Excel</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="hidden"
                    onChange={(e) => e.target.files?.[0] && handleParseImportFile(e.target.files[0])}
                  />
                </label>
              </div>
            )}
          </div>

          {activeClass && (
            <>
              {/* Import preview banner */}
              {pendingImport && (
                <div className="border-b border-blue-200 bg-blue-50/70 p-4 space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-xs text-[#0F2744]">
                      <FileSpreadsheet className="h-4 w-4 shrink-0" />
                      <span>
                        Đã đọc <strong>{pendingImport.length} học sinh</strong> từ <strong>{importFileName}</strong>.
                        Kiểm tra nhanh rồi nhấn xác nhận lưu lên Firestore.
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setPendingImport(null)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Hủy
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleConfirmImport}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F2744] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>{busy ? 'Đang nhập...' : `Nhập ${pendingImport.length} HS`}</span>
                      </button>
                    </div>
                  </div>
                  <div className="max-h-36 overflow-y-auto rounded-lg border border-blue-200 bg-white text-[11px]">
                    <table className="w-full text-left">
                      <thead className="bg-slate-50 text-slate-600">
                        <tr>
                          <th className="px-3 py-1.5">STT</th>
                          <th className="px-3 py-1.5">Mã HS</th>
                          <th className="px-3 py-1.5">SBD</th>
                          <th className="px-3 py-1.5">Họ và tên</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pendingImport.slice(0, 8).map((r, i) => (
                          <tr key={i}>
                            <td className="px-3 py-1 font-mono">{r.orderIndex}</td>
                            <td className="px-3 py-1 font-mono">{r.studentCode || '—'}</td>
                            <td className="px-3 py-1 font-mono">{r.sbd}</td>
                            <td className="px-3 py-1 font-medium">{r.fullName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {pendingImport.length > 8 && (
                      <p className="px-3 py-1 text-slate-500">... và {pendingImport.length - 8} học sinh khác.</p>
                    )}
                  </div>
                </div>
              )}

              {/* Manual add student form */}
              <form
                onSubmit={handleAddStudent}
                className="grid grid-cols-2 gap-2 border-b border-slate-100 bg-slate-50/60 p-4 sm:grid-cols-12"
              >
                <input
                  value={newStuOrder}
                  onChange={(e) => setNewStuOrder(e.target.value.replace(/\D/g, '').slice(0, 3))}
                  placeholder="STT"
                  type="text"
                  inputMode="numeric"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs sm:col-span-1"
                />
                <input
                  value={newStuCode}
                  onChange={(e) => setNewStuCode(e.target.value)}
                  placeholder="Mã HS"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs sm:col-span-2"
                />
                <input
                  value={newStuSbd}
                  onChange={(e) => setNewStuSbd(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="SBD (số)"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs sm:col-span-2"
                />
                <input
                  value={newStuName}
                  onChange={(e) => setNewStuName(e.target.value)}
                  placeholder="Họ và tên học sinh"
                  required
                  className="col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-3"
                />
                <input
                  value={newStuDob}
                  onChange={(e) => setNewStuDob(e.target.value)}
                  placeholder="Ngày sinh"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs sm:col-span-2"
                />
                <input
                  value={newStuRoom}
                  onChange={(e) => setNewStuRoom(e.target.value)}
                  placeholder="Phòng"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs sm:col-span-1"
                />
                <button
                  type="submit"
                  disabled={busy}
                  title="Thêm học sinh"
                  className="col-span-2 flex min-h-[36px] items-center justify-center gap-1 rounded-lg bg-[#0F2744] px-2 py-2 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 sm:col-span-1 cursor-pointer"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span className="sm:hidden">Thêm học sinh</span>
                </button>
              </form>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3.5 py-2.5 font-semibold">STT</th>
                      <th className="px-3.5 py-2.5 font-semibold">Mã HS</th>
                      <th className="px-3.5 py-2.5 font-semibold">SBD</th>
                      <th className="px-3.5 py-2.5 font-semibold">Họ và tên</th>
                      <th className="px-3.5 py-2.5 font-semibold">Ngày sinh</th>
                      <th className="px-3.5 py-2.5 font-semibold">Phòng</th>
                      <th className="px-3.5 py-2.5 text-right font-semibold">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {students.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                          Chưa có danh sách học sinh. Hãy thêm thủ công ở trên hoặc nhấn <strong>Import CSV / Excel</strong>.
                        </td>
                      </tr>
                    ) : (
                      students.map((st, idx) => (
                        <tr key={st.id} className="hover:bg-slate-50">
                          <td className="px-3.5 py-2.5 font-mono text-slate-500 tabular-nums">
                            {st.orderIndex ?? idx + 1}
                          </td>
                          <td className="px-3.5 py-2.5 font-mono text-slate-700">{st.studentCode || '—'}</td>
                          <td className="px-3.5 py-2.5 font-mono font-semibold text-[#0F2744] tabular-nums">
                            {st.sbd}
                          </td>
                          <td className="px-3.5 py-2.5 font-medium text-slate-900">{st.fullName}</td>
                          <td className="px-3.5 py-2.5 text-slate-500 tabular-nums">{st.dateOfBirth || '—'}</td>
                          <td className="px-3.5 py-2.5 text-slate-500">{st.room || '—'}</td>
                          <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              aria-label={`Sửa học sinh ${st.fullName}`}
                              onClick={() => setEditingStudent(st)}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                            >
                              <PencilLine className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Xóa học sinh ${st.fullName}`}
                              onClick={() => onDeleteStudent(activeClass.id, st.id)}
                              className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Edit Class Modal */}
      {editingClass && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Chỉnh sửa lớp học"
        >
          <form
            onSubmit={handleConfirmEditClass}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Sửa thông tin lớp</h3>
              <button
                type="button"
                onClick={() => setEditingClass(null)}
                aria-label="Đóng"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Tên lớp</label>
              <input
                value={editingClass.name}
                onChange={(e) => setEditingClass({ ...editingClass, name: e.target.value })}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F2744] focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Khối</label>
                <input
                  value={editingClass.grade}
                  onChange={(e) => setEditingClass({ ...editingClass, grade: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Sĩ số</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={editingClass.studentCount}
                  onChange={(e) => setEditingClass({ ...editingClass, studentCount: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Năm học</label>
                <input
                  value={editingClass.schoolYear}
                  onChange={(e) => setEditingClass({ ...editingClass, schoolYear: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingClass(null)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-4 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[38px] rounded-lg bg-[#0F2744] px-5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
              >
                Lưu thay đổi
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Student Modal */}
      {editingStudent && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Chỉnh sửa thông tin học sinh"
        >
          <form
            onSubmit={handleConfirmEditStudent}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Sửa thông tin học sinh</h3>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                aria-label="Đóng"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">STT</label>
                <input
                  type="number"
                  min={1}
                  value={editingStudent.orderIndex ?? 1}
                  onChange={(e) => setEditingStudent({ ...editingStudent, orderIndex: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Mã HS</label>
                <input
                  value={editingStudent.studentCode || ''}
                  onChange={(e) => setEditingStudent({ ...editingStudent, studentCode: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">SBD</label>
                <input
                  value={editingStudent.sbd}
                  onChange={(e) =>
                    setEditingStudent({ ...editingStudent, sbd: e.target.value.replace(/\D/g, '').slice(0, 12) })
                  }
                  required
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm tabular-nums"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Họ và tên</label>
              <input
                value={editingStudent.fullName}
                onChange={(e) => setEditingStudent({ ...editingStudent, fullName: e.target.value })}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Ngày sinh</label>
                <input
                  value={editingStudent.dateOfBirth || ''}
                  onChange={(e) => setEditingStudent({ ...editingStudent, dateOfBirth: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Phòng thi</label>
                <input
                  value={editingStudent.room || ''}
                  onChange={(e) => setEditingStudent({ ...editingStudent, room: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-4 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[38px] rounded-lg bg-[#0F2744] px-5 py-1.5 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
              >
                Lưu thay đổi
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
