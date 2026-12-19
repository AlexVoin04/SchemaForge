import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Code2,
  Columns3,
  KeyRound,
  Link2,
  ListTree,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import { dbSchemaKey, tableDetailKey, useAppStore } from '../store/useAppStore';
import type {
  CheckConstraintSpec,
  ColumnSpec,
  DbEngine,
  DdlApplyResult,
  DdlPreviewResult,
  ForeignKeyAction,
  ForeignKeySpec,
  IdentityStrategy,
  IndexSpec,
  TableSpec,
} from '../types/api';
import {
  areTableSpecsEqual,
  cloneTableSpec,
  createEmptyTableSpec,
  FK_ACTIONS,
  formatDataType,
  generateFkName,
  getDataTypeCatalog,
  parseDataType,
  tableDefinitionToSpec,
  validateTableSpec,
} from '../utils/tableSpec';
const DdlPreviewModal = lazy(() =>
  import('./DdlPreviewModal').then((m) => ({ default: m.DdlPreviewModal })),
);

type DesignerTab = 'columns' | 'fks' | 'indexes' | 'checks';

export interface TableDesignerProps {
  modalMode?: boolean;
  connectionId?: string;
  database?: string;
  initialSpec?: TableSpec;
  isNew?: boolean;
  availableTables?: TableSpec[];
  onSaveDraft?: (spec: TableSpec) => void;
  onApplySuccess?: (spec: TableSpec, result: DdlApplyResult) => void;
  onClose?: () => void;
}

