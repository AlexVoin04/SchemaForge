import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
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
  X,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import { useAppStore } from '../store/useAppStore';
import type {
  CellValue,
  ColumnInfo,
  FilterOperator,
  FilterSpec,
  RowDelete,
  RowInsert,
  RowUpdate,
  SortSpec,
  TableDataResponse,
  TableMutationPreview,
} from '../types/api';
import {
  cellToEditableString,
  CellValueModal,
  renderCellDisplay,
  stringToCellValue,
} from './CellRenderer';

interface GridRowModel {
  kind: 'existing' | 'new';
  rowKey: string;
  originalIndex?: number;
  cells: CellValue[];
}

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

export const EditableDataGrid: React.FC = () => {
  const { locale, dataGridTarget, openTransfer } = useAppStore();
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const [data, setData] = useState<TableDataResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [sort, setSort] = useState<SortSpec[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [draftFilters, setDraftFilters] = useState<FilterSpec[]>([]);
  const [appliedFilters, setAppliedFilters] = useState<FilterSpec[]>([]);

  // Staged edits
  const [editedCells, setEditedCells] = useState<Record<string, Record<string, CellValue>>>({});
  const [deletedRows, setDeletedRows] = useState<Record<string, boolean>>({});
  const [newRows, setNewRows] = useState<{ id: string; values: Record<string, CellValue> }[]>([]);

  // Active inline editor
  const [editingCell, setEditingCell] = useState<{
    rowKey: string;
    colName: string;
    draftText: string;
  } | null>(null);

  // Long text / JSON modal editor
  const [modalCell, setModalCell] = useState<{
    rowKey: string;
    isNew: boolean;
    col: ColumnInfo;
    value: CellValue;
  } | null>(null);

  // SQL Preview modal
  const [previewModal, setPreviewModal] = useState<TableMutationPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  const scrollParentRef = useRef<HTMLDivElement>(null);

  const clearPendingChanges = useCallback(() => {
    setEditedCells({});
    setDeletedRows({});
    setNewRows([]);
    setEditingCell(null);
  }, []);

  // Reset pagination/filters/edits when target table changes
  useEffect(() => {
    setPage(1);
    setSort([]);
    setDraftFilters([]);
    setAppliedFilters([]);
    clearPendingChanges();
    setSuccessMsg(null);
    setError(null);
  }, [
    dataGridTarget?.connectionId,
    dataGridTarget?.database,
    dataGridTarget?.schema,
    dataGridTarget?.table,
    clearPendingChanges,
  ]);

  const fetchData = useCallback(async () => {
    if (!dataGridTarget) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.queryTableRows(
        dataGridTarget.connectionId,
        dataGridTarget.schema,
        dataGridTarget.table,
        {
          database: dataGridTarget.database,
          page,
          pageSize,
          sort,
          filters: appliedFilters,
        },
      );
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.detail
            ? `${err.message} (${err.detail})`
            : err.message
          : err instanceof Error
            ? err.message
            : t('common.error'),
      );
    } finally {
      setLoading(false);
    }
  }, [appliedFilters, dataGridTarget, page, pageSize, sort, t]);

  useEffect(() => {
    void fetchData();
  }, [fetchData, dataGridTarget?.refreshToken]);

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

  const setCellValue = useCallback(
    (rowKey: string, isNew: boolean, col: ColumnInfo, nextVal: CellValue) => {
      if (isNew) {
        setNewRows((prev) =>
          prev.map((nr) =>
            nr.id === rowKey ? { ...nr, values: { ...nr.values, [col.name]: nextVal } } : nr,
          ),
        );
        return;
      }

      if (!data) return;
      const origIdx = Number(rowKey.replace('row_', ''));
      const colIdx = colIndexByName.get(col.name);
      if (colIdx === undefined) return;
      const origVal = data.rows[origIdx]?.[colIdx];

      setEditedCells((prev) => {
        const rowEdits = { ...(prev[rowKey] ?? {}) };
        if (origVal && cellsEqual(origVal, nextVal)) {
          delete rowEdits[col.name];
        } else {
          rowEdits[col.name] = nextVal;
        }
        const next = { ...prev };
        if (Object.keys(rowEdits).length === 0) {
          delete next[rowKey];
        } else {
          next[rowKey] = rowEdits;
        }
        return next;
      });
    },
    [colIndexByName, data],
  );

  const commitInlineEdit = useCallback(
    (row: GridRowModel, col: ColumnInfo, draftText: string) => {
      const nextVal = stringToCellValue(draftText, col.dataType);
      setCellValue(row.rowKey, row.kind === 'new', col, nextVal);
      setEditingCell(null);
    },
    [setCellValue],
  );

  const handleAddRow = () => {
    if (!data) return;
    const id = `new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const defaults: Record<string, CellValue> = {};
    for (const col of data.columns) {
      if (!col.isIdentity) {
        defaults[col.name] = col.isNullable ? { type: 'null' } : { type: 'text', value: '' };
      }
    }
    setNewRows((prev) => [{ id, values: defaults }, ...prev]);
    setSuccessMsg(null);
  };

  const toggleDeleteRow = useCallback((row: GridRowModel) => {
    if (row.kind === 'new') {
      setNewRows((prev) => prev.filter((nr) => nr.id !== row.rowKey));
      return;
    }
    setDeletedRows((prev) => {
      const next = { ...prev };
      if (next[row.rowKey]) {
        delete next[row.rowKey];
      } else {
        next[row.rowKey] = true;
      }
      return next;
    });
  }, []);

  const toggleSort = useCallback((colName: string) => {
    setPage(1);
    setSort((prev) => {
      const existing = prev.find((s) => s.column === colName);
      if (!existing) return [{ column: colName, direction: 'asc' }];
      if (existing.direction === 'asc') return [{ column: colName, direction: 'desc' }];
      return [];
    });
  }, []);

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
        if (col.isIdentity && !(col.name in nr.values)) continue;
        if (col.name in nr.values) {
          cleaned[col.name] = nr.values[col.name];
        }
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
    if (!dataGridTarget || pendingCounts.total === 0) return;
    setPreviewLoading(true);
    setError(null);
    try {
      const payload = buildMutationPayload();
      const preview = await apiClient.previewTableMutations(
        dataGridTarget.connectionId,
        dataGridTarget.schema,
        dataGridTarget.table,
        {
          database: dataGridTarget.database,
          ...payload,
        },
      );
      setPreviewModal(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleApplyChanges = async () => {
    if (!dataGridTarget || pendingCounts.total === 0) return;
    setApplying(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const payload = buildMutationPayload();
      const res = await apiClient.applyTableMutations(
        dataGridTarget.connectionId,
        dataGridTarget.schema,
        dataGridTarget.table,
        {
          database: dataGridTarget.database,
          ...payload,
        },
      );
      setPreviewModal(null);
      clearPendingChanges();
      setSuccessMsg(
        t('grid.applySuccess', {
          ins: res.inserted,
          upd: res.updated,
          del: res.deleted,
          ms: res.executionTimeMs,
        }),
      );
      await fetchData();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.detail
            ? `${err.message} (${err.detail})`
            : err.message
          : err instanceof Error
            ? err.message
            : t('common.error'),
      );
    } finally {
      setApplying(false);
    }
  };

  const columnHelper = createColumnHelper<GridRowModel>();
  const tableColumns = useMemo(() => {
    if (!data) return [];
    return [
      columnHelper.display({
        id: '__actions',
        size: 76,
        header: () => <span className="font-mono text-[10px] text-slate-400">#</span>,
        cell: (info) => {
          const row = info.row.original;
          const isDeleted = !!deletedRows[row.rowKey];
          const canDelete = row.kind === 'new' || hasPk;
          return (
            <div className="flex items-center gap-1.5">
              {row.kind === 'new' ? (
                <span className="rounded bg-emerald-100 px-1 py-0.5 font-mono text-[9px] font-bold text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                  {t('grid.newRowBadge')}
                </span>
              ) : (
                <span className="w-6 font-mono text-[10px] text-slate-400">
                  {(page - 1) * pageSize + (row.originalIndex ?? 0) + 1}
                </span>
              )}
              {canDelete && (
                <button
                  type="button"
                  onClick={() => toggleDeleteRow(row)}
                  title={isDeleted ? t('grid.undoDeleteRow') : t('grid.deleteRow')}
                  className={`rounded p-0.5 transition ${
                    isDeleted
                      ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                      : 'text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60'
                  }`}
                >
                  {isDeleted ? <Undo2 className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
                </button>
              )}
            </div>
          );
        },
      }),
      ...data.columns.map((col, colIdx) =>
        columnHelper.display({
          id: `col_${col.name}`,
          size: 185,
          header: () => {
            const activeSort = sort.find((s) => s.column === col.name);
            return (
              <button
                type="button"
                onClick={() => toggleSort(col.name)}
                className="flex w-full items-center justify-between gap-1 text-left"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1 truncate font-semibold text-slate-700 dark:text-slate-200">
                    {col.isPrimaryKey && (
                      <KeyRound className="h-3 w-3 shrink-0 text-amber-500" />
                    )}
                    <span className="truncate">{col.name}</span>
                  </div>
                  <div className="truncate font-mono text-[10px] font-normal text-slate-400">
                    {col.dataType}
                    {col.isNullable ? ' • NULL' : ''}
                  </div>
                </div>
                <span className="shrink-0 text-slate-400">
                  {activeSort?.direction === 'asc' ? (
                    <ArrowUp className="h-3.5 w-3.5 text-indigo-500" />
                  ) : activeSort?.direction === 'desc' ? (
                    <ArrowDown className="h-3.5 w-3.5 text-indigo-500" />
                  ) : (
                    <ArrowUpDown className="h-3 w-3 opacity-40" />
                  )}
                </span>
              </button>
            );
          },
          cell: (info) => {
            const row = info.row.original;
            const isDeleted = !!deletedRows[row.rowKey];
            const editedVal =
              row.kind === 'existing' ? editedCells[row.rowKey]?.[col.name] : undefined;
            const currentVal = editedVal ?? row.cells[colIdx] ?? { type: 'null' };
            const isModified = editedVal !== undefined;
            const canEdit =
              !isDeleted && (row.kind === 'new' || (hasPk && !col.isIdentity));
            const isEditing =
              editingCell?.rowKey === row.rowKey && editingCell?.colName === col.name;

            if (isEditing) {
              return (
                <div className="flex w-full items-center gap-1">
                  <input
                    type="text"
                    autoFocus
                    value={editingCell.draftText}
                    onChange={(e) =>
                      setEditingCell((prev) =>
                        prev ? { ...prev, draftText: e.target.value } : null,
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitInlineEdit(row, col, editingCell.draftText);
                      } else if (e.key === 'Escape') {
                        setEditingCell(null);
                      }
                    }}
                    onBlur={() => commitInlineEdit(row, col, editingCell.draftText)}
                    className="w-full min-w-0 rounded border border-indigo-500 bg-white px-1.5 py-0.5 font-mono text-xs outline-none dark:bg-slate-950"
                  />
                  {col.isNullable && (
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setCellValue(row.rowKey, row.kind === 'new', col, { type: 'null' });
                        setEditingCell(null);
                      }}
                      title={t('grid.setNull')}
                      className="shrink-0 rounded bg-slate-200 px-1 py-0.5 font-mono text-[9px] text-slate-700 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-200"
                    >
                      NULL
                    </button>
                  )}
                </div>
              );
            }

            return (
              <div
                onDoubleClick={() => {
                  if (!canEdit) return;
                  setEditingCell({
                    rowKey: row.rowKey,
                    colName: col.name,
                    draftText: cellToEditableString(currentVal),
                  });
                }}
                className={`group/edit flex h-full w-full items-center justify-between gap-1 px-2 ${
                  isModified
                    ? 'bg-amber-100/70 ring-1 ring-inset ring-amber-400/80 dark:bg-amber-950/50 dark:ring-amber-600/70'
                    : ''
                } ${canEdit ? 'cursor-text' : 'cursor-default'}`}
              >
                <div className="min-w-0 flex-1 overflow-hidden">
                  {renderCellDisplay(currentVal, locale, undefined, col.dataType)}
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setModalCell({
                      rowKey: row.rowKey,
                      isNew: row.kind === 'new',
                      col,
                      value: currentVal,
                    });
                  }}
                  title={t('grid.editLongValue')}
                  className="shrink-0 rounded p-0.5 text-slate-400 opacity-0 hover:bg-slate-200 hover:text-slate-700 group-hover/edit:opacity-100 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              </div>
            );
          },
        }),
      ),
    ];
  }, [
    columnHelper,
    commitInlineEdit,
    data,
    deletedRows,
    editedCells,
    editingCell,
    hasPk,
    locale,
    page,
    pageSize,
    setCellValue,
    sort,
    t,
    toggleDeleteRow,
    toggleSort,
  ]);

  const table = useReactTable({
    data: gridRows,
    columns: tableColumns,
    getCoreRowModel: getCoreRowModel(),
  });

  const rows = table.getRowModel().rows;
  const visibleCols = table.getVisibleLeafColumns();

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 34,
    overscan: 15,
  });

  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: visibleCols.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: (idx) => visibleCols[idx]?.getSize() ?? 185,
    overscan: 4,
  });

  if (!dataGridTarget) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-sky-300">
            <Table2 className="h-6 w-6" />
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {t('grid.noTableSelected')}
          </p>
        </div>
      </div>
    );
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.totalRows / data.pageSize)) : 1;
  const totalWidth = colVirtualizer.getTotalSize();

  return (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900">
      {/* Top Action Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-100">
            <Table2 className="h-3.5 w-3.5 text-sky-500" />
            <span>
              {dataGridTarget.database}.{dataGridTarget.schema}.{dataGridTarget.table}
            </span>
          </div>

          <button
            type="button"
            onClick={() => void fetchData()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('common.refresh')}
          </button>

          <button
            type="button"
            onClick={() => {
              setShowFilters((s) => !s);
              if (!showFilters && draftFilters.length === 0 && data?.columns[0]) {
                setDraftFilters([
                  { column: data.columns[0].name, operator: 'contains', value: '' },
                ]);
              }
            }}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              showFilters || appliedFilters.length > 0
                ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            {t('grid.filters')}
            {appliedFilters.length > 0 && (
              <span className="rounded-full bg-indigo-600 px-1.5 font-mono text-[10px] text-white">
                {appliedFilters.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleAddRow}
            disabled={!data}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('grid.addRow')}
          </button>

          <button
            type="button"
            onClick={() =>
              openTransfer({
                connectionId: dataGridTarget.connectionId,
                database: dataGridTarget.database,
                subTab: 'export',
                sourceKind: 'table',
                schema: dataGridTarget.schema,
                table: dataGridTarget.table,
              })
            }
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5 text-sky-500" />
            {t('grid.exportTable')}
          </button>
        </div>

        {/* Mutation Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {pendingCounts.total > 0 && (
            <span className="rounded-md bg-amber-100 px-2 py-1 font-mono text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
              {t('grid.pendingSummary', {
                ins: pendingCounts.ins,
                upd: pendingCounts.upd,
                del: pendingCounts.del,
              })}
            </span>
          )}

          <button
            type="button"
            disabled={pendingCounts.total === 0 || previewLoading}
            onClick={() => void handlePreviewSql()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            {previewLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Code2 className="h-3.5 w-3.5 text-indigo-500" />
            )}
            {t('grid.previewSql')}
          </button>

          <button
            type="button"
            disabled={pendingCounts.total === 0 || applying}
            onClick={() => void handleApplyChanges()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-40"
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {t('grid.applyChanges')}
          </button>

          <button
            type="button"
            disabled={pendingCounts.total === 0}
            onClick={clearPendingChanges}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('grid.discardChanges')}
          </button>
        </div>
      </div>

      {/* Filter Builder Panel */}
      {showFilters && data && (
        <div className="shrink-0 space-y-2 border-b border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950">
          {draftFilters.map((f, idx) => {
            const noValue = f.operator === 'isNull' || f.operator === 'isNotNull';
            return (
              <div key={idx} className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={f.column}
                  onChange={(e) =>
                    setDraftFilters((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, column: e.target.value } : item,
                      ),
                    )
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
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
                    setDraftFilters((prev) =>
                      prev.map((item, i) =>
                        i === idx
                          ? { ...item, operator: e.target.value as FilterOperator }
                          : item,
                      ),
                    )
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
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
                      setDraftFilters((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item,
                        ),
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        setPage(1);
                        setAppliedFilters(draftFilters);
                      }
                    }}
                    placeholder={t('grid.filterValuePlaceholder')}
                    className="w-52 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900"
                  />
                )}

                <button
                  type="button"
                  onClick={() =>
                    setDraftFilters((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-rose-600 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                if (!data.columns[0]) return;
                setDraftFilters((prev) => [
                  ...prev,
                  { column: data.columns[0].name, operator: 'eq', value: '' },
                ]);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <Plus className="h-3 w-3" />
              {t('grid.addFilter')}
            </button>
            <button
              type="button"
              onClick={() => {
                setPage(1);
                setAppliedFilters(draftFilters);
              }}
              className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700"
            >
              {t('grid.applyFilters')}
            </button>
            <button
              type="button"
              onClick={() => {
                setDraftFilters([]);
                setAppliedFilters([]);
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {t('grid.clearFilters')}
            </button>
          </div>
        </div>
      )}

      {/* Warnings / Status Banners */}
      {data && !hasPk && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{t('grid.noPkWarning')}</span>
        </div>
      )}

      {error && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
          <span className="flex items-center gap-2 font-mono">
            <XCircle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Virtualized Table Area */}
      <div ref={scrollParentRef} className="relative flex-1 min-h-0 overflow-auto">
        {loading && !data ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
            {t('common.loading')}
          </div>
        ) : data ? (
          <div style={{ width: `${totalWidth}px`, position: 'relative' }}>
            {/* Sticky Header */}
            <div
              className="sticky top-0 z-10 flex border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"
              style={{ width: `${totalWidth}px`, height: '42px' }}
            >
              {colVirtualizer.getVirtualItems().map((vc) => {
                const header = table.getHeaderGroups()[0]?.headers[vc.index];
                if (!header) return null;
                return (
                  <div
                    key={header.id}
                    style={{
                      position: 'absolute',
                      left: 0,
                      transform: `translateX(${vc.start}px)`,
                      width: `${vc.size}px`,
                      height: '42px',
                    }}
                    className="flex items-center border-r border-slate-200 px-2.5 text-xs dark:border-slate-800"
                  >
                    {flexRender(header.column.columnDef.header, header.getContext())}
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
                    className={`flex border-b border-slate-100 dark:border-slate-800/70 ${
                      isDeleted
                        ? 'bg-rose-50/80 line-through opacity-70 dark:bg-rose-950/30'
                        : isNew
                          ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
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
                          className={`flex items-center overflow-hidden border-r border-slate-100 dark:border-slate-800/50 ${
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
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-950">
          <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
            {t('grid.pageInfo', {
              page: data.page,
              totalPages,
              total: data.totalRows.toLocaleString(),
              ms: data.executionTimeMs,
            })}
          </span>

          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <span>{t('grid.pageSize')}</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                {[50, 100, 500, 1000, 5000, 50000].map((sz) => (
                  <option key={sz} value={sz}>
                    {sz.toLocaleString()}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {t('grid.prevPage')}
            </button>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              {t('grid.nextPage')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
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
            ? !modalCell.isNew && (!hasPk || modalCell.col.isIdentity)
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Code2 className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold">{t('grid.previewTitle')}</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(previewModal.sql);
                      setCopiedSql(true);
                      setTimeout(() => setCopiedSql(false), 1500);
                    } catch {
                      // ignore
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  {copiedSql ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedSql ? t('common.copied') : t('common.copy')}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewModal(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-4 space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t('grid.previewHint')}
              </p>
              <pre className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
                {previewModal.sql}
              </pre>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
              <button
                type="button"
                disabled={applying}
                onClick={() => setPreviewModal(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                {t('common.close')}
              </button>
              <button
                type="button"
                disabled={applying}
                onClick={() => void handleApplyChanges()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {applying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {t('grid.applyChanges')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
