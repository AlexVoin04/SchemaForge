import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { translate, type Locale } from '../i18n';
import { Button } from './ui';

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
        <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] p-6">
          <div className="wb-elevated w-full max-w-lg rounded-[var(--radius-lg)] p-5">
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)]">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-[var(--text)]">
                  {title}
                </h3>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {translate(locale, 'errorBoundary.description')}
                </p>
              </div>
            </div>

            {error && (
              <div className="mt-4 max-h-40 overflow-auto rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 font-mono text-[11px] text-[var(--danger)]">
                <div className="font-semibold break-words">{error.message || String(error)}</div>
                {error.stack && (
                  <pre className="mt-1.5 whitespace-pre-wrap break-all text-[10px] opacity-80">
                    {error.stack.split('\n').slice(0, 6).join('\n')}
                  </pre>
                )}
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <Button variant="primary" size="md" onClick={this.handleReset}>
                <RotateCcw className="h-3.5 w-3.5" />
                {translate(locale, 'errorBoundary.reloadModule')}
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return <React.Fragment key={resetCounter}>{this.props.children}</React.Fragment>;
  }
}
