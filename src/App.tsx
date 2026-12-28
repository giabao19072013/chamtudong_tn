import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  Camera,
  FileEdit,
  FileOutput,
  FileSpreadsheet,
  LayoutDashboard,
  LogOut,
  ShieldCheck,
  Table2,
  Users,
} from 'lucide-react';
import { auth, googleProvider, testConnection, type ConnectionCheckResult } from './firebase/config';
import {
  createSubmission,
  deleteClassRoom,
  deleteQuestion,
  deleteStudent,
  deleteSubmission,
  ensureTeacherProfile,
  importStudentsBatch,
  listAuditLogs,
  listClasses,
  listExams,
  listOmrTemplates,
  listQuestions,
  listStudents,
  listSubmissions,
  listVariants,
  makeId,
  saveClassRoom,
  saveExam,
  saveOmrTemplate,
  saveQuestion,
  saveStudent,
  saveVariantsBatch,
  updateSubmissionWithAudit,
  updateTeacherProfile,
} from './firebase/service';
import type {
  AuditLog,
  ClassRoom,
  Exam,
  ExamVariant,
  OmrTemplate,
  Question,
  Student,
  Submission,
  SubmissionAnswers,
  TeacherProfile,
} from './types/models';
import { buildTemplateCode } from './utils/examShuffle';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FirebaseGate } from './components/FirebaseGate';
import { OfflineIndicator, PWAInstallButton } from './components/PWAControls';
import { DashboardView, type NavTab } from './components/DashboardView';
import { ExamEditorView } from './components/ExamEditorView';
import { PdfExportView } from './components/PdfExportView';
import { ScannerView } from './components/ScannerView';
import { GradebookView } from './components/GradebookView';
import { ReportsView } from './components/ReportsView';
import { ClassesView } from './components/ClassesView';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Tổng quan', shortLabel: 'Tổng quan', icon: LayoutDashboard },
  { id: 'classes', label: 'Lớp học & Sĩ số', shortLabel: 'Lớp học', icon: Users },
  { id: 'editor', label: 'Soạn đề & AI', shortLabel: 'Soạn đề', icon: FileEdit },
  { id: 'pdf', label: 'Xuất PDF chuẩn', shortLabel: 'Xuất PDF', icon: FileOutput },
  { id: 'scanner', label: 'Quét OMR', shortLabel: 'Quét OMR', icon: Camera },
  { id: 'gradebook', label: 'Bảng điểm lớp', shortLabel: 'Bảng điểm', icon: Table2 },
  { id: 'reports', label: 'Báo cáo & Sửa điểm', shortLabel: 'Báo cáo', icon: FileSpreadsheet },
];

const MOBILE_NAV = [
  NAV_ITEMS[0], // Tổng quan
  NAV_ITEMS[1], // Lớp học
  NAV_ITEMS[4], // Quét OMR
  NAV_ITEMS[5], // Bảng điểm
  NAV_ITEMS[6], // Báo cáo
];

function sortStudents(list: Student[]): Student[] {
  return [...list].sort((a, b) => {
    const oa = a.orderIndex ?? Number.MAX_SAFE_INTEGER;
    const ob = b.orderIndex ?? Number.MAX_SAFE_INTEGER;
    if (oa !== ob) return oa - ob;
    return a.sbd.localeCompare(b.sbd);
  });
}

