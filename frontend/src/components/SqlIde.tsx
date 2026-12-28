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
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Download,
  FileCode2,
  FileDown,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Save,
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
import { ensureMonacoSqlSetup, getMonacoTheme, monaco } from '../utils/monacoSetup';
import {
  buildDefaultSqlFileName,
  decodeSqlBytes,
  type SqlFileEncoding,
} from '../utils/sqlFileUtils';
import {
  detectDdlChanges,
  getAccessibleDatabasesForConnection,
} from '../utils/sqlHelpers';
import { CellValueModal, renderCellDisplay } from './CellRenderer';
import { ExplainPlanViewer } from './ExplainPlanViewer';
import { Badge, Button } from './ui';

ensureMonacoSqlSetup();

interface FsWritableStream {
  write: (data: string) => Promise<void>;
  close: () => Promise<void>;
}

interface FsFileHandle {
  name: string;
  createWritable: () => Promise<FsWritableStream>;
}

interface SavePickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<FsFileHandle>;
}

interface PendingOpenSqlFile {
  name: string;
  content: string;
  encoding: SqlFileEncoding;
  handle?: FsFileHandle;
}

interface TabContextMenuState {
  tabId: string;
  x: number;
  y: number;
}

function downloadSqlBlob(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'application/sql;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function formatEncodingLabel(enc: SqlFileEncoding): string {
  switch (enc) {
    case 'utf-8-bom':
      return 'UTF-8 BOM';
    case 'windows-1251':
      return 'Windows-1251';
    default:
      return 'UTF-8';
  }
}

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
        size: 46,
        cell: (info) => (
          <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            {info.row.index + 1}
          </span>
        ),
      }),
      ...resultSet.columns.map((col, idx) =>
        columnHelper.accessor((row) => row[idx], {
          id: `col_${idx}`,
          size: 160,
          header: () => (
            <div className="min-w-0 leading-tight">
              <div className="truncate font-semibold text-[var(--text)]">{col.name}</div>
              <div className="truncate font-mono text-[10px] font-normal text-[var(--text-muted)]">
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
    estimateSize: () => 26,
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
    return <div className="p-4 text-xs text-[var(--text-muted)]">{t('sql.emptyResult')}</div>;
  }

  return (
    <div ref={parentRef} className="h-full w-full overflow-auto bg-[var(--bg-canvas)]">
      <div style={{ width: `${totalWidth}px`, position: 'relative' }}>
        {/* Sticky Header */}
        <div
          className="sticky top-0 z-10 flex border-b border-[var(--border)] bg-[var(--bg-surface)]"
          style={{ width: `${totalWidth}px`, height: '36px' }}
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
                  height: '36px',
                }}
                className="flex items-center border-r border-[var(--border-subtle)] px-2 text-left text-xs"
              >
                {flexRender(header.column.columnDef.header, header.getContext())}
              </div>
            );
          })}
        </div>

        {/* Virtualized Body */}
        {rows.length === 0 ? (
          <div className="p-4 text-xs text-[var(--text-muted)]">{t('sql.emptyResult')}</div>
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
                  className="flex border-b border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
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
                        className="flex items-center overflow-hidden border-r border-[var(--border-subtle)] px-2"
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
    notifySchemaChanged,
  } = useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const editorRef = useRef<MonacoTypes.editor.IStandaloneCodeEditor | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Keep FileSystemFileHandle strictly in memory (never serialized to Zustand/localStorage).
  const tabHandlesRef = useRef<Map<string, FsFileHandle>>(new Map());
  const dragCounterRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);

  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [fileNotice, setFileNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null);
  const [closeConfirmTabId, setCloseConfirmTabId] = useState<string | null>(null);
  const [pendingOpenFile, setPendingOpenFile] = useState<PendingOpenSqlFile | null>(null);
  const [inspectCell, setInspectCell] = useState<{
    col: string;
    type: string;
    value: CellValue;
  } | null>(null);

  // Sync Monaco theme immediately with application theme
  useEffect(() => {
    ensureMonacoSqlSetup();
    monaco.editor.setTheme(getMonacoTheme(theme));
  }, [theme]);

  const showFileNotice = useCallback((kind: 'ok' | 'error', text: string) => {
    setFileNotice({ kind, text });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setFileNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!tabContextMenu) return;
    const handleOutside = () => setTabContextMenu(null);
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabContextMenu(null);
    };
    window.addEventListener('click', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('click', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [tabContextMenu]);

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

      const ddlChanges = detectDdlChanges(sqlToRun);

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
        if (ddlChanges.hasDatabaseDdl) {
          void refreshDatabases(tab.connectionId);
          void refreshCapabilities(tab.connectionId);
        }
        if (ddlChanges.hasObjectDdl) {
          notifySchemaChanged({
            connectionId: tab.connectionId,
            database: tab.database,
            schemas: ddlChanges.affectedSchemas,
            refreshDatabase: true,
            includeSchemas: ddlChanges.hasSchemaDdl,
            includeTables:
              ddlChanges.hasTableDdl ||
              ddlChanges.hasIndexDdl ||
              ddlChanges.hasTriggerDdl ||
              ddlChanges.hasTypeDdl ||
              ddlChanges.hasSchemaDdl,
            includeViews: ddlChanges.hasViewDdl || ddlChanges.hasSchemaDdl,
            includeRoutines: ddlChanges.hasRoutineDdl || ddlChanges.hasSchemaDdl,
            broadTableChange: ddlChanges.hasTableDdl || ddlChanges.hasSchemaDdl || ddlChanges.hasTypeDdl,
            affectedTables: ddlChanges.affectedTables,
          });
        }
      }
    },
    [
      addQueryHistory,
      getSqlToExecute,
      notifySchemaChanged,
      refreshCapabilities,
      refreshDatabases,
      t,
      updateSqlTab,
    ],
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
    const ddlChanges = analyze ? detectDdlChanges(sqlToExplain) : null;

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
      if (ddlChanges?.hasDatabaseDdl) {
        void refreshDatabases(activeTab.connectionId);
        void refreshCapabilities(activeTab.connectionId);
      }
      if (ddlChanges?.hasObjectDdl) {
        notifySchemaChanged({
          connectionId: activeTab.connectionId,
          database: activeTab.database,
          schemas: ddlChanges.affectedSchemas,
          refreshDatabase: true,
          includeSchemas: ddlChanges.hasSchemaDdl,
          includeTables:
            ddlChanges.hasTableDdl ||
            ddlChanges.hasIndexDdl ||
            ddlChanges.hasTriggerDdl ||
            ddlChanges.hasTypeDdl ||
            ddlChanges.hasSchemaDdl,
          includeViews: ddlChanges.hasViewDdl || ddlChanges.hasSchemaDdl,
          includeRoutines: ddlChanges.hasRoutineDdl || ddlChanges.hasSchemaDdl,
          broadTableChange: ddlChanges.hasTableDdl || ddlChanges.hasSchemaDdl || ddlChanges.hasTypeDdl,
          affectedTables: ddlChanges.affectedTables,
        });
      }
    }
  };

  const openDecodedFileInNewTab = useCallback(
    (payload: PendingOpenSqlFile) => {
      const targetConnId = activeTab?.connectionId ?? activeConnectionId ?? connections[0]?.id;
      const targetDb = activeTab?.database ?? tabConn?.database;
      const newTabId = openSqlTab({
        connectionId: targetConnId,
        database: targetDb,
        title: payload.name,
        fileName: payload.name,
        sql: payload.content,
        savedContent: payload.content,
      });
      if (newTabId && payload.handle) {
        tabHandlesRef.current.set(newTabId, payload.handle);
      }
      showFileNotice(
        'ok',
        t('sql.fileOpened', {
          name: payload.name,
          encoding: formatEncodingLabel(payload.encoding),
        }),
      );
    },
    [activeConnectionId, activeTab, connections, openSqlTab, showFileNotice, t, tabConn?.database],
  );

  const replaceTabWithDecodedFile = useCallback(
    (tabId: string, payload: PendingOpenSqlFile) => {
      updateSqlTab(tabId, {
        title: payload.name,
        fileName: payload.name,
        sql: payload.content,
        savedContent: payload.content,
        error: null,
      });
      if (payload.handle) {
        tabHandlesRef.current.set(tabId, payload.handle);
      } else {
        tabHandlesRef.current.delete(tabId);
      }
      showFileNotice(
        'ok',
        t('sql.fileOpened', {
          name: payload.name,
          encoding: formatEncodingLabel(payload.encoding),
        }),
      );
    },
    [showFileNotice, t, updateSqlTab],
  );

  const handleIncomingSqlFile = useCallback(
    async (file: File, handle?: FsFileHandle) => {
      try {
        const buffer = await file.arrayBuffer();
        const decoded = decodeSqlBytes(buffer);
        const payload: PendingOpenSqlFile = {
          name: file.name,
          content: decoded.text,
          encoding: decoded.encoding,
          handle,
        };
        if (activeTab && !activeTab.sql.trim() && !activeTab.isDirty) {
          setPendingOpenFile(payload);
        } else {
          openDecodedFileInNewTab(payload);
        }
      } catch (err) {
        showFileNotice(
          'error',
          t('sql.fileReadError', {
            error: err instanceof Error ? err.message : t('common.error'),
          }),
        );
      }
    },
    [activeTab, openDecodedFileInNewTab, showFileNotice, t],
  );

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void handleIncomingSqlFile(file);
  };

  const handleEditorDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    setIsDraggingFile(true);
  };

  const handleEditorDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleEditorDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const handleEditorDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDraggingFile(false);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    const item = e.dataTransfer.items?.[0] as
      | (DataTransferItem & {
          getAsFileSystemHandle?: () => Promise<{
            kind?: string;
            name?: string;
            createWritable?: () => Promise<FsWritableStream>;
          } | null>;
        })
      | undefined;
    const handlePromise =
      item && typeof item.getAsFileSystemHandle === 'function'
        ? item.getAsFileSystemHandle().catch(() => null)
        : Promise.resolve(null);

    void handlePromise.then((rawHandle) => {
      const fsHandle =
        rawHandle &&
        rawHandle.kind === 'file' &&
        typeof rawHandle.createWritable === 'function' &&
        rawHandle.name
          ? (rawHandle as FsFileHandle)
          : undefined;
      return handleIncomingSqlFile(file, fsHandle);
    });
  };

  const saveSqlTab = useCallback(
    async (tab: SqlTab, forceSaveAs = false): Promise<boolean> => {
      const content = tab.sql;
      const suggestedName = buildDefaultSqlFileName({
        fileName: tab.fileName,
        database: tab.database,
      });

      const finalizeSaved = (savedName: string) => {
        const shouldRenameTitle =
          !tab.fileName || tab.title === tab.fileName || /^SQL #\d+$/.test(tab.title);
        updateSqlTab(tab.id, {
          fileName: savedName,
          savedContent: content,
          ...(shouldRenameTitle ? { title: savedName } : {}),
        });
        showFileNotice('ok', t('sql.fileSaved', { name: savedName }));
      };

      const existingHandle = !forceSaveAs ? tabHandlesRef.current.get(tab.id) : undefined;
      if (existingHandle) {
        try {
          const writable = await existingHandle.createWritable();
          await writable.write(content);
          await writable.close();
          finalizeSaved(existingHandle.name || suggestedName);
          return true;
        } catch {
          tabHandlesRef.current.delete(tab.id);
        }
      }

      const pickerWin = window as SavePickerWindow;
      if (typeof pickerWin.showSaveFilePicker === 'function') {
        try {
          const newHandle = await pickerWin.showSaveFilePicker({
            suggestedName,
            types: [
              {
                description: 'SQL Script',
                accept: {
                  'application/sql': ['.sql'],
                  'text/plain': ['.txt'],
                },
              },
            ],
          });
          const writable = await newHandle.createWritable();
          await writable.write(content);
          await writable.close();
          tabHandlesRef.current.set(tab.id, newHandle);
          finalizeSaved(newHandle.name || suggestedName);
          return true;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return false;
          }
        }
      }

      try {
        downloadSqlBlob(content, suggestedName);
        finalizeSaved(suggestedName);
        return true;
      } catch (err) {
        showFileNotice(
          'error',
          t('sql.fileSaveError', {
            error: err instanceof Error ? err.message : t('common.error'),
          }),
        );
        return false;
      }
    },
    [showFileNotice, t, updateSqlTab],
  );

  const performCloseTab = useCallback(
    (tabId: string) => {
      tabHandlesRef.current.delete(tabId);
      closeSqlTab(tabId);
    },
    [closeSqlTab],
  );

  const requestCloseTab = useCallback(
    (tab: SqlTab) => {
      if (sqlTabs.length <= 1) return;
      if (tab.isDirty && tab.sql.trim().length > 0) {
        setCloseConfirmTabId(tab.id);
        return;
      }
      performCloseTab(tab.id);
    },
    [performCloseTab, sqlTabs.length],
  );

  // Refs pointing to latest actions for Monaco keybindings
  const executeLatestRef = useRef<() => void>(() => {});
  const saveLatestRef = useRef<() => void>(() => {});
  useEffect(() => {
    executeLatestRef.current = () => {
      if (activeTab) {
        void executeSql(activeTab);
      }
    };
  }, [activeTab, executeSql]);
  useEffect(() => {
    saveLatestRef.current = () => {
      if (activeTab) {
        void saveSqlTab(activeTab, false);
      }
    };
  }, [activeTab, saveSqlTab]);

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
    editor.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyS,
      () => {
        saveLatestRef.current();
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

  const contextMenuTab = tabContextMenu
    ? sqlTabs.find((tab) => tab.id === tabContextMenu.tabId) ?? null
    : null;
  const closeConfirmTab = closeConfirmTabId
    ? sqlTabs.find((tab) => tab.id === closeConfirmTabId) ?? null
    : null;

  return (
    <div
      className="relative flex h-full flex-col bg-[var(--bg-canvas)]"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void saveSqlTab(activeTab, e.shiftKey);
        }
      }}
    >
      {/* Hidden cross-platform file picker for opening .sql/.txt scripts */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".sql,.txt"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* SQL Tabs Bar */}
      <div className="flex h-8 shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--bg-app)] px-2">
        {sqlTabs.map((tab) => {
          const isActive = tab.id === activeTab.id;
          const isRenaming = renamingTabId === tab.id;
          const boundConn = connections.find((c) => c.id === tab.connectionId);
          const connTag = boundConn
            ? `${boundConn.username}@${boundConn.host} · ${tab.database}`
            : tab.database;
          const fileInfo = tab.fileName ? ` [${tab.fileName}]` : '';
          const dirtyInfo = tab.isDirty ? ` • ${t('sql.unsavedChanges')}` : '';
          const fullTooltip = boundConn
            ? `${boundConn.username}@${boundConn.host}:${boundConn.port} / ${tab.database}${fileInfo}${dirtyInfo} — ${t('sql.renameTabPrompt')}`
            : `${tab.title}${fileInfo}${dirtyInfo} — ${t('sql.renameTabPrompt')}`;
          return (
            <div
              key={tab.id}
              onClick={() => setActiveSqlTabId(tab.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setTabContextMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
              }}
              onDoubleClick={() => {
                setRenamingTabId(tab.id);
                setRenameDraft(tab.title);
              }}
              title={fullTooltip}
              className={`group flex shrink-0 cursor-pointer items-center gap-1.5 border-x border-t-2 px-2.5 text-xs transition-colors ${
                isActive
                  ? 'border-x-[var(--border)] border-t-[var(--accent)] bg-[var(--bg-canvas)] font-medium text-[var(--text)]'
                  : 'border-x-transparent border-t-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'
              }`}
            >
              {tab.running && <Loader2 className="h-3 w-3 animate-spin text-[var(--run)]" />}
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
                  className="w-28 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-canvas)] px-1 py-0 text-xs text-[var(--text)] outline-none"
                />
              ) : (
                <span className="inline-flex max-w-[160px] items-center gap-1">
                  {tab.isDirty && (
                    <span
                      title={t('sql.unsavedChanges')}
                      className="shrink-0 font-bold text-[var(--warning)]"
                    >
                      •
                    </span>
                  )}
                  <span className="truncate">{tab.title}</span>
                </span>
              )}
              <span className="max-w-[160px] truncate font-mono text-[10px] text-[var(--text-muted)]">
                {connTag}
              </span>
              {sqlTabs.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    requestCloseTab(tab);
                  }}
                  className="rounded p-0.5 text-[var(--text-muted)] opacity-60 hover:bg-[var(--bg-hover)] hover:text-[var(--text)] hover:opacity-100"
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
          className="my-1 ml-1 inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Primary Execution Toolbar (No Traffic-Light Colors) */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-2.5 py-1">
        <div className="flex flex-wrap items-center gap-1">
          {/* Execute Button */}
          <Button
            variant="run"
            size="sm"
            disabled={activeTab.running || !activeTab.sql.trim()}
            onClick={() => void executeSql(activeTab)}
          >
            {activeTab.running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--run)]" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current text-[var(--run)]" />
            )}
            <span>{activeTab.running ? t('sql.running') : t('sql.run')}</span>
          </Button>

          {/* Stop Button */}
          <Button
            variant="secondary"
            size="sm"
            disabled={!activeTab.running || stopping}
            onClick={() => void handleStopQuery()}
          >
            <Square
              className={`h-3 w-3 fill-current ${
                activeTab.running ? 'text-[var(--danger)]' : 'text-[var(--text-muted)]'
              }`}
            />
            <span>{stopping ? t('sql.stopping') : t('sql.stop')}</span>
          </Button>

          <span className="mx-1 h-4 w-px bg-[var(--border)]" />

          {/* Engine-aware Explain Plan Buttons */}
          <Button
            variant="ghost"
            size="sm"
            disabled={activeTab.running || activeTab.explainLoading || !activeTab.sql.trim()}
            onClick={() => void handleExplain(false)}
            title={
              tabConn.engine === 'mssql'
                ? t('sql.explainMssqlEstimatedTooltip')
                : t('sql.explainPgEstimatedTooltip')
            }
          >
            {activeTab.explainLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <GitBranch className="h-3.5 w-3.5" />
            )}
            <span>
              {tabConn.engine === 'mssql' ? t('sql.explainMssqlEstimated') : t('sql.explain')}
            </span>
          </Button>

          <Button
            variant="ghost"
            size="sm"
            disabled={activeTab.running || activeTab.explainLoading || !activeTab.sql.trim()}
            onClick={() => void handleExplain(true)}
            title={
              tabConn.engine === 'mssql'
                ? t('sql.explainMssqlActualTooltip')
                : t('sql.explainPgActualTooltip')
            }
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>
              {tabConn.engine === 'mssql' ? t('sql.explainMssqlActual') : t('sql.explainAnalyze')}
            </span>
          </Button>

          <span className="hidden md:inline-block mx-1 h-4 w-px bg-[var(--border)]" />

          {/* Export current query result */}
          <Button
            variant="ghost"
            size="sm"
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
            className="hidden md:inline-flex"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t('sql.exportResult')}</span>
          </Button>

          {/* Run .sql file shortcut */}
          <Button
            variant="ghost"
            size="sm"
            disabled={!tabConn}
            onClick={() => {
              if (!tabConn) return;
              openTransfer({
                connectionId: tabConn.id,
                database: activeTab.database,
                subTab: 'script',
              });
            }}
            className="hidden lg:inline-flex"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            <span>{t('sql.runScriptFile')}</span>
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Show connection selector only when multiple connections exist (avoids duplicating header/tab info) */}
          {connections.length > 1 && (
            <div
              title={`${tabConn.username}@${tabConn.host}:${tabConn.port}`}
              className="flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text)]"
            >
              <Server className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <select
                value={tabConn.id}
                onChange={(e) => handleSwitchTabConnection(activeTab.id, e.target.value)}
                className="max-w-[180px] truncate bg-transparent font-mono text-xs text-[var(--text)] outline-none"
              >
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.username}@{c.host} ({c.engine === 'mssql' ? 'MSSQL' : 'PG'})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Per-tab Database Binding */}
          <div className="flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text)]">
            <Database className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span className="text-[11px] text-[var(--text-muted)]">{t('sql.databaseLabel')}</span>
            <select
              value={activeTab.database}
              onChange={(e) => updateSqlTab(activeTab.id, { database: e.target.value })}
              className="bg-transparent font-mono text-xs font-medium text-[var(--text)] outline-none"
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
      </div>

      {/* Compact Script File Actions, Shortcut Hint & History Strip */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs">
        <div className="flex min-w-0 items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => fileInputRef.current?.click()}
            title={t('sql.openFileTooltip')}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>{t('sql.openFile')}</span>
          </Button>

          <Button
            variant={activeTab.isDirty ? 'secondary' : 'ghost'}
            size="xs"
            onClick={() => void saveSqlTab(activeTab, false)}
            title={t('sql.saveFileTooltip')}
          >
            <Save className="h-3.5 w-3.5" />
            <span>{t('sql.saveFile')}</span>
            {activeTab.isDirty && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" aria-hidden="true" />
            )}
          </Button>

          {activeTab.fileName && (
            <Badge
              tone="neutral"
              title={activeTab.fileName}
              className="hidden sm:inline-flex max-w-[240px] font-mono"
            >
              <span className="truncate">{activeTab.fileName}</span>
            </Badge>
          )}

          {fileNotice && (
            <span
              className={`truncate text-[11px] ${
                fileNotice.kind === 'error' ? 'text-[var(--danger)]' : 'text-[var(--run)]'
              }`}
            >
              {fileNotice.text}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden lg:inline text-[11px] text-[var(--text-muted)]">
            {t('sql.fileHint')}
          </span>
          <Button
            variant={showHistory ? 'secondary' : 'ghost'}
            size="xs"
            onClick={() => setShowHistory((h) => !h)}
            className={showHistory ? 'border-[var(--accent)] text-[var(--text)]' : ''}
          >
            <History className="h-3.5 w-3.5" />
            <span>{t('sql.history')}</span>
            {queryHistory.length > 0 && (
              <span className="rounded-[var(--radius-sm)] bg-[var(--bg-hover)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                {queryHistory.length}
              </span>
            )}
          </Button>
        </div>
      </div>

      {/* Main Split: Monaco Editor (top) + Results/Messages/Plan (bottom) */}
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Monaco Editor with Drag-and-Drop .sql Zone */}
        <div
          className="relative h-[46%] min-h-[160px] shrink-0 border-b border-[var(--border)] bg-[var(--bg-canvas)]"
          onDragEnter={handleEditorDragEnter}
          onDragOver={handleEditorDragOver}
          onDragLeave={handleEditorDragLeave}
          onDrop={handleEditorDrop}
        >
          <Editor
            key={activeTab.id}
            height="100%"
            language="sql"
            theme={getMonacoTheme(theme)}
            value={activeTab.sql}
            onChange={(val) => updateSqlTab(activeTab.id, { sql: val ?? '' })}
            onMount={handleEditorMount}
            options={{
              minimap: { enabled: false },
              fontSize: 13,
              fontFamily: "'JetBrains Mono', 'Cascadia Mono', 'Consolas', ui-monospace, monospace",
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

          {isDraggingFile && (
            <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center rounded-[var(--radius-md)] border-2 border-dashed border-[var(--accent)] bg-[var(--bg-elevated)] text-[var(--text)]">
              <FolderOpen className="mb-1.5 h-6 w-6 text-[var(--accent)]" />
              <div className="text-xs font-semibold">{t('sql.dropOverlayTitle')}</div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {t('sql.dropOverlayHint')}
              </div>
            </div>
          )}
        </div>

        {/* Bottom Panel */}
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Bottom Tabs + Result Set Switcher */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-2">
            <div className="flex h-8 items-stretch gap-0.5">
              <button
                type="button"
                onClick={() => updateSqlTab(activeTab.id, { bottomTab: 'results' })}
                className={`inline-flex items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
                  activeTab.bottomTab === 'results'
                    ? 'border-[var(--accent)] text-[var(--text)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" />
                {t('sql.tabResults')}
                {activeTab.result && activeTab.result.resultSets.length > 0 && (
                  <span className="rounded-[var(--radius-sm)] bg-[var(--bg-hover)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                    {activeTab.result.resultSets.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => updateSqlTab(activeTab.id, { bottomTab: 'messages' })}
                className={`inline-flex items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
                  activeTab.bottomTab === 'messages'
                    ? 'border-[var(--accent)] text-[var(--text)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {t('sql.tabMessages')}
                {activeTab.error && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--danger)]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => updateSqlTab(activeTab.id, { bottomTab: 'plan' })}
                className={`inline-flex items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
                  activeTab.bottomTab === 'plan'
                    ? 'border-[var(--accent)] text-[var(--text)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                {t('sql.tabPlan')}
              </button>
            </div>

            {/* Multiple Result Sets Switcher + Execution Summary */}
            <div className="flex flex-wrap items-center gap-2 py-1 text-xs">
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
                        className={`rounded-[var(--radius-sm)] border px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors ${
                          idx === activeTab.activeResultSetIndex
                            ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                            : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        {t('sql.resultSetLabel', { n: idx + 1, rows: rs.rowCount })}
                      </button>
                    ))}
                  </div>
                )}

              {activeTab.result && (
                <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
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
          <div className="min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)]">
            {activeTab.bottomTab === 'results' && (
              <div className="flex h-full flex-col">
                {activeResultSet?.truncated && (
                  <div className="shrink-0 border-b border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-1 text-[11px] text-[var(--warning)]">
                    {t('sql.truncated', { rows: activeResultSet.rowCount })}
                  </div>
                )}
                {activeResultSet ? (
                  <div className="min-h-0 flex-1">
                    <VirtualResultTable
                      resultSet={activeResultSet}
                      locale={locale}
                      onInspectCell={(col, type, value) =>
                        setInspectCell({ col, type, value })
                      }
                    />
                  </div>
                ) : activeTab.error ? (
                  <div className="p-3">
                    <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-3 text-xs text-[var(--danger)]">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="space-y-1 font-mono">
                        <div className="font-semibold">{activeTab.error.message}</div>
                        {(activeTab.error.line || activeTab.error.dbCode) && (
                          <div className="text-[11px] opacity-85 tabular-nums">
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
                  <div className="flex h-full items-center justify-center p-6 text-xs text-[var(--text-muted)]">
                    {activeTab.result ? t('sql.emptyResult') : t('sql.noResultYet')}
                  </div>
                )}
              </div>
            )}

            {activeTab.bottomTab === 'messages' && (
              <div className="h-full space-y-1.5 overflow-auto p-3 font-mono text-xs">
                {activeTab.error && (
                  <div className="rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-3 text-[var(--danger)]">
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{activeTab.error.message}</span>
                    </div>
                    {(activeTab.error.line || activeTab.error.dbCode) && (
                      <div className="mt-1 text-[11px] opacity-85 tabular-nums">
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
                      <div className="mt-1 text-[11px] text-[var(--warning)]">
                        Hint: {activeTab.error.hint}
                      </div>
                    )}
                  </div>
                )}

                {activeTab.result?.messages.map((msg, idx) => {
                  const isWarn = msg.level === 'warning';
                  const isErr = msg.level === 'error';
                  const rowCls = isErr
                    ? 'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)]'
                    : isWarn
                      ? 'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text)]';
                  return (
                    <div
                      key={idx}
                      className={`flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 ${rowCls}`}
                    >
                      <span className="flex items-center gap-2">
                        {isErr ? (
                          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                        ) : isWarn ? (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--run)]" />
                        )}
                        <span>{msg.text}</span>
                      </span>
                      {msg.executionTimeMs !== undefined && msg.executionTimeMs !== null && (
                        <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                          {msg.executionTimeMs} ms
                        </span>
                      )}
                    </div>
                  );
                })}

                {!activeTab.error &&
                  (!activeTab.result || activeTab.result.messages.length === 0) && (
                    <div className="text-[var(--text-muted)]">{t('sql.noResultYet')}</div>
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
        <div
          className="absolute right-0 top-0 bottom-0 z-30 flex w-96 max-w-full flex-col border-l border-[var(--border)] bg-[var(--bg-elevated)]"
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
              <History className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              {t('sql.history')}
            </span>
            <div className="flex items-center gap-1">
              {queryHistory.length > 0 && (
                <Button variant="danger-ghost" size="xs" onClick={clearQueryHistory}>
                  <Trash2 className="h-3 w-3" />
                  {t('sql.historyClear')}
                </Button>
              )}
              <Button variant="ghost" size="icon-xs" onClick={() => setShowHistory(false)}>
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
            {queryHistory.length === 0 ? (
              <div className="p-4 text-center text-xs text-[var(--text-muted)]">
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
                  className="block w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] tabular-nums">
                    <span className="inline-flex items-center gap-1 font-mono text-[var(--text-muted)]">
                      <Clock className="h-3 w-3" />
                      {item.timestamp} • {item.database}
                    </span>
                    <Badge tone={item.status === 'ok' ? 'success' : 'danger'} className="font-mono">
                      {item.status === 'ok' ? `${item.rowCount} rows` : item.status} •{' '}
                      {item.durationMs} ms
                    </Badge>
                  </div>
                  <pre className="mt-1.5 line-clamp-3 whitespace-pre-wrap break-all font-mono text-[11px] text-[var(--text)]">
                    {item.sql}
                  </pre>
                  {item.errorMessage && (
                    <div className="mt-1 truncate text-[10px] text-[var(--danger)]">
                      {item.errorMessage}
                    </div>
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab Context Menu */}
      {tabContextMenu && contextMenuTab && (
        <div
          style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="wb-popover fixed z-50 w-44 rounded-[var(--radius-md)] p-1 text-xs"
        >
          <button
            type="button"
            onClick={() => {
              const target = contextMenuTab;
              setTabContextMenu(null);
              void saveSqlTab(target, false);
            }}
            className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[var(--text)] hover:bg-[var(--bg-hover)]"
          >
            <Save className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>{t('sql.ctxSave')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenuTab;
              setTabContextMenu(null);
              void saveSqlTab(target, true);
            }}
            className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[var(--text)] hover:bg-[var(--bg-hover)]"
          >
            <FileDown className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>{t('sql.ctxSaveAs')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenuTab;
              setTabContextMenu(null);
              setRenamingTabId(target.id);
              setRenameDraft(target.title);
            }}
            className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[var(--text)] hover:bg-[var(--bg-hover)]"
          >
            <Pencil className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>{t('sql.ctxRename')}</span>
          </button>
          {sqlTabs.length > 1 && (
            <>
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  const target = contextMenuTab;
                  setTabContextMenu(null);
                  requestCloseTab(target);
                }}
                className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[var(--danger)] hover:bg-[var(--danger-subtle)]"
              >
                <X className="h-3.5 w-3.5" />
                <span>{t('sql.ctxClose')}</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Confirm Closing Dirty Tab */}
      {closeConfirmTab && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--backdrop)' }}
        >
          <div className="wb-elevated w-full max-w-sm rounded-[var(--radius-lg)] p-5">
            <h3 className="text-sm font-semibold text-[var(--text)]">
              {t('sql.closeDirtyTitle', { name: closeConfirmTab.title })}
            </h3>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">
              {t('sql.closeDirtyMessage')}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setCloseConfirmTabId(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  const id = closeConfirmTab.id;
                  setCloseConfirmTabId(null);
                  performCloseTab(id);
                }}
              >
                {t('sql.closeWithoutSaving')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  const target = closeConfirmTab;
                  setCloseConfirmTabId(null);
                  void saveSqlTab(target, false).then((saved) => {
                    if (saved) performCloseTab(target.id);
                  });
                }}
              >
                {t('sql.saveAndClose')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Open File Target Prompt (when current tab is empty and clean) */}
      {pendingOpenFile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--backdrop)' }}
        >
          <div className="wb-elevated w-full max-w-sm rounded-[var(--radius-lg)] p-5">
            <h3 className="text-sm font-semibold text-[var(--text)]">
              {t('sql.openTargetTitle', { name: pendingOpenFile.name })}
            </h3>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">
              {t('sql.openTargetMessage')}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setPendingOpenFile(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  const payload = pendingOpenFile;
                  setPendingOpenFile(null);
                  replaceTabWithDecodedFile(activeTab.id, payload);
                }}
              >
                {t('sql.replaceCurrentTab')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  const payload = pendingOpenFile;
                  setPendingOpenFile(null);
                  openDecodedFileInNewTab(payload);
                }}
              >
                {t('sql.openInNewTab')}
              </Button>
            </div>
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
