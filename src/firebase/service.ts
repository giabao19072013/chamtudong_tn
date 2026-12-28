import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from './config';
import { handleFirestoreError, OperationType } from './errors';
import type {
  AuditLog,
  ClassRoom,
  Exam,
  ExamVariant,
  OmrTemplate,
  Question,
  Student,
  Submission,
  TeacherProfile,
} from '../types/models';

export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '');
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined && value !== null) {
      clean[key] = value;
    }
  }
  return clean;
}

function sanitizeQuestion(question: Omit<Question, 'createdAt' | 'updatedAt'>): Record<string, unknown> {
  const type = question.type === 'tf' || question.type === 'sa' ? question.type : 'mc';
  const difficulty =
    question.difficulty === 'nhan_biet' || question.difficulty === 'van_dung'
      ? question.difficulty
      : 'thong_hieu';
  const stem = String(question.stem ?? '').trim().slice(0, 8000);
  const order = Math.max(0, Math.min(500, Math.floor(Number(question.order) || 0)));
  const pointsRaw = Number(question.points);
  const points = Number.isFinite(pointsRaw) ? Math.max(0, Math.min(20, pointsRaw)) : type === 'tf' ? 1 : type === 'sa' ? 0.5 : 0.25;

  const out: Record<string, unknown> = {
    id: question.id,
    ownerId: question.ownerId,
    order,
    type,
    difficulty,
    stem: stem || '(Nội dung câu hỏi)',
    points,
  };

  if (Array.isArray(question.options)) {
    out.options = question.options.slice(0, 6).map((opt) => String(opt ?? '').slice(0, 1000));
  }
  if (typeof question.correctOption === 'string' && question.correctOption.trim()) {
    const cleanOpt = question.correctOption.trim().toUpperCase().replace(/[^ABCD]/g, '').slice(0, 4);
    if (cleanOpt) out.correctOption = cleanOpt;
  }
  if (Array.isArray(question.tfStatements)) {
    const validKeys = ['a', 'b', 'c', 'd'];
    out.tfStatements = question.tfStatements.slice(0, 6).map((st, idx) => ({
      key: validKeys.includes(st?.key) ? st.key : validKeys[idx % 4],
      text: String(st?.text ?? '').slice(0, 2000),
      isTrue: Boolean(st?.isTrue),
    }));
  }
  if (typeof question.shortAnswer === 'string') {
    out.shortAnswer = question.shortAnswer.trim().slice(0, 120);
  }
  if (question.table && typeof question.table === 'object' && !Array.isArray(question.table)) {
    out.table = question.table;
  }
  if (question.chart && typeof question.chart === 'object' && !Array.isArray(question.chart)) {
    out.chart = question.chart;
  }
  if (typeof question.imageUrl === 'string' && question.imageUrl.length > 0 && question.imageUrl.length <= 120000) {
    out.imageUrl = question.imageUrl;
  }
  if (typeof question.explanation === 'string' && question.explanation.trim()) {
    out.explanation = question.explanation.trim().slice(0, 4000);
  }

  return out;
}

