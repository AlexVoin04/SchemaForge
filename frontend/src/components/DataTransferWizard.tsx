import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Code2,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileUp,
  Loader2,
  Play,
  RotateCcw,
  Table2,
  Upload,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import { useAppStore } from '../store/useAppStore';
import type {
  ExportFormat,
  ExportSource,
  ImportColumnMapping,
  ImportMode,
  ImportPreviewResult,
  JsonExportMode,
  NewTableColumnDef,
  SchemaInfo,
  ScriptStreamEvent,
  SqlExportMode,
  TableDefinition,
  TableInfo,
  TextEncoding,
} from '../types/api';

type SubTab = 'export' | 'import' | 'script';

interface ScriptLogEntry {
  batchIndex: number;
  startLine: number;
  preview: string;
  status: 'running' | 'ok' | 'error';
  rowsAffected?: number;
  resultRows?: number;
  executionTimeMs?: number;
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

export const DataTransferWizard: React.FC = () => {
  const {
    locale,
    connections,
    activeConnectionId,
    metadata,
    sqlTabs,
    activeSqlTabId,
    transferTarget,
    openSqlTab,
    notifySchemaChanged,
  } = useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const activeConn =
    connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;

  const [subTab, setSubTab] = useState<SubTab>('export');
  const [database, setDatabase] = useState<string>(activeConn?.database ?? '');
  const [schemas, setSchemas] = useState<SchemaInfo[]>([]);
  const [schema, setSchema] = useState<string>('');
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [table, setTable] = useState<string>('');

  // --- Export state ---
  const [exportSourceKind, setExportSourceKind] = useState<'table' | 'schema' | 'query'>('table');
  const [exportSql, setExportSql] = useState<string>('');
  const [exportQueryName, setExportQueryName] = useState<string>('query_result');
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
  const [importMode, setImportMode] = useState<ImportMode>('existing');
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
    if (!activeConn) return [];
    const cached = metadata[activeConn.id]?.databases;
    if (cached && cached.length > 0) {
      return cached.filter((d) => !d.isSystem).map((d) => d.name);
    }
    return activeConn.database ? [activeConn.database] : [];
  }, [activeConn, metadata]);

  // Sync database when connection changes
  useEffect(() => {
    if (!activeConn) return;
    setDatabase((prev) => prev || activeConn.database);
  }, [activeConn]);

  // Apply external jump target from Explorer / DataGrid / SqlIde
  useEffect(() => {
    if (!transferTarget) return;
    setSubTab(transferTarget.subTab);
    if (transferTarget.database) setDatabase(transferTarget.database);
    if (transferTarget.sourceKind) setExportSourceKind(transferTarget.sourceKind);
    if (transferTarget.schema) setSchema(transferTarget.schema);
    if (transferTarget.table) setTable(transferTarget.table);
    if (transferTarget.sql !== undefined) setExportSql(transferTarget.sql);
    if (transferTarget.queryName) setExportQueryName(transferTarget.queryName);
    if (transferTarget.subTab === 'import' && transferTarget.table) {
      setImportMode('existing');
    }
  }, [transferTarget]);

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
            notifySchemaChanged({
              connectionId: activeConn.id,
              database,
              schemas: schema ? [schema] : [],
            });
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
    } catch {
      // ignore
    }
  };

  if (!activeConn) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-slate-500 dark:text-slate-400">
        {t('transfer.noConnection')}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-slate-50 dark:bg-slate-950">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('export')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'export'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            {t('transfer.tabExport')}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('import')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'import'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            {t('transfer.tabImport')}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('script')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'script'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <FileCode2 className="h-3.5 w-3.5" />
            {t('transfer.tabScript')}
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-500 dark:text-slate-400">{t('transfer.database')}:</span>
          <select
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-mono text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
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
      <div className="flex-1 overflow-y-auto p-5">
        {/* ======================== TAB 1: STREAMING EXPORT ======================== */}
        {subTab === 'export' && (
          <div className="mx-auto max-w-4xl space-y-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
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
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/50 dark:text-indigo-200'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Source target controls */}
              <div className="mt-4">
                {exportSourceKind === 'table' && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t('transfer.schema')}
                      </label>
                      <select
                        value={schema}
                        onChange={(e) => setSchema(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono dark:border-slate-700 dark:bg-slate-800"
                      >
                        {schemas.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t('transfer.table')}
                      </label>
                      <select
                        value={table}
                        onChange={(e) => setTable(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono dark:border-slate-700 dark:bg-slate-800"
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
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t('transfer.schema')}
                    </label>
                    <select
                      value={schema}
                      onChange={(e) => setSchema(e.target.value)}
                      className="w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono dark:border-slate-700 dark:bg-slate-800"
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
                      <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t('transfer.querySqlLabel')}
                      </label>
                      <button
                        type="button"
                        onClick={handleUseActiveSqlTab}
                        className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:border-slate-700 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                      >
                        {t('transfer.useActiveSqlTab')}
                      </button>
                    </div>
                    <textarea
                      rows={4}
                      value={exportSql}
                      onChange={(e) => setExportSql(e.target.value)}
                      placeholder={t('transfer.querySqlPlaceholder')}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t('transfer.queryNameLabel')}
                      </label>
                      <input
                        type="text"
                        value={exportQueryName}
                        onChange={(e) => setExportQueryName(e.target.value)}
                        className="w-full max-w-xs rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Format & Options */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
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
                      className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/50 dark:text-indigo-200'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      <span>{fmt.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Format-specific options */}
              <div className="mt-4 rounded-lg border border-slate-200/80 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                {exportFormat === 'sql' && (
                  <div className="space-y-2.5">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-200">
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
                          className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200"
                        >
                          <input
                            type="radio"
                            name="sqlMode"
                            checked={sqlMode === m.id}
                            onChange={() => setSqlMode(m.id)}
                            className="accent-indigo-600"
                          />
                          <span>{m.label}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t('transfer.sqlTopoHint')}
                    </p>
                  </div>
                )}

                {exportFormat === 'csv' && (
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-200">
                        {t('transfer.csvDelimiter')}
                      </label>
                      <select
                        value={csvDelimiter}
                        onChange={(e) => setCsvDelimiter(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                      >
                        <option value=";">{t('transfer.csvDelimSemicolon')}</option>
                        <option value=",">{t('transfer.csvDelimComma')}</option>
                      </select>
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={csvIncludeHeaders}
                        onChange={(e) => setCsvIncludeHeaders(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      <span>{t('transfer.csvIncludeHeaders')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={csvUtf8Bom}
                        onChange={(e) => setCsvUtf8Bom(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      <span>{t('transfer.csvUtf8Bom')}</span>
                    </label>
                  </div>
                )}

                {exportFormat === 'json' && (
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-200">
                      {t('transfer.jsonMode')}
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                      <input
                        type="radio"
                        name="jsonMode"
                        checked={jsonMode === 'array'}
                        onChange={() => setJsonMode('array')}
                        className="accent-indigo-600"
                      />
                      <span>{t('transfer.jsonArray')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                      <input
                        type="radio"
                        name="jsonMode"
                        checked={jsonMode === 'ndjson'}
                        onChange={() => setJsonMode('ndjson')}
                        className="accent-indigo-600"
                      />
                      <span>{t('transfer.jsonNdjson')}</span>
                    </label>
                  </div>
                )}

                {exportFormat === 'xlsx' && (
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {t('transfer.xlsxHint')}
                  </p>
                )}
              </div>

              {exportError && (
                <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{exportError}</span>
                </div>
              )}

              {exportSuccess && (
                <div className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{exportSuccess}</span>
                </div>
              )}

              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={handleExport}
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
                >
                  {exporting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  <span>{exporting ? t('transfer.exporting') : t('transfer.startExport')}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ======================== TAB 2: 4-STEP IMPORT WIZARD ======================== */}
        {subTab === 'import' && (
          <div className="mx-auto max-w-5xl space-y-5">
            {/* Stepper */}
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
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
                    {idx > 0 && (
                      <div className="h-px w-6 bg-slate-200 dark:bg-slate-700" />
                    )}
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
                      className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                        isCurrent
                          ? 'bg-indigo-600 text-white'
                          : isPast
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                      }`}
                    >
                      {s.label}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>

            {importError && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{importError}</span>
              </div>
            )}

            {/* Step 1: Upload File */}
            {importStep === 1 && (
              <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 mb-5">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t('transfer.encoding')}
                    </label>
                    <select
                      value={importEncoding}
                      onChange={(e) => setImportEncoding(e.target.value as TextEncoding)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="auto">{t('transfer.encodingAuto')}</option>
                      <option value="utf-8">{t('transfer.encodingUtf8')}</option>
                      <option value="windows-1251">{t('transfer.encodingWin1251')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t('transfer.csvDelimiter')}
                    </label>
                    <select
                      value={importDelimiter}
                      onChange={(e) => setImportDelimiter(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="auto">Auto (; / , / TAB)</option>
                      <option value=";">{t('transfer.csvDelimSemicolon')}</option>
                      <option value=",">{t('transfer.csvDelimComma')}</option>
                    </select>
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={importHasHeader}
                        onChange={(e) => setImportHasHeader(e.target.checked)}
                        className="rounded accent-indigo-600"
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
                  className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/70 p-10 text-center dark:border-slate-700 dark:bg-slate-950/40"
                >
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {importParsing ? (
                      <Loader2 className="h-6 w-6 animate-spin" />
                    ) : (
                      <FileUp className="h-6 w-6" />
                    )}
                  </div>
                  <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {importParsing ? t('transfer.uploadingPreview') : t('transfer.dropFileTitle')}
                  </h4>
                  <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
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
                  <button
                    type="button"
                    disabled={importParsing}
                    onClick={() => importFileRef.current?.click()}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{t('transfer.chooseFile')}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Step 2: Preview first 20 rows + inferred types */}
            {importStep === 2 && preview && (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {t('transfer.previewHeading', { total: preview.totalRows })}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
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
                          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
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
                          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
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
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                      >
                        {preview.sheetNames.map((sh) => (
                          <option key={sh} value={sh}>
                            {sh}
                          </option>
                        ))}
                      </select>
                    )}
                    {preview.format !== 'json' && (
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs">
                        <input
                          type="checkbox"
                          checked={importHasHeader}
                          onChange={(e) =>
                            void handleRepreview({ hasHeader: e.target.checked })
                          }
                          className="rounded accent-indigo-600"
                        />
                        <span>{t('transfer.hasHeader')}</span>
                      </label>
                    )}
                    {importParsing && <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />}
                  </div>
                </div>

                {/* Inferred column types */}
                <div>
                  <h4 className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {t('transfer.detectedTypes')}
                  </h4>
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2">{t('transfer.colHeaderSource')}</th>
                          <th className="px-3 py-2">{t('transfer.colHeaderType')}</th>
                          <th className="px-3 py-2">{t('transfer.colHeaderNullable')}</th>
                          <th className="px-3 py-2">{t('transfer.colHeaderSample')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {preview.columns.map((c) => (
                          <tr key={c.index}>
                            <td className="px-3 py-1.5 font-mono font-medium">{c.name}</td>
                            <td className="px-3 py-1.5 font-mono text-indigo-600 dark:text-indigo-300">
                              {activeConn.engine === 'postgres'
                                ? c.inferredTypePg
                                : c.inferredTypeMssql}
                            </td>
                            <td className="px-3 py-1.5">{c.isNullable ? 'NULL' : 'NOT NULL'}</td>
                            <td className="px-3 py-1.5 text-slate-500 dark:text-slate-400 truncate max-w-xs">
                              {c.sampleValues.join(' | ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* First 20 rows preview table */}
                <div className="max-h-72 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left text-xs font-mono">
                    <thead className="sticky top-0 bg-slate-100 text-[11px] dark:bg-slate-950">
                      <tr>
                        <th className="border-r border-slate-200 px-2 py-1.5 text-slate-400 dark:border-slate-800">
                          #
                        </th>
                        {preview.columns.map((c) => (
                          <th
                            key={c.index}
                            className="border-r border-slate-200 px-2.5 py-1.5 font-semibold whitespace-nowrap dark:border-slate-800"
                          >
                            {c.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {preview.previewRows.map((row, rIdx) => (
                        <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="border-r border-slate-100 px-2 py-1 text-slate-400 dark:border-slate-800">
                            {rIdx + 1}
                          </td>
                          {preview.columns.map((c) => {
                            const val = row[c.index];
                            return (
                              <td
                                key={c.index}
                                className="max-w-[220px] truncate border-r border-slate-100 px-2.5 py-1 dark:border-slate-800"
                              >
                                {val === null || val === undefined ? (
                                  <span className="rounded bg-slate-200 px-1 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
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

                <div className="flex justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setImportStep(1)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t('transfer.back')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportStep(3)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    {t('transfer.next')}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Step 3: Target Mode & Mapping / New Table Definition */}
            {importStep === 3 && preview && (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div>
                  <label className="mb-2 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {t('transfer.targetMode')}
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setImportMode('existing')}
                      className={`rounded-lg border px-3 py-2 text-left text-xs font-medium ${
                        importMode === 'existing'
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/50 dark:text-indigo-200'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {t('transfer.modeExisting')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode('new')}
                      className={`rounded-lg border px-3 py-2 text-left text-xs font-medium ${
                        importMode === 'new'
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/50 dark:text-indigo-200'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {t('transfer.modeNew')}
                    </button>
                  </div>
                </div>

                {/* Schema & Table selector */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t('transfer.schema')}
                    </label>
                    <select
                      value={schema}
                      onChange={(e) => setSchema(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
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
                      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t('transfer.table')}
                      </label>
                      <select
                        value={table}
                        onChange={(e) => setTable(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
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
                      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t('transfer.newTableName')}
                      </label>
                      <input
                        type="text"
                        value={newTableName}
                        onChange={(e) => setNewTableName(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                  )}
                </div>

                {/* Existing table column mapping */}
                {importMode === 'existing' && (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    {loadingTargetDef ? (
                      <div className="flex items-center gap-2 p-4 text-xs text-slate-500">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>{t('common.loading')}</span>
                      </div>
                    ) : (
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                          <tr>
                            <th className="px-3 py-2">{t('transfer.mappingSource')}</th>
                            <th className="px-3 py-2">{t('transfer.mappingTarget')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {preview.columns.map((c) => (
                            <tr key={c.index}>
                              <td className="px-3 py-2 font-mono">
                                <span className="font-medium">{c.name}</span>
                                <span className="ml-2 text-[10px] text-slate-400">
                                  (
                                  {activeConn.engine === 'postgres'
                                    ? c.inferredTypePg
                                    : c.inferredTypeMssql}
                                  )
                                </span>
                              </td>
                              <td className="px-3 py-2">
                                <select
                                  value={columnMapping[c.index] ?? ''}
                                  onChange={(e) =>
                                    setColumnMapping((prev) => ({
                                      ...prev,
                                      [c.index]: e.target.value,
                                    }))
                                  }
                                  className="w-full max-w-xs rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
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
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                        <tr>
                          <th className="px-2.5 py-2">{t('transfer.newColInclude')}</th>
                          <th className="px-2.5 py-2">{t('transfer.newColName')}</th>
                          <th className="px-2.5 py-2">{t('transfer.newColType')}</th>
                          <th className="px-2.5 py-2 text-center">{t('transfer.newColPk')}</th>
                          <th className="px-2.5 py-2 text-center">
                            {t('transfer.newColNullable')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {newCols.map((nc, idx) => (
                          <tr key={nc.sourceIndex}>
                            <td className="px-2.5 py-1.5">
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
                                className="rounded accent-indigo-600"
                              />
                            </td>
                            <td className="px-2.5 py-1.5">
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
                                className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800"
                              />
                            </td>
                            <td className="px-2.5 py-1.5">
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
                                className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800"
                              />
                            </td>
                            <td className="px-2.5 py-1.5 text-center">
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
                                className="rounded accent-indigo-600"
                              />
                            </td>
                            <td className="px-2.5 py-1.5 text-center">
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
                                className="rounded accent-indigo-600"
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setImportStep(2)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t('transfer.back')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExecuteImport()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {t('transfer.startImport')}
                  </button>
                </div>
              </div>
            )}

            {/* Step 4: Execution Progress & Report */}
            {importStep === 4 && (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                {importProgress && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-medium">
                      <span className="flex items-center gap-2">
                        {importing && <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />}
                        {importing
                          ? t('transfer.importing')
                          : t('transfer.importProgress', {
                              processed: importProgress.processed,
                              total: importProgress.total,
                              percent: importProgress.percent,
                            })}
                      </span>
                      <span className="font-mono">{importProgress.percent}%</span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className={`h-full transition-all ${
                          importRowError ? 'bg-rose-500' : 'bg-indigo-600'
                        }`}
                        style={{ width: `${importProgress.percent}%` }}
                      />
                    </div>
                  </div>
                )}

                {importDone && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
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
                  <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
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
                  <div className="flex justify-between pt-2">
                    {importRowError ? (
                      <button
                        type="button"
                        onClick={() => setImportStep(3)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        {t('transfer.back')}
                      </button>
                    ) : (
                      <div />
                    )}
                    <button
                      type="button"
                      onClick={resetImportWizard}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t('transfer.importReset')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ======================== TAB 3: .SQL SCRIPT RUNNER ======================== */}
        {subTab === 'script' && (
          <div className="mx-auto max-w-4xl space-y-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                {t('transfer.scriptTitle')}
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {t('transfer.scriptDesc')}
              </p>

              <div className="mt-4 flex flex-wrap items-center gap-3">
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
                <button
                  type="button"
                  disabled={scriptRunning}
                  onClick={() => scriptFileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <FileCode2 className="h-4 w-4 text-indigo-500" />
                  <span>{scriptFile ? scriptFile.name : t('transfer.chooseSqlFile')}</span>
                </button>

                <select
                  value={scriptEncoding}
                  disabled={scriptRunning}
                  onChange={(e) => setScriptEncoding(e.target.value as TextEncoding)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="auto">{t('transfer.encodingAuto')}</option>
                  <option value="utf-8">{t('transfer.encodingUtf8')}</option>
                  <option value="windows-1251">{t('transfer.encodingWin1251')}</option>
                </select>

                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={scriptStopOnError}
                    disabled={scriptRunning}
                    onChange={(e) => setScriptStopOnError(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('transfer.stopOnError')}</span>
                </label>

                <div className="ml-auto flex items-center gap-2">
                  {scriptFile && (
                    <button
                      type="button"
                      disabled={scriptRunning}
                      onClick={() => void handleOpenScriptInEditor()}
                      className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      {t('transfer.openInSql')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!scriptFile || scriptRunning}
                    onClick={() => void handleRunSqlScript()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {scriptRunning ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {scriptRunning ? t('transfer.runningScript') : t('transfer.runScript')}
                    </span>
                  </button>
                </div>
              </div>

              {scriptError && (
                <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{scriptError}</span>
                </div>
              )}

              {scriptSummary && (
                <div
                  className={`mt-4 flex items-center gap-2 rounded-lg border p-3 text-xs font-medium ${
                    scriptSummary.failedBatches === 0
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200'
                      : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                  }`}
                >
                  {scriptSummary.failedBatches === 0 ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0" />
                  )}
                  <span>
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
                <div className="mt-4 space-y-2">
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {scriptMeta.fileName} • {scriptMeta.detectedEncoding} • {scriptLogs.length}/
                    {scriptMeta.totalBatches}
                  </div>
                  <div className="max-h-96 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                    {scriptLogs.map((entry) => (
                      <div
                        key={entry.batchIndex}
                        className={`rounded-lg border px-3 py-2 text-xs ${
                          entry.status === 'ok'
                            ? 'border-emerald-200/80 bg-white dark:border-emerald-900/40 dark:bg-slate-900'
                            : entry.status === 'error'
                              ? 'border-rose-300 bg-rose-50/70 dark:border-rose-900/60 dark:bg-rose-950/30'
                              : 'border-indigo-200 bg-indigo-50/40 dark:border-indigo-900/50 dark:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-700 dark:text-slate-200">
                            {t('transfer.batchLabel', {
                              n: entry.batchIndex,
                              line: entry.startLine,
                            })}
                          </span>
                          <span className="font-mono text-[11px]">
                            {entry.status === 'running' && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                            )}
                            {entry.status === 'ok' && (
                              <span className="text-emerald-600 dark:text-emerald-400">
                                {t('transfer.batchOk', {
                                  affected: entry.rowsAffected ?? 0,
                                  ms: entry.executionTimeMs ?? 0,
                                })}
                              </span>
                            )}
                            {entry.status === 'error' && (
                              <span className="text-rose-600 dark:text-rose-400">
                                {entry.errorCode ?? 'ERROR'}
                              </span>
                            )}
                          </span>
                        </div>
                        {entry.preview && (
                          <div className="mt-1 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {entry.preview}
                          </div>
                        )}
                        {entry.status === 'error' && entry.errorMessage && (
                          <div className="mt-1 font-mono text-[11px] text-rose-700 dark:text-rose-300">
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
