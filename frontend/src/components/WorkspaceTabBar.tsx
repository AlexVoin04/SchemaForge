import React, { useEffect, useState } from 'react';
import { Loader2, Plus, X } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../i18n';
import { Button } from './ui';

export interface WorkspaceTabItem {
  id: string;
  title: string;
  subtitle?: string;
  tooltip?: string;
  icon?: React.ReactNode;
  isDirty?: boolean;
  disconnected?: boolean;
  loading?: boolean;
}

interface TabContextMenuState {
  tabId: string;
  x: number;
  y: number;
}

interface PendingCloseConfirm {
  kind: 'single' | 'others' | 'all';
  tabId?: string;
  singleTitle?: string;
  dirtyCount: number;
}

export interface WorkspaceTabBarProps {
  tabs: WorkspaceTabItem[];
  activeTabId: string | null;
  locale: Locale;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseOtherTabs: (tabId: string) => void;
  onCloseAllTabs: () => void;
  onAddTab?: () => void;
  addTabTitle?: string;
  addTabDisabled?: boolean;
  /** Minimum tabs that must stay open (e.g., 1 for SQL editor, 0 for Data/Designer/ERD). Default: 0 */
  minTabs?: number;
  /** Optional double-click handler (e.g., inline rename in SQL editor) */
  onDoubleClickTab?: (tab: WorkspaceTabItem) => void;
  /** Optional custom title renderer (e.g., inline rename input in SQL editor) */
  renderTabTitle?: (tab: WorkspaceTabItem) => React.ReactNode;
  /** Optional extra context menu items placed above the standard Close / Close Others / Close All items */
  renderExtraContextMenuItems?: (tab: WorkspaceTabItem, closeMenu: () => void) => React.ReactNode;
  /**
   * Optional custom single-tab close interceptor (e.g., SQL editor's 3-button Save & Close modal).
   * Return `true` if handled externally; return `false` to fall back to default confirmation/close.
   */
  onInterceptCloseTab?: (tab: WorkspaceTabItem) => boolean;
}

