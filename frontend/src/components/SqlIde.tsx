import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Database,
  Download,
  FileCode2,
  GitBranch,
  History,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  Server,
  Square,
  Table2,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import { type SqlTab, useAppStore } from '../store/useAppStore';
import type { CellValue, ResultSet } from '../types/api';
import type * as MonacoTypes from 'monaco-editor';
import { ensureMonacoSqlSetup, monaco } from '../utils/monacoSetup';
import {
  containsDatabaseDdl,
  getAccessibleDatabasesForConnection,
} from '../utils/sqlHelpers';
import { CellValueModal, renderCellDisplay } from './CellRenderer';
import { ExplainPlanViewer } from './ExplainPlanViewer';

ensureMonacoSqlSetup();

interface VirtualResultTableProps {
  resultSet: ResultSet;
  locale: Locale;
  onInspectCell: (colName: string, dataType: string, value: CellValue) => void;
}

const VirtualResultTable: React.FC<VirtualResultTableProps> = ({
  resultSet,
  locale,
  onInspectCell,
}) => {
  const parentRef = useRef<HTMLDivElement>(null);
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const columnHelper = createColumnHelper<CellValue[]>();
  const columns = useMemo(
    () => [
      columnHelper.display({
        id: '__rownum',
        header: '#',
        size: 52,
        cell: (info) => (
          <span className="font-mono text-[10px] text-slate-400">{info.row.index + 1}</span>
        ),
      }),
      ...resultSet.columns.map((col, idx) =>
        columnHelper.accessor((row) => row[idx], {
          id: `col_${idx}`,
          size: 160,
          header: () => (
            <div className="min-w-0">
              <div className="truncate font-semibold text-slate-700 dark:text-slate-200">
                {col.name}
              </div>
              <div className="truncate font-mono text-[10px] font-normal text-slate-400">
                {col.dataType}
              </div>
            </div>
          ),
          cell: (info) =>
            renderCellDisplay(
              info.getValue(),
              locale,
              () => onInspectCell(col.name, col.dataType, info.getValue()),
              col.dataType,
            ),
        }),
      ),
    ],
    [columnHelper, locale, onInspectCell, resultSet.columns],
  );

  const table = useReactTable({
    data: resultSet.rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const rows = table.getRowModel().rows;
  const visibleCols = table.getVisibleLeafColumns();

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 30,
    overscan: 15,
  });

  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: visibleCols.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => visibleCols[index]?.getSize() ?? 160,
    overscan: 5,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualCols = colVirtualizer.getVirtualItems();
  const totalWidth = colVirtualizer.getTotalSize();

  if (resultSet.columns.length === 0) {
    return (
      <div className="p-4 text-xs text-slate-500 dark:text-slate-400">{t('sql.emptyResult')}</div>
    );
  }

  return (
    <div ref={parentRef} className="h-full w-full overflow-auto">
      <div style={{ width: `${totalWidth}px`, position: 'relative' }}>
        {/* Sticky Header */}
        <div
          className="sticky top-0 z-10 flex border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"
          style={{ width: `${totalWidth}px`, height: '40px' }}
        >
          {virtualCols.map((vc) => {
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
                  height: '40px',
                }}
                className="flex items-center border-r border-slate-200/80 px-2.5 text-left text-xs dark:border-slate-800"
              >
                {flexRender(header.column.columnDef.header, header.getContext())}
              </div>
            );
          })}
        </div>

        {/* Virtualized Body */}
        {rows.length === 0 ? (
          <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
            {t('sql.emptyResult')}
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: `${totalWidth}px`,
              position: 'relative',
            }}
          >
            {virtualRows.map((vr) => {
              const row = rows[vr.index];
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
                  className="flex border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800/70 dark:hover:bg-slate-800/40"
                >
                  {virtualCols.map((vc) => {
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
                        className="flex items-center overflow-hidden border-r border-slate-100 px-2.5 dark:border-slate-800/50"
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export const SqlIde: React.FC = () => {
  const {
    theme,
    locale,
    connections,
    activeConnectionId,
    sqlTabs,
    activeSqlTabId,
    queryHistory,
    databasesByConnection,
    openSqlTab,
    closeSqlTab,
    setActiveSqlTabId,
    updateSqlTab,
    renameSqlTab,
    addQueryHistory,
    clearQueryHistory,
    openTransfer,
    refreshDatabases,
    refreshCapabilities,
  } = useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const editorRef = useRef<MonacoTypes.editor.IStandaloneCodeEditor | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [inspectCell, setInspectCell] = useState<{
    col: string;
    type: string;
    value: CellValue;
  } | null>(null);

  // Ensure at least one SQL tab exists when a connection is active
  useEffect(() => {
    if (sqlTabs.length === 0 && connections.length > 0) {
      openSqlTab({ connectionId: activeConnectionId ?? connections[0].id });
    }
  }, [sqlTabs.length, connections, activeConnectionId, openSqlTab]);

  const activeTab: SqlTab | null =
    sqlTabs.find((tab) => tab.id === activeSqlTabId) ?? sqlTabs[0] ?? null;

  const tabConn =
    connections.find((c) => c.id === activeTab?.connectionId) ?? connections[0] ?? null;

  // Ensure databases for this tab's connection are loaded even if Object Explorer hasn't expanded it yet
  const tabConnId = tabConn?.id ?? '';
  const hasDatabasesLoaded = Boolean(tabConnId && databasesByConnection[tabConnId]);
  useEffect(() => {
    if (tabConnId && !hasDatabasesLoaded) {
      void refreshDatabases(tabConnId);
    }
  }, [tabConnId, hasDatabasesLoaded, refreshDatabases]);

  // Strictly isolated per tab.connectionId and filtered to hasAccess === true
  const availableDatabases = useMemo(() => {
    if (!tabConn || !activeTab) return [];
    return getAccessibleDatabasesForConnection(databasesByConnection, tabConn.id, {
      defaultDatabase: tabConn.database,
      currentDatabase: activeTab.database,
    });
  }, [databasesByConnection, tabConn, activeTab]);

  const handleSwitchTabConnection = useCallback(
    (tabId: string, newConnId: string) => {
      const targetConn = connections.find((c) => c.id === newConnId);
      if (!targetConn) return;
      const accessible = getAccessibleDatabasesForConnection(databasesByConnection, newConnId, {
        defaultDatabase: targetConn.database,
      });
      const nextDb = accessible.includes(targetConn.database)
        ? targetConn.database
        : (accessible[0] ?? targetConn.database);
      updateSqlTab(tabId, {
        connectionId: newConnId,
        database: nextDb,
      });
      if (!databasesByConnection[newConnId]) {
        void refreshDatabases(newConnId);
      }
    },
    [connections, databasesByConnection, refreshDatabases, updateSqlTab],
  );

  // Apply Monaco error markers whenever tab error changes
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !activeTab) return;
    const model = editor.getModel();
    if (!model) return;

    if (activeTab.error?.line) {
      const lineNumber = Math.min(
        Math.max(1, activeTab.error.line),
        model.getLineCount(),
      );
      const col = Math.max(1, activeTab.error.column ?? 1);
      monaco.editor.setModelMarkers(model, 'schemaforge-sql', [
        {
          severity: monaco.MarkerSeverity.Error,
          message: activeTab.error.message,
          startLineNumber: lineNumber,
          startColumn: col,
          endLineNumber: lineNumber,
          endColumn: model.getLineMaxColumn(lineNumber),
        },
      ]);
    } else {
      monaco.editor.setModelMarkers(model, 'schemaforge-sql', []);
    }
  }, [activeTab]);

  const getSqlToExecute = useCallback((): string => {
    const editor = editorRef.current;
    if (editor) {
      const sel = editor.getSelection();
      const model = editor.getModel();
      if (sel && model && !sel.isEmpty()) {
        const selected = model.getValueInRange(sel);
        if (selected.trim()) return selected;
      }
    }
    return activeTab?.sql ?? '';
  }, [activeTab?.sql]);

  const executeSql = useCallback(
    async (tab: SqlTab, sqlOverride?: string) => {
      const sqlToRun = (sqlOverride ?? getSqlToExecute()).trim();
      if (!sqlToRun || tab.running) return;

      const queryId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const hasDbDdl = containsDatabaseDdl(sqlToRun);

      updateSqlTab(tab.id, {
        running: true,
        activeQueryId: queryId,
        error: null,
        result: null,
        activeResultSetIndex: 0,
      });

      const startedAt = performance.now();
      try {
        const res = await apiClient.executeQuery(tab.connectionId, {
          sql: sqlToRun,
          database: tab.database,
          queryId,
          maxRows: 50_000,
          timeoutMs: 120_000,
        });

        const totalRows = res.resultSets.reduce((acc, rs) => acc + rs.rowCount, 0);
        updateSqlTab(tab.id, {
          running: false,
          activeQueryId: null,
          result: res,
          activeResultSetIndex: 0,
          bottomTab: res.resultSets.length > 0 ? 'results' : 'messages',
        });

        addQueryHistory({
          connectionId: tab.connectionId,
          database: tab.database,
          sql: sqlToRun,
          status: 'ok',
          durationMs: res.executionTimeMs,
          rowCount: totalRows,
        });
      } catch (err) {
        const durationMs = Math.round(performance.now() - startedAt);
        const cancelled = err instanceof ApiError && err.code === 'QUERY_CANCELLED';
        const errorState =
          err instanceof ApiError
            ? {
                message: cancelled ? t('sql.cancelledMsg') : err.message,
                code: err.code,
                dbCode: err.dbCode,
                detail: err.detail,
                hint: err.hint,
                line: err.line,
                column: err.column,
              }
            : {
                message: err instanceof Error ? err.message : t('common.error'),
              };

        updateSqlTab(tab.id, {
          running: false,
          activeQueryId: null,
          result: null,
          error: errorState,
          bottomTab: 'messages',
        });

        addQueryHistory({
          connectionId: tab.connectionId,
          database: tab.database,
          sql: sqlToRun,
          status: cancelled ? 'cancelled' : 'error',
          durationMs,
          rowCount: 0,
          errorMessage: errorState.message,
        });
      } finally {
        setStopping(false);
        // Always refresh databases & capabilities after CREATE/DROP/ALTER DATABASE,
        // even if a subsequent batch in a GO-separated script failed.
        if (hasDbDdl) {
          void refreshDatabases(tab.connectionId);
          void refreshCapabilities(tab.connectionId);
        }
      }
    },
    [addQueryHistory, getSqlToExecute, refreshCapabilities, refreshDatabases, t, updateSqlTab],
  );

  // Support autoRun when opened via Object Explorer "Select Top 1000 Rows"
  const lastAutoRunRef = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!activeTab) return;
    if (
      activeTab.autoRunCounter > 0 &&
      lastAutoRunRef.current[activeTab.id] !== activeTab.autoRunCounter
    ) {
      lastAutoRunRef.current[activeTab.id] = activeTab.autoRunCounter;
      void executeSql(activeTab, activeTab.sql);
    }
  }, [activeTab, executeSql]);

  const handleStopQuery = async () => {
    if (!activeTab?.activeQueryId) return;
    setStopping(true);
    try {
      await apiClient.cancelQuery(activeTab.activeQueryId, activeTab.connectionId);
    } catch {
      // Backend may have already finished
    }
  };

  const handleExplain = async (analyze: boolean) => {
    if (!activeTab) return;
    const sqlToExplain = getSqlToExecute().trim();
    if (!sqlToExplain) return;
    const hasDbDdl = analyze && containsDatabaseDdl(sqlToExplain);

    updateSqlTab(activeTab.id, {
      explainLoading: true,
      error: null,
      bottomTab: 'plan',
    });

    try {
      const plan = await apiClient.explainQuery(activeTab.connectionId, {
        sql: sqlToExplain,
        database: activeTab.database,
        analyze,
      });
      updateSqlTab(activeTab.id, {
        explain: plan,
        explainLoading: false,
        bottomTab: 'plan',
      });
    } catch (err) {
      const errorState =
        err instanceof ApiError
          ? {
              message: err.message,
              code: err.code,
              dbCode: err.dbCode,
              detail: err.detail,
              hint: err.hint,
              line: err.line,
              column: err.column,
            }
          : { message: err instanceof Error ? err.message : t('common.error') };

      updateSqlTab(activeTab.id, {
        explainLoading: false,
        error: errorState,
        bottomTab: 'messages',
      });
    } finally {
      if (hasDbDdl) {
        void refreshDatabases(activeTab.connectionId);
        void refreshCapabilities(activeTab.connectionId);
      }
    }
  };

  // Ref pointing to latest executeSql for Monaco keybindings
  const executeLatestRef = useRef<() => void>(() => {});
  useEffect(() => {
    executeLatestRef.current = () => {
      if (activeTab) {
        void executeSql(activeTab);
      }
    };
  }, [activeTab, executeSql]);

  const handleEditorMount: OnMount = (editor, monacoInstance) => {
    editorRef.current = editor;
    editor.addCommand(monacoInstance.KeyCode.F5, () => {
      executeLatestRef.current();
    });
    editor.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.Enter,
      () => {
        executeLatestRef.current();
      },
    );
  };

  if (!activeTab || !tabConn) {
    return null;
  }

  const activeResultSet =
    activeTab.result?.resultSets[activeTab.activeResultSetIndex] ??
    activeTab.result?.resultSets[0] ??
    null;

  return (
    <div className="relative flex h-full flex-col bg-white dark:bg-slate-900">
      {/* SQL Tabs Bar */}
      <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 bg-slate-50 px-2 pt-1.5 dark:border-slate-800 dark:bg-slate-950 overflow-x-auto">
        {sqlTabs.map((tab) => {
          const isActive = tab.id === activeTab.id;
          const isRenaming = renamingTabId === tab.id;
          const boundConn = connections.find((c) => c.id === tab.connectionId);
          const connTag = boundConn
            ? `${boundConn.username}@${boundConn.host} · ${tab.database}`
            : tab.database;
          const fullTooltip = boundConn
            ? `${boundConn.username}@${boundConn.host}:${boundConn.port} / ${tab.database} — ${t('sql.renameTabPrompt')}`
            : t('sql.renameTabPrompt');
          return (
            <div
              key={tab.id}
              onClick={() => setActiveSqlTabId(tab.id)}
              onDoubleClick={() => {
                setRenamingTabId(tab.id);
                setRenameDraft(tab.title);
              }}
              title={fullTooltip}
              className={`group flex cursor-pointer items-center gap-1.5 rounded-t-lg border border-b-0 px-2.5 py-1.5 text-xs transition shrink-0 ${
                isActive
                  ? 'border-slate-200 bg-white font-medium text-indigo-600 dark:border-slate-800 dark:bg-slate-900 dark:text-indigo-300'
                  : 'border-transparent text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
              }`}
            >
              {tab.running && <Loader2 className="h-3 w-3 animate-spin text-emerald-500" />}
              {isRenaming ? (
                <input
                  type="text"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => {
                    renameSqlTab(tab.id, renameDraft);
                    setRenamingTabId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      renameSqlTab(tab.id, renameDraft);
                      setRenamingTabId(null);
                    } else if (e.key === 'Escape') {
                      setRenamingTabId(null);
                    }
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="w-28 rounded border border-indigo-400 bg-white px-1 py-0 text-xs outline-none dark:bg-slate-950"
                />
              ) : (
                <span className="max-w-[140px] truncate">{tab.title}</span>
              )}
              <span className="max-w-[180px] truncate rounded bg-slate-200/70 px-1.5 py-0.2 font-mono text-[9px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {connTag}
              </span>
              {sqlTabs.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeSqlTab(tab.id);
                  }}
                  className="rounded p-0.5 text-slate-400 opacity-60 hover:bg-slate-200 hover:text-slate-700 hover:opacity-100 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => openSqlTab({ connectionId: activeConnectionId ?? connections[0]?.id })}
          title={t('sql.newTab')}
          className="mb-1 ml-1 rounded-md p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          {/* Execute Button */}
          <button
            type="button"
            disabled={activeTab.running || !activeTab.sql.trim()}
            onClick={() => void executeSql(activeTab)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50"
          >
            {activeTab.running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>{activeTab.running ? t('sql.running') : t('sql.run')}</span>
          </button>

          {/* Stop Button */}
          <button
            type="button"
            disabled={!activeTab.running || stopping}
            onClick={() => void handleStopQuery()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-40 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>{stopping ? t('sql.stopping') : t('sql.stop')}</span>
          </button>

          {/* Engine-aware Explain Plan Buttons */}
          <button
            type="button"
            disabled={activeTab.running || activeTab.explainLoading || !activeTab.sql.trim()}
            onClick={() => void handleExplain(false)}
            title={
              tabConn.engine === 'mssql'
                ? t('sql.explainMssqlEstimatedTooltip')
                : t('sql.explainPgEstimatedTooltip')
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {activeTab.explainLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <GitBranch className="h-3.5 w-3.5 text-indigo-500" />
            )}
            <span>
              {tabConn.engine === 'mssql' ? t('sql.explainMssqlEstimated') : t('sql.explain')}
            </span>
          </button>

          <button
            type="button"
            disabled={activeTab.running || activeTab.explainLoading || !activeTab.sql.trim()}
            onClick={() => void handleExplain(true)}
            title={
              tabConn.engine === 'mssql'
                ? t('sql.explainMssqlActualTooltip')
                : t('sql.explainPgActualTooltip')
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <GitBranch className="h-3.5 w-3.5 text-amber-500" />
            <span>
              {tabConn.engine === 'mssql' ? t('sql.explainMssqlActual') : t('sql.explainAnalyze')}
            </span>
          </button>

          {/* Export current query result */}
          <button
            type="button"
            disabled={!activeTab.sql.trim() || !tabConn}
            onClick={() => {
              if (!tabConn) return;
              openTransfer({
                connectionId: tabConn.id,
                database: activeTab.database,
                subTab: 'export',
                sourceKind: 'query',
                sql: getSqlToExecute(),
                queryName: activeTab.title.replace(/\s+/g, '_').toLowerCase(),
              });
            }}
            className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5 text-sky-500" />
            <span>{t('sql.exportResult')}</span>
          </button>

          {/* Run .sql file shortcut */}
          <button
            type="button"
            disabled={!tabConn}
            onClick={() => {
              if (!tabConn) return;
              openTransfer({
                connectionId: tabConn.id,
                database: activeTab.database,
                subTab: 'script',
              });
            }}
            className="hidden lg:inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <FileCode2 className="h-3.5 w-3.5 text-indigo-500" />
            <span>{t('sql.runScriptFile')}</span>
          </button>

          {/* Per-tab Connection Binding & Switcher */}
          <div
            title={`${tabConn.username}@${tabConn.host}:${tabConn.port}`}
            className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2 py-1 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/30"
          >
            <Server className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="hidden sm:inline text-emerald-800/80 dark:text-emerald-300/80">
              {t('sql.connectionLabel')}
            </span>
            {connections.length > 1 ? (
              <select
                value={tabConn.id}
                onChange={(e) => handleSwitchTabConnection(activeTab.id, e.target.value)}
                className="max-w-[180px] truncate bg-transparent font-mono text-xs font-medium text-emerald-900 outline-none dark:bg-slate-950 dark:text-emerald-200"
              >
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.username}@{c.host} ({c.engine === 'mssql' ? 'MSSQL' : 'PG'})
                  </option>
                ))}
              </select>
            ) : (
              <span className="max-w-[160px] truncate font-mono text-xs font-medium text-emerald-900 dark:text-emerald-200">
                {tabConn.username}@{tabConn.host}
              </span>
            )}
          </div>

          {/* Per-tab Database Binding */}
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950">
            <Database className="h-3.5 w-3.5 text-indigo-500" />
            <span className="text-slate-500 dark:text-slate-400">{t('sql.databaseLabel')}</span>
            <select
              value={activeTab.database}
              onChange={(e) => updateSqlTab(activeTab.id, { database: e.target.value })}
              className="bg-transparent font-mono text-xs font-medium outline-none dark:bg-slate-950"
            >
              {availableDatabases.map((dbName) => (
                <option key={dbName} value={dbName}>
                  {dbName}
                </option>
              ))}
              {!availableDatabases.includes(activeTab.database) && activeTab.database && (
                <option value={activeTab.database}>{activeTab.database}</option>
              )}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden xl:inline text-[11px] text-slate-400">{t('sql.hint')}</span>
          <button
            type="button"
            onClick={() => setShowHistory((h) => !h)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              showHistory
                ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>{t('sql.history')}</span>
            {queryHistory.length > 0 && (
              <span className="rounded-full bg-slate-200 px-1.5 font-mono text-[10px] text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                {queryHistory.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Main Split: Monaco Editor (top) + Results/Messages/Plan (bottom) */}
      <div className="flex flex-1 flex-col min-h-0">
        {/* Monaco Editor */}
        <div className="h-[46%] min-h-[160px] shrink-0 border-b border-slate-200 dark:border-slate-800">
          <Editor
            key={activeTab.id}
            height="100%"
            language="sql"
            theme={theme === 'dark' ? 'vs-dark' : 'light'}
            value={activeTab.sql}
            onChange={(val) => updateSqlTab(activeTab.id, { sql: val ?? '' })}
            onMount={handleEditorMount}
            options={{
              minimap: { enabled: false },
              fontSize: 13,
              lineNumbers: 'on',
              wordWrap: 'on',
              automaticLayout: true,
              scrollBeyondLastLine: false,
              suggestOnTriggerCharacters: true,
              quickSuggestions: true,
              tabSize: 2,
              padding: { top: 8, bottom: 8 },
            }}
          />
        </div>

        {/* Bottom Panel */}
        <div className="flex flex-1 flex-col min-h-0">
          {/* Bottom Tabs + Result Set Switcher */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => updateSqlTab(activeTab.id, { bottomTab: 'results' })}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                  activeTab.bottomTab === 'results'
                    ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-900 dark:text-indigo-300'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" />
                {t('sql.tabResults')}
                {activeTab.result && activeTab.result.resultSets.length > 0 && (
                  <span className="rounded bg-indigo-100 px-1 font-mono text-[10px] text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                    {activeTab.result.resultSets.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => updateSqlTab(activeTab.id, { bottomTab: 'messages' })}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                  activeTab.bottomTab === 'messages'
                    ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-900 dark:text-indigo-300'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {t('sql.tabMessages')}
                {activeTab.error && (
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                )}
              </button>

              <button
                type="button"
                onClick={() => updateSqlTab(activeTab.id, { bottomTab: 'plan' })}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                  activeTab.bottomTab === 'plan'
                    ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-900 dark:text-indigo-300'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                {t('sql.tabPlan')}
              </button>
            </div>

            {/* Multiple Result Sets Switcher + Execution Summary */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {activeTab.bottomTab === 'results' &&
                activeTab.result &&
                activeTab.result.resultSets.length > 1 && (
                  <div className="flex items-center gap-1">
                    {activeTab.result.resultSets.map((rs, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() =>
                          updateSqlTab(activeTab.id, { activeResultSetIndex: idx })
                        }
                        className={`rounded-md px-2 py-0.5 font-mono text-[11px] ${
                          idx === activeTab.activeResultSetIndex
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-200/80 text-slate-700 hover:bg-slate-300/70 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {t('sql.resultSetLabel', { n: idx + 1, rows: rs.rowCount })}
                      </button>
                    ))}
                  </div>
                )}

              {activeTab.result && (
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  {t('sql.totalMeta', {
                    sets: activeTab.result.resultSets.length,
                    affected: activeTab.result.totalRowsAffected,
                    ms: activeTab.result.executionTimeMs,
                  })}
                </span>
              )}
            </div>
          </div>

          {/* Bottom Content */}
          <div className="flex-1 min-h-0 overflow-hidden bg-white dark:bg-slate-900">
            {activeTab.bottomTab === 'results' && (
              <div className="flex h-full flex-col">
                {activeResultSet?.truncated && (
                  <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                    {t('sql.truncated', { rows: activeResultSet.rowCount })}
                  </div>
                )}
                {activeResultSet ? (
                  <div className="flex-1 min-h-0">
                    <VirtualResultTable
                      resultSet={activeResultSet}
                      locale={locale}
                      onInspectCell={(col, type, value) =>
                        setInspectCell({ col, type, value })
                      }
                    />
                  </div>
                ) : activeTab.error ? (
                  <div className="p-4">
                    <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="space-y-1 font-mono">
                        <div className="font-semibold">{activeTab.error.message}</div>
                        {(activeTab.error.line || activeTab.error.dbCode) && (
                          <div className="text-[11px] opacity-80">
                            {activeTab.error.line && t('sql.errorAtLine', { line: activeTab.error.line })}
                            {activeTab.error.column &&
                              `, ${t('sql.errorAtCol', { col: activeTab.error.column })}`}
                            {activeTab.error.dbCode && ` • Code: ${activeTab.error.dbCode}`}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center p-6 text-xs text-slate-400">
                    {activeTab.result ? t('sql.emptyResult') : t('sql.noResultYet')}
                  </div>
                )}
              </div>
            )}

            {activeTab.bottomTab === 'messages' && (
              <div className="h-full overflow-auto p-3 space-y-2 text-xs font-mono">
                {activeTab.error && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{activeTab.error.message}</span>
                    </div>
                    {(activeTab.error.line || activeTab.error.dbCode) && (
                      <div className="mt-1 text-[11px] opacity-85">
                        {activeTab.error.line && t('sql.errorAtLine', { line: activeTab.error.line })}
                        {activeTab.error.column &&
                          `, ${t('sql.errorAtCol', { col: activeTab.error.column })}`}
                        {activeTab.error.dbCode && ` • DB Code: ${activeTab.error.dbCode}`}
                      </div>
                    )}
                    {activeTab.error.detail && (
                      <div className="mt-1 text-[11px] opacity-85">
                        Detail: {activeTab.error.detail}
                      </div>
                    )}
                    {activeTab.error.hint && (
                      <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                        Hint: {activeTab.error.hint}
                      </div>
                    )}
                  </div>
                )}

                {activeTab.result?.messages.map((msg, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-2 text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
                  >
                    <span className="flex items-center gap-2">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                      <span>{msg.text}</span>
                    </span>
                    {msg.executionTimeMs !== undefined && msg.executionTimeMs !== null && (
                      <span className="text-[10px] text-slate-400">{msg.executionTimeMs} ms</span>
                    )}
                  </div>
                ))}

                {!activeTab.error &&
                  (!activeTab.result || activeTab.result.messages.length === 0) && (
                    <div className="text-slate-400">{t('sql.noResultYet')}</div>
                  )}
              </div>
            )}

            {activeTab.bottomTab === 'plan' && (
              <ExplainPlanViewer
                plan={activeTab.explain}
                loading={activeTab.explainLoading}
                engine={tabConn.engine}
                locale={locale}
                canRun={!activeTab.running && !activeTab.explainLoading && Boolean(activeTab.sql.trim())}
                onRunExplain={(analyze) => void handleExplain(analyze)}
              />
            )}
          </div>
        </div>
      </div>

      {/* Query History Slide-over Drawer */}
      {showHistory && (
        <div className="absolute right-0 top-0 bottom-0 z-30 flex w-96 max-w-full flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2.5 dark:border-slate-800">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
              <History className="h-4 w-4 text-indigo-500" />
              {t('sql.history')}
            </span>
            <div className="flex items-center gap-1">
              {queryHistory.length > 0 && (
                <button
                  type="button"
                  onClick={clearQueryHistory}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                >
                  <Trash2 className="h-3 w-3" />
                  {t('sql.historyClear')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowHistory(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {queryHistory.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-400">
                {t('sql.historyEmpty')}
              </div>
            ) : (
              queryHistory.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    updateSqlTab(activeTab.id, {
                      sql: item.sql,
                      database: item.database,
                    });
                    setShowHistory(false);
                  }}
                  className="block w-full rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-left transition hover:border-indigo-400 hover:bg-indigo-50/40 dark:border-slate-800 dark:bg-slate-950/60 dark:hover:border-indigo-500"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="inline-flex items-center gap-1 font-mono text-slate-500">
                      <Clock className="h-3 w-3" />
                      {item.timestamp} • {item.database}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono font-semibold ${
                        item.status === 'ok'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                      }`}
                    >
                      {item.status === 'ok' ? `${item.rowCount} rows` : item.status} •{' '}
                      {item.durationMs} ms
                    </span>
                  </div>
                  <pre className="mt-1.5 line-clamp-3 whitespace-pre-wrap break-all font-mono text-[11px] text-slate-800 dark:text-slate-200">
                    {item.sql}
                  </pre>
                  {item.errorMessage && (
                    <div className="mt-1 truncate text-[10px] text-rose-600 dark:text-rose-400">
                      {item.errorMessage}
                    </div>
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Read-only Cell Inspector Modal for long text / JSON */}
      <CellValueModal
        open={!!inspectCell}
        columnName={inspectCell?.col ?? ''}
        dataType={inspectCell?.type ?? ''}
        value={inspectCell?.value ?? { type: 'null' }}
        readOnly
        locale={locale}
        onClose={() => setInspectCell(null)}
      />
    </div>
  );
};
