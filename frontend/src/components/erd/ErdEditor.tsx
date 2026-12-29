import '@xyflow/react/dist/style.css';
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type NodeChange,
  type OnNodeDrag,
  type Viewport,
} from '@xyflow/react';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Code2,
  Download,
  FileCode2,
  FileJson,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  ListChecks,
  Loader2,
  Maximize2,
  Network,
  Play,
  Plus,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { apiClient, ApiError } from '../../api/client';
import { translate, type TranslationKey } from '../../i18n';
import { dbSchemaKey, useAppStore } from '../../store/useAppStore';
import type {
  DbEngine,
  DdlPreviewResult,
  ForeignKeySpec,
  TableRef,
  TableSpec,
} from '../../types/api';
import {
  areTableSpecsEqual,
  cloneTableSpec,
  createEmptyTableSpec,
  tableDefinitionToSpec,
  tableKey,
} from '../../utils/tableSpec';
import { formatErdTabTitle } from '../../utils/workspaceTabs';
import { Badge, Button, selectClasses } from '../ui';
import { ErrorBoundary } from '../ErrorBoundary';
import { WorkspaceTabBar, type WorkspaceTabItem } from '../WorkspaceTabBar';
import { ErdFkEdge, type ErdFkEdgeType } from './ErdFkEdge';
import { ErdFkModal, type PendingFkConnection } from './ErdFkModal';
import {
  computeAutoLayout,
  downloadDataUrl,
  downloadTextFile,
  exportDiagramJson,
  exportErdToImage,
  parseDiagramJson,
} from './erdLayout';
import {
  ErdTableNode,
  type ErdNodeStatus,
  type ErdTableNodeType,
} from './ErdTableNode';

const DdlPreviewModal = lazy(() =>
  import('../DdlPreviewModal').then((m) => ({ default: m.DdlPreviewModal })),
);
const TableDesigner = lazy(() =>
  import('../TableDesigner').then((m) => ({ default: m.TableDesigner })),
);

// Declared at module scope so React Flow never remounts node/edge renderers on re-render.
const nodeTypes = { erdTable: ErdTableNode };
const edgeTypes = { erdFk: ErdFkEdge };
const FIT_VIEW_OPTIONS = { padding: 0.16 };

const minimapNodeColor = (n: ErdTableNodeType): string => {
  const st = n.data?.status;
  if (st === 'new') return 'var(--run)';
  if (st === 'modified') return 'var(--warning)';
  if (st === 'dropped') return 'var(--danger)';
  return 'var(--erd-minimap-node)';
};

function parseHandleColumn(handleId?: string | null): string | null {
  if (!handleId || !handleId.startsWith('col:')) return null;
  const withoutPrefix = handleId.slice(4);
  if (withoutPrefix.endsWith(':l') || withoutPrefix.endsWith(':r')) {
    return withoutPrefix.slice(0, -2);
  }
  return withoutPrefix;
}

function fkSignature(fk: ForeignKeySpec): string {
  return [
    fk.name,
    fk.sourceColumns.join(','),
    fk.targetSchema,
    fk.targetTable,
    fk.targetColumns.join(','),
    fk.onDelete,
    fk.onUpdate,
  ].join('|');
}

function isColumnUniqueOrSinglePk(spec: TableSpec, colName: string): boolean {
  const col = spec.columns.find((c) => c.name === colName);
  if (!col) return false;
  if (col.isUnique) return true;
  if (spec.primaryKey.length === 1 && spec.primaryKey[0] === colName) return true;
  if (
    spec.uniqueConstraints.some(
      (uq) => uq.columns.length === 1 && uq.columns[0] === colName,
    )
  ) {
    return true;
  }
  if (
    spec.indexes.some(
      (ix) => ix.isUnique && ix.columns.length === 1 && ix.columns[0] === colName,
    )
  ) {
    return true;
  }
  return false;
}

interface ErdCanvasInnerProps {
  tabId: string;
  onTabLoadingChange?: (tabId: string, isLoading: boolean) => void;
}

