import React, { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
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
  Wrench,
  X,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import {
  dbSchemaKey,
  tableDetailKey,
  useAppStore,
  type DesignerSubTab,
  type DesignerTab,
} from '../store/useAppStore';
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
import { getSchemaCreateRestriction } from '../utils/pgPermissions';
import {
  areTableSpecsEqual,
  cloneTableSpec,
  createEmptyTableSpec,
  FK_ACTIONS,
  formatDataType,
  generateFkName,
  getDataTypeCatalog,
  isIntegerLikeType,
  isPgSerialType,
  parseDataType,
  pgSerialBaseType,
  tableDefinitionToSpec,
  validateTableSpec,
} from '../utils/tableSpec';
import { formatDesignerTabTitle } from '../utils/workspaceTabs';
import { Badge, Button, inputClasses, selectClasses } from './ui';
import { WorkspaceTabBar, type WorkspaceTabItem } from './WorkspaceTabBar';
const DdlPreviewModal = lazy(() =>
  import('./DdlPreviewModal').then((m) => ({ default: m.DdlPreviewModal })),
);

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

interface TableDesignerCoreProps extends TableDesignerProps {
  tab?: DesignerTab;
  onTabLoadingChange?: (tabId: string, isLoading: boolean) => void;
}

const TableDesignerCore: React.FC<TableDesignerCoreProps> = ({
  modalMode = false,
  tab,
  onTabLoadingChange,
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
    metadata,
    databasesByConnection,
    setSchemasCache,
    setTablesCache,
    setTableDetailCache,
    notifySchemaChanged,
    openTableDesigner,
    openNewDesignerTab,
    updateDesignerTab,
    transitionDesignerTab,
  } = useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const effectiveConnId =
    propConnectionId ??
    tab?.connectionId ??
    activeConnectionId ??
    connections[0]?.id ??
    '';
  const activeConn = connections.find((c) => c.id === effectiveConnId) ?? null;
  const isDisconnected = Boolean(!modalMode && tab && (tab.disconnected || !activeConn));
  const engine: DbEngine = activeConn?.engine ?? tab?.engine ?? 'postgres';
  const defaultSchema = engine === 'mssql' ? 'dbo' : 'public';

  // Local state used ONLY in modalMode (independent of workspace designerTabs)
  const [localSelectedSchema, setLocalSelectedSchema] = useState<string>(
    initialSpec?.schema ?? defaultSchema,
  );
  const [localIsNewTable, setLocalIsNewTable] = useState<boolean>(propIsNew ?? true);
  const [localOriginalSpec, setLocalOriginalSpec] = useState<TableSpec>(() =>
    initialSpec
      ? cloneTableSpec(initialSpec)
      : createEmptyTableSpec(engine, defaultSchema, 'new_table'),
  );
  const [localDraft, setLocalDraft] = useState<TableSpec>(() =>
    initialSpec
      ? cloneTableSpec(initialSpec)
      : createEmptyTableSpec(engine, defaultSchema, 'new_table'),
  );
  const [localSubTab, setLocalSubTab] = useState<DesignerSubTab>('columns');
  const [localValidationErrors, setLocalValidationErrors] = useState<string[]>([]);
  const [localErrorMsg, setLocalErrorMsg] = useState<string | null>(null);
  const [localSuccessMsg, setLocalSuccessMsg] = useState<string | null>(null);
  const [localCustomTypeRows, setLocalCustomTypeRows] = useState<Record<number, boolean>>({});
  const [localFkTargetColsMap, setLocalFkTargetColsMap] = useState<Record<string, string[]>>({});

  // Ephemeral async states
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [previewModal, setPreviewModal] = useState<DdlPreviewResult | null>(null);

  // Unified accessors: tab-backed in standalone mode, local-state-backed in modalMode
  const selectedDb = modalMode
    ? (propDatabase ?? activeConn?.database ?? '')
    : (tab?.database ?? activeConn?.database ?? '');
  const selectedSchema = modalMode ? localSelectedSchema : (tab?.schema ?? defaultSchema);
  const selectedTableName = modalMode ? localOriginalSpec.name : (tab?.table ?? '');
  const isNewTable = modalMode ? localIsNewTable : tab?.mode === 'create';
  const originalSpec = modalMode
    ? localOriginalSpec
    : (tab?.originalSpec ?? createEmptyTableSpec(engine, defaultSchema, 'new_table'));
  const draft = modalMode
    ? localDraft
    : (tab?.draft ?? createEmptyTableSpec(engine, defaultSchema, 'new_table'));
  const activeSubTab = modalMode ? localSubTab : (tab?.activeSubTab ?? 'columns');
  const validationErrors = modalMode ? localValidationErrors : (tab?.validationErrors ?? []);
  const errorMsg = modalMode ? localErrorMsg : (tab?.errorMsg ?? null);
  const successMsg = modalMode ? localSuccessMsg : (tab?.successMsg ?? null);
  const customTypeRows = modalMode ? localCustomTypeRows : (tab?.customTypeRows ?? {});
  const fkTargetColsMap = modalMode ? localFkTargetColsMap : (tab?.fkTargetColsMap ?? {});

  const tabId = tab?.id;

  const setDraft = useCallback(
    (updater: TableSpec | ((prev: TableSpec) => TableSpec)) => {
      if (modalMode || !tabId) {
        setLocalDraft(updater);
        return;
      }
      const latest = useAppStore.getState().designerTabs.find((item) => item.id === tabId);
      if (!latest) return;
      const nextDraft = typeof updater === 'function' ? updater(latest.draft) : updater;
      updateDesignerTab(tabId, {
        draft: nextDraft,
        isDirty: !areTableSpecsEqual(nextDraft, latest.originalSpec),
      });
    },
    [modalMode, tabId, updateDesignerTab],
  );

  const setActiveSubTab = useCallback(
    (next: DesignerSubTab) => {
      if (modalMode || !tabId) {
        setLocalSubTab(next);
        return;
      }
      updateDesignerTab(tabId, { activeSubTab: next });
    },
    [modalMode, tabId, updateDesignerTab],
  );

  const setValidationErrors = useCallback(
    (errs: string[]) => {
      if (modalMode || !tabId) {
        setLocalValidationErrors(errs);
        return;
      }
      updateDesignerTab(tabId, { validationErrors: errs });
    },
    [modalMode, tabId, updateDesignerTab],
  );

  const setErrorMsg = useCallback(
    (msg: string | null) => {
      if (modalMode || !tabId) {
        setLocalErrorMsg(msg);
        return;
      }
      updateDesignerTab(tabId, { errorMsg: msg });
    },
    [modalMode, tabId, updateDesignerTab],
  );

  const setSuccessMsg = useCallback(
    (msg: string | null) => {
      if (modalMode || !tabId) {
        setLocalSuccessMsg(msg);
        return;
      }
      updateDesignerTab(tabId, { successMsg: msg });
    },
    [modalMode, tabId, updateDesignerTab],
  );

  const setCustomTypeRows = useCallback(
    (
      updater:
        | Record<number, boolean>
        | ((prev: Record<number, boolean>) => Record<number, boolean>),
    ) => {
      if (modalMode || !tabId) {
        setLocalCustomTypeRows(updater);
        return;
      }
      const latest = useAppStore.getState().designerTabs.find((item) => item.id === tabId);
      if (!latest) return;
      const next = typeof updater === 'function' ? updater(latest.customTypeRows) : updater;
      updateDesignerTab(tabId, { customTypeRows: next });
    },
    [modalMode, tabId, updateDesignerTab],
  );

  const setFkTargetColsMap = useCallback(
    (
      updater:
        | Record<string, string[]>
        | ((prev: Record<string, string[]>) => Record<string, string[]>),
    ) => {
      if (modalMode || !tabId) {
        setLocalFkTargetColsMap(updater);
        return;
      }
      const latest = useAppStore.getState().designerTabs.find((item) => item.id === tabId);
      if (!latest) return;
      const next = typeof updater === 'function' ? updater(latest.fkTargetColsMap) : updater;
      updateDesignerTab(tabId, { fkTargetColsMap: next });
    },
    [modalMode, tabId, updateDesignerTab],
  );

  // Sync from modal initialSpec when opened
  useEffect(() => {
    if (!modalMode || !initialSpec) return;
    setLocalOriginalSpec(cloneTableSpec(initialSpec));
    setLocalDraft(cloneTableSpec(initialSpec));
    setLocalSelectedSchema(initialSpec.schema);
    setLocalIsNewTable(!!propIsNew);
    setLocalValidationErrors([]);
    setLocalErrorMsg(null);
    setLocalSuccessMsg(null);
    setLocalCustomTypeRows({});
  }, [modalMode, initialSpec, propIsNew]);

  // Load table definition once when an edit-mode standalone tab has not been loaded yet
  const tabMode = tab?.mode;
  const tabLoaded = tab?.loaded ?? true;
  const tabTable = tab?.table;
  useEffect(() => {
    if (modalMode || !tabId || tabMode !== 'edit' || tabLoaded || !tabTable || isDisconnected) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    onTabLoadingChange?.(tabId, true);
    updateDesignerTab(tabId, { errorMsg: null, successMsg: null });

    apiClient
      .getTableDetails(effectiveConnId, selectedSchema, tabTable, selectedDb)
      .then((def) => {
        if (cancelled) return;
        setTableDetailCache(effectiveConnId, selectedDb, selectedSchema, tabTable, def);
        const spec = tableDefinitionToSpec(def);
        setLoading(false);
        onTabLoadingChange?.(tabId, false);
        updateDesignerTab(tabId, {
          originalSpec: cloneTableSpec(spec),
          draft: spec,
          loaded: true,
          isDirty: false,
          customTypeRows: {},
          errorMsg: null,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        onTabLoadingChange?.(tabId, false);
        updateDesignerTab(tabId, {
          loaded: true,
          errorMsg: err instanceof Error ? err.message : t('common.error'),
        });
      })
      .finally(() => {
        setLoading(false);
        onTabLoadingChange?.(tabId, false);
      });

    return () => {
      cancelled = true;
      setLoading(false);
      onTabLoadingChange?.(tabId, false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalMode, tabId, tabMode, tabLoaded, tabTable, isDisconnected]);

  // Preload schemas for selected DB in standalone mode
  useEffect(() => {
    if (modalMode || !activeConn || isDisconnected) return;
    const db = selectedDb || activeConn.database;
    if (db && !metadata[activeConn.id]?.schemasByDb[db]) {
      apiClient
        .listSchemas(activeConn.id, db)
        .then((res) => setSchemasCache(activeConn.id, db, res.schemas))
        .catch(() => {
          // ignore silent preload error
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConn?.id, selectedDb, modalMode, isDisconnected]);

  // Preload tables list for current schema in standalone mode
  useEffect(() => {
    if (modalMode || !activeConn || !selectedDb || !selectedSchema || isDisconnected) return;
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
  }, [activeConn?.id, selectedDb, selectedSchema, modalMode, isDisconnected]);

  const connMeta = effectiveConnId ? metadata[effectiveConnId] : undefined;
  const cachedDatabases =
    (effectiveConnId ? databasesByConnection[effectiveConnId] : undefined) ?? connMeta?.databases;
  const databases =
    cachedDatabases ??
    (activeConn
      ? [{ name: activeConn.database, isSystem: false, hasAccess: true, isOwner: false }]
      : selectedDb
        ? [{ name: selectedDb, isSystem: false, hasAccess: true, isOwner: false }]
        : []);
  const loadedSchemas = connMeta?.schemasByDb[selectedDb] ?? [];
  const schemas = loadedSchemas.filter((s) => !s.isSystem);
  const schemaList = schemas.length > 0 ? schemas.map((s) => s.name) : [defaultSchema];
  const tablesInSchema = connMeta?.tablesByDbSchema[dbSchemaKey(selectedDb, selectedSchema)] ?? [];
  const effectiveSchema = isNewTable ? draft.schema.trim() || selectedSchema : selectedSchema;
  const createRestriction = useMemo(
    () =>
      getSchemaCreateRestriction({
        isNewTable,
        database: selectedDb,
        schema: effectiveSchema,
        schemas: loadedSchemas,
        databases: cachedDatabases,
      }),
    [isNewTable, selectedDb, effectiveSchema, loadedSchemas, cachedDatabases],
  );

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
    if (!effectiveConnId || !selectedDb || isDisconnected) return;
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
  }, [draft.foreignKeys, effectiveConnId, selectedDb, isDisconnected]);

  const hasSpecChanges = useMemo(
    () => !areTableSpecsEqual(draft, originalSpec),
    [draft, originalSpec],
  );
  const isDirty = modalMode ? isNewTable || hasSpecChanges : hasSpecChanges;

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
    if (isDisconnected) return;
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
    if (createRestriction.blocked || isDisconnected) return;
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
      const nextSpec = updatedDef ? tableDefinitionToSpec(updatedDef) : cloneTableSpec(draft);

      if (updatedDef) {
        setTableDetailCache(
          effectiveConnId,
          selectedDb,
          updatedDef.schema,
          updatedDef.name,
          updatedDef,
        );
      }

      if (modalMode) {
        setLocalOriginalSpec(cloneTableSpec(nextSpec));
        setLocalDraft(cloneTableSpec(nextSpec));
        setLocalSelectedSchema(nextSpec.schema);
        setLocalIsNewTable(false);
      } else if (tabId) {
        transitionDesignerTab(tabId, nextSpec);
      }

      onApplySuccess?.(nextSpec, result);

      const affectedTables: Array<{ schema?: string; name: string }> = [];
      if (originalSpec.name && !isNewTable) {
        affectedTables.push({ schema: originalSpec.schema, name: originalSpec.name });
      }
      if (updatedDef) {
        affectedTables.push({ schema: updatedDef.schema, name: updatedDef.name });
      } else if (draft.name) {
        affectedTables.push({ schema: draft.schema, name: draft.name });
      }

      notifySchemaChanged({
        connectionId: effectiveConnId,
        database: selectedDb,
        schemas: Array.from(
          new Set([draft.schema, originalSpec.schema, updatedDef?.schema ?? ''].filter(Boolean)),
        ),
        includeTables: true,
        affectedTables,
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

  const subTabs: { id: DesignerSubTab; label: string; icon: React.ReactNode; count?: number }[] = [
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

  const cellInputCls = inputClasses('w-full h-6.5 px-2 py-0.5 font-mono text-xs');
  const cellSelectCls = selectClasses('h-6.5 px-1.5 py-0.5 font-mono text-xs');

  const content = (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text)]">
      {/* Standalone selector bar OR Modal header */}
      {modalMode ? (
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Table2 className="h-4 w-4 text-[var(--text-secondary)]" />
            <h3 className="text-xs font-semibold text-[var(--text)]">
              {isNewTable
                ? t('designer.modalCreateTitle')
                : t('designer.modalEditTitle', { name: `${originalSpec.schema}.${originalSpec.name}` })}
            </h3>
            <Badge tone="neutral" className="font-mono uppercase">
              {engine === 'mssql' ? 'SQL Server' : 'PostgreSQL'}
            </Badge>
          </div>
          {onClose && (
            <Button variant="ghost" size="icon-xs" onClick={onClose}>
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      ) : (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-3 py-1.5 text-xs">
          <span className="font-semibold text-[var(--text-secondary)]">{t('designer.title')}</span>
          <Badge tone="neutral" className="font-mono uppercase">
            {engine === 'mssql' ? 'SQL Server' : 'PostgreSQL'}
          </Badge>

          <div className="h-4 w-px bg-[var(--border)]" />

          <select
            disabled={!isNewTable || isDisconnected}
            value={selectedDb}
            onChange={(e) => {
              const nextDb = e.target.value;
              if (tabId) {
                updateDesignerTab(tabId, { database: nextDb });
              }
            }}
            className={selectClasses('font-mono')}
          >
            {databases.map((db) => (
              <option key={db.name} value={db.name}>
                {db.name}
              </option>
            ))}
          </select>

          <select
            disabled={!isNewTable || isDisconnected}
            value={selectedSchema}
            onChange={(e) => {
              const sc = e.target.value;
              if (tabId) {
                const latest = useAppStore.getState().designerTabs.find((item) => item.id === tabId);
                if (latest) {
                  const nextDraft = isNewTable ? { ...latest.draft, schema: sc } : latest.draft;
                  updateDesignerTab(tabId, {
                    schema: sc,
                    draft: nextDraft,
                    isDirty: !areTableSpecsEqual(nextDraft, latest.originalSpec),
                  });
                }
              }
            }}
            className={selectClasses('font-mono')}
          >
            {schemaList.map((sc) => (
              <option key={sc} value={sc}>
                {sc}
              </option>
            ))}
          </select>

          <select
            disabled={isDisconnected}
            value={isNewTable ? '' : selectedTableName}
            onChange={(e) => {
              const tbl = e.target.value;
              if (!tbl || !effectiveConnId) return;
              openTableDesigner({
                connectionId: effectiveConnId,
                database: selectedDb,
                schema: selectedSchema,
                table: tbl,
                isNew: false,
              });
            }}
            className={selectClasses('max-w-[200px] font-mono')}
          >
            <option value="">{t('designer.selectTablePlaceholder')}</option>
            {tablesInSchema.map((tbl) => (
              <option key={tbl.name} value={tbl.name}>
                {tbl.name}
              </option>
            ))}
          </select>

          <Button
            variant="secondary"
            size="sm"
            disabled={isDisconnected || connections.length === 0}
            onClick={() =>
              openNewDesignerTab({
                connectionId: effectiveConnId || undefined,
                database: selectedDb || undefined,
                schema: selectedSchema || defaultSchema,
              })
            }
          >
            <Plus className="h-3.5 w-3.5" />
            {t('designer.newTable')}
          </Button>

          {(isNewTable || isDirty) && (
            <Badge tone="warning" className="ml-auto">
              {isNewTable ? t('designer.badgeNew') : t('designer.badgeModified')}
            </Badge>
          )}
        </div>
      )}

      {/* Dense Table Identity Bar */}
      <div className="flex shrink-0 flex-wrap items-end gap-3 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-xs">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
            {t('designer.schemaLabel')}
          </span>
          <input
            type="text"
            value={draft.schema}
            disabled={!isNewTable}
            onChange={(e) => setDraft((prev) => ({ ...prev, schema: e.target.value }))}
            className={inputClasses('w-32 font-mono')}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
            {t('designer.tableNameLabel')}
          </span>
          <input
            type="text"
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="students"
            className={inputClasses('w-52 font-mono')}
          />
        </label>

        <label className="flex min-w-[200px] flex-1 flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
            {t('designer.tableCommentLabel')}
          </span>
          <input
            type="text"
            value={draft.comment ?? ''}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, comment: e.target.value || null }))
            }
            placeholder={t('designer.tableCommentPlaceholder')}
            className={inputClasses('w-full')}
          />
        </label>
      </div>

      {/* Flat Sub-Tabs with bottom accent line */}
      <div className="flex h-8 shrink-0 items-stretch gap-0.5 border-b border-[var(--border)] bg-[var(--bg-app)] px-2">
        {subTabs.map((st) => {
          const active = activeSubTab === st.id;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => setActiveSubTab(st.id)}
              className={`inline-flex items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
                active
                  ? 'border-[var(--accent)] text-[var(--text)]'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]'
              }`}
            >
              <span className={active ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}>
                {st.icon}
              </span>
              <span>{st.label}</span>
              <span className="rounded-[var(--radius-sm)] bg-[var(--bg-hover)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                {st.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Banners */}
      {(isDisconnected || createRestriction.blocked || validationErrors.length > 0 || errorMsg || successMsg) && (
        <div className="shrink-0 space-y-1.5 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2">
          {isDisconnected && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-2 text-xs text-[var(--warning)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t('tabs.disconnectedBanner')}</span>
            </div>
          )}
          {createRestriction.blocked && !isDisconnected && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-2 text-xs text-[var(--warning)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {t('designer.noCreatePrivilege', {
                  schema: effectiveSchema,
                  database: selectedDb,
                  ownerSuffix: createRestriction.ownerName
                    ? t('designer.noCreateOwnerSuffix', { owner: createRestriction.ownerName })
                    : '',
                })}
              </span>
            </div>
          )}
          {validationErrors.length > 0 && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-2 text-xs text-[var(--warning)]">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t('designer.validationFailed')}
              </div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {validationErrors.map((msg, i) => (
                  <li key={i}>{msg}</li>
                ))}
              </ul>
            </div>
          )}
          {errorMsg && (
            <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--danger)]">
              <span>{errorMsg}</span>
              <button type="button" onClick={() => setErrorMsg(null)} className="hover:opacity-75">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {successMsg && (
            <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] px-3 py-1.5 text-xs text-[var(--run)]">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {successMsg}
              </span>
              <button type="button" onClick={() => setSuccessMsg(null)} className="hover:opacity-75">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Editable Body */}
      <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] p-3">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            {t('common.loading')}
          </div>
        ) : activeSubTab === 'columns' ? (
          <div className="space-y-2.5">
            <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)]">
              <table className="w-full min-w-[1000px] border-collapse text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  <tr>
                    <th className="w-16 px-2 py-1.5 text-center">#</th>
                    <th className="w-40 px-2 py-1.5">{t('designer.colName')}</th>
                    <th className="w-64 px-2 py-1.5">{t('designer.colType')}</th>
                    <th className="w-10 px-1 py-1.5 text-center" title="Primary Key">PK</th>
                    <th className="w-16 px-1 py-1.5 text-center">NOT NULL</th>
                    <th className="w-36 px-2 py-1.5 text-center">IDENTITY / AUTO</th>
                    <th className="w-10 px-1 py-1.5 text-center" title="Unique">UQ</th>
                    <th className="w-36 px-2 py-1.5">{t('designer.colDefault')}</th>
                    <th className="px-2 py-1.5">{t('designer.colComment')}</th>
                    <th className="w-9 px-1 py-1.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {draft.columns.map((col, idx) => {
                    const parsed = parseDataType(col.dataType, engine);
                    const isCustom = customTypeRows[idx] ?? parsed.isCustom;
                    const opt = catalog.find((o) => o.value === parsed.base);

                    return (
                      <tr key={idx} className="hover:bg-[var(--bg-hover)]">
                        <td className="px-1 py-1 text-center">
                          <div className="inline-flex items-center gap-0.5">
                            <span className="w-4 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                              {idx + 1}
                            </span>
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveColumn(idx, -1)}
                              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-30"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === draft.columns.length - 1}
                              onClick={() => moveColumn(idx, 1)}
                              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-30"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                          </div>
                        </td>

                        <td className="px-1.5 py-1">
                          <input
                            type="text"
                            value={col.name}
                            onChange={(e) => updateColumn(idx, { name: e.target.value })}
                            className={cellInputCls}
                          />
                        </td>

                        <td className="px-1.5 py-1">
                          {isCustom ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={col.dataType}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  const serialFlag =
                                    engine === 'postgres' && isPgSerialType(nextVal);
                                  updateColumn(idx, {
                                    dataType: nextVal,
                                    ...(serialFlag
                                      ? {
                                          isIdentity: true,
                                          identityStrategy: 'serial',
                                          isNullable: false,
                                          defaultValue: null,
                                        }
                                      : {}),
                                  });
                                }}
                                className={cellInputCls}
                              />
                              <Button
                                variant="secondary"
                                size="xs"
                                onClick={() =>
                                  setCustomTypeRows((prev) => ({ ...prev, [idx]: false }))
                                }
                                title={t('designer.backToCatalog')}
                              >
                                List
                              </Button>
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
                                    engine === 'postgres' && isPgSerialType(nextBase);
                                  const patch: Partial<ColumnSpec> = {
                                    dataType: formatted,
                                  };
                                  if (serialFlag) {
                                    patch.isIdentity = true;
                                    patch.identityStrategy = 'serial';
                                    patch.isNullable = false;
                                    patch.defaultValue = null;
                                  } else if (col.isIdentity && !isIntegerLikeType(nextBase)) {
                                    patch.isIdentity = false;
                                    patch.identityStrategy = null;
                                  }
                                  updateColumn(idx, patch);
                                }}
                                className={`${cellSelectCls} min-w-0 flex-1`}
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
                                  className={inputClasses('w-16 h-6.5 px-1.5 font-mono text-xs tabular-nums')}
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
                                    className={inputClasses('w-12 h-6.5 px-1 font-mono text-xs tabular-nums')}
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
                                    className={inputClasses('w-12 h-6.5 px-1 font-mono text-xs tabular-nums')}
                                  />
                                </>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="px-1 py-1 text-center">
                          <input
                            type="checkbox"
                            checked={col.isPrimaryKey}
                            onChange={(e) =>
                              updateColumn(idx, { isPrimaryKey: e.target.checked })
                            }
                            className="h-3.5 w-3.5 rounded-[2px]"
                          />
                        </td>

                        <td className="px-1 py-1 text-center">
                          <input
                            type="checkbox"
                            checked={!col.isNullable || col.isIdentity}
                            disabled={col.isPrimaryKey || col.isIdentity}
                            onChange={(e) =>
                              updateColumn(idx, { isNullable: !e.target.checked })
                            }
                            className="h-3.5 w-3.5 rounded-[2px] disabled:opacity-50"
                          />
                        </td>

                        <td className="px-1.5 py-1">
                          <div className="flex items-center justify-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={col.isIdentity}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                if (checked) {
                                  const strategy: IdentityStrategy =
                                    engine === 'mssql'
                                      ? 'identity'
                                      : isPgSerialType(col.dataType)
                                        ? 'serial'
                                        : 'always';
                                  updateColumn(idx, {
                                    isIdentity: true,
                                    identityStrategy: strategy,
                                    isNullable: false,
                                    defaultValue: null,
                                  });
                                } else {
                                  const baseInt =
                                    engine === 'postgres' ? pgSerialBaseType(col.dataType) : null;
                                  updateColumn(idx, {
                                    isIdentity: false,
                                    identityStrategy: null,
                                    ...(baseInt ? { dataType: baseInt } : {}),
                                  });
                                }
                              }}
                              className="h-3.5 w-3.5 rounded-[2px]"
                            />
                            {col.isIdentity && engine === 'postgres' && (
                              <select
                                value={col.identityStrategy ?? 'always'}
                                onChange={(e) => {
                                  const nextStrategy = e.target.value as IdentityStrategy;
                                  const baseInt = pgSerialBaseType(col.dataType);
                                  updateColumn(idx, {
                                    identityStrategy: nextStrategy,
                                    isNullable: false,
                                    defaultValue: null,
                                    ...(nextStrategy !== 'serial' && baseInt
                                      ? { dataType: baseInt }
                                      : {}),
                                  });
                                }}
                                className={selectClasses('h-6 px-1 text-[10px]')}
                              >
                                <option value="always">ALWAYS</option>
                                <option value="byDefault">BY DEFAULT</option>
                                <option value="serial">SERIAL</option>
                              </select>
                            )}
                          </div>
                        </td>

                        <td className="px-1 py-1 text-center">
                          <input
                            type="checkbox"
                            checked={col.isUnique}
                            onChange={(e) => updateColumn(idx, { isUnique: e.target.checked })}
                            className="h-3.5 w-3.5 rounded-[2px]"
                          />
                        </td>

                        <td className="px-1.5 py-1">
                          <input
                            type="text"
                            disabled={col.isIdentity}
                            value={col.defaultValue ?? ''}
                            onChange={(e) =>
                              updateColumn(idx, { defaultValue: e.target.value || null })
                            }
                            placeholder={col.isIdentity ? 'AUTO' : 'NULL'}
                            className={cellInputCls}
                          />
                        </td>

                        <td className="px-1.5 py-1">
                          <input
                            type="text"
                            value={col.comment ?? ''}
                            onChange={(e) =>
                              updateColumn(idx, { comment: e.target.value || null })
                            }
                            placeholder={t('designer.colCommentPlaceholder')}
                            className={inputClasses('w-full h-6.5 px-2 py-0.5 text-xs')}
                          />
                        </td>

                        <td className="px-1 py-1 text-center">
                          <Button
                            variant="danger-ghost"
                            size="icon-xs"
                            onClick={() => removeColumn(idx)}
                            title={t('common.delete')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between">
              <Button variant="secondary" size="sm" onClick={addColumn}>
                <Plus className="h-3.5 w-3.5" />
                {t('designer.addColumn')}
              </Button>

              {draft.primaryKey.length > 0 && (
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <KeyRound className="h-3.5 w-3.5 text-[var(--pk)]" />
                  <span>PK:</span>
                  <span className="font-mono font-medium text-[var(--text)]">
                    ({draft.primaryKey.join(', ')})
                  </span>
                </div>
              )}
            </div>
          </div>
        ) : activeSubTab === 'fks' ? (
          <div className="space-y-2.5">
            {draft.foreignKeys.length === 0 ? (
              <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] p-6 text-center text-xs text-[var(--text-muted)]">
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
                      className="grid grid-cols-1 gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 text-xs md:grid-cols-12 md:items-end"
                    >
                      <label className="flex flex-col gap-1 md:col-span-3">
                        <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                          className={cellInputCls}
                        />
                      </label>

                      <label className="flex flex-col gap-1 md:col-span-2">
                        <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                          className={cellSelectCls}
                        >
                          <option value="">—</option>
                          {draft.columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1 md:col-span-2">
                        <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                          className={cellSelectCls}
                        >
                          <option value={`${fk.targetSchema}.`}>—</option>
                          {targetTableChoices.map((tc) => (
                            <option key={`${tc.schema}.${tc.name}`} value={`${tc.schema}.${tc.name}`}>
                              {tc.schema}.{tc.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1 md:col-span-2">
                        <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                            className={cellSelectCls}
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
                            className={cellInputCls}
                          />
                        )}
                      </label>

                      <label className="flex flex-col gap-1 md:col-span-1">
                        <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                          className={selectClasses('h-6.5 px-1 text-[11px]')}
                        >
                          {FK_ACTIONS.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1 md:col-span-1">
                        <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                          className={selectClasses('h-6.5 px-1 text-[11px]')}
                        >
                          {FK_ACTIONS.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="flex justify-end md:col-span-1">
                        <Button
                          variant="danger-ghost"
                          size="icon-xs"
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              foreignKeys: prev.foreignKeys.filter((_, i) => i !== idx),
                            }))
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {engine === 'mssql' && (
              <p className="text-[11px] text-[var(--warning)]">
                {t('designer.mssqlRestrictHint')}
              </p>
            )}

            <Button variant="secondary" size="sm" onClick={addForeignKey}>
              <Plus className="h-3.5 w-3.5" />
              {t('designer.addFk')}
            </Button>
          </div>
        ) : activeSubTab === 'indexes' ? (
          <div className="space-y-2.5">
            {draft.indexes.length === 0 ? (
              <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] p-6 text-center text-xs text-[var(--text-muted)]">
                {t('designer.noIndexes')}
              </div>
            ) : (
              <div className="space-y-2">
                {draft.indexes.map((ix, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center gap-3 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 text-xs"
                  >
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                        className={inputClasses('w-52 h-6.5 font-mono')}
                      />
                    </label>

                    <div className="flex min-w-[240px] flex-1 flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                        {t('designer.indexColumns')}
                      </span>
                      <div className="flex flex-wrap gap-1">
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
                              className={`rounded-[var(--radius-sm)] border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                                selected
                                  ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                                  : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                              }`}
                            >
                              {selected ? `${pos + 1}. ` : ''}
                              {c.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <label className="inline-flex cursor-pointer items-center gap-1.5 pt-4 text-xs text-[var(--text-secondary)]">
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
                        className="h-3.5 w-3.5 rounded-[2px]"
                      />
                      <span>UNIQUE</span>
                    </label>

                    <Button
                      variant="danger-ghost"
                      size="icon-xs"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          indexes: prev.indexes.filter((_, i) => i !== idx),
                        }))
                      }
                      className="mt-4"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <Button variant="secondary" size="sm" onClick={addIndex}>
              <Plus className="h-3.5 w-3.5" />
              {t('designer.addIndex')}
            </Button>
          </div>
        ) : (
          <div className="space-y-2.5">
            {draft.checkConstraints.length === 0 ? (
              <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] p-6 text-center text-xs text-[var(--text-muted)]">
                {t('designer.noChecks')}
              </div>
            ) : (
              <div className="space-y-2">
                {draft.checkConstraints.map((ck, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-end gap-2.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 text-xs"
                  >
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                        className={inputClasses('w-56 h-6.5 font-mono')}
                      />
                    </label>

                    <label className="flex min-w-[260px] flex-1 flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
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
                        className={cellInputCls}
                      />
                    </label>

                    <Button
                      variant="danger-ghost"
                      size="icon-xs"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          checkConstraints: prev.checkConstraints.filter((_, i) => i !== idx),
                        }))
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <Button variant="secondary" size="sm" onClick={addCheck}>
              <Plus className="h-3.5 w-3.5" />
              {t('designer.addCheck')}
            </Button>
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-3 py-2">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={!hasSpecChanges || previewLoading || applying}
            onClick={handleDiscard}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('designer.discardChanges')}
          </Button>
          {modalMode && onClose && (
            <Button variant="secondary" size="sm" onClick={onClose}>
              {t('common.cancel')}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={isDisconnected || previewLoading || applying}
            onClick={() => void handlePreviewSql()}
          >
            {previewLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Code2 className="h-3.5 w-3.5" />
            )}
            {t('ddl.previewSql')}
          </Button>

          {modalMode && onSaveDraft && (
            <Button variant="secondary" size="sm" disabled={applying} onClick={handleSaveDraft}>
              <Save className="h-3.5 w-3.5" />
              {t('designer.saveToDiagram')}
            </Button>
          )}

          <Button
            variant="primary"
            size="sm"
            disabled={
              isDisconnected || applying || createRestriction.blocked || (!isNewTable && !hasSpecChanges)
            }
            title={createRestriction.blocked ? t('designer.applyDisabledNoCreate') : undefined}
            onClick={() => void handleApplyToDb()}
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {t('ddl.applyToDb')}
          </Button>
        </div>
      </div>

      {previewModal && (
        <Suspense fallback={null}>
          <DdlPreviewModal
            open={!!previewModal}
            title={t('ddl.previewTitle')}
            preview={previewModal}
            applying={applying}
            allowApply={!createRestriction.blocked && !isDisconnected}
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
      <div
        className="fixed inset-0 z-40 flex items-center justify-center p-4"
        style={{ backgroundColor: 'var(--backdrop)' }}
      >
        <div className="wb-elevated h-[88vh] w-full max-w-6xl overflow-hidden rounded-[var(--radius-lg)]">
          {content}
        </div>
      </div>
    );
  }

  return content;
};

export const TableDesigner: React.FC<TableDesignerProps> = (props) => {
  const {
    locale,
    connections,
    designerTabs,
    activeDesignerTabId,
    setActiveDesignerTabId,
    openNewDesignerTab,
    closeDesignerTab,
    closeOtherDesignerTabs,
    closeAllDesignerTabs,
  } = useAppStore();

  const [loadingByTab, setLoadingByTab] = useState<Record<string, boolean>>({});

  const handleTabLoadingChange = useCallback((tabId: string, isLoading: boolean) => {
    setLoadingByTab((prev) => {
      if (Boolean(prev[tabId]) === isLoading) return prev;
      const next = { ...prev };
      if (isLoading) {
        next[tabId] = true;
      } else {
        delete next[tabId];
      }
      return next;
    });
  }, []);

  if (props.modalMode) {
    return <TableDesignerCore {...props} modalMode />;
  }

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const activeTab: DesignerTab | null =
    designerTabs.find((tab) => tab.id === activeDesignerTabId) ?? designerTabs[0] ?? null;

  const tabItems: WorkspaceTabItem[] = designerTabs.map((tab) => {
    const boundConn = connections.find((c) => c.id === tab.connectionId);
    const connShort = boundConn
      ? `${boundConn.username}@${boundConn.host}`
      : tab.connectionLabel;
    const addr = boundConn
      ? `${boundConn.username}@${boundConn.host}:${boundConn.port}`
      : tab.connectionAddress;
    const schemaName =
      tab.mode === 'create' ? tab.draft.schema.trim() || tab.schema : tab.schema;
    const title = formatDesignerTabTitle(tab, t('designer.newTable'));
    const subtitle =
      tab.mode === 'create'
        ? connShort
          ? `${connShort} · ${tab.database}.${schemaName}`
          : `${tab.database}.${schemaName}`
        : connShort
          ? `${connShort} · ${tab.database}`
          : tab.database;
    const fullTarget =
      tab.mode === 'edit' && tab.table
        ? `${tab.database}.${tab.schema}.${tab.table}`
        : `${tab.database}.${schemaName}`;
    const tooltip = addr ? `${addr} · ${fullTarget}` : fullTarget;

    return {
      id: tab.id,
      title,
      subtitle,
      tooltip,
      icon: tab.mode === 'create' ? <Plus className="h-3 w-3" /> : <Wrench className="h-3 w-3" />,
      isDirty: tab.isDirty,
      disconnected: Boolean(tab.disconnected || !boundConn),
      loading: Boolean(loadingByTab[tab.id]),
    };
  });

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text)]">
      <WorkspaceTabBar
        tabs={tabItems}
        activeTabId={activeTab?.id ?? null}
        locale={locale}
        onSelectTab={setActiveDesignerTabId}
        onCloseTab={closeDesignerTab}
        onCloseOtherTabs={closeOtherDesignerTabs}
        onCloseAllTabs={closeAllDesignerTabs}
        onAddTab={() => openNewDesignerTab()}
        addTabTitle={t('designer.newTableTab')}
        addTabDisabled={connections.length === 0}
      />

      {activeTab ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <TableDesignerCore
            key={activeTab.id}
            modalMode={false}
            tab={activeTab}
            onTabLoadingChange={handleTabLoadingChange}
          />
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center bg-[var(--bg-canvas)] p-8">
          <div className="max-w-md rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-7 text-center">
            <Wrench className="mx-auto mb-2.5 h-6 w-6 text-[var(--text-muted)]" />
            <p className="text-xs text-[var(--text-secondary)]">{t('designer.noTabOpen')}</p>
            <div className="mt-4 flex justify-center">
              <Button
                variant="primary"
                size="sm"
                disabled={connections.length === 0}
                onClick={() => openNewDesignerTab()}
              >
                <Plus className="h-3.5 w-3.5" />
                {t('designer.newTable')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
