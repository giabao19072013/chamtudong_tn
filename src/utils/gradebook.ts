import type { ClassRoom, Exam, Student, Submission } from '../types/models';

export type AcademicRank = 'Xuất sắc' | 'Giỏi' | 'Khá' | 'Đạt' | 'Chưa đạt' | 'Chưa có điểm';

export interface GradebookCell {
  examId: string;
  submission: Submission | null;
  normalizedScore: number | null; // 0..10 scale
  status: 'graded' | 'missing';
}

export interface GradebookRow {
  student: Student;
  orderIndex: number;
  cells: Record<string, GradebookCell>;
  gradedCount: number;
  averageScore10: number | null;
  rank: AcademicRank;
}

export interface GradebookMatrix {
  classRoom: ClassRoom;
  exams: Exam[];
  rows: GradebookRow[];
  classAverage10: number | null;
  gradedTotalCells: number;
  expectedTotalCells: number;
}

export function classifyAverageScore(avg10: number | null): AcademicRank {
  if (avg10 === null || Number.isNaN(avg10)) return 'Chưa có điểm';
  if (avg10 >= 9.0) return 'Xuất sắc';
  if (avg10 >= 8.0) return 'Giỏi';
  if (avg10 >= 6.5) return 'Khá';
  if (avg10 >= 5.0) return 'Đạt';
  return 'Chưa đạt';
}

export function normalizeScoreTo10(score: number, maxScore: number): number {
  if (!maxScore || maxScore <= 0) return Math.round(score * 100) / 100;
  return Math.round(((score / maxScore) * 10) * 100) / 100;
}

/**
 * Matches a submission to a student row by studentId first, then studentCode, then SBD.
 */
export function matchSubmissionToStudent(
  student: Student,
  submissions: Submission[],
  examId: string,
  classId: string
): Submission | null {
  const candidates = submissions.filter(
    (s) => s.examId === examId && (!s.classId || s.classId === classId)
  );
  // 1. Strict ID match
  const byId = candidates.find((s) => s.studentId && s.studentId === student.id);
  if (byId) return byId;
  // 2. Student code match
  if (student.studentCode) {
    const code = student.studentCode.trim().toLowerCase();
    const byCode = candidates.find((s) => s.studentCode && s.studentCode.trim().toLowerCase() === code);
    if (byCode) return byCode;
  }
  // 3. SBD match
  if (student.sbd) {
    const sbd = student.sbd.trim();
    const bySbd = candidates.find((s) => s.studentSbd && s.studentSbd.trim() === sbd);
    if (bySbd) return bySbd;
  }
  return null;
}

/**
 * Builds the class gradebook matrix (rows = students, columns = exams).
 */
export function buildGradebookMatrix(
  classRoom: ClassRoom,
  students: Student[],
  exams: Exam[],
  submissions: Submission[]
): GradebookMatrix {
  const orderedStudents = [...students].sort((a, b) => {
    const oa = a.orderIndex ?? Number.MAX_SAFE_INTEGER;
    const ob = b.orderIndex ?? Number.MAX_SAFE_INTEGER;
    if (oa !== ob) return oa - ob;
    return a.sbd.localeCompare(b.sbd);
  });

  let sumAvg = 0;
  let countStudentsWithScore = 0;
  let gradedTotalCells = 0;

  const rows: GradebookRow[] = orderedStudents.map((student, idx) => {
    const cells: Record<string, GradebookCell> = {};
    let rowSum = 0;
    let gradedCount = 0;

    for (const exam of exams) {
      const sub = matchSubmissionToStudent(student, submissions, exam.id, classRoom.id);
      if (sub) {
        const norm = normalizeScoreTo10(sub.score, sub.maxScore);
        cells[exam.id] = { examId: exam.id, submission: sub, normalizedScore: norm, status: 'graded' };
        rowSum += norm;
        gradedCount += 1;
        gradedTotalCells += 1;
      } else {
        cells[exam.id] = { examId: exam.id, submission: null, normalizedScore: null, status: 'missing' };
      }
    }

    const averageScore10 = gradedCount > 0 ? Math.round((rowSum / gradedCount) * 100) / 100 : null;
    if (averageScore10 !== null) {
      sumAvg += averageScore10;
      countStudentsWithScore += 1;
    }

    return {
      student,
      orderIndex: student.orderIndex ?? idx + 1,
      cells,
      gradedCount,
      averageScore10,
      rank: classifyAverageScore(averageScore10),
    };
  });

  return {
    classRoom,
    exams,
    rows,
    classAverage10: countStudentsWithScore > 0 ? Math.round((sumAvg / countStudentsWithScore) * 100) / 100 : null,
    gradedTotalCells,
    expectedTotalCells: orderedStudents.length * exams.length,
  };
}

export interface ParsedStudentRow {
  studentCode: string;
  sbd: string;
  fullName: string;
  dateOfBirth?: string;
  room?: string;
  orderIndex: number;
}

/**
 * Normalizes raw table rows parsed from CSV/Excel sheets into Student entries.
 * Auto-detects Vietnamese or English column headers (Mã HS, Họ tên, SBD, STT, Ngày sinh, Phòng).
 */
export function normalizeImportedStudentRows(rawRows: Array<Record<string, unknown>>): ParsedStudentRow[] {
  const result: ParsedStudentRow[] = [];

  const pick = (row: Record<string, unknown>, aliases: string[]): string => {
    const normalizedEntries = Object.entries(row).map(([k, v]) => [
      k
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ''),
      v,
    ] as const);
    for (const alias of aliases) {
      const hit = normalizedEntries.find(([nk, v]) => nk === alias && v !== undefined && v !== null && String(v).trim() !== '');
      if (hit) return String(hit[1]).trim();
    }
    return '';
  };

  rawRows.forEach((row, idx) => {
    const fullName = pick(row, ['hoten', 'hovaten', 'tenhs', 'fullname', 'hocsinh', 'ten', 'name']);
    if (!fullName) return;

    const studentCode = pick(row, ['mahs', 'mahocsinh', 'studentcode', 'masv', 'code', 'id']);
    const rawSbd = pick(row, ['sbd', 'sobaodanh', 'stt', 'index', 'so']);
    const digitsOnly = rawSbd.replace(/\D/g, '');
    const sbd = (digitsOnly || String(idx + 1)).slice(-12);
    const dateOfBirth = pick(row, ['ngaysinh', 'dob', 'dateofbirth', 'ns']);
    const room = pick(row, ['phong', 'phongthi', 'room']);
    const orderRaw = pick(row, ['stt', 'thutu', 'order', 'index']);
    const orderIndex = Number(orderRaw) > 0 ? Math.floor(Number(orderRaw)) : idx + 1;

    result.push({
      studentCode: studentCode.slice(0, 30),
      sbd,
      fullName: fullName.slice(0, 120),
      dateOfBirth: dateOfBirth ? dateOfBirth.slice(0, 20) : undefined,
      room: room ? room.slice(0, 30) : undefined,
      orderIndex,
    });
  });

  return result;
}
