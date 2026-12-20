import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI ErrorBoundary caught an error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto max-w-lg py-16 px-4 text-center">
          <div className="rounded-2xl border border-[#0a2472]/20 dark:border-white/15 bg-[#eaf1ff] dark:bg-[#051650]/90 p-8 space-y-4">
            <h2 className="font-display text-xl font-bold text-[#00072d] dark:text-white">
              Terjadi Gangguan Tampilan Sementara
            </h2>
            <p className="text-sm text-[#051650]/80 dark:text-[#eef3ff]/80">
              Data transaksi Anda yang sudah tersimpan tetap aman. Silakan muat ulang halaman untuk melanjutkan pembukuan.
            </p>
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false })}
                className="rounded-xl border border-[#0a2472]/25 dark:border-white/25 px-5 py-2.5 text-sm font-semibold text-[#00072d] dark:text-white hover:bg-white/60 dark:hover:bg-white/10 cursor-pointer"
              >
                Coba Lagi
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-xl bg-[#0a2472] hover:bg-[#123499] px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
              >
                Muat Ulang Halaman
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