// ---------- Teacher Profile ----------
export async function ensureTeacherProfile(user: User): Promise<TeacherProfile> {
  const path = `teachers/${user.uid}`;
  try {
    const ref = doc(db, 'teachers', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as TeacherProfile;
    }
    const profile: TeacherProfile = {
      uid: user.uid,
      displayName: (user.displayName || 'Giáo viên').slice(0, 120),
      email: (user.email || '').slice(0, 180),
      schoolName: '',
      department: '',
      role: 'teacher',
    };
    await setDoc(ref, {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return profile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateTeacherProfile(
  uid: string,
  updates: { displayName: string; schoolName: string; department: string }
): Promise<void> {
  const path = `teachers/${uid}`;
  try {
    await updateDoc(doc(db, 'teachers', uid), {
      displayName: updates.displayName.slice(0, 120),
      schoolName: updates.schoolName.slice(0, 180),
      department: updates.department.slice(0, 120),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------- OMR Template Bank ----------
export async function listOmrTemplates(ownerId: string): Promise<OmrTemplate[]> {
  const path = 'omr_templates';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as OmrTemplate);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveOmrTemplate(template: Omit<OmrTemplate, 'createdAt'>): Promise<void> {
  const path = `omr_templates/${template.id}`;
  try {
    await setDoc(doc(db, 'omr_templates', template.id), {
      ...template,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ---------- Classes & Students ----------
export async function listClasses(ownerId: string): Promise<ClassRoom[]> {
  const path = 'classes';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as ClassRoom);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveClassRoom(
  classRoom: Omit<ClassRoom, 'createdAt' | 'updatedAt'>,
  isNew = true
): Promise<void> {
  const path = `classes/${classRoom.id}`;
  try {
    if (isNew) {
      await setDoc(doc(db, 'classes', classRoom.id), {
        ...classRoom,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'classes', classRoom.id), {
        name: classRoom.name.slice(0, 60),
        grade: classRoom.grade.slice(0, 20),
        schoolYear: classRoom.schoolYear.slice(0, 30),
        studentCount: Math.max(0, Math.min(500, classRoom.studentCount)),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteClassRoom(classId: string): Promise<void> {
  const path = `classes/${classId}`;
  try {
    await deleteDoc(doc(db, 'classes', classId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listStudents(classId: string, ownerId: string): Promise<Student[]> {
  const path = `classes/${classId}/students`;
  try {
    const q = query(collection(db, 'classes', classId, 'students'), where('ownerId', '==', ownerId), limit(250));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as Student)
      .sort((a, b) => {
        const oa = a.orderIndex ?? Number.MAX_SAFE_INTEGER;
        const ob = b.orderIndex ?? Number.MAX_SAFE_INTEGER;
        if (oa !== ob) return oa - ob;
        return a.sbd.localeCompare(b.sbd);
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveStudent(
  classId: string,
  student: Omit<Student, 'createdAt'>,
  isNew = true
): Promise<void> {
  const path = `classes/${classId}/students/${student.id}`;
  try {
    const clean = stripUndefined(student as unknown as Record<string, unknown>);
    if (isNew) {
      await setDoc(doc(db, 'classes', classId, 'students', student.id), {
        ...clean,
        createdAt: serverTimestamp(),
      });
    } else {
      const { id: _id, ownerId: _o, createdAt: _c, ...rest } = clean;
      await updateDoc(doc(db, 'classes', classId, 'students', student.id), rest);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function importStudentsBatch(
  classId: string,
  students: Omit<Student, 'createdAt'>[]
): Promise<void> {
  const path = `classes/${classId}/students`;
  try {
    // Firestore batch limit is 500 writes; chunk safely at 200
    for (let i = 0; i < students.length; i += 200) {
      const chunk = students.slice(i, i + 200);
      const batch = writeBatch(db);
      for (const st of chunk) {
        batch.set(doc(db, 'classes', classId, 'students', st.id), {
          ...stripUndefined(st as unknown as Record<string, unknown>),
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteStudent(classId: string, studentId: string): Promise<void> {
  const path = `classes/${classId}/students/${studentId}`;
  try {
    await deleteDoc(doc(db, 'classes', classId, 'students', studentId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------- Exams, Questions & Variants ----------
export async function listExams(ownerId: string): Promise<Exam[]> {
  const path = 'exams';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Exam);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveExam(exam: Omit<Exam, 'createdAt' | 'updatedAt'>, isNew: boolean): Promise<void> {
  const path = `exams/${exam.id}`;
  try {
    if (isNew) {
      await setDoc(doc(db, 'exams', exam.id), {
        ...stripUndefined(exam as unknown as Record<string, unknown>),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const updates = stripUndefined({
        title: exam.title,
        subject: exam.subject,
        grade: exam.grade,
        durationMinutes: exam.durationMinutes,
        schoolName: exam.schoolName,
        department: exam.department,
        academicYear: exam.academicYear,
        examCodeLabel: exam.examCodeLabel,
        variantCount: Math.max(1, Math.min(3, exam.variantCount)),
        classId: exam.classId,
        status: exam.status,
        mcCount: exam.mcCount,
        tfCount: exam.tfCount,
        saCount: exam.saCount,
        mcPoint: exam.mcPoint,
        tfPoint: exam.tfPoint,
        saPoint: exam.saPoint,
        totalPoints: exam.totalPoints,
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'exams', exam.id), updates);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteExam(examId: string): Promise<void> {
  const path = `exams/${examId}`;
  try {
    await deleteDoc(doc(db, 'exams', examId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listQuestions(examId: string, ownerId: string): Promise<Question[]> {
  const path = `exams/${examId}/questions`;
  try {
    const q = query(collection(db, 'exams', examId, 'questions'), where('ownerId', '==', ownerId), limit(200));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as Question)
      .sort((a, b) => a.order - b.order);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveQuestion(
  examId: string,
  question: Omit<Question, 'createdAt' | 'updatedAt'>,
  isNew: boolean
): Promise<void> {
  const path = `exams/${examId}/questions/${question.id}`;
  try {
    const clean = sanitizeQuestion(question);
    if (isNew) {
      await setDoc(doc(db, 'exams', examId, 'questions', question.id), {
        ...clean,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const { id: _id, ownerId: _o, createdAt: _c, ...rest } = clean;
      await updateDoc(doc(db, 'exams', examId, 'questions', question.id), {
        ...rest,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteQuestion(examId: string, questionId: string): Promise<void> {
  const path = `exams/${examId}/questions/${questionId}`;
  try {
    await deleteDoc(doc(db, 'exams', examId, 'questions', questionId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listVariants(examId: string, ownerId: string): Promise<ExamVariant[]> {
  const path = `exams/${examId}/variants`;
  try {
    const q = query(collection(db, 'exams', examId, 'variants'), where('ownerId', '==', ownerId), limit(10));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as ExamVariant)
      .sort((a, b) => a.variantCode.localeCompare(b.variantCode));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveVariantsBatch(
  examId: string,
  variants: Omit<ExamVariant, 'createdAt'>[]
): Promise<void> {
  const path = `exams/${examId}/variants`;
  try {
    const trimmed = variants.slice(0, 3);
    const ownerId = trimmed[0]?.ownerId;
    const existingIds = new Set<string>();
    if (ownerId) {
      const existingSnap = await getDocs(
        query(collection(db, 'exams', examId, 'variants'), where('ownerId', '==', ownerId), limit(10))
      );
      existingSnap.docs.forEach((d) => existingIds.add(d.id));
    }

    const nextIds = new Set(trimmed.map((v) => v.variantCode));
    const batch = writeBatch(db);

    for (const v of trimmed) {
      const ref = doc(db, 'exams', examId, 'variants', v.variantCode);
      if (existingIds.has(v.variantCode)) {
        // Preserve immutable createdAt/ownerId/examId/variantCode to satisfy Firestore update rules
        batch.update(ref, {
          templateId: v.templateId,
          questionOrder: v.questionOrder,
          optionOrders: v.optionOrders,
          answerKey: v.answerKey,
        });
      } else {
        batch.set(ref, {
          ...v,
          createdAt: serverTimestamp(),
        });
      }
    }

    // Remove stale variant docs (e.g. variant 03 when re-shuffling down to 2 variants)
    for (const oldId of existingIds) {
      if (!nextIds.has(oldId)) {
        batch.delete(doc(db, 'exams', examId, 'variants', oldId));
      }
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------- Submissions & Audit Logs ----------
export async function listSubmissions(ownerId: string, examId?: string): Promise<Submission[]> {
  const path = 'submissions';
  try {
    const constraints = examId
      ? [where('ownerId', '==', ownerId), where('examId', '==', examId), limit(300)]
      : [where('ownerId', '==', ownerId), limit(300)];
    const q = query(collection(db, path), ...constraints);
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Submission);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createSubmission(
  submission: Omit<Submission, 'scannedAt' | 'updatedAt'>
): Promise<void> {
  const path = `submissions/${submission.id}`;
  try {
    const clean = stripUndefined(submission as unknown as Record<string, unknown>);
    if (typeof clean.imageDataUrl === 'string' && clean.imageDataUrl.length > 170000) {
      delete clean.imageDataUrl;
    }
    await setDoc(doc(db, 'submissions', submission.id), {
      ...clean,
      scannedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateSubmissionWithAudit(
  submission: Submission,
  updates: {
    answers: Submission['answers'];
    score: number;
    correctCount: number;
    wrongCount: number;
    blankCount: number;
    manualOverrides: number;
    classId?: string;
    studentId?: string;
    studentCode?: string;
    studentName?: string;
    studentSbd?: string;
    className?: string;
  },
  audit: Omit<AuditLog, 'createdAt'>
): Promise<void> {
  const path = `submissions/${submission.id}`;
  try {
    const batch = writeBatch(db);
    const cleanSub = stripUndefined({
      answers: updates.answers,
      score: updates.score,
      correctCount: updates.correctCount,
      wrongCount: updates.wrongCount,
      blankCount: updates.blankCount,
      manualOverrides: updates.manualOverrides,
      classId: updates.classId,
      studentId: updates.studentId,
      studentCode: updates.studentCode,
      studentName: updates.studentName,
      studentSbd: updates.studentSbd,
      className: updates.className,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'submissions', submission.id), cleanSub);
    batch.set(doc(db, 'audit_logs', audit.id), {
      ...stripUndefined(audit as unknown as Record<string, unknown>),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteSubmission(submissionId: string): Promise<void> {
  const path = `submissions/${submissionId}`;
  try {
    await deleteDoc(doc(db, 'submissions', submissionId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listAuditLogs(ownerId: string, submissionId?: string): Promise<AuditLog[]> {
  const path = 'audit_logs';
  try {
    const constraints = submissionId
      ? [where('ownerId', '==', ownerId), where('submissionId', '==', submissionId), limit(100)]
      : [where('ownerId', '==', ownerId), limit(100)];
    const q = query(collection(db, path), ...constraints);
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as AuditLog);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
