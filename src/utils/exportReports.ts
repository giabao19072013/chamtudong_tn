import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import type { Exam, Submission } from '../types/models';
import { buildScoreDistribution } from './scoringEngine';

export function exportSubmissionsToExcel(exam: Exam, submissions: Submission[]): void {
  const rows = submissions.map((s, idx) => ({
    STT: idx + 1,
    'Số báo danh': s.studentSbd || '',
    'Họ và tên': s.studentName || '',
    'Lớp': s.className || '',
    'Mã đề': s.variantCode,
    'Điểm': s.score,
    'Thang điểm': s.maxScore,
    'Số ý đúng': s.correctCount,
    'Số ý sai': s.wrongCount,
    'Bỏ trống': s.blankCount,
    'Số lần sửa tay': s.manualOverrides,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'KetQua');

  const distRows = buildScoreDistribution(submissions).map((b) => ({
    'Khoảng điểm': b.range,
    'Số bài': b.count,
  }));
  const wsDist = XLSX.utils.json_to_sheet(distRows);
  XLSX.utils.book_append_sheet(wb, wsDist, 'PhoDiem');

  XLSX.writeFile(wb, `BangDiem_${exam.examCodeLabel || 'EX26'}.xlsx`);
}

export function exportSubmissionsToCsv(exam: Exam, submissions: Submission[]): void {
  const headers = ['STT', 'Số báo danh', 'Họ và tên', 'Lớp', 'Mã đề', 'Điểm', 'Thang điểm', 'Ý đúng', 'Ý sai', 'Bỏ trống', 'Sửa tay'];
  const escape = (val: unknown) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines = [
    headers.join(','),
    ...submissions.map((s, idx) =>
      [
        idx + 1,
        s.studentSbd || '',
        s.studentName || '',
        s.className || '',
        s.variantCode,
        s.score,
        s.maxScore,
        s.correctCount,
        s.wrongCount,
        s.blankCount,
        s.manualOverrides,
      ]
        .map(escape)
        .join(',')
    ),
  ];
  // UTF-8 BOM ensures Excel renders Vietnamese diacritics properly
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `BangDiem_${exam.examCodeLabel || 'EX26'}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportReportPdf(exam: Exam, submissions: Submission[]): void {
  // Draw crisp Vietnamese Unicode report onto canvas then embed in A4 PDF
  const canvas = document.createElement('canvas');
  canvas.width = 1240;
  canvas.height = 1754;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#0F2744';
  ctx.fillRect(0, 0, canvas.width, 130);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 34px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('BÁO CÁO KẾT QUẢ CHẤM THI', 70, 62);
  ctx.font = '20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`${exam.title}  •  Môn: ${exam.subject}  •  Lớp ${exam.grade}  •  ${submissions.length} bài thi`, 70, 102);

  const avg =
    submissions.length > 0
      ? Math.round((submissions.reduce((s, x) => s + x.score, 0) / submissions.length) * 100) / 100
      : 0;
  const maxS = submissions.length > 0 ? Math.max(...submissions.map((s) => s.score)) : 0;
  const minS = submissions.length > 0 ? Math.min(...submissions.map((s) => s.score)) : 0;

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`Điểm trung bình: ${avg}   |   Cao nhất: ${maxS}   |   Thấp nhất: ${minS}`, 70, 185);

  // Table header
  let y = 240;
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(70, y, 1100, 44);
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('STT', 88, y + 29);
  ctx.fillText('SBD', 160, y + 29);
  ctx.fillText('Họ và tên', 290, y + 29);
  ctx.fillText('Mã đề', 650, y + 29);
  ctx.fillText('Đúng/Sai', 770, y + 29);
  ctx.fillText('Điểm', 950, y + 29);
  ctx.fillText('Sửa tay', 1070, y + 29);
  y += 44;

  ctx.font = '18px "Plus Jakarta Sans", sans-serif';
  submissions.slice(0, 32).forEach((s, i) => {
    if (i % 2 === 1) {
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(70, y, 1100, 40);
    }
    ctx.strokeStyle = '#E2E8F0';
    ctx.beginPath();
    ctx.moveTo(70, y + 40);
    ctx.lineTo(1170, y + 40);
    ctx.stroke();

    ctx.fillStyle = '#0F172A';
    ctx.fillText(String(i + 1), 88, y + 27);
    ctx.fillText(s.studentSbd || '—', 160, y + 27);
    ctx.fillText((s.studentName || 'Chưa gắn tên').slice(0, 26), 290, y + 27);
    ctx.fillText(s.variantCode, 650, y + 27);
    ctx.fillText(`${s.correctCount} / ${s.wrongCount}`, 770, y + 27);
    ctx.font = 'bold 18px "JetBrains Mono", monospace';
    ctx.fillText(`${s.score}/${s.maxScore}`, 950, y + 27);
    ctx.font = '18px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(String(s.manualOverrides), 1085, y + 27);
    y += 40;
  });

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297);
  pdf.save(`BaoCao_${exam.examCodeLabel || 'DE'}.pdf`);
}

import type { GradebookMatrix } from './gradebook';

export function exportGradebookToExcel(matrix: GradebookMatrix): void {
  const rows = matrix.rows.map((r) => {
    const obj: Record<string, string | number> = {
      STT: r.orderIndex,
      'Mã HS': r.student.studentCode || '',
      SBD: r.student.sbd,
      'Họ và tên': r.student.fullName,
    };
    for (const exam of matrix.exams) {
      const cell = r.cells[exam.id];
      obj[`${exam.title} (Đ)`] = cell?.normalizedScore !== null ? cell.normalizedScore : '';
      obj[`${exam.title} (Mã)`] = cell?.submission?.variantCode || '';
    }
    obj['Điểm TB (10)'] = r.averageScore10 !== null ? r.averageScore10 : '';
    obj['Xếp loại'] = r.rank;
    return obj;
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'BangDiemLop');
  const slug = matrix.classRoom.name.replace(/\s+/g, '_');
  XLSX.writeFile(wb, `BangDiem_${slug}.xlsx`);
}

export function exportGradebookToCsv(matrix: GradebookMatrix): void {
  const headers = [
    'STT',
    'Mã HS',
    'SBD',
    'Họ và tên',
    ...matrix.exams.flatMap((e) => [`${e.title} (Đ)`, `${e.title} (Mã)`]),
    'Điểm TB (10)',
    'Xếp loại',
  ];
  const escape = (val: unknown) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [
    headers.map(escape).join(','),
    ...matrix.rows.map((r) =>
      [
        r.orderIndex,
        r.student.studentCode || '',
        r.student.sbd,
        r.student.fullName,
        ...matrix.exams.flatMap((e) => {
          const cell = r.cells[e.id];
          return [cell?.normalizedScore !== null ? cell.normalizedScore : '', cell?.submission?.variantCode || ''];
        }),
        r.averageScore10 !== null ? r.averageScore10 : '',
        r.rank,
      ]
        .map(escape)
        .join(',')
    ),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `BangDiem_${matrix.classRoom.name.replace(/\s+/g, '_')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadStudentImportTemplate(): void {
  const ws = XLSX.utils.aoa_to_sheet([
    ['STT', 'Mã HS', 'SBD', 'Họ và tên', 'Ngày sinh', 'Phòng'],
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'DanhSachHS');
  XLSX.writeFile(wb, 'Mau_Nhap_Danh_Sach_Hoc_Sinh.xlsx');
}

