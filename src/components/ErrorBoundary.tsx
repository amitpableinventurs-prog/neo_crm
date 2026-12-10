import React from 'react';
import { ShieldAlert, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  detail: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', detail: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let message = 'An unexpected error occurred in the workspace.';
    let detail = error.message || '';

    try {
      const parsed = JSON.parse(error.message) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      if (parsed.operationType && parsed.error) {
        message = `Database access denied (${parsed.operationType.toUpperCase()})`;
        detail = `${parsed.error}${parsed.path ? ` — Path: ${parsed.path}` : ''}`;
      }
    } catch {
      // Plain error message
    }

    return { hasError: true, message, detail };
  }

  componentDidCatch(error: Error): void {
    console.error('Neonage CRM ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-slate-200 rounded-xl p-8">
            <div className="flex items-center gap-3 text-[#142A48] mb-4">
              <ShieldAlert className="w-6 h-6 text-amber-600 shrink-0" />
              <h2 className="text-lg font-semibold">{this.state.message}</h2>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed mb-6 break-words">
              {this.state.detail}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#142A48] rounded-lg hover:opacity-95 transition-opacity whitespace-nowrap"
            >
              <RotateCcw className="w-4 h-4" />
              Reload Workspace
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
