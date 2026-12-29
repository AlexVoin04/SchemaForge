import React, { lazy, Suspense, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Code2,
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
import logoMark from '../assets/logo-mark.svg';
import { translate, type TranslationKey } from '../i18n';
import { canAccessAdminPanel, useAppStore } from '../store/useAppStore';
import type { WorkspaceTab } from '../types/api';
import { ChangeOwnPasswordModal } from './ChangeOwnPasswordModal';
import { ConnectionScreen } from './ConnectionScreen';
import { ErrorBoundary } from './ErrorBoundary';
import { ObjectExplorer } from './ObjectExplorer';
import { Badge, Button } from './ui';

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
    { id: 'sql', label: t('tab.sql'), icon: <Code2 className="h-3.5 w-3.5" /> },
    { id: 'data', label: t('tab.data'), icon: <Table2 className="h-3.5 w-3.5" /> },
    { id: 'designer', label: t('tab.designer'), icon: <Wrench className="h-3.5 w-3.5" /> },
    { id: 'erd', label: t('tab.erd'), icon: <Network className="h-3.5 w-3.5" /> },
    { id: 'transfer', label: t('tab.transfer'), icon: <ArrowLeftRight className="h-3.5 w-3.5" /> },
    ...(canSeeAdminTab
      ? [{ id: 'admin' as WorkspaceTab, label: t('tab.admin'), icon: <Shield className="h-3.5 w-3.5" /> }]
      : []),
  ];

  const tabLoadingFallback = (
    <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-muted)]">
      <div className="flex items-center gap-2 text-xs">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
        <span>{t('common.loading')}</span>
      </div>
    </div>
  );

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text)]">
      {/* Top Header (Classic Workbench 42px) */}
      <header className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <img
            src={logoMark}
            alt="SchemaForge"
            width={24}
            height={24}
            className="h-6 w-6 shrink-0"
          />
          <div className="hidden sm:flex items-center gap-1.5">
            <span className="text-[13px] font-semibold tracking-tight text-[var(--text)]">
              {t('app.title')}
            </span>
            <Badge tone="neutral" className="text-[10px]">
              {mode === 'desktop' ? <Monitor className="h-2.5 w-2.5" /> : <Globe className="h-2.5 w-2.5" />}
              {mode === 'desktop' ? t('mode.desktop') : t('mode.web')}
            </Badge>
          </div>

          {activeConnection && (
            <>
              <span className="hidden sm:inline-block h-4 w-px bg-[var(--border)]" />
              <div className="flex min-w-0 items-center gap-1">
                <div
                  title={activeConnection.serverVersion}
                  className="flex min-w-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text)]"
                >
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--run)]" />
                  <span className="shrink-0 font-mono text-[10px] font-semibold uppercase text-[var(--text-secondary)]">
                    {activeConnection.engine === 'postgres' ? 'PG' : 'MSSQL'}
                  </span>
                  <span className="truncate font-mono tabular-nums text-[var(--text-secondary)]">
                    {activeConnection.username}@{activeConnection.host}:{activeConnection.port}/
                    <span className="text-[var(--text)]">{activeConnection.database}</span>
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setShowChangePassword(true)}
                  title={t('password.changeBtn')}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">{t('password.changeBtn')}</span>
                </Button>
              </div>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setShowNewConnectionModal(true)}
            className="h-7 px-2"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{t('workspace.newConnection')}</span>
          </Button>

          <Button
            variant="ghost"
            size="xs"
            onClick={toggleLocale}
            className="h-7 px-2 font-mono text-[11px]"
          >
            {t('lang.toggle')}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            title={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </Button>

          <span className="h-4 w-px bg-[var(--border)]" />

          <Button
            variant="danger-ghost"
            size="xs"
            disabled={loggingOut}
            onClick={endSession}
            className="h-7 border-[var(--border)] px-2 hover:border-[var(--danger-border)]"
          >
            {loggingOut ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span>{loggingOut ? t('workspace.endingSession') : t('workspace.endSession')}</span>
          </Button>
        </div>
      </header>

      {/* Main Split */}
      <div className="flex flex-1 min-h-0">
        {/* Collapsible Object Explorer Sidebar */}
        <ObjectExplorer />

        {/* Center Pane */}
        <main className="flex flex-1 flex-col min-w-0 bg-[var(--bg-canvas)]">
          {/* Workspace Tabs — JetBrains New UI flat style */}
          <div className="flex h-9 shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--bg-app)] px-2">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'border-[var(--accent)] text-[var(--text)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'
                  }`}
                >
                  <span className={active ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}>
                    {tab.icon}
                  </span>
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Active Workspace Content */}
          <div className="flex-1 min-h-0 overflow-hidden bg-[var(--bg-canvas)]">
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

      {/* Compact Status Bar (24px) */}
      <footer className="flex h-6 shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--bg-app)] px-3 text-[11px] text-[var(--text-muted)]">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <ShieldCheck className="h-3 w-3 text-[var(--run)]" />
            {t('status.isolatedSession')}
          </span>
          {session && (
            <span className="font-mono tabular-nums">
              {t('status.ttl', { min: Math.round(session.ttlSeconds / 60) })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden sm:inline">{t('status.noPrivacyRisk')}</span>
          <span className="font-mono tabular-nums">v{version}</span>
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
