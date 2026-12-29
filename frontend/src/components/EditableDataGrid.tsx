import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
  type CellContext,
  type ColumnSizingState,
  type HeaderContext,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Filter,
  KeyRound,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Table2,
  Trash2,
  Undo2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import { useAppStore, type DataGridTab } from '../store/useAppStore';
import type {
  CellValue,
  ColumnInfo,
  DbEngine,
  FilterOperator,
  FilterSpec,
  RowDelete,
  RowInsert,
  RowUpdate,
  SortSpec,
  TableMutationPreview,
} from '../types/api';
import {
  ACTIONS_COLUMN_WIDTH,
  computeAutoFitColumnWidth,
  DEFAULT_COLUMN_WIDTH,
  findNextEditableCell,
  getEditorSessionKey,
  isSameEditingCell,
  isStrictlyReadOnlyIdentity,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  toggleAutoFitColumnWidth,
  type EditingCellTarget,
} from '../utils/dataGridHelpers';
import { createEmptyDataPendingChanges } from '../utils/workspaceTabs';
import {
  cellToEditableString,
  CellValueModal,
  isTextLikeDataType,
  renderCellDisplay,
  stringToCellValue,
} from './CellRenderer';
import { Badge, Button, inputClasses, selectClasses } from './ui';
import { WorkspaceTabBar, type WorkspaceTabItem } from './WorkspaceTabBar';

interface GridRowModel {
  kind: 'existing' | 'new';
  rowKey: string;
  originalIndex?: number;
  cells: CellValue[];
  explicitCols?: Set<string>;
}

interface GridColumnMeta {
  col?: ColumnInfo;
  colIdx?: number;
}

interface GridTableMeta {
  engine: DbEngine;
  hasPk: boolean;
  locale: Locale;
  page: number;
  pageSize: number;
  sort: SortSpec[];
  deletedRows: Record<string, boolean>;
  editedCells: Record<string, Record<string, CellValue>>;
  editingCell: EditingCellTarget | null;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  toggleSort: (colName: string) => void;
  toggleDeleteRow: (row: GridRowModel) => void;
  startInlineEdit: (target: EditingCellTarget) => void;
  cancelInlineEdit: () => void;
  commitInlineEdit: (
    row: GridRowModel,
    col: ColumnInfo,
    draftText: string,
    moveDir?: 1 | -1,
  ) => void;
  setCellValue: (rowKey: string, isNew: boolean, col: ColumnInfo, nextVal: CellValue) => void;
  unsetNewRowCell: (rowKey: string, colName: string) => void;
  openCellModal: (rowKey: string, isNew: boolean, col: ColumnInfo, value: CellValue) => void;
}

const columnHelper = createColumnHelper<GridRowModel>();

interface InlineCellEditorProps {
  initialText: string;
  showDefaultBtn: boolean;
  showNullBtn: boolean;
  defaultTitle: string;
  nullTitle: string;
  onCommit: (draftText: string, moveDir?: 1 | -1) => void;
  onCancel: () => void;
  onSetDefault: () => void;
  onSetNull: () => void;
}

const InlineCellEditor: React.FC<InlineCellEditorProps> = ({
  initialText,
  showDefaultBtn,
  showNullBtn,
  defaultTitle,
  nullTitle,
  onCommit,
  onCancel,
  onSetDefault,
  onSetNull,
}) => {
  const [draftText, setDraftText] = useState(initialText);
  const inputRef = useRef<HTMLInputElement>(null);
  const finishedRef = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, []);

  const commitOnce = (moveDir?: 1 | -1) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onCommit(draftText, moveDir);
  };

  const cancelOnce = () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onCancel();
  };

  return (
    <div className="flex w-full min-w-0 items-center gap-1 px-1">
      <input
        ref={inputRef}
        type="text"
        value={draftText}
        onChange={(e) => setDraftText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitOnce();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelOnce();
          } else if (e.key === 'Tab') {
            e.preventDefault();
            commitOnce(e.shiftKey ? -1 : 1);
          }
        }}
        onBlur={() => commitOnce()}
        className="h-6 w-full min-w-0 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-canvas)] px-1.5 font-mono text-xs text-[var(--text)] outline-none"
      />
      {showDefaultBtn && (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            finishedRef.current = true;
            onSetDefault();
          }}
          title={defaultTitle}
          className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[9px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          DEF
        </button>
      )}
      {showNullBtn && (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            finishedRef.current = true;
            onSetNull();
          }}
          title={nullTitle}
          className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[9px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          NULL
        </button>
      )}
    </div>
  );
};

const GridActionsHeader: React.FC = () => (
  <span className="font-mono text-[10px] text-[var(--text-muted)]">#</span>
);

const GridActionsCell: React.FC<CellContext<GridRowModel, unknown>> = (info) => {
  const meta = info.table.options.meta as GridTableMeta | undefined;
  if (!meta) return null;
  const row = info.row.original;
  const isDeleted = !!meta.deletedRows[row.rowKey];
  const canDelete = row.kind === 'new' || meta.hasPk;
  return (
    <div className="flex items-center gap-1.5">
      {row.kind === 'new' ? (
        <Badge tone="success" className="px-1 py-0 font-mono text-[9px] font-bold">
          {meta.t('grid.newRowBadge')}
        </Badge>
      ) : (
        <span className="w-6 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
          {(meta.page - 1) * meta.pageSize + (row.originalIndex ?? 0) + 1}
        </span>
      )}
      {canDelete && (
        <button
          type="button"
          onClick={() => meta.toggleDeleteRow(row)}
          title={isDeleted ? meta.t('grid.undoDeleteRow') : meta.t('grid.deleteRow')}
          className={`rounded p-0.5 transition-colors ${
            isDeleted
              ? 'bg-[var(--danger-subtle)] text-[var(--danger)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--danger-subtle)] hover:text-[var(--danger)]'
          }`}
        >
          {isDeleted ? <Undo2 className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />}
        </button>
      )}
    </div>
  );
};