export const WorkspaceTabBar: React.FC<WorkspaceTabBarProps> = ({
  tabs,
  activeTabId,
  locale,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseAllTabs,
  onAddTab,
  addTabTitle,
  addTabDisabled = false,
  minTabs = 0,
  onDoubleClickTab,
  renderTabTitle,
  renderExtraContextMenuItems,
  onInterceptCloseTab,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const [confirmState, setConfirmState] = useState<PendingCloseConfirm | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = () => setContextMenu(null);
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('click', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [contextMenu]);

  const canCloseSingle = tabs.length > minTabs;
  const canCloseOthers = tabs.length > 1;
  const canCloseAll = tabs.length > minTabs;

  const requestCloseOne = (tab: WorkspaceTabItem) => {
    if (!canCloseSingle) return;
    if (onInterceptCloseTab && onInterceptCloseTab(tab)) {
      return;
    }
    if (tab.isDirty) {
      setConfirmState({
        kind: 'single',
        tabId: tab.id,
        singleTitle: tab.title,
        dirtyCount: 1,
      });
      return;
    }
    onCloseTab(tab.id);
  };

  const requestCloseOthers = (keepTab: WorkspaceTabItem) => {
    if (!canCloseOthers) return;
    const dirtyOthers = tabs.filter((item) => item.id !== keepTab.id && item.isDirty);
    if (dirtyOthers.length > 0) {
      setConfirmState({
        kind: 'others',
        tabId: keepTab.id,
        dirtyCount: dirtyOthers.length,
      });
      return;
    }
    onCloseOtherTabs(keepTab.id);
  };

  const requestCloseAll = () => {
    if (!canCloseAll) return;
    const dirtyTabs = tabs.filter((item) => item.isDirty);
    if (dirtyTabs.length > 0) {
      setConfirmState({
        kind: 'all',
        dirtyCount: dirtyTabs.length,
      });
      return;
    }
    onCloseAllTabs();
  };

  const executeConfirmedClose = () => {
    if (!confirmState) return;
    const pending = confirmState;
    setConfirmState(null);
    if (pending.kind === 'single' && pending.tabId) {
      onCloseTab(pending.tabId);
    } else if (pending.kind === 'others' && pending.tabId) {
      onCloseOtherTabs(pending.tabId);
    } else if (pending.kind === 'all') {
      onCloseAllTabs();
    }
  };

  const contextMenuTab = contextMenu
    ? tabs.find((item) => item.id === contextMenu.tabId) ?? null
    : null;

  return (
    <>
      <div
        role="tablist"
        className="flex h-8 shrink-0 items-stretch gap-0.5 overflow-x-auto overflow-y-hidden border-b border-[var(--border)] bg-[var(--bg-app)] px-2 select-none"
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const customTitle = renderTabTitle?.(tab);
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              onClick={() => onSelectTab(tab.id)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                }
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                  requestCloseOne(tab);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setContextMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
              }}
              onDoubleClick={() => onDoubleClickTab?.(tab)}
              title={tab.tooltip ?? tab.title}
              className={`group flex shrink-0 cursor-pointer items-center gap-1.5 border-x border-t-2 px-2.5 text-xs transition-colors ${
                isActive
                  ? 'border-x-[var(--border)] border-t-[var(--accent)] bg-[var(--bg-canvas)] font-medium text-[var(--text)]'
                  : 'border-x-transparent border-t-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'
              }`}
            >
              {tab.loading ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--run)]" />
              ) : tab.icon ? (
                <span
                  className={`shrink-0 ${
                    isActive ? 'text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {tab.icon}
                </span>
              ) : null}

              {customTitle !== undefined ? (
                customTitle
              ) : (
                <span className="inline-flex max-w-[160px] items-center gap-1">
                  {tab.isDirty && (
                    <span
                      title={t('tabs.unsavedChanges')}
                      className="shrink-0 font-bold text-[var(--warning)]"
                    >
                      •
                    </span>
                  )}
                  <span className="truncate">{tab.title}</span>
                </span>
              )}

              {tab.subtitle && (
                <span className="max-w-[175px] truncate font-mono text-[10px] text-[var(--text-muted)]">
                  {tab.subtitle}
                </span>
              )}

              {tab.disconnected && (
                <span
                  title={t('tabs.disconnectedHint')}
                  className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-1 py-0 text-[9px] font-medium text-[var(--text-muted)]"
                >
                  {t('tabs.disconnectedBadge')}
                </span>
              )}

              {canCloseSingle && (
                <button
                  type="button"
                  aria-label={t('tabs.ctxClose')}
                  onClick={(e) => {
                    e.stopPropagation();
                    requestCloseOne(tab);
                  }}
                  className="rounded p-0.5 text-[var(--text-muted)] opacity-60 hover:bg-[var(--bg-hover)] hover:text-[var(--text)] hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}

        {onAddTab && (
          <button
            type="button"
            disabled={addTabDisabled}
            onClick={onAddTab}
            title={addTabTitle ?? t('tabs.newTab')}
            className="my-1 ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Tab Context Menu */}
      {contextMenu && contextMenuTab && (
        <div
          style={{
            left: Math.min(contextMenu.x, Math.max(8, window.innerWidth - 196)),
            top: Math.min(contextMenu.y, Math.max(8, window.innerHeight - 210)),
          }}
          onClick={(e) => e.stopPropagation()}
          className="wb-popover fixed z-50 w-44 rounded-[var(--radius-md)] p-1 text-xs"
        >
          {renderExtraContextMenuItems && (
            <>
              {renderExtraContextMenuItems(contextMenuTab, () => setContextMenu(null))}
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
            </>
          )}

          <button
            type="button"
            disabled={!canCloseSingle}
            onClick={() => {
              const target = contextMenuTab;
              setContextMenu(null);
              requestCloseOne(target);
            }}
            className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>{t('tabs.ctxClose')}</span>
          </button>

          <button
            type="button"
            disabled={!canCloseOthers}
            onClick={() => {
              const target = contextMenuTab;
              setContextMenu(null);
              requestCloseOthers(target);
            }}
            className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span className="inline-block w-3.5" />
            <span>{t('tabs.ctxCloseOthers')}</span>
          </button>

          <button
            type="button"
            disabled={!canCloseAll}
            onClick={() => {
              setContextMenu(null);
              requestCloseAll();
            }}
            className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[var(--danger)] hover:bg-[var(--danger-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span className="inline-block w-3.5" />
            <span>{t('tabs.ctxCloseAll')}</span>
          </button>
        </div>
      )}

      {/* Confirm Closing Dirty Tab(s) */}
      {confirmState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--backdrop)' }}
        >
          <div className="wb-elevated w-full max-w-sm rounded-[var(--radius-lg)] p-5">
            <h3 className="text-sm font-semibold text-[var(--text)]">
              {confirmState.kind === 'single'
                ? t('tabs.closeDirtyTitle', { name: confirmState.singleTitle ?? '' })
                : t('tabs.closeDirtyMultipleTitle', { count: confirmState.dirtyCount })}
            </h3>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">
              {confirmState.kind === 'single'
                ? t('tabs.closeDirtyMessage')
                : t('tabs.closeDirtyMultipleMessage', { count: confirmState.dirtyCount })}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setConfirmState(null)}>
                {t('common.cancel')}
              </Button>
              <Button variant="danger" size="sm" onClick={executeConfirmedClose}>
                {t('tabs.closeWithoutSaving')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
