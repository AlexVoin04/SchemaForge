import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  Network,
  Play,
  Plus,
  Power,
  RefreshCw,
  Shield,
  Table2,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import type { TranslationKey } from '../i18n';
import {
  buildExplorerContextMenu,
  computeMenuPosition,
  computeSubmenuPosition,
  type ExplorerMenuActionId,
  type ExplorerMenuContext,
  type ExplorerMenuEntry,
} from '../utils/objectExplorerMenu';

export interface ExplorerContextMenuProps {
  x: number;
  y: number;
  context: ExplorerMenuContext;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onAction: (actionId: ExplorerMenuActionId, entry: ExplorerMenuEntry) => void;
}

const MENU_ITEM_CLS =
  'flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40';
const MENU_WARNING_CLS =
  'flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-[var(--warning)] hover:bg-[var(--warning-subtle)]';
const MENU_DANGER_CLS =
  'flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-[var(--danger)] hover:bg-[var(--danger-subtle)]';

function renderMenuIcon(actionId?: ExplorerMenuActionId, isDanger?: boolean, isWarning?: boolean) {
  const mutedCls = isDanger
    ? 'h-3.5 w-3.5 shrink-0 text-[var(--danger)]'
    : isWarning
      ? 'h-3.5 w-3.5 shrink-0 text-[var(--warning)]'
      : 'h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]';

  switch (actionId) {
    case 'refreshDatabases':
    case 'refresh':
      return <RefreshCw className={mutedCls} />;
    case 'newQueryServer':
    case 'newQueryHere':
    case 'generateScript':
    case 'scriptCreate':
    case 'scriptSelect':
    case 'scriptInsert':
    case 'scriptUpdate':
    case 'scriptDelete':
      return <FileCode2 className={mutedCls} />;
    case 'createDatabase':
    case 'createTable':
      return <Plus className={mutedCls} />;
    case 'openServerAdmin':
    case 'openAdmin':
      return <Shield className={mutedCls} />;
    case 'disconnect':
      return <Power className={mutedCls} />;
    case 'runSqlFile':
    case 'selectTop1000':
      return <Play className="h-3.5 w-3.5 shrink-0 text-[var(--run)]" />;
    case 'exportDatabase':
    case 'exportSchema':
    case 'exportSchemaTables':
    case 'exportTable':
      return <Download className={mutedCls} />;
    case 'importData':
    case 'importIntoNewTable':
    case 'importIntoTable':
      return <Upload className={mutedCls} />;
    case 'openErd':
    case 'openTableOnErd':
      return <Network className={mutedCls} />;
    case 'openDataEditor':
      return <Table2 className={mutedCls} />;
    case 'editTableStructure':
      return <Wrench className={mutedCls} />;
    case 'copyName':
      return <Copy className={mutedCls} />;
    case 'truncate':
      return <AlertTriangle className={mutedCls} />;
    case 'drop':
    case 'dropDatabase':
      return <Trash2 className={mutedCls} />;
    default:
      return null;
  }
}