export const TableDesigner: React.FC<TableDesignerProps> = ({
  modalMode = false,
  connectionId: propConnectionId,
  database: propDatabase,
  initialSpec,
  isNew: propIsNew,
  availableTables = [],
  onSaveDraft,
  onApplySuccess,
  onClose,
}) => {
  const {
    locale,
    connections,
    activeConnectionId,
    designerTarget,
    metadata,
    setSchemasCache,
    setTablesCache,
    setTableDetailCache,
    notifySchemaChanged,
  } = useAppStore();

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const effectiveConnId =
    propConnectionId ??
    designerTarget?.connectionId ??
    activeConnectionId ??
    connections[0]?.id ??
    '';
  const activeConn = connections.find((c) => c.id === effectiveConnId) ?? null;
  const engine: DbEngine = activeConn?.engine ?? 'postgres';
  const defaultSchema = engine === 'mssql' ? 'dbo' : 'public';

  const [selectedDb, setSelectedDb] = useState<string>(
    propDatabase ?? designerTarget?.database ?? activeConn?.database ?? '',
  );
  const [selectedSchema, setSelectedSchema] = useState<string>(
    initialSpec?.schema ?? designerTarget?.schema ?? defaultSchema,
  );
  const [selectedTableName, setSelectedTableName] = useState<string>(
    initialSpec?.name ?? designerTarget?.table ?? '',
  );
  const [isNewTable, setIsNewTable] = useState<boolean>(
    propIsNew ?? designerTarget?.isNew ?? true,
  );

  const [originalSpec, setOriginalSpec] = useState<TableSpec>(() =>
    initialSpec
      ? cloneTableSpec(initialSpec)
      : createEmptyTableSpec(engine, defaultSchema, 'new_table'),
  );
  const [draft, setDraft] = useState<TableSpec>(() =>
    initialSpec
      ? cloneTableSpec(initialSpec)
      : createEmptyTableSpec(engine, defaultSchema, 'new_table'),
  );

  const [activeSubTab, setActiveSubTab] = useState<DesignerTab>('columns');
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [previewModal, setPreviewModal] = useState<DdlPreviewResult | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [customTypeRows, setCustomTypeRows] = useState<Record<number, boolean>>({});
  const [fkTargetColsMap, setFkTargetColsMap] = useState<Record<string, string[]>>({});

  // Sync from modal initialSpec when opened
  useEffect(() => {
    if (!modalMode || !initialSpec) return;
    setOriginalSpec(cloneTableSpec(initialSpec));
    setDraft(cloneTableSpec(initialSpec));
    setSelectedSchema(initialSpec.schema);
    setSelectedTableName(initialSpec.name);
    setIsNewTable(!!propIsNew);
    setValidationErrors([]);
    setErrorMsg(null);
    setSuccessMsg(null);
    setCustomTypeRows({});
  }, [modalMode, initialSpec, propIsNew]);

  // Sync from Object Explorer designerTarget in standalone mode
  useEffect(() => {
    if (modalMode || !designerTarget) return;
    const conn = connections.find((c) => c.id === designerTarget.connectionId);
    const eng: DbEngine = conn?.engine ?? 'postgres';
    setSelectedDb(designerTarget.database);
    setSelectedSchema(designerTarget.schema);
    setIsNewTable(designerTarget.isNew);
    setErrorMsg(null);
    setSuccessMsg(null);
    setValidationErrors([]);
    setCustomTypeRows({});

    if (designerTarget.isNew || !designerTarget.table) {
      const fresh = createEmptyTableSpec(eng, designerTarget.schema, 'new_table');
      setSelectedTableName('');
      setOriginalSpec(cloneTableSpec(fresh));
      setDraft(fresh);
      return;
    }

    setSelectedTableName(designerTarget.table);
    void loadTableForEditing(
      designerTarget.connectionId,
      designerTarget.database,
      designerTarget.schema,
      designerTarget.table,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designerTarget?.refreshToken, modalMode]);

  // Sync database default when connection changes in standalone mode
  useEffect(() => {
    if (modalMode || !activeConn) return;
    if (!selectedDb) {
      setSelectedDb(activeConn.database);
    }
    const meta = metadata[activeConn.id];
    const db = selectedDb || activeConn.database;
    if (db && !meta?.schemasByDb[db]) {
      apiClient
        .listSchemas(activeConn.id, db)
        .then((res) => setSchemasCache(activeConn.id, db, res.schemas))
        .catch(() => {
          // ignore silent preload error
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConn?.id, selectedDb, modalMode]);

  // Preload tables list for current schema in standalone mode
  useEffect(() => {
    if (modalMode || !activeConn || !selectedDb || !selectedSchema) return;
    const dsKey = dbSchemaKey(selectedDb, selectedSchema);
    if (!metadata[activeConn.id]?.tablesByDbSchema[dsKey]) {
      apiClient
        .listTables(activeConn.id, selectedSchema, selectedDb)
        .then((res) => setTablesCache(activeConn.id, selectedDb, selectedSchema, res.tables))
        .catch(() => {
          // ignore
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConn?.id, selectedDb, selectedSchema, modalMode]);

  const loadTableForEditing = async (
    connId: string,
    db: string,
    schema: string,
    table: string,
  ) => {
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const def = await apiClient.getTableDetails(connId, schema, table, db);
      setTableDetailCache(connId, db, schema, table, def);
      const spec = tableDefinitionToSpec(def);
      setOriginalSpec(cloneTableSpec(spec));
      setDraft(spec);
      setIsNewTable(false);
      setCustomTypeRows({});
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  };

  const connMeta = effectiveConnId ? metadata[effectiveConnId] : undefined;
  const databases = connMeta?.databases ?? (activeConn ? [{ name: activeConn.database, isSystem: false }] : []);
  const schemas = (connMeta?.schemasByDb[selectedDb] ?? []).filter((s) => !s.isSystem);
  const schemaList = schemas.length > 0 ? schemas.map((s) => s.name) : [defaultSchema];
  const tablesInSchema = connMeta?.tablesByDbSchema[dbSchemaKey(selectedDb, selectedSchema)] ?? [];

  // Aggregate target table choices for Foreign Keys (DB metadata + ERD draft tables)
  const targetTableChoices = useMemo(() => {
    const map = new Map<string, { schema: string; name: string; columns?: string[] }>();
    for (const tbl of availableTables) {
      map.set(`${tbl.schema}.${tbl.name}`, {
        schema: tbl.schema,
        name: tbl.name,
        columns: tbl.columns.map((c) => c.name),
      });
    }
    if (connMeta && selectedDb) {
      const prefix = `${selectedDb}::`;
      for (const [k, list] of Object.entries(connMeta.tablesByDbSchema)) {
        if (!k.startsWith(prefix)) continue;
        for (const item of list) {
          const full = `${item.schema}.${item.name}`;
          if (!map.has(full)) {
            const det = connMeta.tableDetailsByKey[tableDetailKey(selectedDb, item.schema, item.name)];
            map.set(full, {
              schema: item.schema,
              name: item.name,
              columns: det?.columns.map((c) => c.name),
            });
          }
        }
      }
    }
    // Always allow self-reference
    if (draft.schema && draft.name) {
      map.set(`${draft.schema}.${draft.name}`, {
        schema: draft.schema,
        name: draft.name,
        columns: draft.columns.map((c) => c.name),
      });
    }
    return Array.from(map.values()).sort((a, b) =>
      `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`),
    );
  }, [availableTables, connMeta, selectedDb, draft.schema, draft.name, draft.columns]);

  // Fetch target table columns lazily when an FK references a table whose columns aren't loaded yet
  useEffect(() => {
    if (!effectiveConnId || !selectedDb) return;
    for (const fk of draft.foreignKeys) {
      if (!fk.targetSchema || !fk.targetTable) continue;
      const key = `${fk.targetSchema}.${fk.targetTable}`;
      const choice = targetTableChoices.find((c) => `${c.schema}.${c.name}` === key);
      if (choice?.columns && choice.columns.length > 0) continue;
      if (fkTargetColsMap[key]) continue;

      apiClient
        .getTableDetails(effectiveConnId, fk.targetSchema, fk.targetTable, selectedDb)
        .then((def) => {
          setTableDetailCache(effectiveConnId, selectedDb, fk.targetSchema, fk.targetTable, def);
          setFkTargetColsMap((prev) => ({
            ...prev,
            [key]: def.columns.map((c) => c.name),
          }));
        })
        .catch(() => {
          setFkTargetColsMap((prev) => ({ ...prev, [key]: [] }));
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.foreignKeys, effectiveConnId, selectedDb]);

  const isDirty = useMemo(
    () => isNewTable || !areTableSpecsEqual(draft, originalSpec),
    [draft, originalSpec, isNewTable],
  );

  const catalog = getDataTypeCatalog(engine);

  const updateColumn = (idx: number, patch: Partial<ColumnSpec>) => {
    setDraft((prev) => {
      const oldCol = prev.columns[idx];
      if (!oldCol) return prev;
      const nextCol: ColumnSpec = { ...oldCol, ...patch };
      const nextCols = prev.columns.map((c, i) => (i === idx ? nextCol : c));

      let nextPk = [...prev.primaryKey];
      let nextFks = prev.foreignKeys;
      let nextIndexes = prev.indexes;
      let nextUniques = prev.uniqueConstraints;

      // Sync PK array if PK toggle changed
      if (patch.isPrimaryKey !== undefined) {
        if (patch.isPrimaryKey) {
          nextCol.isNullable = false;
          if (!nextPk.includes(nextCol.name)) nextPk.push(nextCol.name);
        } else {
          nextPk = nextPk.filter((n) => n !== oldCol.name && n !== nextCol.name);
        }
      }

      // Sync references if column renamed
      if (patch.name !== undefined && patch.name !== oldCol.name && oldCol.name) {
        const renameRef = (n: string) => (n === oldCol.name ? patch.name! : n);
        nextPk = nextPk.map(renameRef);
        nextFks = nextFks.map((fk) => ({
          ...fk,
          sourceColumns: fk.sourceColumns.map(renameRef),
        }));
        nextIndexes = nextIndexes.map((ix) => ({
          ...ix,
          columns: ix.columns.map(renameRef),
        }));
        nextUniques = nextUniques.map((uq) => ({
          ...uq,
          columns: uq.columns.map(renameRef),
        }));
      }

      return {
        ...prev,
        columns: nextCols,
        primaryKey: nextPk,
        foreignKeys: nextFks,
        indexes: nextIndexes,
        uniqueConstraints: nextUniques,
      };
    });
  };

  const addColumn = () => {
    setDraft((prev) => {
      let n = prev.columns.length + 1;
      let name = `col_${n}`;
      while (prev.columns.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
        n += 1;
        name = `col_${n}`;
      }
      const nextCol: ColumnSpec = {
        name,
        originalName: null,
        dataType: engine === 'mssql' ? 'nvarchar(255)' : 'varchar(255)',
        isNullable: true,
        defaultValue: null,
        isPrimaryKey: false,
        isIdentity: false,
        identityStrategy: null,
        isUnique: false,
        comment: null,
        ordinalPosition: prev.columns.length + 1,
      };
      return { ...prev, columns: [...prev.columns, nextCol] };
    });
  };

  const removeColumn = (idx: number) => {
    setDraft((prev) => {
      const target = prev.columns[idx];
      if (!target) return prev;
      const nextCols = prev.columns
        .filter((_, i) => i !== idx)
        .map((c, i) => ({ ...c, ordinalPosition: i + 1 }));
      return {
        ...prev,
        columns: nextCols,
        primaryKey: prev.primaryKey.filter((n) => n !== target.name),
        foreignKeys: prev.foreignKeys.map((fk) => ({
          ...fk,
          sourceColumns: fk.sourceColumns.filter((n) => n !== target.name),
        })),
        indexes: prev.indexes.map((ix) => ({
          ...ix,
          columns: ix.columns.filter((n) => n !== target.name),
        })),
      };
    });
  };

  const moveColumn = (idx: number, dir: -1 | 1) => {
    setDraft((prev) => {
      const targetIdx = idx + dir;
      if (targetIdx < 0 || targetIdx >= prev.columns.length) return prev;
      const nextCols = [...prev.columns];
      const [moved] = nextCols.splice(idx, 1);
      nextCols.splice(targetIdx, 0, moved);
      return {
        ...prev,
        columns: nextCols.map((c, i) => ({ ...c, ordinalPosition: i + 1 })),
      };
    });
  };

  const addForeignKey = () => {
    const firstCol = draft.columns[0]?.name ?? '';
    const defaultTarget =
      targetTableChoices.find((c) => c.name !== draft.name) ?? targetTableChoices[0];
    const tgtSchema = defaultTarget?.schema ?? draft.schema;
    const tgtTable = defaultTarget?.name ?? '';
    const tgtCol = defaultTarget?.columns?.[0] ?? fkTargetColsMap[`${tgtSchema}.${tgtTable}`]?.[0] ?? 'id';
    const fk: ForeignKeySpec = {
      name: generateFkName(draft.name || 'tbl', firstCol || 'col', tgtTable || 'ref'),
      sourceColumns: firstCol ? [firstCol] : [],
      targetSchema: tgtSchema,
      targetTable: tgtTable,
      targetColumns: tgtCol ? [tgtCol] : [],
      onDelete: 'NO ACTION',
      onUpdate: 'NO ACTION',
    };
    setDraft((prev) => ({ ...prev, foreignKeys: [...prev.foreignKeys, fk] }));
  };

  const addIndex = () => {
    const firstCol = draft.columns[0]?.name;
    const idxName = `idx_${draft.name || 'tbl'}_${firstCol || draft.indexes.length + 1}`;
    const ix: IndexSpec = {
      name: idxName,
      columns: firstCol ? [firstCol] : [],
      isUnique: false,
      indexType: engine === 'postgres' ? 'btree' : null,
    };
    setDraft((prev) => ({ ...prev, indexes: [...prev.indexes, ix] }));
  };

  const addCheck = () => {
    const chk: CheckConstraintSpec = {
      name: `chk_${draft.name || 'tbl'}_${draft.checkConstraints.length + 1}`,
      expression: '',
    };
    setDraft((prev) => ({ ...prev, checkConstraints: [...prev.checkConstraints, chk] }));
  };

  const formatErr = (err: unknown) => {
    if (err instanceof ApiError) {
      return err.detail ? `${err.message} (${err.detail})` : err.message;
    }
    return err instanceof Error ? err.message : t('common.error');
  };

  const handlePreviewSql = async () => {
    const errs = validateTableSpec(draft, (k, p) => t(k as TranslationKey, p));
    setValidationErrors(errs);
    setErrorMsg(null);
    setSuccessMsg(null);
    if (errs.length > 0) return;

    if (!effectiveConnId) {
      setErrorMsg(t('designer.noConnection'));
      return;
    }

    setPreviewLoading(true);
    try {
      const preview = await apiClient.previewDdl({
        connectionId: effectiveConnId,
        database: selectedDb || undefined,
        table: draft,
        isNewTable,
      });
      setPreviewModal(preview);
    } catch (err) {
      setErrorMsg(formatErr(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleApplyToDb = async () => {
    const errs = validateTableSpec(draft, (k, p) => t(k as TranslationKey, p));
    setValidationErrors(errs);
    setErrorMsg(null);
    setSuccessMsg(null);
    if (errs.length > 0) return;

    if (!effectiveConnId) {
      setErrorMsg(t('designer.noConnection'));
      return;
    }

    setApplying(true);
    try {
      const result = await apiClient.applyDdl({
        connectionId: effectiveConnId,
        database: selectedDb || undefined,
        table: draft,
        isNewTable,
      });

      const updatedDef = result.updatedTables[0];
      if (updatedDef) {
        setTableDetailCache(
          effectiveConnId,
          selectedDb,
          updatedDef.schema,
          updatedDef.name,
          updatedDef,
        );
        const refreshedSpec = tableDefinitionToSpec(updatedDef);
        setOriginalSpec(cloneTableSpec(refreshedSpec));
        setDraft(refreshedSpec);
        setSelectedSchema(refreshedSpec.schema);
        setSelectedTableName(refreshedSpec.name);
        setIsNewTable(false);
        onApplySuccess?.(refreshedSpec, result);
      } else {
        setOriginalSpec(cloneTableSpec(draft));
        setIsNewTable(false);
        onApplySuccess?.(draft, result);
      }

      notifySchemaChanged({
        connectionId: effectiveConnId,
        database: selectedDb,
        schemas: [draft.schema, originalSpec.schema].filter(Boolean),
      });

      setPreviewModal(null);
      setSuccessMsg(
        t('ddl.applySuccess', {
          count: result.statementsExecuted,
          ms: result.executionTimeMs,
        }),
      );
    } catch (err) {
      setErrorMsg(formatErr(err));
    } finally {
      setApplying(false);
    }
  };

  const handleDiscard = () => {
    setDraft(cloneTableSpec(originalSpec));
    setValidationErrors([]);
    setErrorMsg(null);
    setSuccessMsg(null);
    setCustomTypeRows({});
  };

  const handleSaveDraft = () => {
    const errs = validateTableSpec(draft, (k, p) => t(k as TranslationKey, p));
    setValidationErrors(errs);
    setErrorMsg(null);
    if (errs.length > 0) return;
    onSaveDraft?.(cloneTableSpec(draft));
  };

  const subTabs: { id: DesignerTab; label: string; icon: React.ReactNode; count?: number }[] = [
    {
      id: 'columns',
      label: t('designer.tabColumns'),
      icon: <Columns3 className="h-3.5 w-3.5" />,
      count: draft.columns.length,
    },
    {
      id: 'fks',
      label: t('designer.tabFks'),
      icon: <Link2 className="h-3.5 w-3.5" />,
      count: draft.foreignKeys.length,
    },
    {
      id: 'indexes',
      label: t('designer.tabIndexes'),
      icon: <ListTree className="h-3.5 w-3.5" />,
      count: draft.indexes.length,
    },
    {
      id: 'checks',
      label: t('designer.tabChecks'),
      icon: <ShieldCheck className="h-3.5 w-3.5" />,
      count: draft.checkConstraints.length,
    },
  ];

  const getTargetColsForFk = (fk: ForeignKeySpec): string[] => {
    const key = `${fk.targetSchema}.${fk.targetTable}`;
    const choice = targetTableChoices.find((c) => `${c.schema}.${c.name}` === key);
    if (choice?.columns && choice.columns.length > 0) return choice.columns;
    return fkTargetColsMap[key] ?? [];
  };

  const content = (
    <div className="flex h-full flex-col bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
      {/* Standalone selector bar OR Modal header */}
      {modalMode ? (
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Table2 className="h-4 w-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">
              {isNewTable
                ? t('designer.modalCreateTitle')
                : t('designer.modalEditTitle', { name: `${originalSpec.schema}.${originalSpec.name}` })}
            </h3>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {engine === 'mssql' ? 'SQL Server' : 'PostgreSQL'}
            </span>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ) : (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950">
          <span className="font-semibold text-slate-600 dark:text-slate-300">
            {t('designer.title')}
          </span>
          <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
            {engine === 'mssql' ? 'SQL Server' : 'PostgreSQL'}
          </span>

          <div className="h-4 w-px bg-slate-300 dark:bg-slate-700" />

          <select
            value={selectedDb}
            onChange={(e) => setSelectedDb(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            {databases.map((db) => (
              <option key={db.name} value={db.name}>
                {db.name}
              </option>
            ))}
          </select>

          <select
            value={selectedSchema}
            onChange={(e) => {
              const sc = e.target.value;
              setSelectedSchema(sc);
              if (isNewTable) {
                setDraft((prev) => ({ ...prev, schema: sc }));
              }
            }}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            {schemaList.map((sc) => (
              <option key={sc} value={sc}>
                {sc}
              </option>
            ))}
          </select>

          <select
            value={isNewTable ? '' : selectedTableName}
            onChange={(e) => {
              const tbl = e.target.value;
              if (!tbl || !effectiveConnId) return;
              setSelectedTableName(tbl);
              void loadTableForEditing(effectiveConnId, selectedDb, selectedSchema, tbl);
            }}
            className="max-w-[200px] rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">{t('designer.selectTablePlaceholder')}</option>
            {tablesInSchema.map((tbl) => (
              <option key={tbl.name} value={tbl.name}>
                {tbl.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              const fresh = createEmptyTableSpec(engine, selectedSchema || defaultSchema, 'new_table');
              setIsNewTable(true);
              setSelectedTableName('');
              setOriginalSpec(cloneTableSpec(fresh));
              setDraft(fresh);
              setValidationErrors([]);
              setErrorMsg(null);
              setSuccessMsg(null);
              setCustomTypeRows({});
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('designer.newTable')}
          </button>

          {isDirty && (
            <span className="ml-auto rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
              {isNewTable ? t('designer.badgeNew') : t('designer.badgeModified')}
            </span>
          )}
        </div>
      )}

      {/* Table Identity Bar */}
      <div className="flex shrink-0 flex-wrap items-end gap-3 border-b border-slate-200 px-4 py-2.5 text-xs dark:border-slate-800">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('designer.schemaLabel')}
          </span>
          <input
            type="text"
            value={draft.schema}
            disabled={!isNewTable}
            onChange={(e) => setDraft((prev) => ({ ...prev, schema: e.target.value }))}
            className="w-32 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('designer.tableNameLabel')}
          </span>
          <input
            type="text"
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="students"
            className="w-52 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </label>

        <label className="flex flex-1 min-w-[200px] flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('designer.tableCommentLabel')}
          </span>
          <input
            type="text"
            value={draft.comment ?? ''}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, comment: e.target.value || null }))
            }
            placeholder={t('designer.tableCommentPlaceholder')}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </label>
      </div>

      {/* Sub-Tabs */}
      <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 bg-slate-50/70 px-3 dark:border-slate-800 dark:bg-slate-950/40">
        {subTabs.map((st) => {
          const active = activeSubTab === st.id;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => setActiveSubTab(st.id)}
              className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                active
                  ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-300'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {st.icon}
              <span>{st.label}</span>
              <span className="rounded bg-slate-200/80 px-1.5 py-0.2 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {st.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Banners */}
      {(validationErrors.length > 0 || errorMsg || successMsg) && (
        <div className="shrink-0 space-y-1.5 border-b border-slate-200 px-4 py-2 dark:border-slate-800">
          {validationErrors.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t('designer.validationFailed')}
              </div>
              <ul className="mt-1 list-disc pl-5 space-y-0.5">
                {validationErrors.map((msg, i) => (
                  <li key={i}>{msg}</li>
                ))}
              </ul>
            </div>
          )}
          {errorMsg && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-mono text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              <span>{errorMsg}</span>
              <button type="button" onClick={() => setErrorMsg(null)}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {successMsg && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" />
                {successMsg}
              </span>
              <button type="button" onClick={() => setSuccessMsg(null)}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Editable Body */}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
            {t('common.loading')}
          </div>
        ) : activeSubTab === 'columns' ? (
          <div className="space-y-3">
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full min-w-[1020px] border-collapse text-left text-xs">
                <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                  <tr>
                    <th className="w-16 px-2 py-2 text-center">#</th>
                    <th className="w-40 px-2 py-2">{t('designer.colName')}</th>
                    <th className="w-64 px-2 py-2">{t('designer.colType')}</th>
                    <th className="w-10 px-1 py-2 text-center" title="Primary Key">PK</th>
                    <th className="w-16 px-1 py-2 text-center">NOT NULL</th>
                    <th className="w-36 px-2 py-2 text-center">IDENTITY / AUTO</th>
                    <th className="w-10 px-1 py-2 text-center" title="Unique">UQ</th>
                    <th className="w-36 px-2 py-2">{t('designer.colDefault')}</th>
                    <th className="px-2 py-2">{t('designer.colComment')}</th>
                    <th className="w-10 px-1 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {draft.columns.map((col, idx) => {
                    const parsed = parseDataType(col.dataType, engine);
                    const isCustom = customTypeRows[idx] ?? parsed.isCustom;
                    const opt = catalog.find((o) => o.value === parsed.base);

                    return (
                      <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="px-1 py-1.5 text-center">
                          <div className="inline-flex items-center gap-0.5">
                            <span className="w-4 font-mono text-[10px] text-slate-400">
                              {idx + 1}
                            </span>
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveColumn(idx, -1)}
                              className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-700"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === draft.columns.length - 1}
                              onClick={() => moveColumn(idx, 1)}
                              className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-700"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                          </div>
                        </td>

                        <td className="px-2 py-1.5">
                          <input
                            type="text"
                            value={col.name}
                            onChange={(e) => updateColumn(idx, { name: e.target.value })}
                            className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                          />
                        </td>

                        <td className="px-2 py-1.5">
                          {isCustom ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={col.dataType}
                                onChange={(e) => updateColumn(idx, { dataType: e.target.value })}
                                className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setCustomTypeRows((prev) => ({ ...prev, [idx]: false }))
                                }
                                title={t('designer.backToCatalog')}
                                className="rounded border border-slate-200 px-1.5 py-1 text-[10px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                              >
                                List
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1">
                              <select
                                value={parsed.base}
                                onChange={(e) => {
                                  const nextBase = e.target.value;
                                  if (nextBase === '__custom__') {
                                    setCustomTypeRows((prev) => ({ ...prev, [idx]: true }));
                                    return;
                                  }
                                  const nextOpt = catalog.find((o) => o.value === nextBase);
                                  const formatted = formatDataType(
                                    nextBase,
                                    nextOpt?.defaultLength ?? '',
                                    nextOpt?.defaultPrecision ?? '',
                                    nextOpt?.defaultScale ?? '',
                                    engine,
                                  );
                                  const serialFlag =
                                    engine === 'postgres' && nextBase.includes('serial');
                                  updateColumn(idx, {
                                    dataType: formatted,
                                    ...(serialFlag
                                      ? { isIdentity: true, identityStrategy: 'serial' }
                                      : {}),
                                  });
                                }}
                                className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-1.5 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                              >
                                {catalog.map((o) => (
                                  <option key={o.value} value={o.value}>
                                    {o.label}
                                  </option>
                                ))}
                                <option value="__custom__">{t('designer.customType')}</option>
                              </select>

                              {opt?.paramKind === 'length' && (
                                <input
                                  type="text"
                                  value={parsed.length}
                                  onChange={(e) =>
                                    updateColumn(idx, {
                                      dataType: formatDataType(
                                        parsed.base,
                                        e.target.value,
                                        '',
                                        '',
                                        engine,
                                      ),
                                    })
                                  }
                                  placeholder={opt.allowMax ? 'max' : '255'}
                                  className="w-16 rounded border border-slate-200 bg-white px-1.5 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                                />
                              )}

                              {opt?.paramKind === 'precisionScale' && (
                                <>
                                  <input
                                    type="text"
                                    value={parsed.precision}
                                    onChange={(e) =>
                                      updateColumn(idx, {
                                        dataType: formatDataType(
                                          parsed.base,
                                          '',
                                          e.target.value,
                                          parsed.scale,
                                          engine,
                                        ),
                                      })
                                    }
                                    placeholder="p"
                                    className="w-12 rounded border border-slate-200 bg-white px-1 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                                  />
                                  <input
                                    type="text"
                                    value={parsed.scale}
                                    onChange={(e) =>
                                      updateColumn(idx, {
                                        dataType: formatDataType(
                                          parsed.base,
                                          '',
                                          parsed.precision,
                                          e.target.value,
                                          engine,
                                        ),
                                      })
                                    }
                                    placeholder="s"
                                    className="w-12 rounded border border-slate-200 bg-white px-1 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                                  />
                                </>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="px-1 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={col.isPrimaryKey}
                            onChange={(e) =>
                              updateColumn(idx, { isPrimaryKey: e.target.checked })
                            }
                            className="rounded border-slate-300 text-amber-500 focus:ring-0"
                          />
                        </td>

                        <td className="px-1 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={!col.isNullable}
                            disabled={col.isPrimaryKey}
                            onChange={(e) =>
                              updateColumn(idx, { isNullable: !e.target.checked })
                            }
                            className="rounded border-slate-300 text-indigo-600 focus:ring-0 disabled:opacity-50"
                          />
                        </td>

                        <td className="px-2 py-1.5">
                          <div className="flex items-center justify-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={col.isIdentity}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                updateColumn(idx, {
                                  isIdentity: checked,
                                  identityStrategy: checked
                                    ? engine === 'mssql'
                                      ? 'identity'
                                      : 'always'
                                    : null,
                                });
                              }}
                              className="rounded border-slate-300 text-emerald-600 focus:ring-0"
                            />
                            {col.isIdentity && engine === 'postgres' && (
                              <select
                                value={col.identityStrategy ?? 'always'}
                                onChange={(e) =>
                                  updateColumn(idx, {
                                    identityStrategy: e.target.value as IdentityStrategy,
                                  })
                                }
                                className="rounded border border-slate-200 bg-white px-1 py-0.5 text-[10px] dark:border-slate-700 dark:bg-slate-950"
                              >
                                <option value="always">ALWAYS</option>
                                <option value="byDefault">BY DEFAULT</option>
                                <option value="serial">SERIAL</option>
                              </select>
                            )}
                          </div>
                        </td>

                        <td className="px-1 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={col.isUnique}
                            onChange={(e) => updateColumn(idx, { isUnique: e.target.checked })}
                            className="rounded border-slate-300 text-purple-600 focus:ring-0"
                          />
                        </td>

                        <td className="px-2 py-1.5">
                          <input
                            type="text"
                            disabled={col.isIdentity}
                            value={col.defaultValue ?? ''}
                            onChange={(e) =>
                              updateColumn(idx, { defaultValue: e.target.value || null })
                            }
                            placeholder={col.isIdentity ? 'AUTO' : 'NULL'}
                            className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-indigo-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950"
                          />
                        </td>

                        <td className="px-2 py-1.5">
                          <input
                            type="text"
                            value={col.comment ?? ''}
                            onChange={(e) =>
                              updateColumn(idx, { comment: e.target.value || null })
                            }
                            placeholder={t('designer.colCommentPlaceholder')}
                            className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                          />
                        </td>

                        <td className="px-1 py-1.5 text-center">
                          <button
                            type="button"
                            onClick={() => removeColumn(idx)}
                            title={t('common.delete')}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={addColumn}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('designer.addColumn')}
              </button>

              {draft.primaryKey.length > 0 && (
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <KeyRound className="h-3.5 w-3.5 text-amber-500" />
                  <span>PK:</span>
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                    ({draft.primaryKey.join(', ')})
                  </span>
                </div>
              )}
            </div>
          </div>
        ) : activeSubTab === 'fks' ? (
          <div className="space-y-3">
            {draft.foreignKeys.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                {t('designer.noFks')}
              </div>
            ) : (
              <div className="space-y-2">
                {draft.foreignKeys.map((fk, idx) => {
                  const targetCols = getTargetColsForFk(fk);
                  const selectedTargetKey = `${fk.targetSchema}.${fk.targetTable}`;
                  return (
                    <div
                      key={idx}
                      className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs md:grid-cols-12 md:items-end dark:border-slate-800 dark:bg-slate-950/40"
                    >
                      <label className="md:col-span-3 flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">
                          {t('designer.fkName')}
                        </span>
                        <input
                          type="text"
                          value={fk.name}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              foreignKeys: prev.foreignKeys.map((item, i) =>
                                i === idx ? { ...item, name: e.target.value } : item,
                              ),
                            }))
                          }
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900"
                        />
                      </label>

                      <label className="md:col-span-2 flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">
                          {t('designer.fkSourceCol')}
                        </span>
                        <select
                          value={fk.sourceColumns[0] ?? ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              foreignKeys: prev.foreignKeys.map((item, i) =>
                                i === idx ? { ...item, sourceColumns: [e.target.value] } : item,
                              ),
                            }))
                          }
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value="">—</option>
                          {draft.columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="md:col-span-2 flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">
                          {t('designer.fkTargetTable')}
                        </span>
                        <select
                          value={selectedTargetKey}
                          onChange={(e) => {
                            const val = e.target.value;
                            const dot = val.indexOf('.');
                            const tSchema = dot >= 0 ? val.slice(0, dot) : draft.schema;
                            const tTable = dot >= 0 ? val.slice(dot + 1) : val;
                            const choice = targetTableChoices.find(
                              (c) => c.schema === tSchema && c.name === tTable,
                            );
                            setDraft((prev) => ({
                              ...prev,
                              foreignKeys: prev.foreignKeys.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      targetSchema: tSchema,
                                      targetTable: tTable,
                                      targetColumns: choice?.columns?.[0]
                                        ? [choice.columns[0]]
                                        : item.targetColumns,
                                    }
                                  : item,
                              ),
                            }));
                          }}
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value={`${fk.targetSchema}.`}>—</option>
                          {targetTableChoices.map((tc) => (
                            <option key={`${tc.schema}.${tc.name}`} value={`${tc.schema}.${tc.name}`}>
                              {tc.schema}.{tc.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="md:col-span-2 flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">
                          {t('designer.fkTargetCol')}
                        </span>
                        {targetCols.length > 0 ? (
                          <select
                            value={fk.targetColumns[0] ?? ''}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                foreignKeys: prev.foreignKeys.map((item, i) =>
                                  i === idx ? { ...item, targetColumns: [e.target.value] } : item,
                                ),
                              }))
                            }
                            className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                          >
                            {targetCols.map((cname) => (
                              <option key={cname} value={cname}>
                                {cname}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={fk.targetColumns[0] ?? ''}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                foreignKeys: prev.foreignKeys.map((item, i) =>
                                  i === idx ? { ...item, targetColumns: [e.target.value] } : item,
                                ),
                              }))
                            }
                            placeholder="id"
                            className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                          />
                        )}
                      </label>

                      <label className="md:col-span-1 flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">
                          ON DELETE
                        </span>
                        <select
                          value={fk.onDelete}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              foreignKeys: prev.foreignKeys.map((item, i) =>
                                i === idx
                                  ? { ...item, onDelete: e.target.value as ForeignKeyAction }
                                  : item,
                              ),
                            }))
                          }
                          className="rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                        >
                          {FK_ACTIONS.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="md:col-span-1 flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">
                          ON UPDATE
                        </span>
                        <select
                          value={fk.onUpdate}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              foreignKeys: prev.foreignKeys.map((item, i) =>
                                i === idx
                                  ? { ...item, onUpdate: e.target.value as ForeignKeyAction }
                                  : item,
                              ),
                            }))
                          }
                          className="rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                        >
                          {FK_ACTIONS.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="md:col-span-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              foreignKeys: prev.foreignKeys.filter((_, i) => i !== idx),
                            }))
                          }
                          className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {engine === 'mssql' && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                {t('designer.mssqlRestrictHint')}
              </p>
            )}

            <button
              type="button"
              onClick={addForeignKey}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('designer.addFk')}
            </button>
          </div>
        ) : activeSubTab === 'indexes' ? (
          <div className="space-y-3">
            {draft.indexes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                {t('designer.noIndexes')}
              </div>
            ) : (
              <div className="space-y-2">
                {draft.indexes.map((ix, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/40"
                  >
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-slate-500">
                        {t('designer.indexName')}
                      </span>
                      <input
                        type="text"
                        value={ix.name}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            indexes: prev.indexes.map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item,
                            ),
                          }))
                        }
                        className="w-52 rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900"
                      />
                    </label>

                    <div className="flex flex-1 min-w-[240px] flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-slate-500">
                        {t('designer.indexColumns')}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {draft.columns.map((c) => {
                          const pos = ix.columns.indexOf(c.name);
                          const selected = pos >= 0;
                          return (
                            <button
                              key={c.name}
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  indexes: prev.indexes.map((item, i) => {
                                    if (i !== idx) return item;
                                    return selected
                                      ? { ...item, columns: item.columns.filter((x) => x !== c.name) }
                                      : { ...item, columns: [...item.columns, c.name] };
                                  }),
                                }))
                              }
                              className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition ${
                                selected
                                  ? 'border-indigo-500 bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-200'
                                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                              }`}
                            >
                              {selected ? `${pos + 1}. ` : ''}
                              {c.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <label className="inline-flex cursor-pointer items-center gap-1.5 pt-4 text-xs">
                      <input
                        type="checkbox"
                        checked={ix.isUnique}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            indexes: prev.indexes.map((item, i) =>
                              i === idx ? { ...item, isUnique: e.target.checked } : item,
                            ),
                          }))
                        }
                        className="rounded border-slate-300 text-purple-600 focus:ring-0"
                      />
                      <span>UNIQUE</span>
                    </label>

                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          indexes: prev.indexes.filter((_, i) => i !== idx),
                        }))
                      }
                      className="mt-4 rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={addIndex}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('designer.addIndex')}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {draft.checkConstraints.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                {t('designer.noChecks')}
              </div>
            ) : (
              <div className="space-y-2">
                {draft.checkConstraints.map((ck, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/40"
                  >
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-slate-500">
                        {t('designer.checkName')}
                      </span>
                      <input
                        type="text"
                        value={ck.name}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            checkConstraints: prev.checkConstraints.map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item,
                            ),
                          }))
                        }
                        className="w-56 rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900"
                      />
                    </label>

                    <label className="flex flex-1 min-w-[260px] flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-slate-500">
                        {t('designer.checkExpression')}
                      </span>
                      <input
                        type="text"
                        value={ck.expression}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            checkConstraints: prev.checkConstraints.map((item, i) =>
                              i === idx ? { ...item, expression: e.target.value } : item,
                            ),
                          }))
                        }
                        placeholder="age >= 0 AND age <= 150"
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          checkConstraints: prev.checkConstraints.filter((_, i) => i !== idx),
                        }))
                      }
                      className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={addCheck}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('designer.addCheck')}
            </button>
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-950">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!isDirty || previewLoading || applying}
            onClick={handleDiscard}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('designer.discardChanges')}
          </button>
          {modalMode && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {t('common.cancel')}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={previewLoading || applying}
            onClick={() => void handlePreviewSql()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-40 dark:border-indigo-700 dark:bg-slate-900 dark:text-indigo-300 dark:hover:bg-indigo-950/60"
          >
            {previewLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Code2 className="h-3.5 w-3.5" />
            )}
            {t('ddl.previewSql')}
          </button>

          {modalMode && onSaveDraft && (
            <button
              type="button"
              disabled={applying}
              onClick={handleSaveDraft}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-amber-700 disabled:opacity-40"
            >
              <Save className="h-3.5 w-3.5" />
              {t('designer.saveToDiagram')}
            </button>
          )}

          <button
            type="button"
            disabled={applying || (!isNewTable && !isDirty)}
            onClick={() => void handleApplyToDb()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-40"
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {t('ddl.applyToDb')}
          </button>
        </div>
      </div>

      {previewModal && (
        <Suspense fallback={null}>
          <DdlPreviewModal
            open={!!previewModal}
            title={t('ddl.previewTitle')}
            preview={previewModal}
            applying={applying}
            allowApply
            connectionId={effectiveConnId}
            database={selectedDb}
            error={errorMsg}
            onClose={() => setPreviewModal(null)}
            onApply={() => void handleApplyToDb()}
          />
        </Suspense>
      )}
    </div>
  );

  if (modalMode) {
    return (
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
        <div className="h-[88vh] w-full max-w-6xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
          {content}
        </div>
      </div>
    );
  }

  return content;
};
