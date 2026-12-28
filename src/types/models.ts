export type QuestionType = 'mc' | 'tf' | 'sa';
export type DifficultyLevel = 'nhan_biet' | 'thong_hieu' | 'van_dung';
export type ExamStatus = 'draft' | 'ready' | 'graded';
export type ChartType = 'bar' | 'line' | 'pie';

export interface TableBlock {
  headers: string[];
  rows: string[][];
  caption?: string;
}

export interface ChartDataPoint {
  label: string;
  value: number;
}

export interface ChartBlock {
  type: ChartType;
  title: string;
  unit?: string;
  data: ChartDataPoint[];
}

export interface TFStatement {
  key: 'a' | 'b' | 'c' | 'd';
  text: string;
  isTrue: boolean;
}

export interface Question {
  id: string;
  ownerId: string;
  order: number;
  type: QuestionType;
  difficulty: DifficultyLevel;
  stem: string; // Rich HTML-safe markdown/formatted string (supports **bold**, *italic*, __underline__, ^sup^, ~sub~)
  options?: string[]; // 4 options for MC
  correctOption?: 'A' | 'B' | 'C' | 'D';
  tfStatements?: TFStatement[]; // 4 statements for TF
  shortAnswer?: string; // Numeric/short text answer for SA
  table?: TableBlock;
  chart?: ChartBlock;
  imageUrl?: string; // Data URL or URL
  explanation?: string;
  points: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Exam {
  id: string;
  ownerId: string;
  title: string;
  subject: string;
  grade: string;
  durationMinutes: number;
  schoolName?: string;
  department?: string;
  academicYear?: string;
  examCodeLabel?: string;
  variantCount: number; // 1..3
  classId?: string;
  status: ExamStatus;
  mcCount: number;
  tfCount: number;
  saCount: number;
  mcPoint?: number;
  tfPoint?: number;
  saPoint?: number;
  totalPoints: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AnswerKeyEntry {
  mc: Record<string, 'A' | 'B' | 'C' | 'D'>; // "1" -> "A"
  tf: Record<string, Record<'a' | 'b' | 'c' | 'd', 'Đ' | 'S'>>; // "1" -> { a: "Đ", b: "S", ... }
  sa: Record<string, string>; // "1" -> "4.39"
}

export interface ExamVariant {
  variantCode: string; // "01" | "02" | "03"
  ownerId: string;
  examId: string;
  templateId: string;
  questionOrder: string[]; // Question IDs in shuffled order
  optionOrders: Record<string, number[]>; // questionId -> [0,2,1,3] permutation
  answerKey: AnswerKeyEntry;
  createdAt?: unknown;
}

export interface OmrTemplate {
  id: string;
  ownerId: string;
  code: string; // e.g., TPL-28MC-04TF
  name: string;
  mcCount: number;
  tfCount: number;
  saCount: number;
  paperSize: 'A4';
  marginMm: number; // 5mm
  isSeed: boolean;
  createdAt?: unknown;
}

export interface TeacherProfile {
  uid: string;
  displayName: string;
  email: string;
  schoolName: string;
  department: string;
  role: 'teacher';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ClassRoom {
  id: string;
  ownerId: string;
  name: string;
  grade: string;
  schoolYear: string;
  studentCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Student {
  id: string;
  ownerId: string;
  studentCode?: string;
  orderIndex?: number;
  sbd: string;
  fullName: string;
  dateOfBirth?: string;
  room?: string;
  createdAt?: unknown;
}

export interface SubmissionAnswers {
  mc: Record<string, string>; // "1" -> "A" | "" | "MULTI"
  tf: Record<string, Record<'a' | 'b' | 'c' | 'd', string>>; // "1" -> { a: "Đ" | "S" | "" }
  sa: Record<string, string>; // "1" -> "4.39"
}

export interface Submission {
  id: string;
  ownerId: string;
  examId: string;
  variantCode: string;
  templateId: string;
  classId?: string;
  studentId?: string;
  studentCode?: string;
  studentSbd?: string;
  studentName?: string;
  className?: string;
  score: number;
  maxScore: number;
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  answers: SubmissionAnswers;
  manualOverrides: number;
  imageDataUrl?: string;
  scannedAt?: unknown;
  updatedAt?: unknown;
}

export interface AuditLog {
  id: string;
  ownerId: string;
  submissionId: string;
  examId: string;
  changedBy: string;
  changedByName: string;
  questionKey: string;
  oldValue: string;
  newValue: string;
  oldScore: number;
  newScore: number;
  reason?: string;
  createdAt?: unknown;
}

export interface OmrQrPayload {
  sheetUid?: string; // Unique per student sheet, e.g., SH_8A2_01_V01
  examId: string;
  variant: string;
  templateId: string;
  mc: number;
  tf: number;
  sa: number;
  classId?: string;
  studentId?: string;
  index?: number;
  pageIndex?: number; // 1-indexed (1 = Mặt trước, 2 = Mặt sau, ...)
  totalPages?: number; // Total linked pages for this sheet
}