export const ExplorerContextMenu: React.FC<ExplorerContextMenuProps> = ({
  x,
  y,
  context,
  t,
  onAction,
}) => {
  const entries = useMemo(() => buildExplorerContextMenu(context), [context]);

  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const anchorRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const closeTimerRef = useRef<number | null>(null);

  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>(() =>
    computeMenuPosition(x, y, 236, 360, window.innerWidth, window.innerHeight),
  );
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [submenuPos, setSubmenuPos] = useState<{ left: number; top: number; openLeft: boolean }>({
    left: x + 230,
    top: y,
    openLeft: false,
  });

  const cancelCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleCloseSubmenu = () => {
    cancelCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpenSubmenuId(null);
      closeTimerRef.current = null;
    }, 180);
  };

  useEffect(() => {
    return () => cancelCloseTimer();
  }, []);

  useEffect(() => {
    setOpenSubmenuId(null);
  }, [x, y, context]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setMenuPos(
      computeMenuPosition(x, y, rect.width, rect.height, window.innerWidth, window.innerHeight),
    );
  }, [x, y, entries]);

  useLayoutEffect(() => {
    if (!openSubmenuId) return;
    const anchorEl = anchorRefs.current[openSubmenuId];
    const subEl = submenuRef.current;
    if (!anchorEl || !subEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const subRect = subEl.getBoundingClientRect();
    setSubmenuPos(
      computeSubmenuPosition(
        {
          left: anchorRect.left,
          right: anchorRect.right,
          top: anchorRect.top,
          bottom: anchorRect.bottom,
        },
        subRect.width || 184,
        subRect.height || 168,
        window.innerWidth,
        window.innerHeight,
      ),
    );
  }, [openSubmenuId, menuPos]);

  if (entries.length === 0) return null;

  const activeSubmenu = openSubmenuId
    ? entries.find((e) => e.kind === 'submenu' && e.id === openSubmenuId)
    : undefined;

  return (
    <>
      <div
        ref={menuRef}
        role="menu"
        style={{ left: menuPos.left, top: menuPos.top }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        className="wb-popover fixed z-50 w-[236px] rounded-[var(--radius-md)] p-1 text-xs"
      >
        {entries.map((entry) => {
          if (entry.kind === 'separator') {
            return (
              <div
                key={entry.id}
                role="separator"
                className="my-1 border-t border-[var(--border-subtle)]"
              />
            );
          }

          if (entry.kind === 'submenu') {
            const isOpen = openSubmenuId === entry.id;
            return (
              <button
                key={entry.id}
                ref={(el) => {
                  anchorRefs.current[entry.id] = el;
                }}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                onMouseEnter={() => {
                  cancelCloseTimer();
                  setOpenSubmenuId(entry.id);
                }}
                onMouseLeave={scheduleCloseSubmenu}
                onClick={(e) => {
                  e.stopPropagation();
                  cancelCloseTimer();
                  setOpenSubmenuId((prev) => (prev === entry.id ? null : entry.id));
                }}
                className={`${MENU_ITEM_CLS} justify-between ${isOpen ? 'bg-[var(--bg-hover)]' : ''}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {renderMenuIcon(entry.actionId)}
                  <span className="truncate">{t(entry.labelKey as TranslationKey)}</span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              </button>
            );
          }

          const cls = entry.danger
            ? MENU_DANGER_CLS
            : entry.warning
              ? MENU_WARNING_CLS
              : MENU_ITEM_CLS;

          return (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              onMouseEnter={() => {
                if (openSubmenuId) scheduleCloseSubmenu();
              }}
              onClick={() => {
                if (entry.actionId) {
                  onAction(entry.actionId, entry);
                }
              }}
              className={cls}
            >
              {renderMenuIcon(entry.actionId, entry.danger, entry.warning)}
              <span className="truncate">{t(entry.labelKey as TranslationKey)}</span>
            </button>
          );
        })}
      </div>

      {activeSubmenu && activeSubmenu.children && (
        <div
          ref={submenuRef}
          role="menu"
          style={{ left: submenuPos.left, top: submenuPos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          onMouseEnter={cancelCloseTimer}
          onMouseLeave={scheduleCloseSubmenu}
          className="wb-popover fixed z-[60] w-[184px] rounded-[var(--radius-md)] p-1 text-xs"
        >
          {activeSubmenu.children.map((child) => {
            if (child.kind === 'separator') {
              return (
                <div
                  key={child.id}
                  role="separator"
                  className="my-1 border-t border-[var(--border-subtle)]"
                />
              );
            }
            return (
              <button
                key={child.id}
                type="button"
                role="menuitem"
                disabled={child.disabled}
                onClick={() => {
                  if (child.actionId) {
                    onAction(child.actionId, child);
                  }
                }}
                className={MENU_ITEM_CLS}
              >
                {renderMenuIcon(child.actionId)}
                <span className="truncate">{t(child.labelKey as TranslationKey)}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
};
