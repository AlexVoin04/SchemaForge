import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Code2,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileUp,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Table2,
  Upload,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import { useAppStore, type DataTransferModalState, type DataTransferModalTab } from '../store/useAppStore';
import type {
  ExportFormat,
  ExportSource,
  ImportColumnMapping,
  ImportMode,
  ImportPreviewResult,
  JsonExportMode,
  NewTableColumnDef,
  QueryMessage,
  SchemaInfo,
  ScriptStreamEvent,
  SqlExportMode,
  TableDefinition,
  TableInfo,
  TextEncoding,
} from '../types/api';
import { Button, inputClasses, selectClasses } from './ui';

type SubTab = 'export' | 'import' | 'script';

interface ScriptLogEntry {
  batchIndex: number;
  startLine: number;
  preview: string;
  status: 'running' | 'ok' | 'error';
  rowsAffected?: number;
  resultRows?: number;
  executionTimeMs?: number;
  messages?: QueryMessage[];
  errorLine?: number;
  errorColumn?: number;
  errorCode?: string;
  errorMessage?: string;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function defaultNewTableName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '');
  const clean = stem
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || 'imported_table';
}

function mapInitialTabToSubTab(tab?: DataTransferModalTab): SubTab {
  if (tab === 'import') return 'import';
  if (tab === 'sql') return 'script';
  return 'export';
}

export interface DataTransferWizardProps {
  initialContext?: DataTransferModalState;
  onBusyChange?: (busy: boolean) => void;
  onContextChange?: (ctx: {
    connectionId?: string;
    database?: string;
    schema?: string;
    table?: string;
    subTab: SubTab;
    exportSourceKind: 'table' | 'schema' | 'query';
    importMode: ImportMode;
  }) => void;
  onOpenSqlInEditor?: () => void;
}