const GridDataHeader: React.FC<HeaderContext<GridRowModel, unknown>> = (info) => {
  const meta = info.table.options.meta as GridTableMeta | undefined;
  const colMeta = info.column.columnDef.meta as GridColumnMeta | undefined;
  const col = colMeta?.col;
  if (!meta || !col) return null;

  const activeSort = meta.sort.find((s) => s.column === col.name);
  return (
    <button
      type="button"
      onClick={() => meta.toggleSort(col.name)}
      className="flex w-full min-w-0 items-center justify-between gap-1 overflow-hidden pr-2 text-left"
    >
      <div className="min-w-0 flex-1 overflow-hidden leading-tight">
        <div className="flex items-center gap-1 truncate font-semibold text-[var(--text)]">
          {col.isPrimaryKey && <KeyRound className="h-3 w-3 shrink-0 text-[var(--pk)]" />}
          <span className="truncate">{col.name}</span>
        </div>
        <div className="truncate font-mono text-[10px] font-normal text-[var(--text-muted)]">
          {col.dataType}
          {col.isNullable ? ' • NULL' : ''}
        </div>
      </div>
      <span className="shrink-0 text-[var(--text-muted)]">
        {activeSort?.direction === 'asc' ? (
          <ArrowUp className="h-3 w-3 text-[var(--accent)]" />
        ) : activeSort?.direction === 'desc' ? (
          <ArrowDown className="h-3 w-3 text-[var(--accent)]" />
        ) : (
          <ArrowUpDown className="h-3 w-3 opacity-40" />
        )}
      </span>
    </button>
  );
};

const GridDataCell: React.FC<CellContext<GridRowModel, unknown>> = (info) => {
  const meta = info.table.options.meta as GridTableMeta | undefined;
  const colMeta = info.column.columnDef.meta as GridColumnMeta | undefined;
  const col = colMeta?.col;
  const colIdx = colMeta?.colIdx;
  if (!meta || !col || colIdx === undefined) return null;

  const row = info.row.original;
  const isDeleted = !!meta.deletedRows[row.rowKey];
  const editedVal =
    row.kind === 'existing' ? meta.editedCells[row.rowKey]?.[col.name] : undefined;
  const currentVal = editedVal ?? row.cells[colIdx] ?? { type: 'null' };
  const isModified = editedVal !== undefined;
  const isExplicitNew = row.kind === 'new' && (row.explicitCols?.has(col.name) ?? false);
  const isStrictReadOnlyId = isStrictlyReadOnlyIdentity(col, meta.engine);
  const canEdit = !isDeleted && !isStrictReadOnlyId && (row.kind === 'new' || meta.hasPk);
  const isEditing = isSameEditingCell(meta.editingCell, row.rowKey, col.name);

  if (isEditing && meta.editingCell) {
    return (
      <InlineCellEditor
        key={getEditorSessionKey(row.rowKey, col.name)}
        initialText={meta.editingCell.initialText}
        showDefaultBtn={row.kind === 'new' && Boolean(col.isIdentity || col.defaultValue)}
        showNullBtn={col.isNullable}
        defaultTitle={meta.t('grid.setDefault')}
        nullTitle={meta.t('grid.setNull')}
        onCommit={(draftText, moveDir) => meta.commitInlineEdit(row, col, draftText, moveDir)}
        onCancel={meta.cancelInlineEdit}
        onSetDefault={() => {
          meta.unsetNewRowCell(row.rowKey, col.name);
          meta.cancelInlineEdit();
        }}
        onSetNull={() => {
          meta.setCellValue(row.rowKey, row.kind === 'new', col, { type: 'null' });
          meta.cancelInlineEdit();
        }}
      />
    );
  }

  let displayNode: React.ReactNode;
  if (row.kind === 'new' && !isExplicitNew) {
    if (col.isIdentity) {
      displayNode = (
        <span
          title={
            isStrictReadOnlyId
              ? meta.t('grid.readOnlyIdentityHint')
              : col.defaultValue ?? meta.t('grid.autoBadge')
          }
          className="inline-flex items-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] italic text-[var(--text-muted)]"
        >
          {meta.t('grid.autoBadge')}
        </span>
      );
    } else if (col.defaultValue) {
      displayNode = (
        <span
          title={`DEFAULT ${col.defaultValue}`}
          className="inline-flex items-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] italic text-[var(--text-muted)]"
        >
          {meta.t('grid.defaultBadge')}
        </span>
      );
    } else if (col.isNullable) {
      displayNode = renderCellDisplay({ type: 'null' }, meta.locale, undefined, col.dataType);
    } else {
      displayNode = (
        <span className="font-mono text-[10px] italic text-[var(--text-muted)]">—</span>
      );
    }
  } else {
    displayNode = renderCellDisplay(currentVal, meta.locale, undefined, col.dataType);
  }

  return (
    <div
      onDoubleClick={() => {
        if (!canEdit) return;
        meta.startInlineEdit({
          rowKey: row.rowKey,
          colName: col.name,
          initialText:
            row.kind === 'new' && !isExplicitNew ? '' : cellToEditableString(currentVal),
        });
      }}
      title={isStrictReadOnlyId ? meta.t('grid.readOnlyIdentityHint') : undefined}
      className={`group/edit flex h-full w-full min-w-0 items-center justify-between gap-1 overflow-hidden px-2 ${
        isModified
          ? 'bg-[var(--warning-subtle)] ring-1 ring-inset ring-[var(--warning-border)]'
          : ''
      } ${canEdit ? 'cursor-text' : 'cursor-default'}`}
    >
      <div className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
        {displayNode}
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          meta.openCellModal(row.rowKey, row.kind === 'new', col, currentVal);
        }}
        title={meta.t('grid.editLongValue')}
        className="shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-hover)] hover:text-[var(--text)] group-hover/edit:opacity-100"
      >
        <Maximize2 className="h-3 w-3" />
      </button>
    </div>
  );
};

const FILTER_OPERATORS: FilterOperator[] = [
  'eq',
  'neq',
  'contains',
  'startsWith',
  'endsWith',
  'gt',
  'gte',
  'lt',
  'lte',
  'isNull',
  'isNotNull',
];

function cellsEqual(a: CellValue, b: CellValue): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'null') return true;
  if (a.type === 'json' && b.type === 'json') {
    return JSON.stringify(a.value) === JSON.stringify(b.value);
  }
  return (a as { value: unknown }).value === (b as { value: unknown }).value;
}

const EMPTY_SORT: SortSpec[] = [];
const EMPTY_FILTERS: FilterSpec[] = [];
const EMPTY_SIZING: ColumnSizingState = {};
const EMPTY_EDITS: Record<string, Record<string, CellValue>> = {};
const EMPTY_DELETES: Record<string, boolean> = {};
const EMPTY_NEW_ROWS: { id: string; values: Record<string, CellValue> }[] = [];