const ErdCanvasInner: React.FC<ErdCanvasInnerProps> = ({ tabId, onTabLoadingChange }) => {
  // Atomic shallow selector: NEVER subscribes to erdTabs positions/viewport so persisting
  // drag/pan updates never triggers a re-render cycle (prevents React error #185).
  const {
    locale,
    theme,
    connections,
    metadata,
    setSchemasCache,
    setTablesCache,
    setTableDetailCache,
    notifySchemaChanged,
    updateErdTab,
    focusToken,
    tabDisconnected,
  } = useAppStore(
    useShallow((s) => {
      const selfTab = s.erdTabs.find((item) => item.id === tabId);
      return {
        locale: s.locale,
        theme: s.theme,
        connections: s.connections,
        metadata: s.metadata,
        setSchemasCache: s.setSchemasCache,
        setTablesCache: s.setTablesCache,
        setTableDetailCache: s.setTableDetailCache,
        notifySchemaChanged: s.notifySchemaChanged,
        updateErdTab: s.updateErdTab,
        focusToken: selfTab?.focusToken ?? 0,
        tabDisconnected: Boolean(selfTab?.disconnected),
      };
    }),
  );

  const { fitView } = useReactFlow();
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  // Read initial tab snapshot ONCE per mount (ErdEditor keys ReactFlowProvider by activeErdTabId)
  const initialTab = useMemo(
    () => useAppStore.getState().erdTabs.find((item) => item.id === tabId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabId],
  );

  const connId = initialTab?.connectionId ?? '';
  const activeConn = connections.find((c) => c.id === connId) ?? null;
  const isDisconnected = Boolean(tabDisconnected || !activeConn);
  const engine: DbEngine = activeConn?.engine ?? initialTab?.engine ?? 'postgres';
  const defaultSchema = engine === 'mssql' ? 'dbo' : 'public';

  const [selectedDb, setSelectedDb] = useState<string>(
    initialTab?.database || activeConn?.database || '',
  );
  const [selectedSchema, setSelectedSchema] = useState<string>(
    initialTab?.schema || defaultSchema,
  );
  const [fileName, setFileName] = useState<string | undefined>(initialTab?.fileName);
  const [isFullSchema, setIsFullSchema] = useState<boolean>(initialTab?.isFullSchema ?? false);
  const [loadedTables, setLoadedTables] = useState<string[]>(initialTab?.loadedTables ?? []);
  const [originalSpecs, setOriginalSpecs] = useState<Record<string, TableSpec>>(
    initialTab?.originalSpecs ?? {},
  );
  const [workingSpecs, setWorkingSpecs] = useState<Record<string, TableSpec>>(
    initialTab?.workingSpecs ?? {},
  );
  const [droppedTables, setDroppedTables] = useState<TableRef[]>(initialTab?.droppedTables ?? []);
  const [nodePositions, setNodePositions] = useState<Record<string, { x: number; y: number }>>(
    initialTab?.nodePositions ?? {},
  );
  const initialViewport = useMemo<Viewport | undefined>(
    () => initialTab?.viewport,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabId],
  );
  // Ref mirrors nodePositions so structural node updates can read initial coords without depending on drag updates.
  const nodePositionsRef = useRef<Record<string, { x: number; y: number }>>(
    initialTab?.nodePositions ?? {},
  );
  // Incremented ONLY on explicit layout resets (load schema, auto layout, load JSON).
  const [layoutVersion, setLayoutVersion] = useState<number>(0);
  const appliedLayoutVersionRef = useRef<number>(-1);

  const [rfNodes, setRfNodes] = useState<ErdTableNodeType[]>([]);
  const [rfEdges, setRfEdges] = useState<ErdFkEdgeType[]>([]);

  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [layoutDir, setLayoutDir] = useState<'LR' | 'TB'>(initialTab?.layoutDir ?? 'LR');
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Modals / Popovers
  const [selectTablesModal, setSelectTablesModal] = useState(false);
  const [selectedTableFilter, setSelectedTableFilter] = useState<Record<string, boolean>>({});
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [pendingFk, setPendingFk] = useState<PendingFkConnection | null>(null);
  const [designerModal, setDesignerModal] = useState<{
    spec: TableSpec;
    isNew: boolean;
    originalKey?: string;
  } | null>(null);
  const [previewState, setPreviewState] = useState<{
    preview: DdlPreviewResult;
    allowApply: boolean;
    title: string;
    downloadName?: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastHandledFocusTokenRef = useRef<number>(0);
  const loadedTablesRef = useRef<string[]>(loadedTables);
  loadedTablesRef.current = loadedTables;

  const applyNewPositions = useCallback(
    (nextPos: Record<string, { x: number; y: number }>, forceSyncToCanvas = false) => {
      nodePositionsRef.current = nextPos;
      setNodePositions(nextPos);
      if (forceSyncToCanvas) {
        setLayoutVersion((v) => v + 1);
      }
    },
    [],
  );

  const droppedSet = useMemo(
    () => new Set(droppedTables.map((d) => tableKey(d.schema, d.name))),
    [droppedTables],
  );

  // Compute pending diff stats
  const pendingDiffStats = useMemo(() => {
    let created = 0;
    let modified = 0;
    const dropped = droppedTables.length;
    for (const k of loadedTables) {
      if (droppedSet.has(k)) continue;
      const w = workingSpecs[k];
      if (!w) continue;
      const orig = originalSpecs[k];
      if (!orig) created += 1;
      else if (!areTableSpecsEqual(orig, w)) modified += 1;
    }
    return { created, modified, dropped, total: created + modified + dropped };
  }, [loadedTables, workingSpecs, originalSpecs, droppedTables, droppedSet]);

  // Persist tab workspace to store (only fires on committed edits or onNodeDragStop, never during drag)
  useEffect(() => {
    updateErdTab(tabId, {
      database: selectedDb,
      schema: selectedSchema,
      fileName,
      isFullSchema,
      loadedTables,
      originalSpecs,
      workingSpecs,
      droppedTables,
      nodePositions,
      layoutDir,
      isDirty: pendingDiffStats.total > 0,
    });
  }, [
    tabId,
    selectedDb,
    selectedSchema,
    fileName,
    isFullSchema,
    loadedTables,
    originalSpecs,
    workingSpecs,
    droppedTables,
    nodePositions,
    layoutDir,
    pendingDiffStats.total,
    updateErdTab,
  ]);

  // Preload schemas for selected DB
  const hasCachedSchemas = Boolean(connId && selectedDb && metadata[connId]?.schemasByDb[selectedDb]);
  useEffect(() => {
    if (!connId || !selectedDb || hasCachedSchemas || isDisconnected) return;
    apiClient
      .listSchemas(connId, selectedDb)
      .then((res) => setSchemasCache(connId, selectedDb, res.schemas))
      .catch(() => {
        // silent
      });
  }, [connId, selectedDb, hasCachedSchemas, isDisconnected, setSchemasCache]);

  const focusNodeByTableName = useCallback(
    (schemaName: string, tableName: string, availableKeys: string[]): boolean => {
      const targetKeyLower = tableKey(schemaName, tableName).toLowerCase();
      const matched =
        availableKeys.find((k) => k.toLowerCase() === targetKeyLower) ??
        availableKeys.find((k) => k.toLowerCase().endsWith(`.${tableName.toLowerCase()}`));
      if (!matched) return false;
      setRfNodes((prev) =>
        prev.map((n) => ({
          ...n,
          selected: n.id === matched,
        })),
      );
      setTimeout(() => {
        void fitView({
          nodes: [{ id: matched }],
          padding: 0.45,
          duration: 280,
          maxZoom: 1.15,
        });
      }, 90);
      return true;
    },
    [fitView],
  );

  const handleLoadSchema = useCallback(
    async (
      dbToLoad: string,
      schemaToLoad: string,
      subset?: string[],
      focusTableName?: string,
    ) => {
      if (!connId || !schemaToLoad || isDisconnected) return;
      setLoading(true);
      onTabLoadingChange?.(tabId, true);
      setErrorMsg(null);
      setSuccessMsg(null);
      setHoveredEdgeId(null);
      setSelectedEdgeId(null);
      try {
        const res = await apiClient.fetchSchemaErd(connId, schemaToLoad, dbToLoad || undefined);
        const filtered = subset
          ? res.tables.filter((tbl) => subset.includes(tbl.name))
          : res.tables;

        setTablesCache(
          connId,
          dbToLoad,
          schemaToLoad,
          res.tables.map((tbl) => ({
            schema: tbl.schema,
            name: tbl.name,
            tableType: 'BASE TABLE',
          })),
        );

        const nextOrig: Record<string, TableSpec> = {};
        const nextWork: Record<string, TableSpec> = {};
        const nextKeys: string[] = [];

        for (const def of filtered) {
          setTableDetailCache(connId, dbToLoad, def.schema, def.name, def);
          const spec = tableDefinitionToSpec(def);
          const k = tableKey(spec.schema, spec.name);
          nextOrig[k] = cloneTableSpec(spec);
          nextWork[k] = cloneTableSpec(spec);
          nextKeys.push(k);
        }

        // Compute clean auto-layout immediately
        const tempNodes: ErdTableNodeType[] = nextKeys.map((k, idx) => ({
          id: k,
          type: 'erdTable',
          position: { x: (idx % 4) * 340, y: Math.floor(idx / 4) * 260 },
          data: {
            tableKey: k,
            spec: nextWork[k],
            status: 'clean',
            fkSourceColumns: [],
            highlightedColumns: [],
            isHighlighted: false,
            labels: {
              newBadge: '',
              modifiedBadge: '',
              droppedBadge: '',
              editTooltip: '',
              dropTooltip: '',
              restoreTooltip: '',
              hideTooltip: '',
              notNullTitle: '',
              pkTitle: '',
              fkTitle: '',
              dragHint: '',
            },
            onEdit: () => {},
            onToggleDrop: () => {},
            onHideFromCanvas: () => {},
          },
        }));

        const tempEdges: ErdFkEdgeType[] = [];
        for (const k of nextKeys) {
          const sp = nextWork[k];
          for (const fk of sp.foreignKeys) {
            const tgtKey = tableKey(fk.targetSchema, fk.targetTable);
            if (nextWork[tgtKey]) {
              tempEdges.push({
                id: `${k}:${fk.name}`,
                type: 'erdFk',
                source: k,
                target: tgtKey,
                data: {
                  fkName: fk.name,
                  sourceTableKey: k,
                  sourceColumn: fk.sourceColumns[0] ?? '',
                  targetTableKey: tgtKey,
                  targetColumn: fk.targetColumns[0] ?? '',
                  cardinality: '1:N',
                  onDelete: fk.onDelete,
                  onUpdate: fk.onUpdate,
                  status: 'clean',
                  isHovered: false,
                  labels: { deleteFk: '', undoDeleteFk: '', addedBadge: '', deletedBadge: '' },
                  onHover: () => {},
                  onSelect: () => {},
                  onDeleteFk: () => {},
                  onRestoreFk: () => {},
                },
              });
            }
          }
        }

        const layoutPositions = computeAutoLayout(tempNodes, tempEdges, layoutDir);
        setSelectedDb(dbToLoad);
        setSelectedSchema(schemaToLoad);
        setFileName(undefined);
        setIsFullSchema(!subset);
        setOriginalSpecs(nextOrig);
        setWorkingSpecs(nextWork);
        setLoadedTables(nextKeys);
        setDroppedTables([]);
        applyNewPositions(layoutPositions, true);

        if (focusTableName) {
          setTimeout(() => {
            const focused = focusNodeByTableName(schemaToLoad, focusTableName, nextKeys);
            if (!focused) {
              void fitView({ padding: 0.16, duration: 250 });
            }
          }, 100);
        } else {
          setTimeout(() => {
            void fitView({ padding: 0.16, duration: 250 });
          }, 80);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : t('common.error'));
      } finally {
        setLoading(false);
        onTabLoadingChange?.(tabId, false);
      }
    },
    [
      connId,
      isDisconnected,
      layoutDir,
      fitView,
      focusNodeByTableName,
      onTabLoadingChange,
      tabId,
      setTablesCache,
      setTableDetailCache,
      applyNewPositions,
      t,
    ],
  );

  // Auto-load schema on first mount when opened from Object Explorer
  useEffect(() => {
    if (!initialTab?.needsAutoLoad || isDisconnected) return;
    updateErdTab(tabId, { needsAutoLoad: false });
    if (initialTab.focusToken > 0) {
      lastHandledFocusTokenRef.current = initialTab.focusToken;
    }
    void handleLoadSchema(
      initialTab.database,
      initialTab.schema,
      undefined,
      initialTab.focusTable,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  // Focus/center a specific table when "Open on ER Diagram" is triggered for an already-open tab
  useEffect(() => {
    if (!focusToken || focusToken === lastHandledFocusTokenRef.current) return;
    lastHandledFocusTokenRef.current = focusToken;
    const latestTab = useAppStore.getState().erdTabs.find((item) => item.id === tabId);
    const targetTable = latestTab?.focusTable;
    if (!targetTable) return;
    const focused = focusNodeByTableName(
      selectedSchema,
      targetTable,
      loadedTablesRef.current,
    );
    if (!focused && !isDisconnected) {
      void handleLoadSchema(selectedDb, selectedSchema, undefined, targetTable);
    }
  }, [focusToken, tabId, selectedDb, selectedSchema, isDisconnected, focusNodeByTableName, handleLoadSchema]);

  const handleDeleteFkEdge = useCallback((edgeId: string) => {
    const rest = edgeId.replace(/^fk:/, '');
    const sep = rest.indexOf(':');
    if (sep < 0) return;
    const srcKey = rest.slice(0, sep);
    const fkName = rest.slice(sep + 1);

    setWorkingSpecs((prev) => {
      const sp = prev[srcKey];
      if (!sp) return prev;
      return {
        ...prev,
        [srcKey]: {
          ...sp,
          foreignKeys: sp.foreignKeys.filter((fk) => fk.name !== fkName),
        },
      };
    });
    setHoveredEdgeId((prev) => (prev === edgeId ? null : prev));
    setSelectedEdgeId((prev) => (prev === edgeId ? null : prev));
  }, []);

  const originalSpecsRef = useRef(originalSpecs);
  originalSpecsRef.current = originalSpecs;
  const workingSpecsRef = useRef(workingSpecs);
  workingSpecsRef.current = workingSpecs;

  const handleRestoreFkEdge = useCallback((edgeId: string) => {
    const rest = edgeId.replace(/^fk-del:/, '');
    const sep = rest.indexOf(':');
    if (sep < 0) return;
    const srcKey = rest.slice(0, sep);
    const fkName = rest.slice(sep + 1);

    const origFk = originalSpecsRef.current[srcKey]?.foreignKeys.find((f) => f.name === fkName);
    if (!origFk) return;

    setWorkingSpecs((prev) => {
      const sp = prev[srcKey];
      if (!sp || sp.foreignKeys.some((f) => f.name === fkName)) return prev;
      return {
        ...prev,
        [srcKey]: {
          ...sp,
          foreignKeys: [...sp.foreignKeys, { ...origFk }],
        },
      };
    });
  }, []);

  const handleSelectEdge = useCallback((edgeId: string) => {
    setSelectedEdgeId(edgeId);
  }, []);

  const handleEditNode = useCallback((key: string) => {
    const sp = workingSpecsRef.current[key];
    if (!sp) return;
    const isNew = !originalSpecsRef.current[key];
    setDesignerModal({
      spec: cloneTableSpec(sp),
      isNew,
      originalKey: key,
    });
  }, []);

  const handleToggleDropNode = useCallback((key: string) => {
    const sp = workingSpecsRef.current[key];
    if (!sp) return;
    const orig = originalSpecsRef.current[key];
    if (!orig) {
      // Brand-new unsaved table: remove completely
      setLoadedTables((prev) => prev.filter((k) => k !== key));
      setWorkingSpecs((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setNodePositions((prev) => {
        const next = { ...prev };
        delete next[key];
        nodePositionsRef.current = next;
        return next;
      });
      return;
    }

    const refSchema = orig.originalSchema ?? orig.schema;
    const refName = orig.originalName ?? orig.name;
    setDroppedTables((prev) => {
      const exists = prev.some((d) => d.schema === refSchema && d.name === refName);
      if (exists) {
        return prev.filter((d) => !(d.schema === refSchema && d.name === refName));
      }
      return [...prev, { schema: refSchema, name: refName }];
    });
  }, []);

  const handleHideNode = useCallback((key: string) => {
    setLoadedTables((prev) => prev.filter((k) => k !== key));
    setIsFullSchema(false);
  }, []);

  // Build FK edges (including pending added and deleted edges) with elevated zIndex on selected/hovered
  const derivedEdges = useMemo(() => {
    const out: ErdFkEdgeType[] = [];
    const loadedSet = new Set(loadedTables);

    const resolveCurrentKeyForOrig = (origRefSchema: string, origRefName: string): string => {
      const direct = tableKey(origRefSchema, origRefName);
      if (loadedSet.has(direct)) return direct;
      for (const k of loadedTables) {
        const sp = workingSpecs[k];
        if (sp?.originalSchema === origRefSchema && sp?.originalName === origRefName) {
          return k;
        }
      }
      return direct;
    };

    const fkLabels = {
      deleteFk: t('erd.deleteFk'),
      undoDeleteFk: t('erd.undoDeleteFk'),
      addedBadge: t('erd.badgeAdded'),
      deletedBadge: t('erd.badgeDeleted'),
    };

    for (const k of loadedTables) {
      const spec = workingSpecs[k];
      if (!spec) continue;
      const orig = originalSpecs[k];
      const origSigSet = new Set((orig?.foreignKeys ?? []).map(fkSignature));
      const workSigSet = new Set(spec.foreignKeys.map(fkSignature));

      // Active & added FKs
      for (const fk of spec.foreignKeys) {
        const tgtKey = resolveCurrentKeyForOrig(fk.targetSchema, fk.targetTable);
        if (!loadedSet.has(tgtKey)) continue;
        const srcCol = fk.sourceColumns[0] ?? '';
        const tgtCol = fk.targetColumns[0] ?? '';
        const edgeId = `fk:${k}:${fk.name}`;
        const status = orig && origSigSet.has(fkSignature(fk)) ? 'clean' : 'added';
        const cardinality: '1:1' | '1:N' = isColumnUniqueOrSinglePk(spec, srcCol) ? '1:1' : '1:N';
        const isHovered = hoveredEdgeId === edgeId;
        const isSelected = selectedEdgeId === edgeId;

        out.push({
          id: edgeId,
          type: 'erdFk',
          source: k,
          target: tgtKey,
          sourceHandle: `col:${srcCol}:r`,
          targetHandle: `col:${tgtCol}:l`,
          selected: isSelected,
          zIndex: isSelected || isHovered ? 1000 : 0,
          data: {
            fkName: fk.name,
            sourceTableKey: k,
            sourceColumn: srcCol,
            targetTableKey: tgtKey,
            targetColumn: tgtCol,
            cardinality,
            onDelete: fk.onDelete,
            onUpdate: fk.onUpdate,
            status,
            isHovered,
            labels: fkLabels,
            onHover: setHoveredEdgeId,
            onSelect: handleSelectEdge,
            onDeleteFk: handleDeleteFkEdge,
            onRestoreFk: handleRestoreFkEdge,
          },
        });
      }

      // Deleted FKs (existed in originalSpecs, missing from workingSpecs)
      if (orig) {
        for (const oldFk of orig.foreignKeys) {
          if (workSigSet.has(fkSignature(oldFk))) continue;
          const tgtKey = resolveCurrentKeyForOrig(oldFk.targetSchema, oldFk.targetTable);
          if (!loadedSet.has(tgtKey)) continue;
          const srcCol = oldFk.sourceColumns[0] ?? '';
          const tgtCol = oldFk.targetColumns[0] ?? '';
          const edgeId = `fk-del:${k}:${oldFk.name}`;
          const cardinality: '1:1' | '1:N' = isColumnUniqueOrSinglePk(orig, srcCol) ? '1:1' : '1:N';
          const isHovered = hoveredEdgeId === edgeId;
          const isSelected = selectedEdgeId === edgeId;

          out.push({
            id: edgeId,
            type: 'erdFk',
            source: k,
            target: tgtKey,
            sourceHandle: `col:${srcCol}:r`,
            targetHandle: `col:${tgtCol}:l`,
            selected: isSelected,
            zIndex: isSelected || isHovered ? 1000 : 0,
            data: {
              fkName: oldFk.name,
              sourceTableKey: k,
              sourceColumn: srcCol,
              targetTableKey: tgtKey,
              targetColumn: tgtCol,
              cardinality,
              onDelete: oldFk.onDelete,
              onUpdate: oldFk.onUpdate,
              status: 'deleted',
              isHovered,
              labels: fkLabels,
              onHover: setHoveredEdgeId,
              onSelect: handleSelectEdge,
              onDeleteFk: handleDeleteFkEdge,
              onRestoreFk: handleRestoreFkEdge,
            },
          });
        }
      }
    }

    return out;
  }, [
    loadedTables,
    workingSpecs,
    originalSpecs,
    hoveredEdgeId,
    selectedEdgeId,
    t,
    handleSelectEdge,
    handleDeleteFkEdge,
    handleRestoreFkEdge,
  ]);

  useEffect(() => {
    setRfEdges(derivedEdges);
  }, [derivedEdges]);

  const activeHighlightEdgeId = hoveredEdgeId ?? selectedEdgeId;

  // Synchronize structural table changes & highlights into rfNodes while preserving live React Flow
  // positions/measurements during drags (never depends on nodePositions or rfNodes!).
  useEffect(() => {
    const forceLayout = appliedLayoutVersionRef.current !== layoutVersion;
    appliedLayoutVersionRef.current = layoutVersion;

    const activeEdge = activeHighlightEdgeId
      ? derivedEdges.find((e) => e.id === activeHighlightEdgeId)
      : undefined;

    const nodeLabels = {
      newBadge: t('designer.badgeNew'),
      modifiedBadge: t('designer.badgeModified'),
      droppedBadge: t('erd.badgeDrop'),
      editTooltip: t('erd.editTable'),
      dropTooltip: t('erd.dropTable'),
      restoreTooltip: t('erd.restoreTable'),
      hideTooltip: t('erd.hideTable'),
      notNullTitle: 'NOT NULL',
      pkTitle: 'Primary Key',
      fkTitle: 'Foreign Key',
      dragHint: t('erd.dragHandleHint'),
    };

    const positionsSnapshot = nodePositionsRef.current;

    setRfNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]));
      const next: ErdTableNodeType[] = [];

      loadedTables.forEach((k, idx) => {
        const spec = workingSpecs[k];
        if (!spec) return;

        const orig = originalSpecs[k];
        const origKey = orig
          ? tableKey(orig.originalSchema ?? orig.schema, orig.originalName ?? orig.name)
          : k;
        const isDropped = droppedSet.has(k) || droppedSet.has(origKey);

        const status: ErdNodeStatus = isDropped
          ? 'dropped'
          : !orig
            ? 'new'
            : areTableSpecsEqual(orig, spec)
              ? 'clean'
              : 'modified';

        const fkSourceColumns = spec.foreignKeys.flatMap((fk) => fk.sourceColumns);
        const highlightedColumns: string[] = [];
        let isHighlighted = false;
        if (activeEdge?.data) {
          if (activeEdge.data.sourceTableKey === k) {
            isHighlighted = true;
            highlightedColumns.push(activeEdge.data.sourceColumn);
          }
          if (activeEdge.data.targetTableKey === k) {
            isHighlighted = true;
            highlightedColumns.push(activeEdge.data.targetColumn);
          }
        }

        const existing = prevMap.get(k);
        const fallbackPos = positionsSnapshot[k] ?? {
          x: (idx % 4) * 340,
          y: Math.floor(idx / 4) * 260,
        };

        const data: ErdTableNodeType['data'] = {
          tableKey: k,
          spec,
          status,
          fkSourceColumns,
          highlightedColumns,
          isHighlighted,
          labels: nodeLabels,
          onEdit: handleEditNode,
          onToggleDrop: handleToggleDropNode,
          onHideFromCanvas: handleHideNode,
        };

        if (existing && !forceLayout) {
          next.push({
            ...existing,
            data,
          });
        } else {
          next.push({
            ...(existing ? { measured: existing.measured, selected: existing.selected } : {}),
            id: k,
            type: 'erdTable',
            position: fallbackPos,
            data,
          });
        }
      });

      return next;
    });
  }, [
    loadedTables,
    workingSpecs,
    originalSpecs,
    droppedSet,
    activeHighlightEdgeId,
    derivedEdges,
    layoutVersion,
    t,
    handleEditNode,
    handleToggleDropNode,
    handleHideNode,
  ]);

  // Apply React Flow changes directly without mutating Zustand or rebuilding nodes on every drag tick.
  const handleNodesChange = useCallback((changes: NodeChange<ErdTableNodeType>[]) => {
    setRfNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  // Commit final coordinates to local/store state ONLY after dragging finishes.
  const handleNodeDragStop: OnNodeDrag<ErdTableNodeType> = useCallback(
    (_event, _node, draggedNodes) => {
      if (!draggedNodes || draggedNodes.length === 0) return;
      setNodePositions((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const n of draggedNodes) {
          const nx = Math.round(n.position.x);
          const ny = Math.round(n.position.y);
          const old = prev[n.id];
          if (!old || old.x !== nx || old.y !== ny) {
            next[n.id] = { x: nx, y: ny };
            changed = true;
          }
        }
        if (changed) {
          nodePositionsRef.current = next;
          return next;
        }
        return prev;
      });
    },
    [],
  );

  const handleEdgesChange = useCallback((changes: EdgeChange<ErdFkEdgeType>[]) => {
    setRfEdges((eds) => applyEdgeChanges(changes, eds));
    for (const ch of changes) {
      if (ch.type === 'select') {
        if (ch.selected) {
          setSelectedEdgeId(ch.id);
        } else {
          setSelectedEdgeId((prev) => (prev === ch.id ? null : prev));
        }
      }
    }
  }, []);

  const handleEdgeClick = useCallback((_event: React.MouseEvent, edge: ErdFkEdgeType) => {
    setSelectedEdgeId(edge.id);
  }, []);

  const handlePaneClick = useCallback(() => {
    setSelectedEdgeId(null);
    setHoveredEdgeId(null);
  }, []);

  const handleNodeClick = useCallback(() => {
    setSelectedEdgeId(null);
  }, []);

  const handleConnect = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target) return;
    const srcCol = parseHandleColumn(conn.sourceHandle);
    const tgtCol = parseHandleColumn(conn.targetHandle);
    if (!srcCol || !tgtCol) return;
    if (conn.source === conn.target && srcCol === tgtCol) return;

    const srcSpec = workingSpecsRef.current[conn.source];
    const tgtSpec = workingSpecsRef.current[conn.target];
    if (!srcSpec || !tgtSpec) return;

    setPendingFk({
      sourceTable: srcSpec,
      sourceColumn: srcCol,
      targetTable: tgtSpec,
      targetColumn: tgtCol,
    });
  }, []);

  const handleConfirmFk = (sourceTableKey: string, fk: ForeignKeySpec) => {
    setWorkingSpecs((prev) => {
      const sp = prev[sourceTableKey];
      if (!sp) return prev;
      return {
        ...prev,
        [sourceTableKey]: {
          ...sp,
          foreignKeys: [...sp.foreignKeys, fk],
        },
      };
    });
    setPendingFk(null);
  };

  const handleAutoLayout = (dir: 'LR' | 'TB' = layoutDir) => {
    setLayoutDir(dir);
    const nextPos = computeAutoLayout(rfNodes, rfEdges, dir);
    applyNewPositions(nextPos, true);
    setTimeout(() => {
      void fitView({ padding: 0.16, duration: 280 });
    }, 60);
  };

  const handleAddTableClick = () => {
    let idx = 1;
    let name = 'new_table';
    while (workingSpecs[tableKey(selectedSchema || defaultSchema, name)]) {
      idx += 1;
      name = `new_table_${idx}`;
    }
    setDesignerModal({
      spec: createEmptyTableSpec(engine, selectedSchema || defaultSchema, name),
      isNew: true,
    });
  };

  const handleSaveTableDraft = (updatedSpec: TableSpec) => {
    const newKey = tableKey(updatedSpec.schema, updatedSpec.name);
    const oldKey = designerModal?.originalKey;

    setWorkingSpecs((prev) => {
      const next = { ...prev };
      if (oldKey && oldKey !== newKey) {
        delete next[oldKey];
      }
      next[newKey] = cloneTableSpec(updatedSpec);
      return next;
    });

    if (oldKey && oldKey !== newKey) {
      setOriginalSpecs((prev) => {
        if (!prev[oldKey]) return prev;
        const next = { ...prev };
        next[newKey] = next[oldKey];
        delete next[oldKey];
        return next;
      });
      setLoadedTables((prev) => prev.map((k) => (k === oldKey ? newKey : k)));
      setNodePositions((prev) => {
        const next = { ...prev };
        next[newKey] = next[oldKey] ?? { x: 80, y: 80 };
        delete next[oldKey];
        nodePositionsRef.current = next;
        return next;
      });
    } else if (!loadedTables.includes(newKey)) {
      setLoadedTables((prev) => [...prev, newKey]);
      setNodePositions((prev) => {
        const next = {
          ...prev,
          [newKey]: {
            x: 80 + (loadedTables.length % 4) * 320,
            y: 80 + Math.floor(loadedTables.length / 4) * 260,
          },
        };
        nodePositionsRef.current = next;
        return next;
      });
    }

    setDesignerModal(null);
  };

  const buildDdlPayload = (fullCreateScript = false) => {
    const activeSpecs = loadedTables
      .filter((k) => !droppedSet.has(k))
      .map((k) => workingSpecs[k])
      .filter((sp): sp is TableSpec => !!sp);

    return {
      connectionId: connId,
      database: selectedDb || undefined,
      tables: activeSpecs,
      droppedTables: fullCreateScript ? [] : droppedTables,
      fullCreateScript,
    };
  };

  const formatErr = (err: unknown) => {
    if (err instanceof ApiError) {
      return err.detail ? `${err.message} (${err.detail})` : err.message;
    }
    return err instanceof Error ? err.message : t('common.error');
  };

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
      updateErdTab(tabId, {
        viewport: {
          x: Math.round(viewport.x * 100) / 100,
          y: Math.round(viewport.y * 100) / 100,
          zoom: Math.round(viewport.zoom * 1000) / 1000,
        },
      });
    },
    [tabId, updateErdTab],
  );

  const handlePreviewDiagramSql = async () => {
    if (!connId || isDisconnected) return;
    setPreviewLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const preview = await apiClient.previewDdl(buildDdlPayload(false));
      setPreviewState({
        preview,
        allowApply: true,
        title: t('erd.previewTitle'),
        downloadName: `${selectedSchema || 'diagram'}_migration.sql`,
      });
    } catch (err) {
      setErrorMsg(formatErr(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleExportFullSql = async () => {
    setExportMenuOpen(false);
    if (!connId || isDisconnected || loadedTables.length === 0) return;
    setPreviewLoading(true);
    setErrorMsg(null);
    try {
      const preview = await apiClient.previewDdl(buildDdlPayload(true));
      setPreviewState({
        preview,
        allowApply: false,
        title: t('erd.exportSqlTitle'),
        downloadName: `${selectedSchema || 'diagram'}_schema.sql`,
      });
    } catch (err) {
      setErrorMsg(formatErr(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleApplyDiagramChanges = async () => {
    if (!connId || isDisconnected) return;
    setApplying(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const result = await apiClient.applyDdl(buildDdlPayload(false));
      const droppedKeySet = new Set(droppedTables.map((d) => tableKey(d.schema, d.name)));

      const nextOrig: Record<string, TableSpec> = {};
      const nextWork: Record<string, TableSpec> = {};
      const nextKeys: string[] = [];

      for (const def of result.updatedTables) {
        setTableDetailCache(connId, selectedDb, def.schema, def.name, def);
        const sp = tableDefinitionToSpec(def);
        const k = tableKey(sp.schema, sp.name);
        if (droppedKeySet.has(k)) continue;
        nextOrig[k] = cloneTableSpec(sp);
        nextWork[k] = cloneTableSpec(sp);
        nextKeys.push(k);
      }

      setOriginalSpecs(nextOrig);
      setWorkingSpecs(nextWork);
      setLoadedTables(nextKeys);
      setDroppedTables([]);
      setPreviewState(null);

      const affectedSchemasSet = new Set<string>();
      const affectedTables: Array<{ schema?: string; name: string }> = [];
      if (selectedSchema) affectedSchemasSet.add(selectedSchema);
      for (const def of result.updatedTables) {
        if (def.schema) affectedSchemasSet.add(def.schema);
        affectedTables.push({ schema: def.schema, name: def.name });
      }
      for (const d of droppedTables) {
        if (d.schema) affectedSchemasSet.add(d.schema);
        affectedTables.push({ schema: d.schema, name: d.name });
      }
      for (const sp of Object.values(workingSpecs)) {
        if (sp.originalSchema && sp.originalSchema !== sp.schema) {
          affectedSchemasSet.add(sp.originalSchema);
        }
        if (sp.originalName && sp.originalName !== sp.name) {
          affectedTables.push({
            schema: sp.originalSchema ?? sp.schema,
            name: sp.originalName,
          });
        }
      }

      notifySchemaChanged({
        connectionId: connId,
        database: selectedDb,
        schemas: Array.from(affectedSchemasSet),
        includeTables: true,
        affectedTables,
      });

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

  const handleDiscardChanges = () => {
    const nextWork: Record<string, TableSpec> = {};
    const nextKeys: string[] = [];
    for (const [k, orig] of Object.entries(originalSpecs)) {
      nextWork[k] = cloneTableSpec(orig);
      nextKeys.push(k);
    }
    setWorkingSpecs(nextWork);
    setLoadedTables(nextKeys);
    setDroppedTables([]);
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const handleSaveJson = () => {
    const content = exportDiagramJson({
      engine,
      database: selectedDb,
      schema: selectedSchema,
      loadedTables,
      originalSpecs,
      workingSpecs,
      droppedTables,
      nodePositions,
    });
    downloadTextFile(
      content,
      `${selectedSchema || 'diagram'}_erd.json`,
      'application/json;charset=utf-8',
    );
  };

  const handleLoadJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const doc = parseDiagramJson(text);
      if (doc.database) setSelectedDb(doc.database);
      if (doc.schema) setSelectedSchema(doc.schema);
      setFileName(file.name);
      setIsFullSchema(false);
      setLoadedTables(doc.loadedTables);
      setOriginalSpecs(doc.originalSpecs);
      setWorkingSpecs(doc.workingSpecs);
      setDroppedTables(doc.droppedTables);
      applyNewPositions(doc.nodePositions, true);
      setSuccessMsg(t('erd.jsonLoaded', { count: doc.loadedTables.length }));
      setTimeout(() => {
        void fitView({ padding: 0.16, duration: 250 });
      }, 80);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('erd.jsonLoadError'));
    }
  };

  const handleExportImage = async (format: 'png' | 'svg') => {
    setExportMenuOpen(false);
    setErrorMsg(null);
    try {
      const dataUrl = await exportErdToImage(rfNodes, format, theme === 'dark');
      downloadDataUrl(dataUrl, `${selectedSchema || 'diagram'}_erd.${format}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('common.error'));
    }
  };

  const openSelectTablesPicker = async () => {
    if (!connId || !selectedSchema || isDisconnected) return;
    const dsKey = dbSchemaKey(selectedDb, selectedSchema);
    let tables = metadata[connId]?.tablesByDbSchema[dsKey];
    if (!tables) {
      try {
        const res = await apiClient.listTables(connId, selectedSchema, selectedDb);
        setTablesCache(connId, selectedDb, selectedSchema, res.tables);
        tables = res.tables;
      } catch (err) {
        setErrorMsg(formatErr(err));
        return;
      }
    }
    const init: Record<string, boolean> = {};
    for (const tbl of tables) {
      init[tbl.name] =
        loadedTables.length === 0 || loadedTables.includes(tableKey(tbl.schema, tbl.name));
    }
    setSelectedTableFilter(init);
    setSelectTablesModal(true);
  };

  const connMeta = connId ? metadata[connId] : undefined;
  const databases = useMemo(() => {
    const raw = connMeta?.databases;
    if (raw && raw.length > 0) {
      const accessible = raw.filter((d) => d.hasAccess === true);
      return accessible.length > 0 ? accessible : raw.filter((d) => d.hasAccess !== false);
    }
    return activeConn
      ? [{ name: activeConn.database, isSystem: false, hasAccess: true, isOwner: false }]
      : [];
  }, [connMeta?.databases, activeConn]);
  const schemas = (connMeta?.schemasByDb[selectedDb] ?? []).filter((s) => !s.isSystem);
  const schemaList = schemas.length > 0 ? schemas.map((s) => s.name) : [defaultSchema];
  const availableSchemaTables =
    connMeta?.tablesByDbSchema[dbSchemaKey(selectedDb, selectedSchema)] ?? [];

  const isCanvasEmpty = loadedTables.length === 0;
  const hasPendingDiff = pendingDiffStats.total > 0;

  return (
    <div className="relative flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text)]">
      {/* Top Toolbar — calm workbench hierarchy, single primary CTA */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-2.5 py-1.5 text-xs">
        {/* Schema Loading Group */}
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            disabled={isDisconnected}
            value={selectedDb}
            onChange={(e) => setSelectedDb(e.target.value)}
            className={selectClasses('font-mono')}
          >
            {databases.map((db) => (
              <option key={db.name} value={db.name}>
                {db.name}
              </option>
            ))}
          </select>

          <select
            disabled={isDisconnected}
            value={selectedSchema}
            onChange={(e) => setSelectedSchema(e.target.value)}
            className={selectClasses('font-mono')}
          >
            {schemaList.map((sc) => (
              <option key={sc} value={sc}>
                {sc}
              </option>
            ))}
          </select>

          <Button
            variant={isCanvasEmpty ? 'primary' : 'secondary'}
            size="sm"
            disabled={loading || !connId || isDisconnected}
            onClick={() => void handleLoadSchema(selectedDb, selectedSchema)}
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Layers className="h-3.5 w-3.5" />
            )}
            {t('erd.loadSchema')}
          </Button>

          <Button
            variant="secondary"
            size="sm"
            disabled={loading || !connId || isDisconnected}
            onClick={() => void openSelectTablesPicker()}
          >
            <ListChecks className="h-3.5 w-3.5" />
            {t('erd.selectTables')}
          </Button>

          <Button
            variant="secondary"
            size="sm"
            disabled={!connId || isDisconnected}
            onClick={handleAddTableClick}
          >
            <Plus className="h-3.5 w-3.5" />
            {t('erd.addTable')}
          </Button>
        </div>

        {/* Layout, Diff Actions, Save & Export */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            disabled={rfNodes.length === 0}
            onClick={() => handleAutoLayout(layoutDir)}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            {t('erd.autoLayout')}
          </Button>

          <Button
            variant="ghost"
            size="xs"
            disabled={rfNodes.length === 0}
            onClick={() => handleAutoLayout(layoutDir === 'LR' ? 'TB' : 'LR')}
            title={t('erd.toggleDirection')}
            className="h-7 font-mono text-[10px]"
          >
            {layoutDir}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            disabled={rfNodes.length === 0}
            onClick={() => void fitView({ padding: 0.16, duration: 250 })}
            title={t('erd.fitView')}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>

          <div className="h-4 w-px bg-[var(--border)]" />

          {hasPendingDiff && (
            <Badge tone="warning" className="font-mono tabular-nums">
              {t('erd.pendingSummary', {
                add: pendingDiffStats.created,
                mod: pendingDiffStats.modified,
                del: pendingDiffStats.dropped,
              })}
            </Badge>
          )}

          <Button
            variant="secondary"
            size="sm"
            disabled={isDisconnected || !hasPendingDiff || previewLoading}
            onClick={() => void handlePreviewDiagramSql()}
          >
            {previewLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Code2 className="h-3.5 w-3.5" />
            )}
            {t('ddl.previewSql')}
          </Button>

          <Button
            variant={hasPendingDiff ? 'primary' : 'secondary'}
            size="sm"
            disabled={isDisconnected || !hasPendingDiff || applying}
            onClick={() => void handleApplyDiagramChanges()}
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {t('ddl.applyToDb')}
          </Button>

          {hasPendingDiff && (
            <Button
              variant="ghost"
              size="icon"
              onClick={handleDiscardChanges}
              title={t('designer.discardChanges')}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}

          <div className="h-4 w-px bg-[var(--border)]" />

          {/* JSON Save / Load */}
          <Button
            variant="ghost"
            size="sm"
            disabled={rfNodes.length === 0}
            onClick={handleSaveJson}
            title={t('erd.saveJson')}
          >
            <FileJson className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">{t('erd.saveJsonShort')}</span>
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            title={t('erd.loadJson')}
          >
            <Upload className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">{t('erd.loadJsonShort')}</span>
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleLoadJsonFile(e)}
            className="hidden"
          />

          {/* Export Dropdown */}
          <div className="relative">
            <Button
              variant="secondary"
              size="sm"
              disabled={rfNodes.length === 0}
              onClick={() => setExportMenuOpen((o) => !o)}
            >
              <Download className="h-3.5 w-3.5" />
              {t('erd.export')}
              <ChevronDown className="h-3 w-3" />
            </Button>
            {exportMenuOpen && (
              <div
                onMouseLeave={() => setExportMenuOpen(false)}
                className="wb-popover absolute right-0 top-full z-30 mt-1 w-44 rounded-[var(--radius-md)] p-1"
              >
                <button
                  type="button"
                  onClick={() => void handleExportImage('png')}
                  className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs text-[var(--text)] hover:bg-[var(--bg-hover)]"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  {t('erd.exportPng')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportImage('svg')}
                  className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs text-[var(--text)] hover:bg-[var(--bg-hover)]"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  {t('erd.exportSvg')}
                </button>
                <button
                  type="button"
                  disabled={isDisconnected}
                  onClick={() => void handleExportFullSql()}
                  className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  {t('erd.exportSql')}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Status / Error Banners */}
      {isDisconnected && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-1.5 text-xs text-[var(--warning)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{t('tabs.disconnectedBanner')}</span>
        </div>
      )}
      {errorMsg && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--danger-border)] bg-[var(--danger-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--danger)]">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="hover:opacity-75">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {successMsg && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--run-border)] bg-[var(--run-subtle)] px-3 py-1.5 text-xs text-[var(--run)]">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)} className="hover:opacity-75">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Canvas */}
      <div className="relative min-h-0 flex-1 bg-[var(--bg-canvas)]">
        {isCanvasEmpty && !loading ? (
          <div className="flex h-full items-center justify-center p-8">
            <div className="max-w-md rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-7 text-center">
              <Layers className="mx-auto mb-2.5 h-8 w-8 text-[var(--text-muted)]" />
              <h3 className="text-sm font-semibold text-[var(--text)]">{t('erd.emptyTitle')}</h3>
              <p className="mt-1.5 text-xs text-[var(--text-muted)]">{t('erd.emptyDesc')}</p>
              <div className="mt-4 flex justify-center gap-2">
                <Button
                  variant="primary"
                  size="md"
                  disabled={!connId || isDisconnected}
                  onClick={() => void handleLoadSchema(selectedDb, selectedSchema)}
                >
                  <Layers className="h-3.5 w-3.5" />
                  {t('erd.loadSchema')}
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  disabled={!connId || isDisconnected}
                  onClick={handleAddTableClick}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('erd.addTable')}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            colorMode={theme}
            connectionMode={ConnectionMode.Loose}
            elevateEdgesOnSelect={true}
            defaultViewport={initialViewport}
            onNodesChange={handleNodesChange}
            onNodeDragStop={handleNodeDragStop}
            onMoveEnd={handleMoveEnd}
            onEdgesChange={handleEdgesChange}
            onEdgeClick={handleEdgeClick}
            onPaneClick={handlePaneClick}
            onNodeClick={handleNodeClick}
            onConnect={handleConnect}
            fitViewOptions={FIT_VIEW_OPTIONS}
            minZoom={0.15}
            maxZoom={2.5}
            style={{ backgroundColor: 'var(--bg-canvas)' }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1}
              color="var(--erd-dot)"
            />
            <Controls position="bottom-left" />
            <MiniMap
              position="bottom-right"
              pannable
              zoomable
              nodeColor={minimapNodeColor}
              maskColor="var(--erd-minimap-mask)"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            />
          </ReactFlow>
        )}

        {loading && (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
            style={{ backgroundColor: 'var(--backdrop)' }}
          >
            <div className="wb-elevated flex items-center gap-2 rounded-[var(--radius-md)] px-4 py-2 text-xs text-[var(--text)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
              {t('common.loading')}
            </div>
          </div>
        )}
      </div>

      {/* Select Tables Subset Modal */}
      {selectTablesModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--backdrop)' }}
        >
          <div className="wb-elevated flex max-h-[80vh] w-full max-w-md flex-col overflow-hidden rounded-[var(--radius-lg)]">
            <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
              <h3 className="text-xs font-semibold text-[var(--text)]">
                {t('erd.selectTablesTitle', { schema: selectedSchema })}
              </h3>
              <Button variant="ghost" size="icon-xs" onClick={() => setSelectTablesModal(false)}>
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-4 py-1.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  const all: Record<string, boolean> = {};
                  for (const tbl of availableSchemaTables) all[tbl.name] = true;
                  setSelectedTableFilter(all);
                }}
                className="text-[var(--accent)] hover:underline"
              >
                {t('erd.selectAll')}
              </button>
              <span className="text-[var(--border-strong)]">|</span>
              <button
                type="button"
                onClick={() => setSelectedTableFilter({})}
                className="text-[var(--text-muted)] hover:underline"
              >
                {t('erd.selectNone')}
              </button>
            </div>

            <div className="flex-1 space-y-0.5 overflow-y-auto bg-[var(--bg-elevated)] p-2.5 text-xs">
              {availableSchemaTables.map((tbl) => (
                <label
                  key={tbl.name}
                  className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-[var(--text)] hover:bg-[var(--bg-hover)]"
                >
                  <input
                    type="checkbox"
                    checked={!!selectedTableFilter[tbl.name]}
                    onChange={(e) =>
                      setSelectedTableFilter((prev) => ({
                        ...prev,
                        [tbl.name]: e.target.checked,
                      }))
                    }
                    className="h-3.5 w-3.5 rounded-[2px]"
                  />
                  <span className="font-mono">{tbl.name}</span>
                </label>
              ))}
            </div>

            <div className="flex justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
              <Button variant="secondary" size="sm" onClick={() => setSelectTablesModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  const chosen = Object.entries(selectedTableFilter)
                    .filter(([, checked]) => checked)
                    .map(([name]) => name);
                  setSelectTablesModal(false);
                  void handleLoadSchema(selectedDb, selectedSchema, chosen);
                }}
              >
                {t('erd.loadSelected')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Drag-and-Drop FK Creation Modal */}
      <ErdFkModal
        open={!!pendingFk}
        engine={engine}
        pending={pendingFk}
        onClose={() => setPendingFk(null)}
        onConfirm={handleConfirmFk}
      />

      {/* Embedded Table Designer Modal */}
      {designerModal && (
        <Suspense fallback={null}>
          <TableDesigner
            modalMode
            connectionId={connId}
            database={selectedDb}
            initialSpec={designerModal.spec}
            isNew={designerModal.isNew}
            availableTables={Object.values(workingSpecs)}
            onSaveDraft={handleSaveTableDraft}
            onApplySuccess={(refreshedSpec) => {
              const newKey = tableKey(refreshedSpec.schema, refreshedSpec.name);
              const oldKey = designerModal.originalKey;
              setOriginalSpecs((prev) => {
                const next = { ...prev };
                if (oldKey && oldKey !== newKey) delete next[oldKey];
                next[newKey] = cloneTableSpec(refreshedSpec);
                return next;
              });
              setWorkingSpecs((prev) => {
                const next = { ...prev };
                if (oldKey && oldKey !== newKey) delete next[oldKey];
                next[newKey] = cloneTableSpec(refreshedSpec);
                return next;
              });
              if (oldKey && oldKey !== newKey) {
                setLoadedTables((prev) => prev.map((k) => (k === oldKey ? newKey : k)));
                setNodePositions((prev) => {
                  const next = { ...prev };
                  next[newKey] = next[oldKey] ?? { x: 80, y: 80 };
                  delete next[oldKey];
                  nodePositionsRef.current = next;
                  return next;
                });
              } else if (!loadedTables.includes(newKey)) {
                setLoadedTables((prev) => [...prev, newKey]);
              }
              setDesignerModal(null);
            }}
            onClose={() => setDesignerModal(null)}
          />
        </Suspense>
      )}

      {/* DDL Preview / Full Export Modal */}
      {previewState && (
        <Suspense fallback={null}>
          <DdlPreviewModal
            open={!!previewState}
            title={previewState.title}
            preview={previewState.preview}
            applying={applying}
            allowApply={previewState.allowApply && !isDisconnected}
            downloadFileName={previewState.downloadName}
            connectionId={connId}
            database={selectedDb}
            error={errorMsg}
            onClose={() => setPreviewState(null)}
            onApply={previewState.allowApply ? () => void handleApplyDiagramChanges() : undefined}
          />
        </Suspense>
      )}
    </div>
  );
};

interface ErdTabBarProps {
  loadingByTab: Record<string, boolean>;
}

const ErdTabBar: React.FC<ErdTabBarProps> = React.memo(({ loadingByTab }) => {
  const {
    locale,
    connections,
    erdTabs,
    activeErdTabId,
    setActiveErdTabId,
    openBlankErdTab,
    closeErdTab,
    closeOtherErdTabs,
    closeAllErdTabs,
  } = useAppStore(
    useShallow((s) => ({
      locale: s.locale,
      connections: s.connections,
      erdTabs: s.erdTabs,
      activeErdTabId: s.activeErdTabId,
      setActiveErdTabId: s.setActiveErdTabId,
      openBlankErdTab: s.openBlankErdTab,
      closeErdTab: s.closeErdTab,
      closeOtherErdTabs: s.closeOtherErdTabs,
      closeAllErdTabs: s.closeAllErdTabs,
    })),
  );

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const tabItems: WorkspaceTabItem[] = useMemo(
    () =>
      erdTabs.map((tab) => {
        const boundConn = connections.find((c) => c.id === tab.connectionId);
        const connShort = boundConn
          ? `${boundConn.username}@${boundConn.host}`
          : tab.connectionLabel;
        const addr = boundConn
          ? `${boundConn.username}@${boundConn.host}:${boundConn.port}`
          : tab.connectionAddress;
        const title = formatErdTabTitle(tab, t('erd.tabTablesShort'), t('erd.newTabTitle'));
        const subtitle = connShort ? `${connShort} · ${tab.database}` : tab.database;
        const targetInfo = tab.fileName
          ? `${tab.database}.${tab.schema} [${tab.fileName}]`
          : `${tab.database}.${tab.schema}`;
        const tooltip = addr ? `${addr} · ${targetInfo}` : targetInfo;

        return {
          id: tab.id,
          title,
          subtitle,
          tooltip,
          icon: <Network className="h-3 w-3" />,
          isDirty: tab.isDirty,
          disconnected: Boolean(tab.disconnected || !boundConn),
          loading: Boolean(loadingByTab[tab.id]),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [connections, erdTabs, loadingByTab, locale],
  );

  return (
    <WorkspaceTabBar
      tabs={tabItems}
      activeTabId={activeErdTabId}
      locale={locale}
      onSelectTab={setActiveErdTabId}
      onCloseTab={closeErdTab}
      onCloseOtherTabs={closeOtherErdTabs}
      onCloseAllTabs={closeAllErdTabs}
      onAddTab={() => openBlankErdTab()}
      addTabTitle={t('erd.newTabTooltip')}
      addTabDisabled={connections.length === 0}
    />
  );
});

ErdTabBar.displayName = 'ErdTabBar';

export const ErdEditor: React.FC = () => {
  // Atomic shallow selector excluding erdTabs array so node/viewport persistence never re-renders ErdEditor.
  const { locale, activeErdTabId, hasConnections, openBlankErdTab } = useAppStore(
    useShallow((s) => ({
      locale: s.locale,
      activeErdTabId: s.activeErdTabId ?? s.erdTabs[0]?.id ?? null,
      hasConnections: s.connections.length > 0,
      openBlankErdTab: s.openBlankErdTab,
    })),
  );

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

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  return (
    <ErrorBoundary locale={locale} moduleName={t('tab.erd')}>
      <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text)]">
        <ErdTabBar loadingByTab={loadingByTab} />

        {activeErdTabId ? (
          <div className="min-h-0 flex-1 overflow-hidden">
            <ReactFlowProvider key={activeErdTabId}>
              <ErdCanvasInner
                tabId={activeErdTabId}
                onTabLoadingChange={handleTabLoadingChange}
              />
            </ReactFlowProvider>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center bg-[var(--bg-canvas)] p-8">
            <div className="max-w-md rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-7 text-center">
              <Network className="mx-auto mb-2.5 h-7 w-7 text-[var(--text-muted)]" />
              <p className="text-xs text-[var(--text-secondary)]">{t('erd.noTabOpen')}</p>
              <div className="mt-4 flex justify-center">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!hasConnections}
                  onClick={() => openBlankErdTab()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('erd.newTabButton')}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
};
