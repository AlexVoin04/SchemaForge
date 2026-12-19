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
      <div className="flex h-full items-center justify-center bg-slate-50 text-slate-600 dark:bg-slate-950 dark:text-slate-300">
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-600 dark:text-indigo-400" />
          <span>{translate(locale, 'common.loading')}</span>
        </div>
      </div>
    );
  }

  if (bootstrapError) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 p-6 dark:bg-slate-950">
        <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm dark:border-rose-900/60 dark:bg-slate-900">
          <XCircle className="mx-auto mb-3 h-8 w-8 text-rose-500" />
          <p className="text-sm font-medium text-rose-700 dark:text-rose-300">
            {translate(locale, 'error.network')}
          </p>
          <p className="mt-2 font-mono text-xs text-slate-500 dark:text-slate-400">
            {bootstrapError}
          </p>
        </div>
      </div>
    );
  }

  return connections.length > 0 ? <WorkspaceShell /> : <ConnectionScreen />;
};

export default App;
