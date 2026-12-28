import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Layers,
  QrCode,
  RotateCcw,
  Save,
  ScanLine,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  ClassRoom,
  Exam,
  ExamVariant,
  OmrQrPayload,
  Student,
  Submission,
} from '../types/models';
import { probeOmrFrame, scanOmrImage, type Point2D, type ScanResult } from '../utils/omrScanner';
import {
  getMissingPages,
  summarizeStitchSession,
  upsertScannedPageToSession,
  type StitchedSheetRecord,
} from '../utils/omrStitcher';
import { computeMultiPageOmrLayout } from '../utils/omrGeometry';
import { gradeSubmission } from '../utils/scoringEngine';
import { makeId } from '../firebase/service';

interface ScannerViewProps {
  ownerId: string;
  exam: Exam | null;
  variants: ExamVariant[];
  classes: ClassRoom[];
  studentsByClass: Record<string, Student[]>;
  onLoadStudents: (classId: string) => Promise<void>;
  onSaveSubmission: (sub: Omit<Submission, 'scannedAt' | 'updatedAt'>) => Promise<void>;
}

const REQUIRED_LOCK_FRAMES = 2;
const PROBE_INTERVAL_MS = 380;
const BATCH_ADVANCE_DELAY_MS = 1600;

function mapProbeToCoverViewport(
  pt: Point2D,
  probeW: number,
  probeH: number,
  viewW: number,
  viewH: number
): Point2D {
  const scale = Math.max(viewW / probeW, viewH / probeH);
  const dispW = probeW * scale;
  const dispH = probeH * scale;
  return {
    x: pt.x * scale + (viewW - dispW) / 2,
    y: pt.y * scale + (viewH - dispH) / 2,
  };
}