export const DataTransferWizard: React.FC<DataTransferWizardProps> = ({
  initialContext,
  onBusyChange,
  onContextChange,
  onOpenSqlInEditor,
}) => {
  const {
    locale,
    connections,
    activeConnectionId,
    metadata,
    databasesByConnection,
    sqlTabs,
    activeSqlTabId,
    openSqlTab,
    notifySchemaChanged,
  } = useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const [connectionId, setConnectionId] = useState<string>(
    initialContext?.connectionId ?? activeConnectionId ?? connections[0]?.id ?? '',
  );

  const activeConn =
    connections.find((c) => c.id === connectionId) ??
    connections.find((c) => c.id === activeConnectionId) ??
    connections[0] ??
    null;

  const [subTab, setSubTab] = useState<SubTab>(() =>
    mapInitialTabToSubTab(initialContext?.initialTab),
  );
  const [database, setDatabase] = useState<string>(
    initialContext?.database ?? activeConn?.database ?? '',
  );
  const [schemas, setSchemas] = useState<SchemaInfo[]>([]);
  const [schema, setSchema] = useState<string>(initialContext?.schema ?? '');
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [table, setTable] = useState<string>(initialContext?.table ?? '');

  // --- Export state ---
  const [exportSourceKind, setExportSourceKind] = useState<'table' | 'schema' | 'query'>(() => {
    if (initialContext?.exportSourceKind) return initialContext.exportSourceKind;
    if (initialContext?.sqlQuery !== undefined) return 'query';
    if (initialContext?.table) return 'table';
    if (initialContext?.schema) return 'schema';
    return 'table';
  });
  const [exportSql, setExportSql] = useState<string>(initialContext?.sqlQuery ?? '');
  const [exportQueryName, setExportQueryName] = useState<string>(
    initialContext?.queryName ?? 'query_result',
  );
  const [exportFormat, setExportFormat] = useState<ExportFormat>('csv');
  const [sqlMode, setSqlMode] = useState<SqlExportMode>('ddlAndData');
  const [csvDelimiter, setCsvDelimiter] = useState<string>(';');
  const [csvIncludeHeaders, setCsvIncludeHeaders] = useState<boolean>(true);
  const [csvUtf8Bom, setCsvUtf8Bom] = useState<boolean>(true);
  const [jsonMode, setJsonMode] = useState<JsonExportMode>('array');
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);

  // --- Import Wizard state (4 steps) ---
  const [importStep, setImportStep] = useState<1 | 2 | 3 | 4>(1);
  const [importEncoding, setImportEncoding] = useState<TextEncoding>('auto');
  const [importDelimiter, setImportDelimiter] = useState<string>('auto');
  const [importHasHeader, setImportHasHeader] = useState<boolean>(true);
  const [importSheetName, setImportSheetName] = useState<string>('');
  const [importParsing, setImportParsing] = useState<boolean>(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreviewResult | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>(() => {
    if (initialContext?.importTargetMode) return initialContext.importTargetMode;
    if (initialContext?.table) return 'existing';
    return 'existing';
  });
  const [targetTableDef, setTargetTableDef] = useState<TableDefinition | null>(null);
  const [loadingTargetDef, setLoadingTargetDef] = useState<boolean>(false);
  const [columnMapping, setColumnMapping] = useState<Record<number, string>>({});
  const [newTableName, setNewTableName] = useState<string>('');
  const [newCols, setNewCols] = useState<
    (NewTableColumnDef & { included: boolean })[]
  >([]);
  const [importing, setImporting] = useState<boolean>(false);
  const [importProgress, setImportProgress] = useState<{
    processed: number;
    inserted: number;
    total: number;
    percent: number;
  } | null>(null);
  const [importDone, setImportDone] = useState<{
    insertedRows: number;
    executionTimeMs: number;
    tableCreated: boolean;
  } | null>(null);
  const [importRowError, setImportRowError] = useState<{
    rowNumber: number;
    column?: string;
    message: string;
    rolledBack: boolean;
  } | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);

  // --- .sql Script Runner state ---
  const [scriptFile, setScriptFile] = useState<File | null>(null);
  const [scriptEncoding, setScriptEncoding] = useState<TextEncoding>('auto');
  const [scriptStopOnError, setScriptStopOnError] = useState<boolean>(true);
  const [scriptRunning, setScriptRunning] = useState<boolean>(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [scriptMeta, setScriptMeta] = useState<{
    fileName: string;
    detectedEncoding: string;
    totalBatches: number;
  } | null>(null);
  const [scriptLogs, setScriptLogs] = useState<ScriptLogEntry[]>([]);
  const [scriptSummary, setScriptSummary] = useState<{
    totalBatches: number;
    succeededBatches: number;
    failedBatches: number;
    totalRowsAffected: number;
    executionTimeMs: number;
  } | null>(null);
  const scriptFileRef = useRef<HTMLInputElement>(null);

  const availableDatabases = useMemo(() => {
    if (!activeConn) return database ? [database] : [];
    const cached = databasesByConnection[activeConn.id] ?? metadata[activeConn.id]?.databases;
    const base =
      cached && cached.length > 0
        ? cached.filter((d) => !d.isSystem || d.name === database).map((d) => d.name)
        : activeConn.database
          ? [activeConn.database]
          : [];
    if (database && !base.includes(database)) {
      return [database, ...base];
    }
    return base;
  }, [activeConn, database, databasesByConnection, metadata]);

  // Sync database when connection changes
  useEffect(() => {
    if (!activeConn) return;
    setDatabase((prev) => prev || activeConn.database);
  }, [activeConn]);

  // Apply external jump target from Explorer / DataGrid / SqlIde
  const lastAppliedTokenRef = useRef<number | null>(initialContext?.refreshToken ?? null);
  useEffect(() => {
    if (!initialContext) return;
    if (lastAppliedTokenRef.current === initialContext.refreshToken) return;
    lastAppliedTokenRef.current = initialContext.refreshToken;

    if (initialContext.connectionId) {
      setConnectionId(initialContext.connectionId);
    }
    setSubTab(mapInitialTabToSubTab(initialContext.initialTab));
    if (initialContext.database !== undefined) {
      setDatabase(initialContext.database);
    }
    if (initialContext.schema !== undefined) {
      setSchema(initialContext.schema);
    } else {
      setSchema('');
    }
    if (initialContext.table !== undefined) {
      setTable(initialContext.table);
    } else {
      setTable('');
    }
    if (initialContext.exportSourceKind) {
      setExportSourceKind(initialContext.exportSourceKind);
    } else if (initialContext.sqlQuery !== undefined) {
      setExportSourceKind('query');
    } else if (initialContext.table) {
      setExportSourceKind('table');
    } else if (initialContext.schema) {
      setExportSourceKind('schema');
    }
    if (initialContext.sqlQuery !== undefined) {
      setExportSql(initialContext.sqlQuery);
    }
    if (initialContext.queryName !== undefined) {
      setExportQueryName(initialContext.queryName);
    }
    if (initialContext.importTargetMode) {
      setImportMode(initialContext.importTargetMode);
    } else if (initialContext.initialTab === 'import' && initialContext.table) {
      setImportMode('existing');
    }
  }, [initialContext]);

  // Notify modal host about busy state (blocks accidental close during import / SQL script run)
  useEffect(() => {
    onBusyChange?.(importing || scriptRunning);
  }, [importing, scriptRunning, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  // Notify modal header about current target context
  useEffect(() => {
    onContextChange?.({
      connectionId: activeConn?.id,
      database: database || undefined,
      schema: schema || undefined,
      table: table || undefined,
      subTab,
      exportSourceKind,
      importMode,
    });
  }, [activeConn?.id, database, schema, table, subTab, exportSourceKind, importMode, onContextChange]);

  // Load schemas for active connection & database
  useEffect(() => {
    if (!activeConn || !database) return;
    let cancelled = false;
    apiClient
      .listSchemas(activeConn.id, database)
      .then((res) => {
        if (cancelled) return;
        const userSchemas = res.schemas.filter((s) => !s.isSystem);
        const list = userSchemas.length > 0 ? userSchemas : res.schemas;
        setSchemas(list);
        setSchema((prev) => {
          if (prev && list.some((s) => s.name === prev)) return prev;
          const preferred = activeConn.engine === 'postgres' ? 'public' : 'dbo';
          return list.find((s) => s.name === preferred)?.name ?? list[0]?.name ?? '';
        });
      })
      .catch(() => {
        if (!cancelled) setSchemas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, database]);

  // Load tables for active schema
  useEffect(() => {
    if (!activeConn || !database || !schema) return;
    let cancelled = false;
    apiClient
      .listTables(activeConn.id, schema, database)
      .then((res) => {
        if (cancelled) return;
        setTables(res.tables);
        setTable((prev) => {
          if (prev && res.tables.some((tb) => tb.name === prev)) return prev;
          return res.tables[0]?.name ?? '';
        });
      })
      .catch(() => {
        if (!cancelled) setTables([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, database, schema]);

  // Load target table definition when mapping to existing table in Import Step 3
  useEffect(() => {
    if (!activeConn || !database || !schema || !table || importMode !== 'existing') {
      setTargetTableDef(null);
      return;
    }
    let cancelled = false;
    setLoadingTargetDef(true);
    apiClient
      .getTableDetails(activeConn.id, schema, table, database)
      .then((def) => {
        if (cancelled) return;
        setTargetTableDef(def);
        if (preview) {
          // Auto-map matching column names (case-insensitive)
          const autoMap: Record<number, string> = {};
          for (const col of preview.columns) {
            const match = def.columns.find(
              (tc) => tc.name.toLowerCase() === col.name.toLowerCase(),
            );
            if (match) {
              autoMap[col.index] = match.name;
            }
          }
          setColumnMapping(autoMap);
        }
      })
      .catch(() => {
        if (!cancelled) setTargetTableDef(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingTargetDef(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, database, schema, table, importMode, preview]);

  const initializeNewColumnsFromPreview = useCallback(
    (res: ImportPreviewResult) => {
      const isPg = activeConn?.engine === 'postgres';
      setNewTableName(defaultNewTableName(res.fileName));
      setNewCols(
        res.columns.map((c) => ({
          sourceIndex: c.index,
          name: c.name,
          dataType: isPg ? c.inferredTypePg : c.inferredTypeMssql,
          isNullable: c.isNullable,
          isPrimaryKey: false,
          included: true,
        })),
      );
    },
    [activeConn?.engine],
  );

  // --- Export handler ---
  const handleExport = async () => {
    if (!activeConn) return;
    setExportError(null);
    setExportSuccess(null);

    let source: ExportSource;
    if (exportSourceKind === 'table') {
      if (!schema || !table) {
        setExportError(t('transfer.selectTableFirst'));
        return;
      }
      source = { kind: 'table', schema, table };
    } else if (exportSourceKind === 'schema') {
      if (!schema) {
        setExportError(t('transfer.selectSchemaFirst'));
        return;
      }
      source = { kind: 'schema', schema };
    } else {
      if (!exportSql.trim()) {
        setExportError(t('transfer.enterSqlFirst'));
        return;
      }
      source = {
        kind: 'query',
        sql: exportSql,
        name: exportQueryName.trim() || 'query_result',
      };
    }

    setExporting(true);
    try {
      const { blob, filename } = await apiClient.exportData(activeConn.id, {
        database,
        source,
        format: exportFormat,
        sqlMode,
        csvDelimiter,
        csvIncludeHeaders,
        csvUtf8Bom,
        jsonMode,
      });
      triggerBrowserDownload(blob, filename);
      setExportSuccess(t('transfer.exportSuccess', { filename }));
    } catch (err) {
      setExportError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setExporting(false);
    }
  };

  const handleUseActiveSqlTab = () => {
    const activeSql =
      sqlTabs.find((tab) => tab.id === activeSqlTabId) ?? sqlTabs[0] ?? null;
    if (activeSql) {
      setExportSql(activeSql.sql);
      setExportQueryName(activeSql.title.replace(/\s+/g, '_').toLowerCase());
      if (activeSql.database) setDatabase(activeSql.database);
    }
  };

  // --- Import handlers ---
  const handleUploadForPreview = async (file: File) => {
    if (!activeConn) return;
    setImportParsing(true);
    setImportError(null);
    setImportDone(null);
    setImportRowError(null);
    try {
      const res = await apiClient.importPreview(activeConn.id, file, {
        encoding: importEncoding,
        delimiter: importDelimiter === 'auto' ? undefined : importDelimiter,
        hasHeader: importHasHeader,
        sheetName: importSheetName || undefined,
      });
      setPreview(res);
      if (res.selectedSheet) setImportSheetName(res.selectedSheet);
      initializeNewColumnsFromPreview(res);
      setImportStep(2);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setImportParsing(false);
    }
  };

  const handleRepreview = async (patch: {
    encoding?: TextEncoding;
    delimiter?: string;
    hasHeader?: boolean;
    sheetName?: string;
  }) => {
    if (!activeConn || !preview) return;
    const nextEnc = patch.encoding ?? importEncoding;
    const nextDelim = patch.delimiter ?? importDelimiter;
    const nextHeader = patch.hasHeader ?? importHasHeader;
    const nextSheet = patch.sheetName ?? importSheetName;

    setImportEncoding(nextEnc);
    setImportDelimiter(nextDelim);
    setImportHasHeader(nextHeader);
    setImportSheetName(nextSheet);

    setImportParsing(true);
    setImportError(null);
    try {
      const res = await apiClient.importRepreview(activeConn.id, {
        uploadId: preview.uploadId,
        format: preview.format,
        encoding: nextEnc,
        delimiter: nextDelim === 'auto' ? undefined : nextDelim,
        hasHeader: nextHeader,
        sheetName: nextSheet || undefined,
      });
      setPreview(res);
      initializeNewColumnsFromPreview(res);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setImportParsing(false);
    }
  };

  const handleExecuteImport = async () => {
    if (!activeConn || !preview) return;
    setImportError(null);
    setImportDone(null);
    setImportRowError(null);

    const mapping: ImportColumnMapping[] = [];
    const includedNewCols: NewTableColumnDef[] = [];

    if (importMode === 'existing') {
      for (const [srcIdxStr, targetCol] of Object.entries(columnMapping)) {
        if (targetCol) {
          mapping.push({
            sourceIndex: Number(srcIdxStr),
            targetColumn: targetCol,
          });
        }
      }
      if (mapping.length === 0) {
        setImportError(t('transfer.needMapping'));
        return;
      }
    } else {
      for (const nc of newCols) {
        if (nc.included && nc.name.trim() && nc.dataType.trim()) {
          includedNewCols.push({
            sourceIndex: nc.sourceIndex,
            name: nc.name.trim(),
            dataType: nc.dataType.trim(),
            isNullable: nc.isNullable,
            isPrimaryKey: nc.isPrimaryKey,
          });
        }
      }
      if (includedNewCols.length === 0) {
        setImportError(t('transfer.needMapping'));
        return;
      }
    }

    const targetTableName = importMode === 'existing' ? table : newTableName.trim();
    if (!schema || !targetTableName) {
      setImportError(t('transfer.selectTableFirst'));
      return;
    }

    setImportStep(4);
    setImporting(true);
    setImportProgress({ processed: 0, inserted: 0, total: preview.totalRows, percent: 0 });

    try {
      await apiClient.importExecute(
        activeConn.id,
        {
          uploadId: preview.uploadId,
          database,
          mode: importMode,
          schema,
          table: targetTableName,
          parseOptions: {
            format: preview.format,
            encoding: importEncoding,
            delimiter: importDelimiter === 'auto' ? undefined : importDelimiter,
            hasHeader: importHasHeader,
            sheetName: importSheetName || undefined,
          },
          mapping,
          newColumns: includedNewCols,
        },
        (evt) => {
          if (evt.type === 'started') {
            setImportProgress({
              processed: 0,
              inserted: 0,
              total: evt.totalRows,
              percent: 0,
            });
          } else if (evt.type === 'progress') {
            setImportProgress({
              processed: evt.processedRows,
              inserted: evt.insertedRows,
              total: evt.totalRows,
              percent: evt.percent,
            });
          } else if (evt.type === 'completed') {
            setImportProgress((prev) =>
              prev
                ? { ...prev, processed: prev.total, inserted: evt.insertedRows, percent: 100 }
                : null,
            );
            setImportDone({
              insertedRows: evt.insertedRows,
              executionTimeMs: evt.executionTimeMs,
              tableCreated: evt.tableCreated,
            });
            if (evt.tableCreated) {
              notifySchemaChanged({
                connectionId: activeConn.id,
                database,
                schemas: [schema],
                includeTables: true,
              });
            }
          } else if (evt.type === 'error') {
            setImportRowError({
              rowNumber: evt.rowNumber,
              column: evt.column,
              message: evt.message,
              rolledBack: evt.rolledBack,
            });
          }
        },
      );
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setImporting(false);
    }
  };

  const resetImportWizard = () => {
    setImportStep(1);
    setPreview(null);
    setImportError(null);
    setImportDone(null);
    setImportRowError(null);
    setImportProgress(null);
    setColumnMapping({});
    setNewCols([]);
    if (importFileRef.current) importFileRef.current.value = '';
  };

  // --- .sql Script Runner handlers ---
  const handleRunSqlScript = async () => {
    if (!activeConn || !scriptFile) return;
    setScriptRunning(true);
    setScriptError(null);
    setScriptMeta(null);
    setScriptLogs([]);
    setScriptSummary(null);

    try {
      await apiClient.executeSqlScript(
        activeConn.id,
        scriptFile,
        {
          database,
          encoding: scriptEncoding,
          stopOnError: scriptStopOnError,
        },
        (evt: ScriptStreamEvent) => {
          if (evt.type === 'started') {
            setScriptMeta({
              fileName: evt.fileName,
              detectedEncoding: evt.detectedEncoding,
              totalBatches: evt.totalBatches,
            });
          } else if (evt.type === 'batchStart') {
            setScriptLogs((prev) => [
              ...prev,
              {
                batchIndex: evt.batchIndex,
                startLine: evt.startLine,
                preview: evt.preview,
                status: 'running',
              },
            ]);
          } else if (evt.type === 'batchDone') {
            setScriptLogs((prev) =>
              prev.map((item) =>
                item.batchIndex === evt.batchIndex
                  ? {
                      ...item,
                      status: 'ok',
                      rowsAffected: evt.rowsAffected,
                      resultRows: evt.resultRows,
                      executionTimeMs: evt.executionTimeMs,
                      messages:
                        evt.messages && evt.messages.length > 0 ? evt.messages : undefined,
                    }
                  : item,
              ),
            );
          } else if (evt.type === 'batchError') {
            setScriptLogs((prev) =>
              prev.map((item) =>
                item.batchIndex === evt.batchIndex
                  ? {
                      ...item,
                      status: 'error',
                      errorLine: evt.line,
                      errorColumn: evt.column,
                      errorCode: evt.code,
                      errorMessage: evt.message,
                    }
                  : item,
              ),
            );
          } else if (evt.type === 'completed') {
            setScriptSummary({
              totalBatches: evt.totalBatches,
              succeededBatches: evt.succeededBatches,
              failedBatches: evt.failedBatches,
              totalRowsAffected: evt.totalRowsAffected,
              executionTimeMs: evt.executionTimeMs,
            });
            if (evt.succeededBatches > 0) {
              notifySchemaChanged({
                connectionId: activeConn.id,
                database,
                schemas: schema ? [schema] : [],
                refreshDatabase: true,
                includeSchemas: true,
                includeTables: true,
                includeViews: true,
                includeRoutines: true,
                broadTableChange: true,
              });
            }
          }
        },
      );
    } catch (err) {
      setScriptError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setScriptRunning(false);
    }
  };

  const handleOpenScriptInEditor = async () => {
    if (!activeConn || !scriptFile) return;
    try {
      const text = await scriptFile.text();
      openSqlTab({
        connectionId: activeConn.id,
        database,
        title: scriptFile.name,
        sql: text,
      });
      onOpenSqlInEditor?.();
    } catch {
      // ignore
    }
  };

  if (!activeConn) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] p-8 text-xs text-[var(--text-muted)]">
        {t('transfer.noConnection')}
      </div>
    );
  }

  const sectionCls =
    'rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-4';

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] text-[var(--text)]">
      {/* Sub-navigation bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-3">
        <div className="flex h-9 items-stretch gap-0.5">
          {(
            [
              { id: 'export', icon: Download, label: t('transfer.tabExport') },
              { id: 'import', icon: Upload, label: t('transfer.tabImport') },
              { id: 'script', icon: FileCode2, label: t('transfer.tabScript') },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id)}
                className={`inline-flex items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-[var(--accent)] text-[var(--text)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 py-1 text-xs">
          <span className="text-[11px] text-[var(--text-muted)]">{t('transfer.database')}:</span>
          <select
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            className={selectClasses('font-mono')}
          >
            {availableDatabases.map((db) => (
              <option key={db} value={db}>
                {db}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main Content */}
      <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-4">
        {/* ======================== TAB 1: STREAMING EXPORT ======================== */}
        {subTab === 'export' && (
          <div className="mx-auto max-w-4xl space-y-4">
            <div className={sectionCls}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                {t('transfer.exportSource')}
              </h3>

              {/* Source selector */}
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    { id: 'table', label: t('transfer.sourceTable'), icon: Table2 },
                    { id: 'schema', label: t('transfer.sourceSchema'), icon: FileText },
                    { id: 'query', label: t('transfer.sourceQuery'), icon: Code2 },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = exportSourceKind === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setExportSourceKind(item.id)}
                      className={`flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs font-medium transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Source target controls */}
              <div className="mt-3.5">
                {exportSourceKind === 'table' && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        {t('transfer.schema')}
                      </label>
                      <select
                        value={schema}
                        onChange={(e) => setSchema(e.target.value)}
                        className={selectClasses('w-full h-8 font-mono')}
                      >
                        {schemas.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        {t('transfer.table')}
                      </label>
                      <select
                        value={table}
                        onChange={(e) => setTable(e.target.value)}
                        className={selectClasses('w-full h-8 font-mono')}
                      >
                        {tables.map((tb) => (
                          <option key={tb.name} value={tb.name}>
                            {tb.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {exportSourceKind === 'schema' && (
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      {t('transfer.schema')}
                    </label>
                    <select
                      value={schema}
                      onChange={(e) => setSchema(e.target.value)}
                      className={selectClasses('w-full max-w-sm h-8 font-mono')}
                    >
                      {schemas.map((s) => (
                        <option key={s.name} value={s.name}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {exportSourceKind === 'query' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                        {t('transfer.querySqlLabel')}
                      </label>
                      <Button variant="secondary" size="xs" onClick={handleUseActiveSqlTab}>
                        {t('transfer.useActiveSqlTab')}
                      </Button>
                    </div>
                    <textarea
                      rows={4}
                      value={exportSql}
                      onChange={(e) => setExportSql(e.target.value)}
                      placeholder={t('transfer.querySqlPlaceholder')}
                      className="w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2.5 font-mono text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        {t('transfer.queryNameLabel')}
                      </label>
                      <input
                        type="text"
                        value={exportQueryName}
                        onChange={(e) => setExportQueryName(e.target.value)}
                        className={inputClasses('w-full max-w-xs h-8 font-mono')}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Format & Options */}
            <div className={sectionCls}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                {t('transfer.exportFormat')}
              </h3>

              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    { id: 'sql', label: 'SQL (.sql)', icon: FileCode2 },
                    { id: 'csv', label: 'CSV (.csv)', icon: FileText },
                    { id: 'json', label: 'JSON / NDJSON', icon: Code2 },
                    { id: 'xlsx', label: 'Excel (.xlsx)', icon: FileSpreadsheet },
                  ] as const
                ).map((fmt) => {
                  const Icon = fmt.icon;
                  const active = exportFormat === fmt.id;
                  return (
                    <button
                      key={fmt.id}
                      type="button"
                      onClick={() => setExportFormat(fmt.id)}
                      className={`flex items-center justify-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs font-medium transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{fmt.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Format-specific options */}
              <div className="mt-3.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-3.5">
                {exportFormat === 'sql' && (
                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                      {t('transfer.sqlMode')}
                    </label>
                    <div className="space-y-1.5">
                      {(
                        [
                          { id: 'ddlOnly', label: t('transfer.sqlMode.ddlOnly') },
                          { id: 'dataOnly', label: t('transfer.sqlMode.dataOnly') },
                          { id: 'ddlAndData', label: t('transfer.sqlMode.ddlAndData') },
                        ] as const
                      ).map((m) => (
                        <label
                          key={m.id}
                          className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]"
                        >
                          <input
                            type="radio"
                            name="sqlMode"
                            checked={sqlMode === m.id}
                            onChange={() => setSqlMode(m.id)}
                          />
                          <span>{m.label}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {t('transfer.sqlTopoHint')}
                    </p>
                  </div>
                )}

                {exportFormat === 'csv' && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        {t('transfer.csvDelimiter')}
                      </label>
                      <select
                        value={csvDelimiter}
                        onChange={(e) => setCsvDelimiter(e.target.value)}
                        className={selectClasses()}
                      >
                        <option value=";">{t('transfer.csvDelimSemicolon')}</option>
                        <option value=",">{t('transfer.csvDelimComma')}</option>
                      </select>
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                      <input
                        type="checkbox"
                        checked={csvIncludeHeaders}
                        onChange={(e) => setCsvIncludeHeaders(e.target.checked)}
                        className="h-3.5 w-3.5 rounded-[2px]"
                      />
                      <span>{t('transfer.csvIncludeHeaders')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                      <input
                        type="checkbox"
                        checked={csvUtf8Bom}
                        onChange={(e) => setCsvUtf8Bom(e.target.checked)}
                        className="h-3.5 w-3.5 rounded-[2px]"
                      />
                      <span>{t('transfer.csvUtf8Bom')}</span>
                    </label>
                  </div>
                )}

                {exportFormat === 'json' && (
                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                      {t('transfer.jsonMode')}
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                      <input
                        type="radio"
                        name="jsonMode"
                        checked={jsonMode === 'array'}
                        onChange={() => setJsonMode('array')}
                      />
                      <span>{t('transfer.jsonArray')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                      <input
                        type="radio"
                        name="jsonMode"
                        checked={jsonMode === 'ndjson'}
                        onChange={() => setJsonMode('ndjson')}
                      />
                      <span>{t('transfer.jsonNdjson')}</span>
                    </label>
                  </div>
                )}

                {exportFormat === 'xlsx' && (
                  <p className="text-xs text-[var(--text-secondary)]">{t('transfer.xlsxHint')}</p>
                )}
              </div>

              {exportError && (
                <div className="mt-3 flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-xs text-[var(--danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{exportError}</span>
                </div>
              )}

              {exportSuccess && (
                <div className="mt-3 flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] p-2.5 text-xs text-[var(--run)]">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{exportSuccess}</span>
                </div>
              )}

              <div className="mt-4 flex justify-end">
                <Button variant="primary" size="md" disabled={exporting} onClick={handleExport}>
                  {exporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>{exporting ? t('transfer.exporting') : t('transfer.startExport')}</span>
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ======================== TAB 2: 4-STEP IMPORT WIZARD ======================== */}
        {subTab === 'import' && (
          <div className="mx-auto max-w-5xl space-y-4">
            {/* Stepper */}
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2">
              {(
                [
                  { step: 1, label: t('transfer.importStep1') },
                  { step: 2, label: t('transfer.importStep2') },
                  { step: 3, label: t('transfer.importStep3') },
                  { step: 4, label: t('transfer.importStep4') },
                ] as const
              ).map((s, idx) => {
                const isCurrent = importStep === s.step;
                const isPast = importStep > s.step;
                return (
                  <React.Fragment key={s.step}>
                    {idx > 0 && <div className="h-px w-5 bg-[var(--border-strong)]" />}
                    <button
                      type="button"
                      disabled={
                        importing ||
                        (s.step > 1 && !preview) ||
                        (s.step === 4 && !importDone && !importRowError)
                      }
                      onClick={() => {
                        if (s.step <= 3 && preview && !importing) setImportStep(s.step);
                        if (s.step === 1 && !importing) setImportStep(1);
                      }}
                      className={`rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors ${
                        isCurrent
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                          : isPast
                            ? 'border-[var(--run-border)] bg-[var(--run-subtle)] text-[var(--run)]'
                            : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
                      }`}
                    >
                      {s.label}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>

            {importError && (
              <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-xs text-[var(--danger)]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{importError}</span>
              </div>
            )}

            {/* Step 1: Upload File */}
            {importStep === 1 && (
              <div className={sectionCls}>
                <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      {t('transfer.encoding')}
                    </label>
                    <select
                      value={importEncoding}
                      onChange={(e) => setImportEncoding(e.target.value as TextEncoding)}
                      className={selectClasses('w-full h-8')}
                    >
                      <option value="auto">{t('transfer.encodingAuto')}</option>
                      <option value="utf-8">{t('transfer.encodingUtf8')}</option>
                      <option value="windows-1251">{t('transfer.encodingWin1251')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      {t('transfer.csvDelimiter')}
                    </label>
                    <select
                      value={importDelimiter}
                      onChange={(e) => setImportDelimiter(e.target.value)}
                      className={selectClasses('w-full h-8')}
                    >
                      <option value="auto">Auto (; / , / TAB)</option>
                      <option value=";">{t('transfer.csvDelimSemicolon')}</option>
                      <option value=",">{t('transfer.csvDelimComma')}</option>
                    </select>
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                      <input
                        type="checkbox"
                        checked={importHasHeader}
                        onChange={(e) => setImportHasHeader(e.target.checked)}
                        className="h-3.5 w-3.5 rounded-[2px]"
                      />
                      <span>{t('transfer.hasHeader')}</span>
                    </label>
                  </div>
                </div>

                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const file = e.dataTransfer.files?.[0];
                    if (file) void handleUploadForPreview(file);
                  }}
                  className="flex flex-col items-center justify-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-8 text-center"
                >
                  <div className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                    {importParsing ? (
                      <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
                    ) : (
                      <FileUp className="h-5 w-5" />
                    )}
                  </div>
                  <h4 className="text-xs font-semibold text-[var(--text)]">
                    {importParsing ? t('transfer.uploadingPreview') : t('transfer.dropFileTitle')}
                  </h4>
                  <p className="mt-1 max-w-md text-xs text-[var(--text-muted)]">
                    {t('transfer.dropFileDesc')}
                  </p>
                  <input
                    ref={importFileRef}
                    type="file"
                    accept=".csv,.tsv,.txt,.json,.ndjson,.jsonl,.xlsx,.xls,.ods"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleUploadForPreview(file);
                    }}
                  />
                  <Button
                    variant="primary"
                    size="md"
                    disabled={importParsing}
                    onClick={() => importFileRef.current?.click()}
                    className="mt-4"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{t('transfer.chooseFile')}</span>
                  </Button>
                </div>
              </div>
            )}

            {/* Step 2: Preview first 20 rows + inferred types */}
            {importStep === 2 && preview && (
              <div className={`space-y-4 ${sectionCls}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--text)]">
                      {t('transfer.previewHeading', { total: preview.totalRows })}
                    </h3>
                    <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      {t('transfer.fileInfo', {
                        name: preview.fileName,
                        rows: preview.totalRows,
                        enc: preview.detectedEncoding,
                      })}
                    </p>
                  </div>

                  {/* Quick re-parse controls */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {preview.format === 'csv' && (
                      <>
                        <select
                          value={importEncoding}
                          onChange={(e) =>
                            void handleRepreview({ encoding: e.target.value as TextEncoding })
                          }
                          className={selectClasses()}
                        >
                          <option value="auto">{t('transfer.encodingAuto')}</option>
                          <option value="utf-8">{t('transfer.encodingUtf8')}</option>
                          <option value="windows-1251">{t('transfer.encodingWin1251')}</option>
                        </select>
                        <select
                          value={importDelimiter}
                          onChange={(e) =>
                            void handleRepreview({ delimiter: e.target.value })
                          }
                          className={selectClasses()}
                        >
                          <option value="auto">Auto</option>
                          <option value=";">;</option>
                          <option value=",">,</option>
                        </select>
                      </>
                    )}
                    {preview.format === 'xlsx' && preview.sheetNames.length > 1 && (
                      <select
                        value={importSheetName}
                        onChange={(e) => void handleRepreview({ sheetName: e.target.value })}
                        className={selectClasses()}
                      >
                        {preview.sheetNames.map((sh) => (
                          <option key={sh} value={sh}>
                            {sh}
                          </option>
                        ))}
                      </select>
                    )}
                    {preview.format !== 'json' && (
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text)]">
                        <input
                          type="checkbox"
                          checked={importHasHeader}
                          onChange={(e) =>
                            void handleRepreview({ hasHeader: e.target.checked })
                          }
                          className="h-3.5 w-3.5 rounded-[2px]"
                        />
                        <span>{t('transfer.hasHeader')}</span>
                      </label>
                    )}
                    {importParsing && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                    )}
                  </div>
                </div>

                {/* Inferred column types */}
                <div>
                  <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    {t('transfer.detectedTypes')}
                  </h4>
                  <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10px] uppercase text-[var(--text-muted)]">
                        <tr>
                          <th className="px-3 py-1.5">{t('transfer.colHeaderSource')}</th>
                          <th className="px-3 py-1.5">{t('transfer.colHeaderType')}</th>
                          <th className="px-3 py-1.5">{t('transfer.colHeaderNullable')}</th>
                          <th className="px-3 py-1.5">{t('transfer.colHeaderSample')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {preview.columns.map((c) => (
                          <tr key={c.index}>
                            <td className="px-3 py-1 font-mono font-medium text-[var(--text)]">
                              {c.name}
                            </td>
                            <td className="px-3 py-1 font-mono text-[var(--accent)]">
                              {activeConn.engine === 'postgres'
                                ? c.inferredTypePg
                                : c.inferredTypeMssql}
                            </td>
                            <td className="px-3 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
                              {c.isNullable ? 'NULL' : 'NOT NULL'}
                            </td>
                            <td className="max-w-xs truncate px-3 py-1 font-mono text-[11px] text-[var(--text-muted)]">
                              {c.sampleValues.join(' | ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* First 20 rows preview table */}
                <div className="max-h-72 overflow-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)]">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="sticky top-0 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[11px]">
                      <tr>
                        <th className="border-r border-[var(--border-subtle)] px-2 py-1 text-[var(--text-muted)]">
                          #
                        </th>
                        {preview.columns.map((c) => (
                          <th
                            key={c.index}
                            className="whitespace-nowrap border-r border-[var(--border-subtle)] px-2.5 py-1 font-semibold text-[var(--text)]"
                          >
                            {c.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {preview.previewRows.map((row, rIdx) => (
                        <tr key={rIdx} className="hover:bg-[var(--bg-hover)]">
                          <td className="border-r border-[var(--border-subtle)] px-2 py-1 tabular-nums text-[var(--text-muted)]">
                            {rIdx + 1}
                          </td>
                          {preview.columns.map((c) => {
                            const val = row[c.index];
                            return (
                              <td
                                key={c.index}
                                className="max-w-[220px] truncate border-r border-[var(--border-subtle)] px-2.5 py-1 text-[var(--text)]"
                              >
                                {val === null || val === undefined ? (
                                  <span className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] italic text-[var(--text-muted)]">
                                    NULL
                                  </span>
                                ) : (
                                  val
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-between pt-1">
                  <Button variant="secondary" size="sm" onClick={() => setImportStep(1)}>
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t('transfer.back')}
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => setImportStep(3)}>
                    {t('transfer.next')}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}

            {/* Step 3: Target Mode & Mapping / New Table Definition */}
            {importStep === 3 && preview && (
              <div className={`space-y-4 ${sectionCls}`}>
                <div>
                  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    {t('transfer.targetMode')}
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setImportMode('existing')}
                      className={`rounded-[var(--radius-sm)] border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        importMode === 'existing'
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {t('transfer.modeExisting')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode('new')}
                      className={`rounded-[var(--radius-sm)] border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        importMode === 'new'
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {t('transfer.modeNew')}
                    </button>
                  </div>
                </div>

                {/* Schema & Table selector */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      {t('transfer.schema')}
                    </label>
                    <select
                      value={schema}
                      onChange={(e) => setSchema(e.target.value)}
                      className={selectClasses('w-full h-8 font-mono')}
                    >
                      {schemas.map((s) => (
                        <option key={s.name} value={s.name}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {importMode === 'existing' ? (
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        {t('transfer.table')}
                      </label>
                      <select
                        value={table}
                        onChange={(e) => setTable(e.target.value)}
                        className={selectClasses('w-full h-8 font-mono')}
                      >
                        {tables.map((tb) => (
                          <option key={tb.name} value={tb.name}>
                            {tb.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        {t('transfer.newTableName')}
                      </label>
                      <input
                        type="text"
                        value={newTableName}
                        onChange={(e) => setNewTableName(e.target.value)}
                        className={inputClasses('w-full h-8 font-mono')}
                      />
                    </div>
                  )}
                </div>

                {/* Existing table column mapping */}
                {importMode === 'existing' && (
                  <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)]">
                    {loadingTargetDef ? (
                      <div className="flex items-center gap-2 p-4 text-xs text-[var(--text-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                        <span>{t('common.loading')}</span>
                      </div>
                    ) : (
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10px] uppercase text-[var(--text-muted)]">
                          <tr>
                            <th className="px-3 py-1.5">{t('transfer.mappingSource')}</th>
                            <th className="px-3 py-1.5">{t('transfer.mappingTarget')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {preview.columns.map((c) => (
                            <tr key={c.index}>
                              <td className="px-3 py-1.5 font-mono">
                                <span className="font-medium text-[var(--text)]">{c.name}</span>
                                <span className="ml-2 text-[10px] text-[var(--text-muted)]">
                                  (
                                  {activeConn.engine === 'postgres'
                                    ? c.inferredTypePg
                                    : c.inferredTypeMssql}
                                  )
                                </span>
                              </td>
                              <td className="px-3 py-1.5">
                                <select
                                  value={columnMapping[c.index] ?? ''}
                                  onChange={(e) =>
                                    setColumnMapping((prev) => ({
                                      ...prev,
                                      [c.index]: e.target.value,
                                    }))
                                  }
                                  className={selectClasses('w-full max-w-xs font-mono')}
                                >
                                  <option value="">{t('transfer.mappingSkip')}</option>
                                  {targetTableDef?.columns.map((tc) => (
                                    <option key={tc.name} value={tc.name}>
                                      {tc.name} ({tc.dataType}
                                      {tc.isNullable ? '' : ', NOT NULL'})
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}

                {/* New table column editor */}
                {importMode === 'new' && (
                  <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10px] uppercase text-[var(--text-muted)]">
                        <tr>
                          <th className="px-2.5 py-1.5">{t('transfer.newColInclude')}</th>
                          <th className="px-2.5 py-1.5">{t('transfer.newColName')}</th>
                          <th className="px-2.5 py-1.5">{t('transfer.newColType')}</th>
                          <th className="px-2.5 py-1.5 text-center">{t('transfer.newColPk')}</th>
                          <th className="px-2.5 py-1.5 text-center">
                            {t('transfer.newColNullable')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {newCols.map((nc, idx) => (
                          <tr key={nc.sourceIndex}>
                            <td className="px-2.5 py-1">
                              <input
                                type="checkbox"
                                checked={nc.included}
                                onChange={(e) =>
                                  setNewCols((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, included: e.target.checked } : x,
                                    ),
                                  )
                                }
                                className="h-3.5 w-3.5 rounded-[2px]"
                              />
                            </td>
                            <td className="px-2.5 py-1">
                              <input
                                type="text"
                                value={nc.name}
                                disabled={!nc.included}
                                onChange={(e) =>
                                  setNewCols((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, name: e.target.value } : x,
                                    ),
                                  )
                                }
                                className={inputClasses('w-full h-6.5 font-mono')}
                              />
                            </td>
                            <td className="px-2.5 py-1">
                              <input
                                type="text"
                                value={nc.dataType}
                                disabled={!nc.included}
                                onChange={(e) =>
                                  setNewCols((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, dataType: e.target.value } : x,
                                    ),
                                  )
                                }
                                className={inputClasses('w-full h-6.5 font-mono')}
                              />
                            </td>
                            <td className="px-2.5 py-1 text-center">
                              <input
                                type="checkbox"
                                checked={nc.isPrimaryKey}
                                disabled={!nc.included}
                                onChange={(e) =>
                                  setNewCols((prev) =>
                                    prev.map((x, i) =>
                                      i === idx
                                        ? {
                                            ...x,
                                            isPrimaryKey: e.target.checked,
                                            isNullable: e.target.checked ? false : x.isNullable,
                                          }
                                        : x,
                                    ),
                                  )
                                }
                                className="h-3.5 w-3.5 rounded-[2px]"
                              />
                            </td>
                            <td className="px-2.5 py-1 text-center">
                              <input
                                type="checkbox"
                                checked={nc.isNullable}
                                disabled={!nc.included || nc.isPrimaryKey}
                                onChange={(e) =>
                                  setNewCols((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, isNullable: e.target.checked } : x,
                                    ),
                                  )
                                }
                                className="h-3.5 w-3.5 rounded-[2px]"
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex justify-between pt-1">
                  <Button variant="secondary" size="sm" onClick={() => setImportStep(2)}>
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t('transfer.back')}
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    onClick={() => void handleExecuteImport()}
                  >
                    <Play className="h-3.5 w-3.5" />
                    {t('transfer.startImport')}
                  </Button>
                </div>
              </div>
            )}

            {/* Step 4: Execution Progress & Report */}
            {importStep === 4 && (
              <div className={`space-y-4 ${sectionCls}`}>
                {importProgress && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-medium text-[var(--text)]">
                      <span className="flex items-center gap-2">
                        {importing && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                        )}
                        {importing
                          ? t('transfer.importing')
                          : t('transfer.importProgress', {
                              processed: importProgress.processed,
                              total: importProgress.total,
                              percent: importProgress.percent,
                            })}
                      </span>
                      <span className="font-mono tabular-nums">{importProgress.percent}%</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)] border border-[var(--border)]">
                      <div
                        className={`h-full transition-all ${
                          importRowError ? 'bg-[var(--danger)]' : 'bg-[var(--accent)]'
                        }`}
                        style={{ width: `${importProgress.percent}%` }}
                      />
                    </div>
                  </div>
                )}

                {importDone && (
                  <div className="rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] p-3 text-xs text-[var(--run)]">
                    <div className="flex items-center gap-2 font-semibold">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        {t('transfer.importSuccess', {
                          rows: importDone.insertedRows,
                          ms: importDone.executionTimeMs,
                        })}
                      </span>
                    </div>
                    {importDone.tableCreated && (
                      <p className="mt-1 opacity-90">{t('transfer.importTableCreated')}</p>
                    )}
                  </div>
                )}

                {importRowError && (
                  <div className="rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-3 text-xs text-[var(--danger)]">
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{t('transfer.importFailedTitle')}</span>
                    </div>
                    <div className="mt-2 space-y-1 font-mono text-[11px]">
                      {importRowError.rowNumber > 0 && (
                        <div>
                          <span className="font-semibold">
                            {t('transfer.importErrorRow', { row: importRowError.rowNumber })}
                          </span>
                          {importRowError.column && (
                            <span>
                              {' '}
                              • {t('transfer.importErrorColumn', { col: importRowError.column })}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap">{importRowError.message}</div>
                    </div>
                  </div>
                )}

                {!importing && (
                  <div className="flex justify-between pt-1">
                    {importRowError ? (
                      <Button variant="secondary" size="sm" onClick={() => setImportStep(3)}>
                        <ArrowLeft className="h-3.5 w-3.5" />
                        {t('transfer.back')}
                      </Button>
                    ) : (
                      <div />
                    )}
                    <Button variant="primary" size="md" onClick={resetImportWizard}>
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t('transfer.importReset')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ======================== TAB 3: .SQL SCRIPT RUNNER ======================== */}
        {subTab === 'script' && (
          <div className="mx-auto max-w-4xl space-y-4">
            <div className={sectionCls}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                {t('transfer.scriptTitle')}
              </h3>
              <p className="mt-1 text-xs text-[var(--text-muted)]">{t('transfer.scriptDesc')}</p>

              <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
                <input
                  ref={scriptFileRef}
                  type="file"
                  accept=".sql,.txt"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setScriptFile(f);
                    setScriptLogs([]);
                    setScriptSummary(null);
                    setScriptError(null);
                  }}
                />
                <Button
                  variant="secondary"
                  size="md"
                  disabled={scriptRunning}
                  onClick={() => scriptFileRef.current?.click()}
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  <span>{scriptFile ? scriptFile.name : t('transfer.chooseSqlFile')}</span>
                </Button>

                <select
                  value={scriptEncoding}
                  disabled={scriptRunning}
                  onChange={(e) => setScriptEncoding(e.target.value as TextEncoding)}
                  className={selectClasses('h-8')}
                >
                  <option value="auto">{t('transfer.encodingAuto')}</option>
                  <option value="utf-8">{t('transfer.encodingUtf8')}</option>
                  <option value="windows-1251">{t('transfer.encodingWin1251')}</option>
                </select>

                <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={scriptStopOnError}
                    disabled={scriptRunning}
                    onChange={(e) => setScriptStopOnError(e.target.checked)}
                    className="h-3.5 w-3.5 rounded-[2px]"
                  />
                  <span>{t('transfer.stopOnError')}</span>
                </label>

                <div className="ml-auto flex items-center gap-2">
                  {scriptFile && (
                    <Button
                      variant="secondary"
                      size="md"
                      disabled={scriptRunning}
                      onClick={() => void handleOpenScriptInEditor()}
                    >
                      {t('transfer.openInSql')}
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    size="md"
                    disabled={!scriptFile || scriptRunning}
                    onClick={() => void handleRunSqlScript()}
                  >
                    {scriptRunning ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {scriptRunning ? t('transfer.runningScript') : t('transfer.runScript')}
                    </span>
                  </Button>
                </div>
              </div>

              {scriptError && (
                <div className="mt-3 flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-xs text-[var(--danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{scriptError}</span>
                </div>
              )}

              {scriptSummary && (
                <div
                  className={`mt-3 flex items-center gap-2 rounded-[var(--radius-sm)] border p-2.5 text-xs font-medium ${
                    scriptSummary.failedBatches === 0
                      ? 'border-[var(--run-border)] bg-[var(--run-subtle)] text-[var(--run)]'
                      : 'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning)]'
                  }`}
                >
                  {scriptSummary.failedBatches === 0 ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="tabular-nums">
                    {t('transfer.scriptSummary', {
                      ok: scriptSummary.succeededBatches,
                      total: scriptSummary.totalBatches,
                      fail: scriptSummary.failedBatches,
                      rows: scriptSummary.totalRowsAffected,
                      ms: scriptSummary.executionTimeMs,
                    })}
                  </span>
                </div>
              )}

              {scriptMeta && (
                <div className="mt-3.5 space-y-2">
                  <div className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                    {scriptMeta.fileName} • {scriptMeta.detectedEncoding} • {scriptLogs.length}/
                    {scriptMeta.totalBatches}
                  </div>
                  <div className="max-h-96 space-y-1.5 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2.5">
                    {scriptLogs.map((entry) => (
                      <div
                        key={entry.batchIndex}
                        className={`rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs ${
                          entry.status === 'ok'
                            ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                            : entry.status === 'error'
                              ? 'border-[var(--danger-border)] bg-[var(--danger-subtle)]'
                              : 'border-[var(--accent-border)] bg-[var(--accent-subtle)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--text)] tabular-nums">
                            {t('transfer.batchLabel', {
                              n: entry.batchIndex,
                              line: entry.startLine,
                            })}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums">
                            {entry.status === 'running' && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                            )}
                            {entry.status === 'ok' && (
                              <span className="text-[var(--run)]">
                                {t('transfer.batchOk', {
                                  affected: entry.rowsAffected ?? 0,
                                  ms: entry.executionTimeMs ?? 0,
                                })}
                              </span>
                            )}
                            {entry.status === 'error' && (
                              <span className="text-[var(--danger)]">
                                {entry.errorCode ?? 'ERROR'}
                              </span>
                            )}
                          </span>
                        </div>
                        {entry.preview && (
                          <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-muted)]">
                            {entry.preview}
                          </div>
                        )}
                        {entry.messages && entry.messages.length > 0 && (
                          <div className="mt-1.5 space-y-1">
                            {entry.messages.map((msg, msgIdx) => {
                              const isWarn = msg.level === 'warning';
                              const isErr = msg.level === 'error';
                              return (
                                <div
                                  key={msgIdx}
                                  className={`flex items-start gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 font-mono text-[11px] ${
                                    isErr
                                      ? 'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)]'
                                      : isWarn
                                        ? 'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning)]'
                                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                                  }`}
                                >
                                  {isErr ? (
                                    <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                                  ) : isWarn ? (
                                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                                  ) : (
                                    <Info className="mt-0.5 h-3 w-3 shrink-0 text-[var(--accent)]" />
                                  )}
                                  <span className="min-w-0 flex-1 break-words">{msg.text}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {entry.status === 'error' && entry.errorMessage && (
                          <div className="mt-1 font-mono text-[11px] text-[var(--danger)]">
                            {t('transfer.batchFail', {
                              line: entry.errorLine ?? entry.startLine,
                              msg: entry.errorMessage,
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
