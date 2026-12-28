import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'Đã xảy ra lỗi không mong muốn.' };
  }

  componentDidCatch(error: Error) {
    console.error('ErrorBoundary caught:', error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    let display = this.state.message;
    try {
      const parsed = JSON.parse(this.state.message) as { error?: string; operationType?: string; path?: string };
      if (parsed.error && parsed.operationType) {
        display = `Lỗi Firestore (${parsed.operationType} tại ${parsed.path || 'gốc'}): ${parsed.error}`;
      }
    } catch {
      // keep raw message
    }
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
        <div className="w-full max-w-md rounded-xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-red-700">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="mt-3 text-base font-semibold text-slate-900">Đã xảy ra lỗi hệ thống</h2>
          <p className="mt-2 break-words text-xs leading-relaxed text-slate-600">{display}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#0F2744] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E3A5F] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Tải lại ứng dụng
          </button>
        </div>
      </div>
    );
  }
}