export const ScannerView: React.FC<ScannerViewProps> = ({
  ownerId,
  exam,
  variants,
  classes,
  studentsByClass,
  onLoadStudents,
  onSaveSubmission,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const autoResumeTimerRef = useRef<number | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [overlayUrl, setOverlayUrl] = useState<string | null>(null);
  const [activeSheetUid, setActiveSheetUid] = useState<string | null>(null);

  // Hands-free & Auto-Stitching controls
  const [autoScanEnabled, setAutoScanEnabled] = useState(true);
  const [autoAdvanceBatch, setAutoAdvanceBatch] = useState(true);
  const [autoSaveOnComplete, setAutoSaveOnComplete] = useState(true);
  const [liveCornerCount, setLiveCornerCount] = useState(0);
  const [lockProgress, setLockProgress] = useState(0);
  const [autoResumeBanner, setAutoResumeBanner] = useState<string | null>(null);

  // Multi-page Auto-Stitching Session State
  const [stitchSession, setStitchSession] = useState<Record<string, StitchedSheetRecord>>({});
  const [sessionFilter, setSessionFilter] = useState<'all' | 'waiting' | 'complete' | 'error'>('all');

  // Manual fallback state (used ONLY when QR is damaged/unreadable)
  const [selectedClassId, setSelectedClassId] = useState<string>(exam?.classId || classes[0]?.id || '');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [manualPageIndex, setManualPageIndex] = useState<number>(1);
  const [studentName, setStudentName] = useState('');
  const [studentSbd, setStudentSbd] = useState('');
  const [selectedVariantCode, setSelectedVariantCode] = useState(variants[0]?.variantCode || '01');
  const [matchStatus, setMatchStatus] = useState<'none' | 'exact_qr' | 'fallback_sbd' | 'unmatched'>('none');

  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Refs for stable interval loop
  const scanningRef = useRef(false);
  const scanResultRef = useRef<ScanResult | null>(null);
  const lockStreakRef = useRef(0);
  const autoScanEnabledRef = useRef(true);
  const autoAdvanceBatchRef = useRef(true);
  const probingRef = useRef(false);
  const stitchSessionRef = useRef<Record<string, StitchedSheetRecord>>({});

  scanningRef.current = scanning;
  scanResultRef.current = scanResult;
  autoScanEnabledRef.current = autoScanEnabled;
  autoAdvanceBatchRef.current = autoAdvanceBatch;
  stitchSessionRef.current = stitchSession;

  const expectedMulti = exam
    ? computeMultiPageOmrLayout(exam.mcCount, exam.tfCount, exam.saCount, 5, 'auto')
    : null;

  const clearAutoResumeTimer = () => {
    if (autoResumeTimerRef.current !== null) {
      window.clearTimeout(autoResumeTimerRef.current);
      autoResumeTimerRef.current = null;
    }
    setAutoResumeBanner(null);
  };

  const clearOverlayCanvas = () => {
    const c = overlayCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, c.width, c.height);
  };

  const stopCamera = useCallback(() => {
    clearAutoResumeTimer();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    lockStreakRef.current = 0;
    setLiveCornerCount(0);
    setLockProgress(0);
    clearOverlayCanvas();
    setCameraActive(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  useEffect(() => {
    if (selectedClassId && !studentsByClass[selectedClassId]) {
      onLoadStudents(selectedClassId);
    }
  }, [selectedClassId, studentsByClass, onLoadStudents]);

  // Reset stitching session when switching exams
  useEffect(() => {
    setStitchSession({});
    setActiveSheetUid(null);
    setScanResult(null);
    setOverlayUrl(null);
    setSavedNotice(null);
  }, [exam?.id]);

  const unlockAudio = () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => undefined);
      }
    } catch {
      // Optional
    }
  };

  const playChime = (kind: 'page' | 'complete' | 'warn') => {
    try {
      navigator.vibrate?.(kind === 'complete' ? [50, 40, 80] : 50);
      const ctx = audioCtxRef.current;
      if (!ctx || ctx.state !== 'running') return;
      const now = ctx.currentTime;
      const notes =
        kind === 'complete'
          ? [880, 1174.66, 1567.98]
          : kind === 'warn'
          ? [440, 349.23]
          : [1046.5, 1318.5];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.08);
        gain.gain.setValueAtTime(0.0001, now + i * 0.08);
        gain.gain.exponentialRampToValueAtTime(0.11, now + i * 0.08 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.08 + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.08);
        osc.stop(now + i * 0.08 + 0.22);
      });
    } catch {
      // Ignore
    }
  };

  const resumeNextScan = useCallback(() => {
    clearAutoResumeTimer();
    lockStreakRef.current = 0;
    setLockProgress(0);
    setLiveCornerCount(0);
    setScanResult(null);
    setOverlayUrl(null);
    setSavedNotice(null);
    setMatchStatus('none');
    clearOverlayCanvas();
  }, []);

  const startCamera = async () => {
    setCameraError(null);
    resumeNextScan();
    unlockAudio();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1700 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Không mở được camera (${err.message}). Bạn vẫn có thể tải ảnh chụp phiếu từ thiết bị.`
          : 'Không có quyền truy cập camera.'
      );
    }
  };

  const findStudentMatch = (
    qr: OmrQrPayload | null,
    detectedSbd: string
  ): { classId: string; student: Student | null; status: 'exact_qr' | 'fallback_sbd' | 'unmatched' } => {
    if (qr?.classId && qr?.studentId) {
      const list = studentsByClass[qr.classId] || [];
      const hit = list.find((s) => s.id === qr.studentId);
      if (hit) return { classId: qr.classId, student: hit, status: 'exact_qr' };
    }
    if (qr?.studentId) {
      for (const [cid, list] of Object.entries(studentsByClass)) {
        const hit = list.find((s) => s.id === qr.studentId);
        if (hit) return { classId: cid, student: hit, status: 'exact_qr' };
      }
    }
    // Compact QR & custom 21-block OMR bit-code encode student orderIndex (1..127)
    if (typeof qr?.index === 'number' && qr.index > 0) {
      const searchOrder = Array.from(
        new Set([qr.classId, exam?.classId, selectedClassId, ...Object.keys(studentsByClass)].filter(Boolean) as string[])
      );
      for (const cid of searchOrder) {
        const list = studentsByClass[cid] || [];
        const hit = list.find((s) => s.orderIndex === qr.index);
        if (hit) return { classId: cid, student: hit, status: 'exact_qr' };
      }
    }
    const cleanSbd = detectedSbd.replace(/^0+/, '') || detectedSbd;
    if (cleanSbd) {
      const searchOrder = Array.from(
        new Set([qr?.classId, exam?.classId, selectedClassId, ...Object.keys(studentsByClass)].filter(Boolean) as string[])
      );
      for (const cid of searchOrder) {
        const list = studentsByClass[cid] || [];
        const hit = list.find(
          (s) => s.sbd === detectedSbd || (s.sbd.replace(/^0+/, '') || s.sbd) === cleanSbd
        );
        if (hit) return { classId: cid, student: hit, status: 'fallback_sbd' };
      }
    }
    return {
      classId: qr?.classId || exam?.classId || selectedClassId || classes[0]?.id || '',
      student: null,
      status: 'unmatched',
    };
  };

  const resolveVariantKey = (variantCode: string) => {
    const v = variants.find((x) => x.variantCode === variantCode) || variants[0];
    if (!v || !exam) return null;
    return {
      answerKey: v.answerKey,
      weights: {
        mcPoint: exam.mcPoint ?? 0.25,
        tfPoint: exam.tfPoint ?? 1.0,
        saPoint: exam.saPoint ?? 0.5,
      },
    };
  };

  const gradeAndSaveRecord = async (
    record: StitchedSheetRecord,
    finalStatus: 'complete_graded' | 'partial_graded'
  ): Promise<void> => {
    if (!exam) return;
    const keyInfo = resolveVariantKey(record.variantCode);
    const bd = keyInfo ? gradeSubmission(record.mergedAnswers, keyInfo.answerKey, keyInfo.weights) : null;
    const activeClass = classes.find((c) => c.id === record.classId);
    const submissionId = record.savedSubmissionId || makeId('sub');
    const coverThumb =
      record.pages[1]?.thumbnailDataUrl ||
      Object.values(record.pages)[0]?.thumbnailDataUrl ||
      undefined;

    setSaving(true);
    try {
      await onSaveSubmission({
        id: submissionId,
        ownerId,
        examId: exam.id,
        classId: record.classId || undefined,
        studentId: record.studentId || undefined,
        studentCode: record.studentCode || undefined,
        variantCode: record.variantCode,
        templateId: record.templateId || `TPL-${exam.mcCount}MC-${exam.tfCount}TF`,
        studentSbd: record.studentSbd || '000000',
        studentName: record.studentName || 'Chưa rõ tên',
        className: activeClass?.name || '',
        score: bd?.score ?? 0,
        maxScore: bd?.maxScore ?? exam.totalPoints,
        correctCount: bd?.correctCount ?? 0,
        wrongCount: bd?.wrongCount ?? 0,
        blankCount: bd?.blankCount ?? 0,
        answers: record.mergedAnswers,
        manualOverrides: 0,
        imageDataUrl: coverThumb,
      });

      setStitchSession((prev) => ({
        ...prev,
        [record.sheetUid]: {
          ...record,
          status: finalStatus,
          savedSubmissionId: submissionId,
          lastScore: bd?.score ?? 0,
          lastMaxScore: bd?.maxScore ?? exam.totalPoints,
          lastCorrect: bd?.correctCount ?? 0,
          lastWrong: bd?.wrongCount ?? 0,
          lastBlank: bd?.blankCount ?? 0,
          updatedAtIso: new Date().toISOString(),
        },
      }));

      setSavedNotice(
        `${finalStatus === 'complete_graded' ? 'Đủ trang — đã tự ghép & ghi' : 'Đã chấm phần đã quét & ghi'} ${
          bd?.score ?? 0
        }/${bd?.maxScore ?? exam.totalPoints} điểm cho ${record.studentName || record.sheetUid}${
          activeClass ? ` (${activeClass.name})` : ''
        }.`
      );
    } finally {
      setSaving(false);
    }
  };

  const runScanOnSource = useCallback(
    async (source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement) => {
      if (!exam || scanningRef.current) return;
      clearAutoResumeTimer();
      setScanning(true);
      scanningRef.current = true;
      setSavedNotice(null);
      setMatchStatus('none');
      clearOverlayCanvas();
      try {
        const result = await scanOmrImage(
          source,
          {
            mcCount: exam.mcCount,
            tfCount: exam.tfCount,
            saCount: exam.saCount,
            marginMm: 5,
            examId: exam.id,
            templateId: `TPL-${exam.mcCount}MC-${exam.tfCount}TF`,
            classId: exam.classId || selectedClassId || undefined,
          },
          (qr) => resolveVariantKey(qr?.variant || selectedVariantCode)
        );

        if (result.qrPayload?.classId && !studentsByClass[result.qrPayload.classId]) {
          await onLoadStudents(result.qrPayload.classId);
        }

        const matchedVariant = result.qrPayload?.variant || selectedVariantCode;
        const overlayDataUrl = result.rectifiedCanvas.toDataURL('image/jpeg', 0.86);
        setScanResult(result);
        setOverlayUrl(overlayDataUrl);
        setSelectedVariantCode(matchedVariant);

        const match = findStudentMatch(result.qrPayload, result.studentSbd);
        setSelectedClassId(match.classId);
        setSelectedStudentId(match.student?.id || '');
        setStudentSbd(match.student?.sbd || result.studentSbd);
        setStudentName(match.student?.fullName || '');
        setManualPageIndex(result.pageIndex);
        setMatchStatus(match.status);

        // Case 1: Giant QR or custom OMR Bit-Code decoded cleanly -> Automatic Multi-Page Stitching
        if (result.qrPayload && !result.examTagMismatch) {
          const { nextSession, record, isNowComplete, missingPages } = upsertScannedPageToSession(
            stitchSessionRef.current,
            {
              qr: result.qrPayload,
              pageRecord: {
                pageIndex: result.pageIndex,
                totalPages: result.totalPages,
                answers: result.answers,
                studentSbd: result.studentSbd,
                cornersFound: result.cornersFound,
                elapsedMs: result.elapsedMs,
                overlayDataUrl,
                thumbnailDataUrl: result.thumbnailDataUrl,
                scannedAtIso: new Date().toISOString(),
              },
              fallbackVariant: matchedVariant,
              studentMatch: { classId: match.classId, student: match.student },
            }
          );

          setStitchSession(nextSession);
          setActiveSheetUid(record.sheetUid);

          if (isNowComplete) {
            playChime('complete');
            if (autoSaveOnComplete) {
              await gradeAndSaveRecord(record, 'complete_graded');
            } else {
              setSavedNotice(
                `Đã ghép đủ ${record.totalPages}/${record.totalPages} trang cho ${record.studentName || record.sheetUid}. Nhấn "Lưu điểm" để ghi vào bảng điểm.`
              );
            }
            if (autoAdvanceBatchRef.current && streamRef.current) {
              setAutoResumeBanner(
                `Đủ ${record.totalPages} trang (${record.studentName || record.sheetUid}) — chuyển sang tờ kế tiếp...`
              );
              autoResumeTimerRef.current = window.setTimeout(resumeNextScan, BATCH_ADVANCE_DELAY_MS);
            }
          } else {
            playChime('page');
            setSavedNotice(
              `Đã quét Trang ${result.pageIndex}/${record.totalPages} của ${
                record.studentName || record.sheetUid
              } — đang chờ Trang ${missingPages.join(', ')} (quét tiếp mặt sau hoặc lô mặt sau bất kỳ lúc nào).`
            );
            if (autoAdvanceBatchRef.current && streamRef.current) {
              setAutoResumeBanner(
                `Đã lưu Trang ${result.pageIndex}/${record.totalPages} (chờ Trang ${missingPages.join(', ')}) — sẵn sàng quét tiếp...`
              );
              autoResumeTimerRef.current = window.setTimeout(resumeNextScan, BATCH_ADVANCE_DELAY_MS);
            }
          }
        } else {
          // Case 2: QR unreadable -> Record in Error bucket for manual teacher confirmation
          playChime('warn');
          const errUid = `QR_ERR_${Date.now().toString(36).toUpperCase()}`;
          const errRecord: StitchedSheetRecord = {
            sheetUid: errUid,
            examId: exam.id,
            variantCode: matchedVariant,
            templateId: `TPL-${exam.mcCount}MC-${exam.tfCount}TF`,
            classId: match.classId || undefined,
            studentId: match.student?.id,
            studentSbd: match.student?.sbd || result.studentSbd,
            studentName: match.student?.fullName || 'Lỗi QR — chọn thủ công',
            totalPages: expectedMulti?.totalPages || 1,
            pages: {
              [result.pageIndex]: {
                pageIndex: result.pageIndex,
                totalPages: expectedMulti?.totalPages || 1,
                answers: result.answers,
                studentSbd: result.studentSbd,
                cornersFound: result.cornersFound,
                elapsedMs: result.elapsedMs,
                overlayDataUrl,
                thumbnailDataUrl: result.thumbnailDataUrl,
                scannedAtIso: new Date().toISOString(),
              },
            },
            status: 'qr_error',
            mergedAnswers: result.answers,
            updatedAtIso: new Date().toISOString(),
          };
          setStitchSession((prev) => ({ ...prev, [errUid]: errRecord }));
          setActiveSheetUid(errUid);
        }
      } finally {
        scanningRef.current = false;
        setScanning(false);
        lockStreakRef.current = 0;
        setLockProgress(0);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [exam, variants, studentsByClass, selectedVariantCode, autoSaveOnComplete, resumeNextScan]
  );

  // Real-time hands-free corner tracking loop
  useEffect(() => {
    if (!cameraActive || !autoScanEnabled || scanResult) {
      clearOverlayCanvas();
      return;
    }

    const timer = window.setInterval(() => {
      if (probingRef.current || scanningRef.current || scanResultRef.current || !autoScanEnabledRef.current) {
        return;
      }
      const video = videoRef.current;
      const canvas = overlayCanvasRef.current;
      if (!video || !canvas) return;

      probingRef.current = true;
      try {
        const probe = probeOmrFrame(video);
        if (!probe) return;

        const rect = video.getBoundingClientRect();
        const viewW = Math.max(1, Math.round(rect.width));
        const viewH = Math.max(1, Math.round(rect.height));
        if (canvas.width !== viewW || canvas.height !== viewH) {
          canvas.width = viewW;
          canvas.height = viewH;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, viewW, viewH);

        const mapped = probe.corners.map((pt) =>
          mapProbeToCoverViewport(pt, probe.width, probe.height, viewW, viewH)
        );

        if (probe.foundCount >= 2) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(mapped[0].x, mapped[0].y);
          ctx.lineTo(mapped[1].x, mapped[1].y);
          ctx.lineTo(mapped[2].x, mapped[2].y);
          ctx.lineTo(mapped[3].x, mapped[3].y);
          ctx.closePath();
          ctx.fillStyle = probe.found ? 'rgba(16, 185, 129, 0.16)' : 'rgba(245, 158, 11, 0.08)';
          ctx.fill();
          ctx.strokeStyle = probe.found ? '#10B981' : '#F59E0B';
          ctx.lineWidth = probe.found ? 3.5 : 2;
          if (!probe.found) ctx.setLineDash([8, 6]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        mapped.forEach((pt, idx) => {
          const matched = probe.matchedFlags[idx];
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, matched ? 8 : 6, 0, Math.PI * 2);
          ctx.fillStyle = matched
            ? probe.found
              ? '#10B981'
              : '#F59E0B'
            : 'rgba(255, 255, 255, 0.35)';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#FFFFFF';
          ctx.stroke();
          ctx.restore();
        });

        setLiveCornerCount(probe.foundCount);

        if (probe.found) {
          lockStreakRef.current += 1;
          setLockProgress(Math.min(REQUIRED_LOCK_FRAMES, lockStreakRef.current));
          if (lockStreakRef.current >= REQUIRED_LOCK_FRAMES) {
            lockStreakRef.current = 0;
            void runScanOnSource(video);
          }
        } else {
          lockStreakRef.current = 0;
          setLockProgress(0);
        }
      } finally {
        probingRef.current = false;
      }
    }, PROBE_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [cameraActive, autoScanEnabled, scanResult, runScanOnSource]);

  const handleUploadPhoto = (file: File) => {
    clearAutoResumeTimer();
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => runScanOnSource(img);
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const activeRoster = selectedClassId ? studentsByClass[selectedClassId] || [] : [];
  const selectedStudentObj = activeRoster.find((s) => s.id === selectedStudentId) || null;

  const handleManualAssignAndSave = async () => {
    if (!scanResult || !exam) return;
    // Build a manual linked QR key so teacher can attach damaged-QR page into student's sheet
    const syntheticUid =
      selectedStudentObj && selectedClassId
        ? `MANUAL_${selectedClassId}_${selectedStudentObj.id}_V${selectedVariantCode}`
        : activeSheetUid || `MANUAL_${Date.now().toString(36)}`;

    const totalPages = expectedMulti?.totalPages || 1;
    const { nextSession, record, isNowComplete } = upsertScannedPageToSession(
      // Remove previous temp QR_ERR bucket item if replacing it
      Object.fromEntries(
        Object.entries(stitchSession).filter(([k]) => !(k.startsWith('QR_ERR_') && k === activeSheetUid))
      ),
      {
        qr: {
          sheetUid: syntheticUid,
          examId: exam.id,
          variant: selectedVariantCode,
          templateId: `TPL-${exam.mcCount}MC-${exam.tfCount}TF`,
          mc: exam.mcCount,
          tf: exam.tfCount,
          sa: exam.saCount,
          classId: selectedClassId || undefined,
          studentId: selectedStudentObj?.id,
          pageIndex: manualPageIndex,
          totalPages,
        },
        pageRecord: {
          pageIndex: manualPageIndex,
          totalPages,
          answers: scanResult.answers,
          studentSbd: studentSbd || scanResult.studentSbd,
          cornersFound: scanResult.cornersFound,
          elapsedMs: scanResult.elapsedMs,
          overlayDataUrl: overlayUrl || scanResult.thumbnailDataUrl,
          thumbnailDataUrl: scanResult.thumbnailDataUrl,
          scannedAtIso: new Date().toISOString(),
        },
        fallbackVariant: selectedVariantCode,
        studentMatch: { classId: selectedClassId, student: selectedStudentObj },
      }
    );

    const patched: StitchedSheetRecord = {
      ...record,
      studentName: studentName.trim() || selectedStudentObj?.fullName || 'Chưa rõ tên',
      studentSbd: studentSbd.trim() || selectedStudentObj?.sbd || scanResult.studentSbd,
    };
    setStitchSession({ ...nextSession, [patched.sheetUid]: patched });
    setActiveSheetUid(patched.sheetUid);

    await gradeAndSaveRecord(patched, isNowComplete ? 'complete_graded' : 'partial_graded');
  };

  if (!exam) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
        Vui lòng chọn một đề thi trước khi quét chấm bài.
      </div>
    );
  }

  const showLiveFeed = cameraActive && !overlayUrl;
  const sessionStats = summarizeStitchSession(stitchSession);
  const activeRecord = activeSheetUid ? stitchSession[activeSheetUid] || null : null;

  const filteredRecords = Object.values(stitchSession)
    .filter((r) => {
      if (sessionFilter === 'waiting') return r.status === 'waiting_pages';
      if (sessionFilter === 'complete') return r.status === 'complete_graded' || r.status === 'partial_graded';
      if (sessionFilter === 'error') return r.status === 'qr_error';
      return true;
    })
    .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));

  const renderStatusLabel = (status: StitchedSheetRecord['status'], missing: number[]) => {
    if (status === 'complete_graded') {
      return (
        <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5" />
          Đủ trang - Đã chấm
        </span>
      );
    }
    if (status === 'partial_graded') {
      return (
        <span className="inline-flex items-center gap-1 font-medium text-blue-700">
          <CheckCircle2 className="h-3.5 w-3.5" />
          Đã chấm phần quét (thiếu T{missing.join(',')})
        </span>
      );
    }
    if (status === 'waiting_pages') {
      return (
        <span className="inline-flex items-center gap-1 font-medium text-amber-700">
          <Clock className="h-3.5 w-3.5" />
          Chờ mặt sau (thiếu T{missing.join(',')})
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 font-medium text-red-700">
        <AlertTriangle className="h-3.5 w-3.5" />
        Thiếu trang / Lỗi QR
      </span>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Quét &amp; Ghép Phiếu OMR Tự Động</h1>
          <p className="mt-1 text-xs text-slate-500">
            Hỗ trợ cả <strong>Luồng A</strong> (quét trước rồi sau từng HS) và <strong>Luồng B</strong> (quét mặt trước cả lớp rồi quét lô mặt sau) — tự ghép theo <code className="font-mono text-[#0F2744]">sheet_uid</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-medium text-slate-700">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoScanEnabled}
              onChange={(e) => setAutoScanEnabled(e.target.checked)}
              className="h-4 w-4 accent-emerald-700"
            />
            <span>Tự quét không bấm nút</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoAdvanceBatch}
              onChange={(e) => setAutoAdvanceBatch(e.target.checked)}
              className="h-4 w-4 accent-[#0F2744]"
            />
            <span>Tự chuyển tờ tiếp (quét lô)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoSaveOnComplete}
              onChange={(e) => setAutoSaveOnComplete(e.target.checked)}
              className="h-4 w-4 accent-[#0F2744]"
            />
            <span>Đủ trang tự lưu điểm</span>
          </label>
        </div>
      </div>

      {/* Live Auto-Stitching Session Summary Bar */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <button
          type="button"
          onClick={() => setSessionFilter('all')}
          className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
            sessionFilter === 'all' ? 'border-[#0F2744] bg-white shadow-xs' : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-[11px] font-medium text-slate-500">Phiếu trong phiên</p>
          <p className="mt-0.5 font-mono text-xl font-bold text-[#0F2744] tabular-nums">{sessionStats.total}</p>
        </button>
        <button
          type="button"
          onClick={() => setSessionFilter('waiting')}
          className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
            sessionFilter === 'waiting' ? 'border-amber-500 bg-amber-50/50 shadow-xs' : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-[11px] font-medium text-amber-700">Chờ mặt sau</p>
          <p className="mt-0.5 font-mono text-xl font-bold text-amber-800 tabular-nums">{sessionStats.waiting}</p>
        </button>
        <button
          type="button"
          onClick={() => setSessionFilter('complete')}
          className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
            sessionFilter === 'complete' ? 'border-emerald-600 bg-emerald-50/50 shadow-xs' : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-[11px] font-medium text-emerald-700">Đủ trang - Đã chấm</p>
          <p className="mt-0.5 font-mono text-xl font-bold text-emerald-800 tabular-nums">
            {sessionStats.complete + sessionStats.partial}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setSessionFilter('error')}
          className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
            sessionFilter === 'error' ? 'border-red-500 bg-red-50/50 shadow-xs' : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-[11px] font-medium text-red-700">Thiếu trang / Lỗi QR</p>
          <p className="mt-0.5 font-mono text-xl font-bold text-red-800 tabular-nums">{sessionStats.qrErrors}</p>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Camera Viewfinder / Live Overlay */}
        <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3.5 lg:col-span-6">
          <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl bg-slate-900">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`h-full w-full object-cover ${showLiveFeed ? 'block' : 'hidden'}`}
            />

            <canvas
              ref={overlayCanvasRef}
              className={`pointer-events-none absolute inset-0 h-full w-full ${showLiveFeed && autoScanEnabled ? 'block' : 'hidden'}`}
            />

            {!cameraActive && !overlayUrl && (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center text-slate-300">
                <ScanLine className="mb-3 h-10 w-10 text-slate-400" />
                <p className="text-sm font-medium text-white">Sẵn sàng quét tự động đa trang</p>
                <p className="mt-1 max-w-xs text-xs text-slate-400">
                  Cứ đưa mặt trước hoặc mặt sau vào khung — hệ thống tự đọc QR, tự nhận biết Trang 1/Trang 2 và tự ghép đúng học sinh.
                </p>
              </div>
            )}

            {overlayUrl && (
              <img
                src={overlayUrl}
                alt="Ảnh phiếu OMR đã căn phẳng và tô đáp án đúng sai"
                className="h-full w-full bg-white object-contain"
              />
            )}

            {showLiveFeed && (
              <>
                <div className="pointer-events-none absolute inset-5">
                  <div
                    className={`absolute left-0 top-0 h-9 w-9 border-l-4 border-t-4 transition-colors ${
                      liveCornerCount === 4 ? 'border-emerald-400' : 'border-white/70'
                    }`}
                  />
                  <div
                    className={`absolute right-0 top-0 h-9 w-9 border-r-4 border-t-4 transition-colors ${
                      liveCornerCount === 4 ? 'border-emerald-400' : 'border-white/70'
                    }`}
                  />
                  <div
                    className={`absolute bottom-0 left-0 h-9 w-9 border-b-4 border-l-4 transition-colors ${
                      liveCornerCount === 4 ? 'border-emerald-400' : 'border-white/70'
                    }`}
                  />
                  <div
                    className={`absolute bottom-0 right-0 h-9 w-9 border-b-4 border-r-4 transition-colors ${
                      liveCornerCount === 4 ? 'border-emerald-400' : 'border-white/70'
                    }`}
                  />
                </div>

                <div className="pointer-events-none absolute inset-x-3 bottom-3 rounded-lg bg-slate-950/75 px-3 py-2 text-center backdrop-blur-xs">
                  <p className="text-xs font-medium text-white tabular-nums">
                    {scanning
                      ? 'Đang đọc QR, căn phẳng & chấm...'
                      : !autoScanEnabled
                      ? 'Chế độ thủ công — nhấn "Chụp & Chấm ngay"'
                      : liveCornerCount === 4
                      ? `Đã khóa 4/4 góc (${lockProgress}/${REQUIRED_LOCK_FRAMES}) — giữ yên phiếu...`
                      : `Đưa đủ 4 ô vuông đen vào khung (${liveCornerCount}/4 góc)`}
                  </p>
                  {autoScanEnabled && !scanning && liveCornerCount === 4 && (
                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/20">
                      <div
                        className="h-full bg-emerald-400 transition-all duration-300"
                        style={{ width: `${Math.round((lockProgress / REQUIRED_LOCK_FRAMES) * 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              </>
            )}

            {autoResumeBanner && overlayUrl && (
              <div className="pointer-events-none absolute inset-x-3 bottom-3 rounded-lg bg-emerald-900/95 px-3 py-2 text-center text-xs font-medium text-white">
                {autoResumeBanner}
              </div>
            )}
          </div>

          {/* Annotation legend */}
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-full border-2 border-emerald-700 bg-emerald-500/35" />
              <span>Tô đúng (✓)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-full border-2 border-red-600 bg-red-500/35" />
              <span>Tô sai / tô đúp (×)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-full border-2 border-dashed border-emerald-700 bg-emerald-500/15" />
              <span>Đáp án đúng cần tô</span>
            </span>
          </div>

          {cameraError && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">{cameraError}</p>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {!cameraActive ? (
              <button
                type="button"
                onClick={startCamera}
                className="flex min-h-[46px] items-center justify-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E3A5F] cursor-pointer"
              >
                <Camera className="h-4 w-4" />
                <span>Mở camera tự động quét</span>
              </button>
            ) : overlayUrl ? (
              <button
                type="button"
                onClick={resumeNextScan}
                className="flex min-h-[46px] items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-800 cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Quét tờ tiếp theo</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={scanning}
                onClick={() => {
                  if (videoRef.current) {
                    unlockAudio();
                    void runScanOnSource(videoRef.current);
                  }
                }}
                className="flex min-h-[46px] items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
              >
                <ScanLine className="h-4 w-4" />
                <span>{scanning ? 'Đang chấm...' : 'Chụp & Quét ngay'}</span>
              </button>
            )}

            <div className="flex gap-2">
              <label className="flex flex-1 min-h-[46px] items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">
                <Upload className="h-4 w-4" />
                <span>Tải ảnh phiếu</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadPhoto(f);
                    e.target.value = '';
                  }}
                />
              </label>
              {cameraActive && (
                <button
                  type="button"
                  onClick={stopCamera}
                  aria-label="Tắt camera"
                  className="flex min-h-[46px] min-w-[46px] items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-red-700 cursor-pointer"
                >
                  <CameraOff className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Right: Current Scan Detail + Manual QR-Error Recovery */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-6 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">Chi tiết tờ vừa quét &amp; đối chiếu liên kết</h2>

          {!scanResult ? (
            <div className="flex h-60 flex-col items-center justify-center text-center text-xs text-slate-500">
              <QrCode className="mb-2 h-8 w-8 text-slate-300" />
              Chưa có dữ liệu quét. Hãy đưa bất kỳ mặt trước/mặt sau nào vào camera hoặc tải ảnh.
            </div>
          ) : (
            <div className="space-y-4">
              {/* Total/Page Score Banner */}
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div>
                  <p className="text-xs text-slate-500">
                    {activeRecord?.lastScore !== undefined
                      ? `Tổng điểm cả bài (${activeRecord.sheetUid})`
                      : `Điểm tạm trên Trang ${scanResult.pageIndex}/${scanResult.totalPages} (${scanResult.elapsedMs} ms)`}
                  </p>
                  <p className="mt-0.5 font-mono text-3xl font-bold text-[#0F2744] tabular-nums">
                    {activeRecord?.lastScore ?? scanResult.breakdown?.score ?? 0}
                    <span className="text-lg font-normal text-slate-500">
                      {' '}
                      / {activeRecord?.lastMaxScore ?? scanResult.breakdown?.maxScore ?? exam.totalPoints}
                    </span>
                  </p>
                </div>
                <div className="space-y-1 text-right text-xs">
                  <p className="flex items-center justify-end gap-1 font-medium text-emerald-700 tabular-nums">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Đúng:{' '}
                    {activeRecord?.lastCorrect ?? scanResult.breakdown?.correctCount ?? 0}
                  </p>
                  <p className="flex items-center justify-end gap-1 font-medium text-red-700 tabular-nums">
                    <XCircle className="h-3.5 w-3.5" /> Sai:{' '}
                    {activeRecord?.lastWrong ?? scanResult.breakdown?.wrongCount ?? 0}
                  </p>
                </div>
              </div>

              {/* Linked QR Recognition Meta */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-slate-200 p-3">
                  <p className="text-slate-500">Định vị 4 góc &amp; Trang</p>
                  <p className={`mt-0.5 font-semibold ${scanResult.cornersFound ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {scanResult.cornersFound ? 'Căn phẳng 4/4' : 'Khung mặc định'} · Trang {scanResult.pageIndex}/
                    {scanResult.totalPages}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 p-3">
                  <p className="text-slate-500">Mã phiếu QR liên kết</p>
                  <p className="mt-0.5 truncate font-mono font-semibold text-[#0F2744]">
                    {scanResult.qrPayload?.sheetUid
                      ? `${scanResult.qrPayload.sheetUid} (M${scanResult.qrPayload.variant})`
                      : scanResult.qrPayload
                      ? `Mã ${scanResult.qrPayload.variant}`
                      : 'Lỗi / Không đọc được QR'}
                  </p>
                </div>
              </div>

              {savedNotice && (
                <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-900">
                  {savedNotice}
                </p>
              )}

              {/* Student Confirmation (shown prominently if QR unreadable, compact when matched) */}
              <div
                className={`rounded-xl border p-3.5 space-y-3 ${
                  matchStatus === 'exact_qr' && scanResult.qrPayload
                    ? 'border-emerald-200 bg-emerald-50/70'
                    : 'border-amber-300 bg-amber-50'
                }`}
              >
                <div className="flex items-start gap-2 text-xs">
                  {matchStatus === 'exact_qr' && scanResult.qrPayload ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  )}
                  <div>
                    <p className="font-semibold text-slate-900">
                      {scanResult.examTagMismatch
                        ? 'Cảnh báo: Phiếu này thuộc đề thi khác với đề đang chọn!'
                        : matchStatus === 'exact_qr' && scanResult.qrPayload
                        ? `Tự nhận diện từ ${
                            scanResult.codeSource === 'bitcode' ? 'Mã ô đen OMR' : 'QR lớn'
                          }: ${studentName} (SBD ${studentSbd})`
                        : 'Không đọc được mã tự động — chọn thủ công học sinh & số trang bên dưới'}
                    </p>
                  </div>
                </div>

                {(matchStatus !== 'exact_qr' || !scanResult.qrPayload || scanResult.examTagMismatch) && (
                  <>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">Lớp học</label>
                        <select
                          value={selectedClassId}
                          onChange={(e) => {
                            setSelectedClassId(e.target.value);
                            setSelectedStudentId('');
                            onLoadStudents(e.target.value);
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                        >
                          <option value="">-- Chọn lớp --</option>
                          {classes.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">Học sinh</label>
                        <select
                          value={selectedStudentId}
                          onChange={(e) => {
                            setSelectedStudentId(e.target.value);
                            const st = activeRoster.find((x) => x.id === e.target.value);
                            if (st) {
                              setStudentName(st.fullName);
                              setStudentSbd(st.sbd);
                            }
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                        >
                          <option value="">-- Chọn HS --</option>
                          {activeRoster.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.orderIndex ? `#${st.orderIndex} ` : ''}
                              {st.fullName} ({st.sbd})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">Trang số</label>
                        <select
                          value={manualPageIndex}
                          onChange={(e) => setManualPageIndex(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                        >
                          <option value={1}>Trang 1 (Mặt trước)</option>
                          <option value={2}>Trang 2 (Mặt sau)</option>
                          <option value={3}>Trang 3</option>
                        </select>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleManualAssignAndSave}
                      className="flex w-full min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E3A5F] disabled:opacity-60 cursor-pointer"
                    >
                      <Save className="h-4 w-4" />
                      <span>{saving ? 'Đang lưu...' : 'Gắn trang thủ công & Lưu điểm'}</span>
                    </button>
                  </>
                )}
              </div>

              {/* Partial/Manual save action when sheet is complete but auto-save was off */}
              {activeRecord && activeRecord.status === 'waiting_pages' && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => gradeAndSaveRecord(activeRecord, 'partial_graded')}
                  className="flex w-full min-h-[42px] items-center justify-center gap-2 rounded-lg border border-blue-600 bg-blue-50 px-4 py-2 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-60 cursor-pointer"
                >
                  <Save className="h-4 w-4" />
                  <span>Chấm phần đã quét (nếu thí sinh chỉ nộp trang này)</span>
                </button>
              )}

              {/* Answers preview on current page */}
              {Object.keys(scanResult.answers.mc).length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-slate-700">Phần I (Trắc nghiệm) trên tờ vừa quét</p>
                  <div className="grid grid-cols-4 gap-1.5 font-mono text-xs tabular-nums">
                    {Object.entries(scanResult.answers.mc).map(([qKey, ans]) => {
                      const st = scanResult.breakdown?.mcResults[qKey];
                      const cls =
                        st === 'correct'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                          : st === 'wrong' || st === 'multi'
                          ? 'border-red-300 bg-red-50 text-red-900'
                          : 'border-slate-200 bg-slate-50 text-slate-700';
                      return (
                        <div key={qKey} className={`rounded border px-2 py-1 text-center ${cls}`}>
                          {qKey}: <strong>{ans || '—'}</strong>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {Object.keys(scanResult.answers.tf).length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-slate-700">Phần II (Đúng/Sai) trên tờ vừa quét</p>
                  {Object.entries(scanResult.answers.tf).map(([qKey, row]) => (
                    <div
                      key={qKey}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs"
                    >
                      <span className="font-semibold text-slate-700">Câu {qKey}</span>
                      <div className="flex gap-2">
                        {(['a', 'b', 'c', 'd'] as const).map((lt) => {
                          const st = scanResult.breakdown?.tfResults[qKey]?.[lt];
                          return (
                            <span
                              key={lt}
                              className={`font-semibold ${
                                st === 'correct'
                                  ? 'text-emerald-700'
                                  : st === 'wrong'
                                  ? 'text-red-700'
                                  : 'text-slate-500'
                              }`}
                            >
                              {lt}:{row[lt] || '—'}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Auto-Stitching Session Table */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[#0F2744]" />
            <h2 className="text-sm font-semibold text-slate-900">
              Bảng ghép tự động phiên quét ({filteredRecords.length} phiếu)
            </h2>
          </div>
          {sessionStats.total > 0 && (
            <button
              type="button"
              onClick={() => {
                setStitchSession({});
                setActiveSheetUid(null);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-red-700 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Xóa phiên tạm</span>
            </button>
          )}
        </div>

        {filteredRecords.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Chưa có phiếu nào trong bộ lọc này. Khi quét Trang 1/Trang 2, hệ thống tự động gom cặp và cập nhật bảng tại đây.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Mã phiếu (sheet_uid)</th>
                  <th className="px-4 py-2.5">Học sinh / SBD</th>
                  <th className="px-4 py-2.5">Mã đề</th>
                  <th className="px-4 py-2.5">Trang đã quét</th>
                  <th className="px-4 py-2.5">Trạng thái</th>
                  <th className="px-4 py-2.5 text-right">Điểm</th>
                  <th className="px-4 py-2.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRecords.map((rec) => {
                  const missing = getMissingPages(rec);
                  const gotPages = Object.keys(rec.pages).map(Number).sort((a, b) => a - b);
                  return (
                    <tr
                      key={rec.sheetUid}
                      onClick={() => {
                        setActiveSheetUid(rec.sheetUid);
                        const latest = rec.pages[gotPages[gotPages.length - 1]];
                        if (latest?.overlayDataUrl) setOverlayUrl(latest.overlayDataUrl);
                      }}
                      className={`hover:bg-slate-50 cursor-pointer ${
                        activeSheetUid === rec.sheetUid ? 'bg-blue-50/40' : ''
                      }`}
                    >
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#0F2744]">{rec.sheetUid}</td>
                      <td className="px-4 py-2.5">
                        <span className="font-medium text-slate-900">{rec.studentName || '—'}</span>
                        {rec.studentSbd && <span className="ml-1.5 font-mono text-slate-500">({rec.studentSbd})</span>}
                      </td>
                      <td className="px-4 py-2.5 font-mono">{rec.variantCode}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        {gotPages.map((p) => `T${p}`).join(' + ')} / {rec.totalPages} trang
                      </td>
                      <td className="px-4 py-2.5">{renderStatusLabel(rec.status, missing)}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0F2744] tabular-nums">
                        {rec.lastScore !== undefined ? `${rec.lastScore}/${rec.lastMaxScore ?? exam.totalPoints}` : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                        {rec.status === 'waiting_pages' && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => gradeAndSaveRecord(rec, 'partial_graded')}
                            className="rounded-md border border-blue-600 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-800 hover:bg-blue-100 cursor-pointer"
                          >
                            Chấm phần đã quét
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
