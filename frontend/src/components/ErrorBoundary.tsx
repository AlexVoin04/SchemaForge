import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { translate, type Locale } from '../i18n';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  locale?: Locale;
  moduleName?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  resetCounter: number;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      resetCounter: 0,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Keep diagnostic info in console for debugging without crashing the entire workspace
    console.error('[SchemaForge ErrorBoundary]', this.props.moduleName ?? 'module', error, info);
  }

  private handleReset = (): void => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      resetCounter: prev.resetCounter + 1,
    }));
    this.props.onReset?.();
  };

  render(): React.ReactNode {
    const { hasError, error, resetCounter } = this.state;
    const locale: Locale = this.props.locale ?? 'ru';

    if (hasError) {
      const title = this.props.moduleName
        ? translate(locale, 'errorBoundary.titleWithModule', { module: this.props.moduleName })
        : translate(locale, 'errorBoundary.title');

      return (
        <div className="flex h-full w-full items-center justify-center bg-slate-50 p-6 dark:bg-slate-950">
          <div className="w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-6 shadow-lg dark:border-rose-900/60 dark:bg-slate-900">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600 dark:bg-rose-950/70 dark:text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {title}
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {translate(locale, 'errorBoundary.description')}
                </p>
              </div>
            </div>

            {error && (
              <div className="mt-4 max-h-40 overflow-auto rounded-xl border border-rose-200/80 bg-rose-50/70 p-3 font-mono text-[11px] text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200">
                <div className="font-semibold break-words">{error.message || String(error)}</div>
                {error.stack && (
                  <pre className="mt-1.5 whitespace-pre-wrap break-all text-[10px] opacity-75">
                    {error.stack.split('\n').slice(0, 6).join('\n')}
                  </pre>
                )}
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs hover:bg-indigo-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {translate(locale, 'errorBoundary.reloadModule')}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return <React.Fragment key={resetCounter}>{this.props.children}</React.Fragment>;
  }
}
