import React from 'react';

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || 'Terjadi gangguan tak terduga pada aplikasi.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-lg w-full shadow-sm">
            <h1 className="text-lg font-extrabold text-slate-900">
              Terjadi Gangguan Sistem
            </h1>
            <p className="text-sm text-slate-600 mt-2">
              Aplikasi mengalami kendala saat memuat atau menyinkronkan data. Silakan muat ulang halaman.
            </p>
            <pre className="mt-3 p-3 bg-slate-100 rounded-lg text-xs text-red-700 overflow-auto max-h-40 font-mono">
              {this.state.errorMessage}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 px-4 py-2.5 bg-teal-700 text-white rounded-lg text-sm font-bold hover:bg-teal-800 transition-colors cursor-pointer"
            >
              Muat Ulang Halaman
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
