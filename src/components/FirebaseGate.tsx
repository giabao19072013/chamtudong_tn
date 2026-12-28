import React from 'react';
import { AlertTriangle, Database, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ConnectionCheckResult } from '../firebase/config';
import { firebaseProjectId, firestoreDatabaseId } from '../firebase/config';
import { PWAInstallButton } from './PWAControls';

interface FirebaseGateProps {
  connection: ConnectionCheckResult;
  onRetry: () => void;
  onSignIn: () => void;
  authLoading: boolean;
  authError: string | null;
}

export const FirebaseGate: React.FC<FirebaseGateProps> = ({
  connection,
  onRetry,
  onSignIn,
  authLoading,
  authError,
}) => {
  const isChecking = connection.status === 'checking';
  const isBlocked = connection.status === 'offline' || connection.status === 'error';

  return (
    <div className="flex min-h-screen flex-col bg-[#F8FAFC]">
      <header className="flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-8">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F2744] text-white">
            <ShieldCheck className="h-4.5 w-4.5" />
          </div>
          <span className="text-base font-bold tracking-tight text-[#0F2744]">KhảoThí AI</span>
        </div>
        <PWAInstallButton compact />
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 items-center px-4 py-10 sm:px-8">
        <div className="grid w-full grid-cols-1 items-stretch gap-10 lg:grid-cols-12 lg:gap-12">
          {/* Left editorial column */}
          <div className="flex flex-col justify-center lg:col-span-7">
            <p className="text-xs font-semibold tracking-wide text-[#1D4ED8]">
              Hệ thống khảo thí tích hợp OMR &amp; AI
            </p>
            <h1
              className="mt-3 max-w-xl text-3xl font-bold leading-[1.22] tracking-tight text-[#0F172A] sm:text-4xl lg:leading-[1.2]"
              style={{ textWrap: 'balance' }}
            >
              Soạn đề đa phương tiện, xuất phiếu OMR chuẩn và chấm bài tức thì bằng điện thoại
            </h1>
            <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-slate-600">
              Quản lý toàn bộ quy trình kiểm tra trên một không gian thống nhất: nhập câu hỏi theo quy định chuẩn,
              trộn tối đa 3 mã đề, sinh PDF in 2 mặt tự chèn trang trắng và tự động quét chấm điểm OMR ngay trên camera.
            </p>

            <div className="mt-7 grid grid-cols-3 gap-4 border-t border-slate-200 pt-5 text-xs text-slate-600">
              <div>
                <p className="font-mono text-lg font-bold text-[#0F2744] tabular-nums">5 mm</p>
                <p className="mt-0.5 leading-snug">Lề phiếu OMR siêu mỏng</p>
              </div>
              <div>
                <p className="text-lg font-bold text-[#0F2744] tabular-nums">3 mã đề</p>
                <p className="mt-0.5 leading-snug">Trộn câu hỏi &amp; đáp án</p>
              </div>
              <div>
                <p className="font-mono text-lg font-bold text-[#0F2744] tabular-nums">&lt; 0.5 s</p>
                <p className="mt-0.5 leading-snug">Nhận diện &amp; chấm phiếu</p>
              </div>
            </div>
          </div>

          {/* Right Firebase-First Auth & Connection card */}
          <div className="flex flex-col justify-center lg:col-span-5">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              {/* Step 1: Database Connection Verification */}
              <div className="flex items-start gap-3 border-b border-slate-100 pb-4">
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    isChecking
                      ? 'bg-slate-100 text-slate-600'
                      : isBlocked
                      ? 'bg-red-50 text-red-700'
                      : 'bg-emerald-50 text-emerald-700'
                  }`}
                >
                  {isBlocked ? <AlertTriangle className="h-5 w-5" /> : <Database className="h-5 w-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-900">
                    {isChecking
                      ? 'Đang kiểm tra kết nối Firebase...'
                      : isBlocked
                      ? 'Chưa kết nối được cơ sở dữ liệu'
                      : 'Cơ sở dữ liệu Firestore đã sẵn sàng'}
                  </p>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                    {firebaseProjectId} · {connection.status === 'connected' ? `${connection.latencyMs}ms` : firestoreDatabaseId.slice(0, 18)}
                  </p>
                </div>
              </div>

              {isBlocked ? (
                <div className="mt-4 space-y-4">
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-xs leading-relaxed text-red-900">
                    <p className="font-semibold">Mọi thao tác tạo đề, sinh phiếu và chấm bài tạm bị khóa an toàn.</p>
                    <p className="mt-1">
                      Vui lòng kiểm tra kết nối mạng hoặc xác nhận Firestore Database đã được bật trong dự án{' '}
                      <span className="font-mono font-medium">{firebaseProjectId}</span>.
                    </p>
                    {connection.message && (
                      <p className="mt-1.5 font-mono text-[11px] text-red-800">{connection.message}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onRetry}
                    className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E3A5F] cursor-pointer"
                  >
                    <RefreshCw className="h-4 w-4" />
                    Thử kết nối lại Firebase
                  </button>
                </div>
              ) : (
                <div className="mt-5 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Đăng nhập tài khoản Giáo viên</h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      Kho đề thi, ngân hàng phiếu OMR, danh sách lớp và lịch sử chấm bài được đồng bộ riêng tư theo tài khoản của bạn.
                    </p>
                  </div>

                  {authError && (
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                      {authError}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={isChecking || authLoading}
                    onClick={onSignIn}
                    className="flex w-full min-h-[46px] items-center justify-center gap-2.5 rounded-lg bg-[#0F2744] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E3A5F] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                  >
                    {isChecking || authLoading ? (
                      <>
                        <RefreshCw className="h-4 w-4 animate-spin" />
                        <span>{isChecking ? 'Đang xác minh CSDL...' : 'Đang đăng nhập...'}</span>
                      </>
                    ) : (
                      <>
                        <Lock className="h-4 w-4" />
                        <span>Tiếp tục với Google</span>
                      </>
                    )}
                  </button>

                  <p className="text-center text-[11px] text-slate-500">
                    Xác thực an toàn qua Firebase Authentication
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
