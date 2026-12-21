import React, { lazy, Suspense, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Code2,
  Database,
  Globe,
  KeyRound,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  Network,
  Plus,
  Shield,
  ShieldCheck,
  Sun,
  Table2,
  Wrench,
} from 'lucide-react';
import { translate, type TranslationKey } from '../i18n';
import { canAccessAdminPanel, useAppStore } from '../store/useAppStore';
import type { WorkspaceTab } from '../types/api';
import { ChangeOwnPasswordModal } from './ChangeOwnPasswordModal';
import { ConnectionScreen } from './ConnectionScreen';
import { ErrorBoundary } from './ErrorBoundary';
import { ObjectExplorer } from './ObjectExplorer';

const SqlIde = lazy(() => import('./SqlIde').then((m) => ({ default: m.SqlIde })));
const EditableDataGrid = lazy(() =>
  import('./EditableDataGrid').then((m) => ({ default: m.EditableDataGrid })),
);
const TableDesigner = lazy(() =>
  import('./TableDesigner').then((m) => ({ default: m.TableDesigner })),
);
const ErdEditor = lazy(() =>
  import('./erd/ErdEditor').then((m) => ({ default: m.ErdEditor })),
);
const DataTransferWizard = lazy(() =>
  import('./DataTransferWizard').then((m) => ({ default: m.DataTransferWizard })),
);
const AdminPanel = lazy(() =>
  import('./AdminPanel').then((m) => ({ default: m.AdminPanel })),
);

export const WorkspaceShell: React.FC = () => {
  const {
    mode,
    version,
    theme,
    locale,
    session,
    connections,
    activeConnectionId,
    activeTab,
    capabilitiesByConn,
    showNewConnectionModal,
    loggingOut,
    toggleTheme,
    toggleLocale,
    setActiveTab,
    setShowNewConnectionModal,
    endSession,
    loadCapabilities,
  } = useAppStore();

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const activeConnection =
    connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;

  const activeCapabilities = activeConnection
    ? capabilitiesByConn[activeConnection.id]
    : undefined;
  const [showChangePassword, setShowChangePassword] = useState(false);

  const canSeeAdminTab = canAccessAdminPanel(activeCapabilities);

  useEffect(() => {
    if (activeConnection && !activeCapabilities) {
      void loadCapabilities(activeConnection.id);
    }
  }, [activeConnection, activeCapabilities, loadCapabilities]);

  useEffect(() => {
    if (activeTab === 'admin' && !canSeeAdminTab) {
      setActiveTab('sql');
    }
  }, [activeTab, canSeeAdminTab, setActiveTab]);

  const tabs: { id: WorkspaceTab; label: string; icon: React.ReactNode }[] = [
    { id: 'sql', label: t('tab.sql'), icon: <Code2 className="h-4 w-4" /> },
    { id: 'data', label: t('tab.data'), icon: <Table2 className="h-4 w-4" /> },
    { id: 'designer', label: t('tab.designer'), icon: <Wrench className="h-4 w-4" /> },
    { id: 'erd', label: t('tab.erd'), icon: <Network className="h-4 w-4" /> },
    { id: 'transfer', label: t('tab.transfer'), icon: <ArrowLeftRight className="h-4 w-4" /> },
    ...(canSeeAdminTab
      ? [{ id: 'admin' as WorkspaceTab, label: t('tab.admin'), icon: <Shield className="h-4 w-4" /> }]
      : []),
  ];

  const tabLoadingFallback = (
    <div className="flex h-full items-center justify-center bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
      <div className="flex items-center gap-2 text-xs">
        <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
        <span>{t('common.loading')}</span>
      </div>
    </div>
  );

  return (
    <div className="flex h-full flex-col bg-slate-100 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Header */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Database className="h-4 w-4" />
          </div>
          <div className="hidden sm:flex items-center gap-2">
            <span className="text-sm font-semibold tracking-tight">{t('app.title')}</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {mode === 'desktop' ? <Monitor className="h-3 w-3" /> : <Globe className="h-3 w-3" />}
              {mode === 'desktop' ? t('mode.desktop') : t('mode.web')}
            </span>
          </div>

          {activeConnection && (
            <div className="flex items-center gap-1.5 min-w-0">
              <div
                title={activeConnection.serverVersion}
                className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-1 text-xs text-emerald-900 min-w-0 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                <span className="shrink-0 font-semibold uppercase text-[10px]">
                  {activeConnection.engine === 'postgres' ? 'PG' : 'MSSQL'}
                </span>
                <span className="truncate font-mono">
                  {activeConnection.username}@{activeConnection.host}:{activeConnection.port}/
                  {activeConnection.database}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowChangePassword(true)}
                title={t('password.changeBtn')}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <KeyRound className="h-3.5 w-3.5 text-indigo-500" />
                <span className="hidden xl:inline">{t('password.changeBtn')}</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowNewConnectionModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{t('workspace.newConnection')}</span>
          </button>

          <button
            type="button"
            onClick={toggleLocale}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {t('lang.toggle')}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <button
            type="button"
            disabled={loggingOut}
            onClick={endSession}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-rose-700 disabled:opacity-50"
          >
            {loggingOut ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span>{loggingOut ? t('workspace.endingSession') : t('workspace.endSession')}</span>
          </button>
        </div>
      </header>

      {/* Main Split */}
      <div className="flex flex-1 min-h-0">
        {/* Collapsible Object Explorer Sidebar */}
        <ObjectExplorer />

        {/* Center Pane */}
        <main className="flex flex-1 flex-col min-w-0">
          {/* Workspace Tabs */}
          <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-3 dark:border-slate-800 dark:bg-slate-900 overflow-x-auto">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium whitespace-nowrap transition ${
                    active
                      ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-300'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Active Workspace Content */}
          <div className="flex-1 min-h-0 overflow-hidden">
            <ErrorBoundary
              key={activeTab}
              locale={locale}
              moduleName={tabs.find((tab) => tab.id === activeTab)?.label}
            >
              <Suspense fallback={tabLoadingFallback}>
                {activeTab === 'sql' && <SqlIde />}
                {activeTab === 'data' && <EditableDataGrid />}
                {activeTab === 'designer' && <TableDesigner />}
                {activeTab === 'erd' && <ErdEditor />}
                {activeTab === 'transfer' && <DataTransferWizard />}
                {activeTab === 'admin' && canSeeAdminTab && <AdminPanel />}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {/* Status Bar */}
      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-slate-200 bg-white px-4 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('status.isolatedSession')}
          </span>
          {session && (
            <span className="font-mono">
              {t('status.ttl', { min: Math.round(session.ttlSeconds / 60) })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden sm:inline">{t('status.noPrivacyRisk')}</span>
          <span className="font-mono">v{version}</span>
        </div>
      </footer>

      {showNewConnectionModal && (
        <ConnectionScreen modalMode onClose={() => setShowNewConnectionModal(false)} />
      )}
      {showChangePassword && activeConnection && (
        <ChangeOwnPasswordModal
          connection={activeConnection}
          locale={locale}
          onClose={() => setShowChangePassword(false)}
        />
      )}
    </div>
  );
};
