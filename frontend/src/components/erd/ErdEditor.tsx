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
} from '@xyflow/react';
import { useShallow } from 'zustand/react/shallow';
import {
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
import { ErrorBoundary } from '../ErrorBoundary';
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
  if (st === 'new') return '#10b981';
  if (st === 'modified') return '#f59e0b';
  if (st === 'dropped') return '#f43f5e';
  return '#6366f1';
};

const MARKER_VARIANTS: { name: string; color: string }[] = [
  { name: 'default', color: '#64748b' },
  { name: 'active', color: '#6366f1' },
  { name: 'added', color: '#10b981' },
  { name: 'deleted', color: '#f43f5e' },
];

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

const ErdCanvasInner: React.FC = () => {
  // Shallow selector excluding erdWorkspaceByConn so persisting positions never re-renders the canvas.
  const {
    locale,
    theme,
    connections,
    activeConnectionId,
    erdTarget,
    metadata,
    setSchemasCache,
    setTablesCache,
    setTableDetailCache,
    notifySchemaChanged,
    setErdWorkspaceState,
  } = useAppStore(
    useShallow((s) => ({
      locale: s.locale,
      theme: s.theme,
      connections: s.connections,
      activeConnectionId: s.activeConnectionId,
      erdTarget: s.erdTarget,
      metadata: s.metadata,
      setSchemasCache: s.setSchemasCache,
      setTablesCache: s.setTablesCache,
      setTableDetailCache: s.setTableDetailCache,
      notifySchemaChanged: s.notifySchemaChanged,
      setErdWorkspaceState: s.setErdWorkspaceState,
    })),
  );

  const { fitView } = useReactFlow();
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const activeConn =
    connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;
  const connId = activeConn?.id ?? '';
  const engine: DbEngine = activeConn?.engine ?? 'postgres';
  const defaultSchema = engine === 'mssql' ? 'dbo' : 'public';

  const initialWs = useMemo(
    () => (connId ? useAppStore.getState().erdWorkspaceByConn[connId] : undefined),
    // Only read initial snapshot once per mount; connId changes are handled by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [selectedDb, setSelectedDb] = useState<string>(
    initialWs?.database || activeConn?.database || '',
  );
  const [selectedSchema, setSelectedSchema] = useState<string>(
    initialWs?.schema || defaultSchema,
  );
  const [loadedTables, setLoadedTables] = useState<string[]>(initialWs?.loadedTables ?? []);
  const [originalSpecs, setOriginalSpecs] = useState<Record<string, TableSpec>>(
    initialWs?.originalSpecs ?? {},
  );
  const [workingSpecs, setWorkingSpecs] = useState<Record<string, TableSpec>>(
    initialWs?.workingSpecs ?? {},
  );
  const [droppedTables, setDroppedTables] = useState<TableRef[]>(initialWs?.droppedTables ?? []);
  const [nodePositions, setNodePositions] = useState<Record<string, { x: number; y: number }>>(
    initialWs?.nodePositions ?? {},
  );
  // Ref mirrors nodePositions so structural node updates can read initial coords without depending on drag updates.
  const nodePositionsRef = useRef<Record<string, { x: number; y: number }>>(
    initialWs?.nodePositions ?? {},
  );
  // Incremented ONLY on explicit layout resets (load schema, auto layout, load JSON, switch connection).
  const [layoutVersion, setLayoutVersion] = useState<number>(0);
  const appliedLayoutVersionRef = useRef<number>(-1);

  const [rfNodes, setRfNodes] = useState<ErdTableNodeType[]>([]);
  const [rfEdges, setRfEdges] = useState<ErdFkEdgeType[]>([]);

  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [layoutDir, setLayoutDir] = useState<'LR' | 'TB'>('LR');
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
  const lastHydratedConnRef = useRef<string>(connId);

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

  // Hydrate workspace when connection changes (read from getState() to avoid subscribing to erdWorkspaceByConn)
  useEffect(() => {
    if (!connId || lastHydratedConnRef.current === connId) return;
    lastHydratedConnRef.current = connId;
    const ws = useAppStore.getState().erdWorkspaceByConn[connId];
    setHoveredEdgeId(null);
    setSelectedEdgeId(null);
    if (ws) {
      setSelectedDb(ws.database || activeConn?.database || '');
      setSelectedSchema(ws.schema || defaultSchema);
      setLoadedTables(ws.loadedTables);
      setOriginalSpecs(ws.originalSpecs);
      setWorkingSpecs(ws.workingSpecs);
      setDroppedTables(ws.droppedTables);
      applyNewPositions(ws.nodePositions, true);
    } else {
      setSelectedDb(activeConn?.database || '');
      setSelectedSchema(defaultSchema);
      setLoadedTables([]);
      setOriginalSpecs({});
      setWorkingSpecs({});
      setDroppedTables([]);
      applyNewPositions({}, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connId]);

  // Persist workspace to store (only fires on committed edits or onNodeDragStop, never during drag)
  useEffect(() => {
    if (!connId) return;
    setErdWorkspaceState(connId, {
      database: selectedDb,
      schema: selectedSchema,
      loadedTables,
      originalSpecs,
      workingSpecs,
      droppedTables,
      nodePositions,
    });
  }, [
    connId,
    selectedDb,
    selectedSchema,
    loadedTables,
    originalSpecs,
    workingSpecs,
    droppedTables,
    nodePositions,
    setErdWorkspaceState,
  ]);

  // Preload schemas for selected DB
  const hasCachedSchemas = Boolean(connId && selectedDb && metadata[connId]?.schemasByDb[selectedDb]);
  useEffect(() => {
    if (!connId || !selectedDb || hasCachedSchemas) return;
    apiClient
      .listSchemas(connId, selectedDb)
      .then((res) => setSchemasCache(connId, selectedDb, res.schemas))
      .catch(() => {
        // silent
      });
  }, [connId, selectedDb, hasCachedSchemas, setSchemasCache]);

  const handleLoadSchema = useCallback(
    async (dbToLoad: string, schemaToLoad: string, subset?: string[]) => {
      if (!connId || !schemaToLoad) return;
      setLoading(true);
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
        setOriginalSpecs(nextOrig);
        setWorkingSpecs(nextWork);
        setLoadedTables(nextKeys);
        setDroppedTables([]);
        applyNewPositions(layoutPositions, true);

        setTimeout(() => {
          void fitView({ padding: 0.16, duration: 250 });
        }, 80);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : t('common.error'));
      } finally {
        setLoading(false);
      }
    },
    [connId, layoutDir, fitView, setTablesCache, setTableDetailCache, applyNewPositions, t],
  );

  // Trigger from Object Explorer ("Open on ER Diagram")
  useEffect(() => {
    if (!erdTarget || erdTarget.connectionId !== connId) return;
    void handleLoadSchema(erdTarget.database, erdTarget.schema);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [erdTarget?.refreshToken, connId]);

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

  const handlePreviewDiagramSql = async () => {
    if (!connId) return;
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
    if (!connId || loadedTables.length === 0) return;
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
    if (!connId) return;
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

      notifySchemaChanged({
        connectionId: connId,
        database: selectedDb,
        schemas: [selectedSchema],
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
    if (!connId || !selectedSchema) return;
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

  return (
    <div className="relative flex h-full flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900">
        {/* Schema Loading Group */}
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={selectedDb}
            onChange={(e) => setSelectedDb(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            {databases.map((db) => (
              <option key={db.name} value={db.name}>
                {db.name}
              </option>
            ))}
          </select>

          <select
            value={selectedSchema}
            onChange={(e) => setSelectedSchema(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            {schemaList.map((sc) => (
              <option key={sc} value={sc}>
                {sc}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={loading || !connId}
            onClick={() => void handleLoadSchema(selectedDb, selectedSchema)}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Layers className="h-3.5 w-3.5" />
            )}
            {t('erd.loadSchema')}
          </button>

          <button
            type="button"
            disabled={loading || !connId}
            onClick={() => void openSelectTablesPicker()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <ListChecks className="h-3.5 w-3.5 text-slate-500" />
            {t('erd.selectTables')}
          </button>

          <button
            type="button"
            disabled={!connId}
            onClick={handleAddTableClick}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('erd.addTable')}
          </button>
        </div>

        {/* Layout, Diff Actions, Save & Export */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={rfNodes.length === 0}
            onClick={() => handleAutoLayout(layoutDir)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-indigo-500" />
            {t('erd.autoLayout')}
          </button>

          <button
            type="button"
            disabled={rfNodes.length === 0}
            onClick={() => handleAutoLayout(layoutDir === 'LR' ? 'TB' : 'LR')}
            title={t('erd.toggleDirection')}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-[10px] font-semibold hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            {layoutDir}
          </button>

          <button
            type="button"
            disabled={rfNodes.length === 0}
            onClick={() => void fitView({ padding: 0.16, duration: 250 })}
            title={t('erd.fitView')}
            className="rounded-lg border border-slate-200 bg-white p-1.5 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>

          <div className="h-4 w-px bg-slate-200 dark:bg-slate-700" />

          {pendingDiffStats.total > 0 && (
            <span className="rounded-md bg-amber-100 px-2 py-1 font-mono text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
              {t('erd.pendingSummary', {
                add: pendingDiffStats.created,
                mod: pendingDiffStats.modified,
                del: pendingDiffStats.dropped,
              })}
            </span>
          )}

          <button
            type="button"
            disabled={pendingDiffStats.total === 0 || previewLoading}
            onClick={() => void handlePreviewDiagramSql()}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-40 dark:border-indigo-700 dark:bg-slate-900 dark:text-indigo-300"
          >
            {previewLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Code2 className="h-3.5 w-3.5" />
            )}
            {t('ddl.previewSql')}
          </button>

          <button
            type="button"
            disabled={pendingDiffStats.total === 0 || applying}
            onClick={() => void handleApplyDiagramChanges()}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {t('ddl.applyToDb')}
          </button>

          {pendingDiffStats.total > 0 && (
            <button
              type="button"
              onClick={handleDiscardChanges}
              title={t('designer.discardChanges')}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}

          <div className="h-4 w-px bg-slate-200 dark:bg-slate-700" />

          {/* JSON Save / Load */}
          <button
            type="button"
            disabled={rfNodes.length === 0}
            onClick={handleSaveJson}
            title={t('erd.saveJson')}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <FileJson className="h-3.5 w-3.5 text-amber-500" />
            <span className="hidden xl:inline">{t('erd.saveJsonShort')}</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={t('erd.loadJson')}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <Upload className="h-3.5 w-3.5 text-sky-500" />
            <span className="hidden xl:inline">{t('erd.loadJsonShort')}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleLoadJsonFile(e)}
            className="hidden"
          />

          {/* Export Dropdown */}
          <div className="relative">
            <button
              type="button"
              disabled={rfNodes.length === 0}
              onClick={() => setExportMenuOpen((o) => !o)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              {t('erd.export')}
              <ChevronDown className="h-3 w-3" />
            </button>
            {exportMenuOpen && (
              <div
                onMouseLeave={() => setExportMenuOpen(false)}
                className="absolute right-0 top-full z-30 mt-1 w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
              >
                <button
                  type="button"
                  onClick={() => void handleExportImage('png')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-sky-500" />
                  {t('erd.exportPng')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportImage('svg')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-violet-500" />
                  {t('erd.exportSvg')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportFullSql()}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <FileCode2 className="h-3.5 w-3.5 text-emerald-500" />
                  {t('erd.exportSql')}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Status / Error Banners */}
      {errorMsg && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-3 py-1.5 font-mono text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-200">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {successMsg && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Canvas */}
      <div className="relative min-h-0 flex-1">
        {loadedTables.length === 0 && !loading ? (
          <div className="flex h-full items-center justify-center p-8">
            <div className="max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center shadow-xs dark:border-slate-700 dark:bg-slate-900">
              <Layers className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
              <h3 className="text-sm font-semibold">{t('erd.emptyTitle')}</h3>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                {t('erd.emptyDesc')}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleLoadSchema(selectedDb, selectedSchema)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700"
                >
                  <Layers className="h-3.5 w-3.5" />
                  {t('erd.loadSchema')}
                </button>
                <button
                  type="button"
                  onClick={handleAddTableClick}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('erd.addTable')}
                </button>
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
            onNodesChange={handleNodesChange}
            onNodeDragStop={handleNodeDragStop}
            onEdgesChange={handleEdgesChange}
            onEdgeClick={handleEdgeClick}
            onPaneClick={handlePaneClick}
            onNodeClick={handleNodeClick}
            onConnect={handleConnect}
            fitViewOptions={FIT_VIEW_OPTIONS}
            minZoom={0.15}
            maxZoom={2.5}
          >
            {/* Crow's Foot SVG Markers */}
            <svg style={{ position: 'absolute', width: 0, height: 0 }} aria-hidden="true">
              <defs>
                {MARKER_VARIANTS.map((v) => (
                  <React.Fragment key={v.name}>
                    <marker
                      id={`erd-one-${v.name}`}
                      markerWidth="14"
                      markerHeight="14"
                      viewBox="0 0 14 14"
                      refX="12"
                      refY="7"
                      orient="auto-start-reverse"
                    >
                      <line x1="9" y1="2" x2="9" y2="12" stroke={v.color} strokeWidth="1.8" />
                      <line x1="5" y1="2" x2="5" y2="12" stroke={v.color} strokeWidth="1.8" />
                    </marker>
                    <marker
                      id={`erd-many-${v.name}`}
                      markerWidth="16"
                      markerHeight="16"
                      viewBox="0 0 16 16"
                      refX="2"
                      refY="8"
                      orient="auto-start-reverse"
                    >
                      <path
                        d="M 14 2 L 2 8 L 14 14"
                        fill="none"
                        stroke={v.color}
                        strokeWidth="1.8"
                        strokeLinejoin="round"
                      />
                      <line x1="14" y1="3" x2="14" y2="13" stroke={v.color} strokeWidth="1.5" />
                    </marker>
                  </React.Fragment>
                ))}
              </defs>
            </svg>

            <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
            <Controls position="bottom-left" />
            <MiniMap
              position="bottom-right"
              pannable
              zoomable
              nodeColor={minimapNodeColor}
            />
          </ReactFlow>
        )}

        {loading && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/20 backdrop-blur-[1px]">
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-900">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
              {t('common.loading')}
            </div>
          </div>
        )}
      </div>

      {/* Select Tables Subset Modal */}
      {selectTablesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
          <div className="flex max-h-[80vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <h3 className="text-sm font-semibold">
                {t('erd.selectTablesTitle', { schema: selectedSchema })}
              </h3>
              <button
                type="button"
                onClick={() => setSelectTablesModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => {
                  const all: Record<string, boolean> = {};
                  for (const tbl of availableSchemaTables) all[tbl.name] = true;
                  setSelectedTableFilter(all);
                }}
                className="text-indigo-600 hover:underline dark:text-indigo-400"
              >
                {t('erd.selectAll')}
              </button>
              <span className="text-slate-300">|</span>
              <button
                type="button"
                onClick={() => setSelectedTableFilter({})}
                className="text-slate-500 hover:underline"
              >
                {t('erd.selectNone')}
              </button>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-3 text-xs">
              {availableSchemaTables.map((tbl) => (
                <label
                  key={tbl.name}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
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
                    className="rounded border-slate-300 text-indigo-600 focus:ring-0"
                  />
                  <span className="font-mono">{tbl.name}</span>
                </label>
              ))}
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setSelectTablesModal(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const chosen = Object.entries(selectedTableFilter)
                    .filter(([, checked]) => checked)
                    .map(([name]) => name);
                  setSelectTablesModal(false);
                  void handleLoadSchema(selectedDb, selectedSchema, chosen);
                }}
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
              >
                {t('erd.loadSelected')}
              </button>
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
            allowApply={previewState.allowApply}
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

export const ErdEditor: React.FC = () => {
  const locale = useAppStore((s) => s.locale);
  return (
    <ErrorBoundary locale={locale} moduleName={translate(locale, 'tab.erd')}>
      <ReactFlowProvider>
        <ErdCanvasInner />
      </ReactFlowProvider>
    </ErrorBoundary>
  );
};
