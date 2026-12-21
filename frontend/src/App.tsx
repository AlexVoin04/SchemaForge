import React, { useEffect } from 'react';
import { Loader2, XCircle } from 'lucide-react';
import { ConnectionScreen } from './components/ConnectionScreen';
import { WorkspaceShell } from './components/WorkspaceShell';
import { translate } from './i18n';
import { useAppStore } from './store/useAppStore';

export const App: React.FC = () => {
  const { bootstrapped, bootstrapError, connections, locale, bootstrap } = useAppStore();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  if (!bootstrapped) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
        <div className="flex items-center gap-2 text-xs">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
          <span>{translate(locale, 'common.loading')}</span>
        </div>
      </div>
    );
  }

  if (bootstrapError) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] p-6">
        <div className="wb-elevated max-w-md rounded-[var(--radius-lg)] p-6 text-center">
          <XCircle className="mx-auto mb-3 h-7 w-7 text-[var(--danger)]" />
          <p className="text-sm font-medium text-[var(--text)]">
            {translate(locale, 'error.network')}
          </p>
          <p className="mt-2 font-mono text-xs text-[var(--text-muted)]">
            {bootstrapError}
          </p>
        </div>
      </div>
    );
  }

  return connections.length > 0 ? <WorkspaceShell /> : <ConnectionScreen />;
};

export default App;