function MainApp() {
  const [connection, setConnection] = useState<ConnectionCheckResult>({ status: 'checking', latencyMs: 0 });
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<TeacherProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [exams, setExams] = useState<Exam[]>([]);
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [templates, setTemplates] = useState<OmrTemplate[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [variants, setVariants] = useState<ExamVariant[]>([]);
  const [studentsByClass, setStudentsByClass] = useState<Record<string, Student[]>>({});
  const [dataLoading, setDataLoading] = useState(false);

  // Step 1 (Firebase-First): Verify live Firestore reachability on startup
  const checkDb = useCallback(async () => {
    setConnection({ status: 'checking', latencyMs: 0 });
    const res = await testConnection();
    setConnection(res);
  }, []);

  useEffect(() => {
    checkDb();
  }, [checkDb]);

  // Step 2: Subscribe to Firebase Auth
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const loadWorkspace = useCallback(async (currentUser: User) => {
    setDataLoading(true);
    try {
      const [teacherProfile, tplList, examList, clsList, subList, logList] = await Promise.all([
        ensureTeacherProfile(currentUser),
        listOmrTemplates(currentUser.uid),
        listExams(currentUser.uid),
        listClasses(currentUser.uid),
        listSubmissions(currentUser.uid),
        listAuditLogs(currentUser.uid),
      ]);
      setProfile(teacherProfile);
      setTemplates(tplList);
      setExams(examList);
      setClasses(clsList);
      setSubmissions(subList);
      setAuditLogs(logList);
      setSelectedExamId((prev) => (prev && examList.some((e) => e.id === prev) ? prev : examList[0]?.id || null));

      // Preload student rosters so QR auto-matching & Gradebook matrix work immediately
      if (clsList.length > 0) {
        const entries = await Promise.all(
          clsList.map(async (cls) => {
            const roster = await listStudents(cls.id, currentUser.uid);
            return [cls.id, roster] as const;
          })
        );
        setStudentsByClass(Object.fromEntries(entries));
      } else {
        setStudentsByClass({});
      }
    } finally {
      setDataLoading(false);
    }
  }, []);

  useEffect(() => {
    if (connection.status === 'connected' && authReady && user) {
      loadWorkspace(user);
    }
  }, [connection.status, authReady, user, loadWorkspace]);

  // Load questions and variants whenever selectedExamId changes
  useEffect(() => {
    if (!user || !selectedExamId || connection.status !== 'connected') {
      setQuestions([]);
      setVariants([]);
      return;
    }
    let cancelled = false;
    Promise.all([listQuestions(selectedExamId, user.uid), listVariants(selectedExamId, user.uid)]).then(
      ([qList, vList]) => {
        if (!cancelled) {
          setQuestions(qList);
          setVariants(vList);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [user, selectedExamId, connection.status]);

  const handleSignIn = async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAuthError(`Đăng nhập thất bại: ${msg}`);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setExams([]);
    setClasses([]);
    setTemplates([]);
    setSubmissions([]);
    setAuditLogs([]);
    setQuestions([]);
    setVariants([]);
    setStudentsByClass({});
    setSelectedExamId(null);
    setProfile(null);
  };

  const selectedExam = exams.find((e) => e.id === selectedExamId) || null;

  const handleUpdateProfile = async (updates: { displayName: string; schoolName: string; department: string }) => {
    if (!user) return;
    await updateTeacherProfile(user.uid, updates);
    setProfile((prev) => (prev ? { ...prev, ...updates } : prev));
  };

  const handleCreateNewExam = async () => {
    if (!user) return;
    const id = makeId('ex');
    const newExam: Omit<Exam, 'createdAt' | 'updatedAt'> = {
      id,
      ownerId: user.uid,
      title: 'Đề kiểm tra mới',
      subject: '',
      grade: classes[0]?.grade || '12',
      durationMinutes: 45,
      schoolName: profile?.schoolName || '',
      department: profile?.department || '',
      academicYear: '2026–2027',
      examCodeLabel: `EX${String(exams.length + 1).padStart(2, '0')}`,
      variantCount: 2,
      classId: classes[0]?.id || '',
      status: 'draft',
      mcCount: 0,
      tfCount: 0,
      saCount: 0,
      mcPoint: 0.25,
      tfPoint: 1.0,
      saPoint: 0.5,
      totalPoints: 0,
    };
    await saveExam(newExam, true);
    setExams((prev) => [newExam, ...prev]);
    setSelectedExamId(id);
    setActiveTab('editor');
  };

  const handleSaveExam = async (examData: Omit<Exam, 'createdAt' | 'updatedAt'>, isNew: boolean) => {
    await saveExam(examData, isNew);
    setExams((prev) => (isNew ? [examData, ...prev] : prev.map((e) => (e.id === examData.id ? examData : e))));
  };

  const handleSaveQuestion = async (
    examId: string,
    q: Omit<Question, 'createdAt' | 'updatedAt'>,
    isNew: boolean
  ) => {
    await saveQuestion(examId, q, isNew);
    setQuestions((prev) => {
      const next = isNew ? [...prev, q] : prev.map((x) => (x.id === q.id ? q : x));
      return next.sort((a, b) => a.order - b.order);
    });
  };

  const handleDeleteQuestion = async (examId: string, qId: string) => {
    await deleteQuestion(examId, qId);
    setQuestions((prev) => prev.filter((q) => q.id !== qId));
  };

  const handleSaveVariants = async (examId: string, nextVariants: Omit<ExamVariant, 'createdAt'>[]) => {
    await saveVariantsBatch(examId, nextVariants);
    setVariants(nextVariants);
  };

  const handleEnsureTemplateForExam = async (mc: number, tf: number, sa: number) => {
    if (!user) return;
    const code = buildTemplateCode(mc, tf, sa);
    if (templates.some((t) => t.code === code)) return;
    const tpl: Omit<OmrTemplate, 'createdAt'> = {
      id: makeId('tpl'),
      ownerId: user.uid,
      code,
      name: `Phiếu động tự sinh (${mc} TN + ${tf} Đ/S${sa > 0 ? ` + ${sa} TLN` : ''})`,
      mcCount: mc,
      tfCount: tf,
      saCount: sa,
      paperSize: 'A4',
      marginMm: 5,
      isSeed: false,
    };
    await saveOmrTemplate(tpl);
    setTemplates((prev) => [...prev, tpl]);
  };

  const handleLoadStudents = useCallback(
    async (classId: string) => {
      if (!user || !classId) return;
      const list = await listStudents(classId, user.uid);
      setStudentsByClass((prev) => ({ ...prev, [classId]: list }));
    },
    [user]
  );

  const handleSaveClass = async (cls: Omit<ClassRoom, 'createdAt' | 'updatedAt'>, isNew: boolean) => {
    await saveClassRoom(cls, isNew);
    setClasses((prev) => (isNew ? [...prev, cls] : prev.map((c) => (c.id === cls.id ? cls : c))));
  };

  const handleDeleteClass = async (classId: string) => {
    await deleteClassRoom(classId);
    setClasses((prev) => prev.filter((c) => c.id !== classId));
    setStudentsByClass((prev) => {
      const next = { ...prev };
      delete next[classId];
      return next;
    });
  };

  const handleSaveStudent = async (
    classId: string,
    stu: Omit<Student, 'createdAt'>,
    isNew = true
  ) => {
    await saveStudent(classId, stu, isNew);
    setStudentsByClass((prev) => {
      const current = prev[classId] || [];
      const updated = isNew
        ? [...current, stu]
        : current.map((s) => (s.id === stu.id ? stu : s));
      return { ...prev, [classId]: sortStudents(updated) };
    });
  };

  const handleImportStudents = async (classId: string, batch: Omit<Student, 'createdAt'>[]) => {
    await importStudentsBatch(classId, batch);
    setStudentsByClass((prev) => ({
      ...prev,
      [classId]: sortStudents([...(prev[classId] || []), ...batch]),
    }));
  };

  const handleDeleteStudent = async (classId: string, studentId: string) => {
    await deleteStudent(classId, studentId);
    setStudentsByClass((prev) => ({
      ...prev,
      [classId]: (prev[classId] || []).filter((s) => s.id !== studentId),
    }));
  };

  const handleSaveSubmission = async (sub: Omit<Submission, 'scannedAt' | 'updatedAt'>) => {
    await createSubmission(sub);
    setSubmissions((prev) => [sub, ...prev]);
  };

  const handleOverrideSubmission = async (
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
  ) => {
    await updateSubmissionWithAudit(submission, updates, audit);
    setSubmissions((prev) => prev.map((s) => (s.id === submission.id ? { ...s, ...updates } : s)));
    setAuditLogs((prev) => [audit, ...prev]);
  };

  const handleDeleteSubmission = async (id: string) => {
    await deleteSubmission(id);
    setSubmissions((prev) => prev.filter((s) => s.id !== id));
  };

  // Block workspace until Firebase Firestore is verified connected AND user is signed in
  if (connection.status !== 'connected' || !authReady || !user) {
    return (
      <>
        <FirebaseGate
          connection={connection}
          onRetry={checkDb}
          onSignIn={handleSignIn}
          authLoading={authLoading}
          authError={authError}
        />
        <OfflineIndicator />
      </>
    );
  }

  return (
    <div className="flex min-h-screen bg-[#F8FAFC]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-60 lg:flex-col lg:border-r lg:border-slate-200 lg:bg-white">
        <div className="flex h-14 items-center gap-2.5 border-b border-slate-200 px-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F2744] text-white">
            <ShieldCheck className="h-4.5 w-4.5" />
          </div>
          <span className="text-base font-bold tracking-tight text-[#0F2744] whitespace-nowrap">KhảoThí AI</span>
        </div>

        <nav aria-label="Điều hướng chính" className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full min-h-[42px] items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0F2744] text-white'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-3 space-y-2.5">
          <div className="px-2">
            <p className="truncate text-xs font-semibold text-slate-900">{profile?.displayName || user.displayName}</p>
            <p className="truncate text-[11px] text-slate-500">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="flex w-full min-h-[38px] items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Đăng xuất</span>
          </button>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex flex-1 flex-col lg:pl-60">
        {/* Top Bar (strictly compact for mobile <= 52px) */}
        <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-xs sm:px-6 lg:h-14">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="text-base font-bold tracking-tight text-[#0F2744] lg:hidden whitespace-nowrap">
              KhảoThí AI
            </span>
            {exams.length > 0 && (
              <select
                aria-label="Chọn đề thi đang làm việc"
                value={selectedExamId || ''}
                onChange={(e) => setSelectedExamId(e.target.value)}
                className="hidden sm:block max-w-[280px] truncate rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-[#0F2744] focus:outline-none"
              >
                {exams.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title} {e.subject ? `(${e.subject})` : ''}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Đăng xuất"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 lg:hidden cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Main View */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 pb-20 sm:px-6 lg:py-7 lg:pb-10">
          {exams.length > 0 && activeTab !== 'classes' && activeTab !== 'gradebook' && (
            <div className="mb-4 sm:hidden">
              <label htmlFor="mobile-exam-select" className="mb-1 block text-[11px] font-medium text-slate-500">
                Đề thi đang chọn
              </label>
              <select
                id="mobile-exam-select"
                value={selectedExamId || ''}
                onChange={(e) => setSelectedExamId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
              >
                {exams.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title} {e.subject ? `(${e.subject})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {dataLoading ? (
            <div className="space-y-4">
              <div className="h-10 w-64 animate-pulse rounded-lg bg-slate-200" />
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-24 animate-pulse rounded-xl bg-slate-200" />
                ))}
              </div>
            </div>
          ) : activeTab === 'dashboard' ? (
            <DashboardView
              exams={exams}
              classes={classes}
              templates={templates}
              submissions={submissions}
              selectedExamId={selectedExamId}
              onSelectExam={setSelectedExamId}
              onNavigate={setActiveTab}
              onCreateNewExam={handleCreateNewExam}
              profile={profile}
              onUpdateProfile={handleUpdateProfile}
            />
          ) : activeTab === 'classes' ? (
            <ClassesView
              ownerId={user.uid}
              classes={classes}
              studentsByClass={studentsByClass}
              onLoadStudents={handleLoadStudents}
              onSaveClass={handleSaveClass}
              onDeleteClass={handleDeleteClass}
              onSaveStudent={handleSaveStudent}
              onImportStudents={handleImportStudents}
              onDeleteStudent={handleDeleteStudent}
            />
          ) : activeTab === 'editor' ? (
            <ExamEditorView
              ownerId={user.uid}
              exam={selectedExam}
              questions={questions}
              variants={variants}
              classes={classes}
              onSaveExam={handleSaveExam}
              onSaveQuestion={handleSaveQuestion}
              onDeleteQuestion={handleDeleteQuestion}
              onSaveVariants={handleSaveVariants}
              onEnsureTemplateForExam={handleEnsureTemplateForExam}
            />
          ) : activeTab === 'pdf' ? (
            <PdfExportView
              exam={selectedExam}
              questions={questions}
              variants={variants}
              classes={classes}
              studentsByClass={studentsByClass}
              onLoadStudents={handleLoadStudents}
            />
          ) : activeTab === 'scanner' ? (
            <ScannerView
              ownerId={user.uid}
              exam={selectedExam}
              variants={variants}
              classes={classes}
              studentsByClass={studentsByClass}
              onLoadStudents={handleLoadStudents}
              onSaveSubmission={handleSaveSubmission}
            />
          ) : activeTab === 'gradebook' ? (
            <GradebookView
              classes={classes}
              studentsByClass={studentsByClass}
              exams={exams}
              submissions={submissions}
              onLoadStudents={handleLoadStudents}
              onOpenExamReport={(examId) => {
                setSelectedExamId(examId);
                setActiveTab('reports');
              }}
            />
          ) : (
            <ReportsView
              ownerId={user.uid}
              teacherName={profile?.displayName || user.displayName || 'Giáo viên'}
              exam={selectedExam}
              variants={variants}
              submissions={submissions}
              auditLogs={auditLogs}
              onOverrideSubmission={handleOverrideSubmission}
              onDeleteSubmission={handleDeleteSubmission}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Thumb-Zone Tab Bar (56px — combined with 52px top bar = 108px < 15% of 844px) */}
      <nav
        aria-label="Điều hướng di động"
        className="fixed bottom-0 left-0 right-0 z-40 grid h-14 grid-cols-5 items-center border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe lg:hidden"
      >
        {MOBILE_NAV.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-medium cursor-pointer ${
                active ? 'text-[#0F2744] font-semibold' : 'text-slate-500'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span className="truncate">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
    </ErrorBoundary>
  );
}