export const EditableDataGrid: React.FC = () => {
  const {
    locale,
    connections,
    dataTabs,
    activeDataTabId,
    setActiveDataTabId,
    updateDataTab,
    closeDataTab,
    closeOtherDataTabs,
    closeAllDataTabs,
    openDataTransferModal,
  } = useAppStore();

  const activeTab: DataGridTab | null =
    dataTabs.find((tab) => tab.id === activeDataTabId) ?? dataTabs[0] ?? null;
  const activeTabId = activeTab?.id ?? null;

  const activeConn = activeTab
    ? connections.find((c) => c.id === activeTab.connectionId) ?? null
    : null;
  const isDisconnected = Boolean(activeTab && (activeTab.disconnected || !activeConn));
  const engine: DbEngine = activeConn?.engine ?? activeTab?.engine ?? 'postgres';
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  // Per-tab persistent state from Zustand
  const data = activeTab?.data ?? null;
  const error = activeTab?.error ?? null;
  const successMsg = activeTab?.successMsg ?? null;
  const page = activeTab?.page ?? 1;
  const pageSize = activeTab?.pageSize ?? 100;
  const sort = activeTab?.sort ?? EMPTY_SORT;
  const showFilters = activeTab?.showFilters ?? false;
  const draftFilters = activeTab?.draftFilters ?? EMPTY_FILTERS;
  const appliedFilters = activeTab?.appliedFilters ?? EMPTY_FILTERS;
  const columnSizing = activeTab?.columnSizing ?? EMPTY_SIZING;
  const editedCells = activeTab?.pendingChanges.editedCells ?? EMPTY_EDITS;
  const deletedRows = activeTab?.pendingChanges.deletedRows ?? EMPTY_DELETES;
  const newRows = activeTab?.pendingChanges.newRows ?? EMPTY_NEW_ROWS;
  const schemaOutdated = activeTab?.schemaOutdated ?? false;

  // Ephemeral local UI state (loading map by tabId + active modals/inline editor)
  const [loadingByTab, setLoadingByTab] = useState<Record<string, boolean>>({});
  const loading = Boolean(activeTabId && loadingByTab[activeTabId]);
  const [editingCell, setEditingCell] = useState<EditingCellTarget | null>(null);
  const [modalCell, setModalCell] = useState<{
    rowKey: string;
    isNew: boolean;
    col: ColumnInfo;
    value: CellValue;
  } | null>(null);
  const [previewModal, setPreviewModal] = useState<TableMutationPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  const scrollParentRef = useRef<HTMLDivElement>(null);
  const fetchSeqByTabRef = useRef<Record<string, number>>({});

  // Clear transient inline editor / modals when switching active tab
  useEffect(() => {
    setEditingCell(null);
    setModalCell(null);
    setPreviewModal(null);
  }, [activeTabId]);

  const patchActiveTab = useCallback(
    (patch: Partial<DataGridTab>) => {
      if (!activeTabId) return;
      updateDataTab(activeTabId, patch);
    },
    [activeTabId, updateDataTab],
  );

  const clearPendingChanges = useCallback(() => {
    if (!activeTabId) return;
    updateDataTab(activeTabId, {
      pendingChanges: createEmptyDataPendingChanges(),
    });
    setEditingCell(null);
  }, [activeTabId, updateDataTab]);

  const fetchTabData = useCallback(
    async (
      tabId: string,
      overrides?: {
        page?: number;
        pageSize?: number;
        sort?: SortSpec[];
        appliedFilters?: FilterSpec[];
      },
    ) => {
      const state = useAppStore.getState();
      const targetTab = state.dataTabs.find((item) => item.id === tabId);
      if (!targetTab || targetTab.disconnected) return;
      if (!state.connections.some((c) => c.id === targetTab.connectionId)) return;

      const reqPage = overrides?.page ?? targetTab.page;
      const reqPageSize = overrides?.pageSize ?? targetTab.pageSize;
      const reqSort = overrides?.sort ?? targetTab.sort;
      const reqFilters = overrides?.appliedFilters ?? targetTab.appliedFilters;

      const seq = (fetchSeqByTabRef.current[tabId] ?? 0) + 1;
      fetchSeqByTabRef.current[tabId] = seq;

      setLoadingByTab((prev) => ({ ...prev, [tabId]: true }));
      updateDataTab(tabId, { error: null, pendingReload: false });

      try {
        const res = await apiClient.queryTableRows(
          targetTab.connectionId,
          targetTab.schema,
          targetTab.table,
          {
            database: targetTab.database,
            page: reqPage,
            pageSize: reqPageSize,
            sort: reqSort,
            filters: reqFilters,
          },
        );
        if (fetchSeqByTabRef.current[tabId] !== seq) return;
        updateDataTab(tabId, {
          data: res,
          schemaOutdated: false,
          pendingReload: false,
          error: null,
        });
      } catch (err) {
        if (fetchSeqByTabRef.current[tabId] !== seq) return;
        updateDataTab(tabId, {
          successMsg: null,
          pendingReload: false,
          error:
            err instanceof ApiError
              ? err.detail
                ? `${err.message} (${err.detail})`
                : err.message
              : err instanceof Error
                ? err.message
                : t('common.error'),
        });
      } finally {
        if (fetchSeqByTabRef.current[tabId] === seq) {
          setLoadingByTab((prev) => {
            const next = { ...prev };
            delete next[tabId];
            return next;
          });
        }
      }
    },
    [t, updateDataTab],
  );

  // Trigger initial load or schema-change auto-reload when active tab needs it
  const activePendingReload = Boolean(activeTab?.pendingReload);
  const activeHasData = Boolean(activeTab?.data);
  const activeHasError = Boolean(activeTab?.error);

  useEffect(() => {
    if (!activeTabId || isDisconnected) return;
    if (activePendingReload) {
      if (editingCell) {
        updateDataTab(activeTabId, { pendingReload: false, schemaOutdated: true });
        return;
      }
      void fetchTabData(activeTabId);
      return;
    }
    if (!activeHasData && !activeHasError && !loadingByTab[activeTabId]) {
      void fetchTabData(activeTabId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, activePendingReload, activeHasData, activeHasError, isDisconnected]);

  const hasPk = (data?.primaryKey.length ?? 0) > 0;

  const colIndexByName = useMemo(() => {
    const map = new Map<string, number>();
    data?.columns.forEach((c, idx) => map.set(c.name, idx));
    return map;
  }, [data?.columns]);

  // Combine staged new rows + fetched existing rows
  const gridRows: GridRowModel[] = useMemo(() => {
    if (!data) return [];
    const out: GridRowModel[] = [];
    for (const nr of newRows) {
      out.push({
        kind: 'new',
        rowKey: nr.id,
        cells: data.columns.map((c) => nr.values[c.name] ?? { type: 'null' }),
        explicitCols: new Set(Object.keys(nr.values)),
      });
    }
    data.rows.forEach((row, idx) => {
      out.push({
        kind: 'existing',
        rowKey: `row_${idx}`,
        originalIndex: idx,
        cells: row,
      });
    });
    return out;
  }, [data, newRows]);

  const unsetNewRowCell = useCallback(
    (rowKey: string, colName: string) => {
      if (!activeTabId) return;
      const current = useAppStore.getState().dataTabs.find((item) => item.id === activeTabId);
      if (!current) return;
      const nextNewRows = current.pendingChanges.newRows.map((nr) => {
        if (nr.id !== rowKey) return nr;
        const nextValues = { ...nr.values };
        delete nextValues[colName];
        return { ...nr, values: nextValues };
      });
      updateDataTab(activeTabId, {
        pendingChanges: {
          ...current.pendingChanges,
          newRows: nextNewRows,
        },
      });
    },
    [activeTabId, updateDataTab],
  );

  const setCellValue = useCallback(
    (rowKey: string, isNew: boolean, col: ColumnInfo, nextVal: CellValue) => {
      if (!activeTabId) return;
      const current = useAppStore.getState().dataTabs.find((item) => item.id === activeTabId);
      if (!current) return;

      if (isNew) {
        const nextNewRows = current.pendingChanges.newRows.map((nr) =>
          nr.id === rowKey ? { ...nr, values: { ...nr.values, [col.name]: nextVal } } : nr,
        );
        updateDataTab(activeTabId, {
          pendingChanges: {
            ...current.pendingChanges,
            newRows: nextNewRows,
          },
        });
        return;
      }

      if (!current.data) return;
      const origIdx = Number(rowKey.replace('row_', ''));
      const colIdx = colIndexByName.get(col.name);
      if (colIdx === undefined) return;
      const origVal = current.data.rows[origIdx]?.[colIdx];

      const rowEdits = { ...(current.pendingChanges.editedCells[rowKey] ?? {}) };
      if (origVal && cellsEqual(origVal, nextVal)) {
        delete rowEdits[col.name];
      } else {
        rowEdits[col.name] = nextVal;
      }
      const nextEdited = { ...current.pendingChanges.editedCells };
      if (Object.keys(rowEdits).length === 0) {
        delete nextEdited[rowKey];
      } else {
        nextEdited[rowKey] = rowEdits;
      }
      updateDataTab(activeTabId, {
        pendingChanges: {
          ...current.pendingChanges,
          editedCells: nextEdited,
        },
      });
    },
    [activeTabId, colIndexByName, updateDataTab],
  );

  const commitInlineEdit = useCallback(
    (row: GridRowModel, col: ColumnInfo, draftText: string, moveDir?: 1 | -1) => {
      if (row.kind === 'new') {
        const wasExplicit = row.explicitCols?.has(col.name) ?? false;
        if (wasExplicit || draftText !== '') {
          if (draftText === '' && !isTextLikeDataType(col.dataType)) {
            unsetNewRowCell(row.rowKey, col.name);
          } else {
            const nextVal = stringToCellValue(draftText, col.dataType);
            setCellValue(row.rowKey, true, col, nextVal);
          }
        }
      } else if (draftText === '' && !isTextLikeDataType(col.dataType) && col.isNullable) {
        setCellValue(row.rowKey, false, col, { type: 'null' });
      } else {
        const nextVal = stringToCellValue(draftText, col.dataType);
        setCellValue(row.rowKey, false, col, nextVal);
      }

      if (moveDir && data) {
        const nextCell = findNextEditableCell(
          gridRows,
          data.columns,
          row.rowKey,
          col.name,
          moveDir,
          (candidateRow, candidateCol) =>
            !deletedRows[candidateRow.rowKey] &&
            !isStrictlyReadOnlyIdentity(candidateCol, engine) &&
            (candidateRow.kind === 'new' || hasPk),
        );
        if (nextCell) {
          const targetRow = gridRows[nextCell.rowIndex];
          const targetCol = data.columns[nextCell.colIndex];
          const isExplicitNew =
            targetRow.kind === 'new' && (targetRow.explicitCols?.has(targetCol.name) ?? false);
          const editedVal =
            targetRow.kind === 'existing'
              ? editedCells[targetRow.rowKey]?.[targetCol.name]
              : undefined;
          const targetVal = editedVal ?? targetRow.cells[nextCell.colIndex] ?? { type: 'null' };
          setEditingCell({
            rowKey: targetRow.rowKey,
            colName: targetCol.name,
            initialText:
              targetRow.kind === 'new' && !isExplicitNew ? '' : cellToEditableString(targetVal),
          });
          return;
        }
      }

      setEditingCell(null);
    },
    [data, deletedRows, editedCells, engine, gridRows, hasPk, setCellValue, unsetNewRowCell],
  );

  const handleAddRow = () => {
    if (!data || !activeTabId || isDisconnected) return;
    const current = useAppStore.getState().dataTabs.find((item) => item.id === activeTabId);
    if (!current) return;
    const id = `new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    // Leave all columns unset so IDENTITY / SERIAL / DEFAULT / NULL columns are not pre-filled with ""
    updateDataTab(activeTabId, {
      pendingChanges: {
        ...current.pendingChanges,
        newRows: [{ id, values: {} }, ...current.pendingChanges.newRows],
      },
      successMsg: null,
    });
  };

  const toggleDeleteRow = useCallback(
    (row: GridRowModel) => {
      if (!activeTabId) return;
      const current = useAppStore.getState().dataTabs.find((item) => item.id === activeTabId);
      if (!current) return;

      if (row.kind === 'new') {
        updateDataTab(activeTabId, {
          pendingChanges: {
            ...current.pendingChanges,
            newRows: current.pendingChanges.newRows.filter((nr) => nr.id !== row.rowKey),
          },
        });
        return;
      }

      const nextDeleted = { ...current.pendingChanges.deletedRows };
      if (nextDeleted[row.rowKey]) {
        delete nextDeleted[row.rowKey];
      } else {
        nextDeleted[row.rowKey] = true;
      }
      updateDataTab(activeTabId, {
        pendingChanges: {
          ...current.pendingChanges,
          deletedRows: nextDeleted,
        },
      });
    },
    [activeTabId, updateDataTab],
  );

  const toggleSort = useCallback(
    (colName: string) => {
      if (!activeTabId || isDisconnected) return;
      const current = useAppStore.getState().dataTabs.find((item) => item.id === activeTabId);
      if (!current) return;
      const existing = current.sort.find((s) => s.column === colName);
      const nextSort: SortSpec[] = !existing
        ? [{ column: colName, direction: 'asc' }]
        : existing.direction === 'asc'
          ? [{ column: colName, direction: 'desc' }]
          : [];
      updateDataTab(activeTabId, { page: 1, sort: nextSort });
      void fetchTabData(activeTabId, { page: 1, sort: nextSort });
    },
    [activeTabId, fetchTabData, isDisconnected, updateDataTab],
  );

  const buildMutationPayload = useCallback((): {
    inserts: RowInsert[];
    updates: RowUpdate[];
    deletes: RowDelete[];
  } => {
    if (!data) return { inserts: [], updates: [], deletes: [] };

    const getPkForRow = (origIdx: number): Record<string, CellValue> => {
      const pk: Record<string, CellValue> = {};
      for (const pkCol of data.primaryKey) {
        const cIdx = colIndexByName.get(pkCol);
        if (cIdx !== undefined) {
          pk[pkCol] = data.rows[origIdx][cIdx];
        }
      }
      return pk;
    };

    const deletes: RowDelete[] = Object.keys(deletedRows).map((rk) => {
      const origIdx = Number(rk.replace('row_', ''));
      return { primaryKey: getPkForRow(origIdx) };
    });

    const updates: RowUpdate[] = Object.entries(editedCells)
      .filter(([rk]) => !deletedRows[rk])
      .map(([rk, changes]) => {
        const origIdx = Number(rk.replace('row_', ''));
        return { primaryKey: getPkForRow(origIdx), changes };
      });

    const inserts: RowInsert[] = newRows.map((nr) => {
      const cleaned: Record<string, CellValue> = {};
      for (const col of data.columns) {
        if (!(col.name in nr.values)) continue;
        const val = nr.values[col.name];
        if (
          (col.isIdentity || col.defaultValue) &&
          !isTextLikeDataType(col.dataType) &&
          val.type === 'text' &&
          val.value.trim() === ''
        ) {
          continue;
        }
        cleaned[col.name] = val;
      }
      return { values: cleaned };
    });

    return { inserts, updates, deletes };
  }, [colIndexByName, data, deletedRows, editedCells, newRows]);

  const pendingCounts = useMemo(() => {
    const ins = newRows.length;
    const del = Object.keys(deletedRows).length;
    const upd = Object.keys(editedCells).filter((rk) => !deletedRows[rk]).length;
    return { ins, upd, del, total: ins + upd + del };
  }, [deletedRows, editedCells, newRows.length]);

  const handlePreviewSql = async () => {
    if (!activeTab || isDisconnected || pendingCounts.total === 0) return;
    setPreviewLoading(true);
    updateDataTab(activeTab.id, { error: null });
    try {
      const payload = buildMutationPayload();
      const preview = await apiClient.previewTableMutations(
        activeTab.connectionId,
        activeTab.schema,
        activeTab.table,
        {
          database: activeTab.database,
          ...payload,
        },
      );
      setPreviewModal(preview);
    } catch (err) {
      updateDataTab(activeTab.id, {
        error: err instanceof Error ? err.message : t('common.error'),
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleApplyChanges = async () => {
    if (!activeTab || isDisconnected || pendingCounts.total === 0) return;
    const targetId = activeTab.id;
    setApplying(true);
    updateDataTab(targetId, { error: null, successMsg: null });
    try {
      const payload = buildMutationPayload();
      const res = await apiClient.applyTableMutations(
        activeTab.connectionId,
        activeTab.schema,
        activeTab.table,
        {
          database: activeTab.database,
          ...payload,
        },
      );
      setPreviewModal(null);
      updateDataTab(targetId, {
        pendingChanges: createEmptyDataPendingChanges(),
        successMsg: t('grid.applySuccess', {
          ins: res.inserted,
          upd: res.updated,
          del: res.deleted,
          ms: res.executionTimeMs,
        }),
      });
      setEditingCell(null);
      await fetchTabData(targetId);
    } catch (err) {
      updateDataTab(targetId, {
        successMsg: null,
        error:
          err instanceof ApiError
            ? err.detail
              ? `${err.message} (${err.detail})`
              : err.message
            : err instanceof Error
              ? err.message
              : t('common.error'),
      });
    } finally {
      setApplying(false);
    }
  };

  const startInlineEdit = useCallback((target: EditingCellTarget) => {
    setEditingCell(target);
  }, []);

  const cancelInlineEdit = useCallback(() => {
    setEditingCell(null);
  }, []);

  const openCellModal = useCallback(
    (rowKey: string, isNew: boolean, col: ColumnInfo, value: CellValue) => {
      setModalCell({ rowKey, isNew, col, value });
    },
    [],
  );

  // Stable column definitions: depend ONLY on `data?.columns` so cell/header component
  // identities never churn on keystrokes, pending edits, sorting, or column resizing.
  const tableColumns = useMemo(() => {
    const cols = data?.columns;
    if (!cols) return [];
    return [
      columnHelper.display({
        id: '__actions',
        size: ACTIONS_COLUMN_WIDTH,
        minSize: 64,
        maxSize: 120,
        enableResizing: false,
        header: GridActionsHeader,
        cell: GridActionsCell,
      }),
      ...cols.map((col, colIdx) =>
        columnHelper.display({
          id: `col_${col.name}`,
          size: DEFAULT_COLUMN_WIDTH,
          minSize: MIN_COLUMN_WIDTH,
          maxSize: MAX_COLUMN_WIDTH,
          enableResizing: true,
          meta: { col, colIdx } satisfies GridColumnMeta,
          header: GridDataHeader,
          cell: GridDataCell,
        }),
      ),
    ];
  }, [data?.columns]);

  const tableMeta = useMemo<GridTableMeta>(
    () => ({
      engine,
      hasPk,
      locale,
      page,
      pageSize,
      sort,
      deletedRows,
      editedCells,
      editingCell,
      t,
      toggleSort,
      toggleDeleteRow,
      startInlineEdit,
      cancelInlineEdit,
      commitInlineEdit,
      setCellValue,
      unsetNewRowCell,
      openCellModal,
    }),
    [
      cancelInlineEdit,
      commitInlineEdit,
      deletedRows,
      editedCells,
      editingCell,
      engine,
      hasPk,
      locale,
      openCellModal,
      page,
      pageSize,
      setCellValue,
      sort,
      startInlineEdit,
      t,
      toggleDeleteRow,
      toggleSort,
      unsetNewRowCell,
    ],
  );

  const handleColumnSizingChange = useCallback(
    (updater: ColumnSizingState | ((prev: ColumnSizingState) => ColumnSizingState)) => {
      if (!activeTabId) return;
      const current =
        useAppStore.getState().dataTabs.find((item) => item.id === activeTabId)?.columnSizing ?? {};
      const next = typeof updater === 'function' ? updater(current) : updater;
      updateDataTab(activeTabId, { columnSizing: next });
    },
    [activeTabId, updateDataTab],
  );

  const table = useReactTable({
    data: gridRows,
    columns: tableColumns,
    getRowId: (row) => row.rowKey,
    state: { columnSizing },
    onColumnSizingChange: handleColumnSizingChange,
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
    defaultColumn: {
      size: DEFAULT_COLUMN_WIDTH,
      minSize: MIN_COLUMN_WIDTH,
      maxSize: MAX_COLUMN_WIDTH,
    },
    getCoreRowModel: getCoreRowModel(),
    meta: tableMeta,
  });

  const rows = table.getRowModel().rows;
  const visibleCols = table.getVisibleLeafColumns();
  const isResizingAnyColumn = Boolean(table.getState().columnSizingInfo.isResizingColumn);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 28,
    overscan: 15,
  });

  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: visibleCols.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: (idx) => visibleCols[idx]?.getSize() ?? DEFAULT_COLUMN_WIDTH,
    overscan: 4,
  });

  // Synchronously re-measure horizontal virtualizer whenever manual column widths change
  // so headers, body cells, and horizontal scroll width stay locked in step with zero flicker.
  useLayoutEffect(() => {
    colVirtualizer.measure();
  }, [columnSizing, visibleCols.length, data?.columns, colVirtualizer]);

  const handleAutoFitColumn = useCallback(
    (colId: string, col: ColumnInfo, colIdx: number) => {
      if (!activeTabId) return;
      const visibleRowItems = rowVirtualizer.getVirtualItems();
      const sampledRows =
        visibleRowItems.length > 0
          ? visibleRowItems.map((vr) => gridRows[vr.index]).filter(Boolean)
          : gridRows.slice(0, 100);
      const cellValues = sampledRows.map((row) => {
        if (row.kind === 'existing') {
          const edited = editedCells[row.rowKey]?.[col.name];
          if (edited !== undefined) return edited;
        }
        return row.cells[colIdx];
      });
      const autoWidth = computeAutoFitColumnWidth(col, cellValues);
      const currentSizing =
        useAppStore.getState().dataTabs.find((item) => item.id === activeTabId)?.columnSizing ?? {};
      updateDataTab(activeTabId, {
        columnSizing: toggleAutoFitColumnWidth(currentSizing, colId, autoWidth),
      });
    },
    [activeTabId, editedCells, gridRows, rowVirtualizer, updateDataTab],
  );

  const tabBarItems: WorkspaceTabItem[] = useMemo(
    () =>
      dataTabs.map((tab) => {
        const boundConn = connections.find((c) => c.id === tab.connectionId);
        const connShort = boundConn
          ? `${boundConn.username}@${boundConn.host}`
          : tab.connectionLabel;
        const addr = boundConn
          ? `${boundConn.username}@${boundConn.host}:${boundConn.port}`
          : tab.connectionAddress;
        const subtitle = connShort
          ? `${connShort} · ${tab.database}.${tab.schema}`
          : `${tab.database}.${tab.schema}`;
        const tooltip = addr
          ? `${addr} · ${tab.database}.${tab.schema}.${tab.table}`
          : `${tab.database}.${tab.schema}.${tab.table}`;
        return {
          id: tab.id,
          title: tab.table,
          subtitle,
          tooltip,
          icon: <Table2 className="h-3 w-3" />,
          isDirty: tab.isDirty,
          disconnected: Boolean(tab.disconnected || !boundConn),
          loading: Boolean(loadingByTab[tab.id]),
        };
      }),
    [connections, dataTabs, loadingByTab],
  );

  if (!activeTab) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] p-8">
        <div className="max-w-md rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-7 text-center">
          <Table2 className="mx-auto mb-2.5 h-6 w-6 text-[var(--text-muted)]" />
          <p className="text-xs text-[var(--text-secondary)]">{t('grid.noTableSelected')}</p>
        </div>
      </div>
    );
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.totalRows / data.pageSize)) : 1;
  const totalWidth = colVirtualizer.getTotalSize();

  const applyFilterValues = (nextApplied: FilterSpec[]) => {
    if (isDisconnected) return;
    patchActiveTab({ page: 1, appliedFilters: nextApplied });
    void fetchTabData(activeTab.id, { page: 1, appliedFilters: nextApplied });
  };

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)]">
      {/* Multi-Tab Bar (no '+' button — tables open from Object Explorer) */}
      <WorkspaceTabBar
        tabs={tabBarItems}
        activeTabId={activeTab.id}
        locale={locale}
        onSelectTab={setActiveDataTabId}
        onCloseTab={closeDataTab}
        onCloseOtherTabs={closeOtherDataTabs}
        onCloseAllTabs={closeAllDataTabs}
      />

      {/* Top Action Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 font-mono text-xs font-medium text-[var(--text)]">
            <Table2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>
              {activeTab.database}.{activeTab.schema}.{activeTab.table}
            </span>
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => void fetchTabData(activeTab.id)}
            disabled={loading || isDisconnected}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('common.refresh')}
          </Button>

          <Button
            variant={showFilters || appliedFilters.length > 0 ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => {
              const nextOpen = !showFilters;
              const patch: Partial<DataGridTab> = { showFilters: nextOpen };
              if (nextOpen && draftFilters.length === 0 && data?.columns[0]) {
                patch.draftFilters = [
                  { column: data.columns[0].name, operator: 'contains', value: '' },
                ];
              }
              patchActiveTab(patch);
            }}
            className={
              showFilters || appliedFilters.length > 0 ? 'border-[var(--accent)] text-[var(--text)]' : ''
            }
          >
            <Filter className="h-3.5 w-3.5" />
            {t('grid.filters')}
            {appliedFilters.length > 0 && (
              <span className="rounded-[var(--radius-sm)] bg-[var(--accent)] px-1 font-mono text-[10px] tabular-nums text-white">
                {appliedFilters.length}
              </span>
            )}
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={handleAddRow}
            disabled={!data || isDisconnected}
          >
            <Plus className="h-3.5 w-3.5" />
            {t('grid.addRow')}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            disabled={isDisconnected}
            onClick={() =>
              openDataTransferModal({
                initialTab: 'export',
                connectionId: activeTab.connectionId,
                database: activeTab.database,
                exportSourceKind: 'table',
                schema: activeTab.schema,
                table: activeTab.table,
              })
            }
          >
            <Download className="h-3.5 w-3.5" />
            {t('grid.exportTable')}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            disabled={isDisconnected}
            onClick={() =>
              openDataTransferModal({
                initialTab: 'import',
                connectionId: activeTab.connectionId,
                database: activeTab.database,
                schema: activeTab.schema,
                table: activeTab.table,
                importTargetMode: 'existing',
              })
            }
          >
            <Upload className="h-3.5 w-3.5" />
            {t('grid.importTable')}
          </Button>
        </div>

        {/* Mutation Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {pendingCounts.total > 0 && (
            <Badge tone="warning" className="font-mono tabular-nums">
              {t('grid.pendingSummary', {
                ins: pendingCounts.ins,
                upd: pendingCounts.upd,
                del: pendingCounts.del,
              })}
            </Badge>
          )}

          <Button
            variant="secondary"
            size="sm"
            disabled={isDisconnected || pendingCounts.total === 0 || previewLoading}
            onClick={() => void handlePreviewSql()}
          >
            {previewLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Code2 className="h-3.5 w-3.5" />
            )}
            {t('grid.previewSql')}
          </Button>

          <Button
            variant="primary"
            size="sm"
            disabled={isDisconnected || pendingCounts.total === 0 || applying}
            onClick={() => void handleApplyChanges()}
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {t('grid.applyChanges')}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            disabled={pendingCounts.total === 0}
            onClick={clearPendingChanges}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('grid.discardChanges')}
          </Button>
        </div>
      </div>

      {/* Filter Builder Panel */}
      {showFilters && data && (
        <div className="shrink-0 space-y-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2">
          {draftFilters.map((f, idx) => {
            const noValue = f.operator === 'isNull' || f.operator === 'isNotNull';
            return (
              <div key={idx} className="flex flex-wrap items-center gap-1.5 text-xs">
                <select
                  value={f.column}
                  onChange={(e) =>
                    patchActiveTab({
                      draftFilters: draftFilters.map((item, i) =>
                        i === idx ? { ...item, column: e.target.value } : item,
                      ),
                    })
                  }
                  className={selectClasses('font-mono')}
                >
                  {data.columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>

                <select
                  value={f.operator}
                  onChange={(e) =>
                    patchActiveTab({
                      draftFilters: draftFilters.map((item, i) =>
                        i === idx
                          ? { ...item, operator: e.target.value as FilterOperator }
                          : item,
                      ),
                    })
                  }
                  className={selectClasses()}
                >
                  {FILTER_OPERATORS.map((op) => (
                    <option key={op} value={op}>
                      {t(`grid.op.${op}` as TranslationKey)}
                    </option>
                  ))}
                </select>

                {!noValue && (
                  <input
                    type="text"
                    value={f.value ?? ''}
                    onChange={(e) =>
                      patchActiveTab({
                        draftFilters: draftFilters.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item,
                        ),
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        applyFilterValues(draftFilters.map((item) => ({ ...item })));
                      }
                    }}
                    placeholder={t('grid.filterValuePlaceholder')}
                    className={inputClasses('w-52 font-mono')}
                  />
                )}

                <Button
                  variant="danger-ghost"
                  size="icon-xs"
                  onClick={() =>
                    patchActiveTab({
                      draftFilters: draftFilters.filter((_, i) => i !== idx),
                    })
                  }
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            );
          })}

          <div className="flex items-center gap-1.5 pt-0.5">
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                if (!data.columns[0]) return;
                patchActiveTab({
                  draftFilters: [
                    ...draftFilters,
                    { column: data.columns[0].name, operator: 'eq', value: '' },
                  ],
                });
              }}
            >
              <Plus className="h-3 w-3" />
              {t('grid.addFilter')}
            </Button>
            <Button
              variant="primary"
              size="xs"
              disabled={isDisconnected}
              onClick={() => applyFilterValues(draftFilters.map((item) => ({ ...item })))}
            >
              {t('grid.applyFilters')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={isDisconnected}
              onClick={() => {
                patchActiveTab({ draftFilters: [], appliedFilters: [], page: 1 });
                void fetchTabData(activeTab.id, { page: 1, appliedFilters: [] });
              }}
            >
              {t('grid.clearFilters')}
            </Button>
          </div>
        </div>
      )}

      {/* Warnings / Status Banners */}
      {isDisconnected && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-1.5 text-xs text-[var(--warning)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{t('tabs.disconnectedBanner')}</span>
        </div>
      )}

      {schemaOutdated && !isDisconnected && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-1.5 text-xs text-[var(--warning)]">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{t('grid.schemaChangedWarning')}</span>
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              disabled={loading}
              onClick={() => {
                clearPendingChanges();
                patchActiveTab({ schemaOutdated: false });
                void fetchTabData(activeTab.id);
              }}
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              {t('grid.schemaChangedRefresh')}
            </Button>
            <button
              type="button"
              onClick={() => patchActiveTab({ schemaOutdated: false })}
              className="rounded p-0.5 hover:opacity-75"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {data && !hasPk && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-1.5 text-xs text-[var(--warning)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{t('grid.noPkWarning')}</span>
        </div>
      )}

      {error && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--danger-border)] bg-[var(--danger-subtle)] px-3 py-1.5 text-xs text-[var(--danger)]">
          <span className="flex items-center gap-2 font-mono">
            <XCircle className="h-3.5 w-3.5 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => patchActiveTab({ error: null })}
            className="hover:opacity-75"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--run-border)] bg-[var(--run-subtle)] px-3 py-1.5 text-xs text-[var(--run)]">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {successMsg}
          </span>
          <button
            type="button"
            onClick={() => patchActiveTab({ successMsg: null })}
            className="hover:opacity-75"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Virtualized Table Area */}
      <div
        ref={scrollParentRef}
        className={`relative min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] ${
          isResizingAnyColumn ? 'select-none cursor-col-resize' : ''
        }`}
      >
        {loading && !data ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            {t('common.loading')}
          </div>
        ) : data ? (
          <div style={{ width: `${totalWidth}px`, position: 'relative' }}>
            {/* Sticky Header */}
            <div
              className="sticky top-0 z-10 flex border-b border-[var(--border)] bg-[var(--bg-surface)]"
              style={{ width: `${totalWidth}px`, height: '38px' }}
            >
              {colVirtualizer.getVirtualItems().map((vc) => {
                const header = table.getHeaderGroups()[0]?.headers[vc.index];
                if (!header) return null;
                const canResize = header.column.getCanResize();
                const isResizing = header.column.getIsResizing();
                const colMeta = header.column.columnDef.meta as GridColumnMeta | undefined;
                return (
                  <div
                    key={header.id}
                    style={{
                      position: 'absolute',
                      left: 0,
                      transform: `translateX(${vc.start}px)`,
                      width: `${vc.size}px`,
                      height: '38px',
                    }}
                    className="flex items-center overflow-hidden border-r border-[var(--border-subtle)] px-2 text-xs"
                  >
                    {flexRender(header.column.columnDef.header, header.getContext())}
                    {canResize && (
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        title={t('grid.resizeColumnHint')}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          header.getResizeHandler()(e);
                        }}
                        onTouchStart={(e) => {
                          e.stopPropagation();
                          header.getResizeHandler()(e);
                        }}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          if (colMeta?.col && colMeta.colIdx !== undefined) {
                            handleAutoFitColumn(header.column.id, colMeta.col, colMeta.colIdx);
                          }
                        }}
                        className="group/resize absolute right-0 top-0 z-20 flex h-full w-2.5 cursor-col-resize select-none touch-none items-stretch justify-end"
                      >
                        <span
                          className={`h-full w-[2px] transition-colors ${
                            isResizing
                              ? 'bg-[var(--accent)] opacity-100'
                              : 'bg-transparent group-hover/resize:bg-[var(--accent)] group-hover/resize:opacity-80'
                          }`}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Virtualized Rows & Columns */}
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: `${totalWidth}px`,
                position: 'relative',
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vr) => {
                const row = rows[vr.index];
                const orig = row.original;
                const isDeleted = !!deletedRows[orig.rowKey];
                const isNew = orig.kind === 'new';
                const cells = row.getVisibleCells();

                return (
                  <div
                    key={row.id}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: `${totalWidth}px`,
                      height: `${vr.size}px`,
                      transform: `translateY(${vr.start}px)`,
                    }}
                    className={`flex border-b border-[var(--border-subtle)] ${
                      isDeleted
                        ? 'bg-[var(--danger-subtle)] line-through opacity-70'
                        : isNew
                          ? 'bg-[var(--run-subtle)]'
                          : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {colVirtualizer.getVirtualItems().map((vc) => {
                      const cell = cells[vc.index];
                      if (!cell) return null;
                      return (
                        <div
                          key={cell.id}
                          style={{
                            position: 'absolute',
                            left: 0,
                            transform: `translateX(${vc.start}px)`,
                            width: `${vc.size}px`,
                            height: `${vr.size}px`,
                          }}
                          className={`flex items-center overflow-hidden border-r border-[var(--border-subtle)] ${
                            vc.index === 0 ? 'px-2' : ''
                          }`}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* Pagination Footer */}
      {data && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-3 py-1 text-xs">
          <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
            {t('grid.pageInfo', {
              page: data.page,
              totalPages,
              total: data.totalRows.toLocaleString(),
              ms: data.executionTimeMs,
            })}
          </span>

          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span>{t('grid.pageSize')}</span>
              <select
                disabled={isDisconnected}
                value={pageSize}
                onChange={(e) => {
                  const nextSize = Number(e.target.value);
                  patchActiveTab({ pageSize: nextSize, page: 1 });
                  void fetchTabData(activeTab.id, { pageSize: nextSize, page: 1 });
                }}
                className={selectClasses('h-6 px-1.5 font-mono text-[11px] tabular-nums')}
              >
                {[50, 100, 500, 1000, 5000, 50000].map((sz) => (
                  <option key={sz} value={sz}>
                    {sz.toLocaleString()}
                  </option>
                ))}
              </select>
            </label>

            <Button
              variant="secondary"
              size="xs"
              disabled={page <= 1 || loading || isDisconnected}
              onClick={() => {
                const nextPage = Math.max(1, page - 1);
                patchActiveTab({ page: nextPage });
                void fetchTabData(activeTab.id, { page: nextPage });
              }}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {t('grid.prevPage')}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              disabled={page >= totalPages || loading || isDisconnected}
              onClick={() => {
                const nextPage = Math.min(totalPages, page + 1);
                patchActiveTab({ page: nextPage });
                void fetchTabData(activeTab.id, { page: nextPage });
              }}
            >
              {t('grid.nextPage')}
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      {/* Long Text / JSON Cell Editor Modal */}
      <CellValueModal
        open={!!modalCell}
        columnName={modalCell?.col.name ?? ''}
        dataType={modalCell?.col.dataType ?? ''}
        value={modalCell?.value ?? { type: 'null' }}
        nullable={modalCell?.col.isNullable ?? true}
        readOnly={
          modalCell
            ? isStrictlyReadOnlyIdentity(modalCell.col, engine) || (!modalCell.isNew && !hasPk)
            : true
        }
        locale={locale}
        onClose={() => setModalCell(null)}
        onSave={(nextVal) => {
          if (!modalCell) return;
          setCellValue(modalCell.rowKey, modalCell.isNew, modalCell.col, nextVal);
        }}
      />

      {/* SQL Dry-Run Preview Modal */}
      {previewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--backdrop)' }}
        >
          <div className="wb-elevated flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-lg)]">
            <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Code2 className="h-4 w-4 text-[var(--text-secondary)]" />
                <h3 className="text-xs font-semibold text-[var(--text)]">{t('grid.previewTitle')}</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(previewModal.sql);
                      setCopiedSql(true);
                      setTimeout(() => setCopiedSql(false), 1500);
                    } catch {
                      // ignore
                    }
                  }}
                >
                  {copiedSql ? (
                    <Check className="h-3 w-3 text-[var(--run)]" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedSql ? t('common.copied') : t('common.copy')}
                </Button>
                <Button variant="ghost" size="icon-xs" onClick={() => setPreviewModal(null)}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-auto bg-[var(--bg-elevated)] p-4">
              <p className="text-xs text-[var(--text-muted)]">{t('grid.previewHint')}</p>
              <pre className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-3 font-mono text-xs leading-relaxed text-[var(--text)]">
                {previewModal.sql}
              </pre>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
              <Button
                variant="secondary"
                size="sm"
                disabled={applying}
                onClick={() => setPreviewModal(null)}
              >
                {t('common.close')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={applying}
                onClick={() => void handleApplyChanges()}
              >
                {applying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {t('grid.applyChanges')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
