import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Cpu,
  Database,
  FileCode2,
  Filter,
  GitBranch,
  GitMerge,
  Info,
  KeyRound,
  Layers,
  ListTree,
  Loader2,
  Minus,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sigma,
  Sparkles,
  Table2,
  X,
} from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { DbEngine, ExplainResult } from '../types/api';
import {
  parseExecutionPlan,
  type ParsedStatementPlan,
  type PlanNode,
} from '../utils/executionPlanParser';

interface ExplainPlanViewerProps {
  plan: ExplainResult | null;
  loading?: boolean;
  engine: DbEngine;
  locale: Locale;
  canRun?: boolean;
  onRunExplain?: (analyze: boolean) => void;
}

type PlanViewMode = 'diagram' | 'tree' | 'raw';

// --- Formatting helpers ---

function formatRows(val?: number): string {
  if (val === undefined || !Number.isFinite(val)) return '—';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 10_000) return `${(val / 1_000).toFixed(1)}k`;
  if (val < 1 && val > 0) return val.toFixed(2);
  return Math.round(val).toLocaleString();
}

function formatCost(val?: number): string {
  if (val === undefined || !Number.isFinite(val)) return '—';
  if (val < 0.01 && val > 0) return val.toFixed(5);
  if (val < 1) return val.toFixed(4);
  return val.toFixed(2);
}

function formatMs(val?: number): string {
  if (val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(val < 10 ? 2 : 1)} ms`;
}

function costBarColor(pct: number): string {
  if (pct >= 65) return 'bg-rose-500';
  if (pct >= 35) return 'bg-amber-500';
  if (pct >= 15) return 'bg-indigo-500';
  return 'bg-emerald-500';
}

function pickOperatorIcon(physicalOp: string): React.ReactNode {
  const lower = physicalOp.toLowerCase();
  if (lower.includes('seek')) return <KeyRound className="h-3.5 w-3.5 text-emerald-500" />;
  if (lower.includes('table scan') || lower.includes('seq scan')) {
    return <Table2 className="h-3.5 w-3.5 text-amber-500" />;
  }
  if (lower.includes('scan')) return <Search className="h-3.5 w-3.5 text-sky-500" />;
  if (lower.includes('join') || lower.includes('nested loops') || lower.includes('hash match') || lower.includes('merge')) {
    return <GitMerge className="h-3.5 w-3.5 text-violet-500" />;
  }
  if (lower.includes('sort') || lower.includes('top')) {
    return <ArrowUpDown className="h-3.5 w-3.5 text-amber-500" />;
  }
  if (lower.includes('aggregate') || lower.includes('group')) {
    return <Sigma className="h-3.5 w-3.5 text-indigo-500" />;
  }
  if (lower.includes('filter')) return <Filter className="h-3.5 w-3.5 text-sky-500" />;
  if (lower.includes('compute') || lower.includes('result') || lower.includes('project')) {
    return <Cpu className="h-3.5 w-3.5 text-slate-500" />;
  }
  if (lower.includes('insert') || lower.includes('update') || lower.includes('delete') || lower.includes('modify')) {
    return <Database className="h-3.5 w-3.5 text-rose-500" />;
  }
  return <Layers className="h-3.5 w-3.5 text-indigo-500" />;
}

// --- Tree layout for interactive visual diagram (SSMS right-to-left data flow) ---

const CARD_W = 224;
const CARD_H = 108;
const H_GAP = 72;
const V_GAP = 24;
const PAD = 24;

interface PositionedNode {
  node: PlanNode;
  x: number;
  y: number;
}

interface DiagramEdge {
  id: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  rows?: number;
  isActual: boolean;
  strokeWidth: number;
}

function layoutStatementTree(roots: PlanNode[]): {
  nodes: PositionedNode[];
  edges: DiagramEdge[];
  width: number;
  height: number;
} {
  const positioned: PositionedNode[] = [];
  const edges: DiagramEdge[] = [];
  const subtreeHeights = new Map<string, number>();

  const measure = (node: PlanNode): number => {
    if (node.children.length === 0) {
      subtreeHeights.set(node.id, CARD_H);
      return CARD_H;
    }
    const total =
      node.children.reduce((acc, ch) => acc + measure(ch), 0) +
      Math.max(0, node.children.length - 1) * V_GAP;
    const h = Math.max(CARD_H, total);
    subtreeHeights.set(node.id, h);
    return h;
  };

  let maxX = 0;
  let cursorY = PAD;

  const place = (node: PlanNode, depth: number, topY: number): { x: number; y: number } => {
    const subH = subtreeHeights.get(node.id) ?? CARD_H;
    const x = PAD + depth * (CARD_W + H_GAP);
    const y = topY + (subH - CARD_H) / 2;
    maxX = Math.max(maxX, x + CARD_W);
    positioned.push({ node, x, y });

    let childTop = topY;
    for (const child of node.children) {
      const chH = subtreeHeights.get(child.id) ?? CARD_H;
      const chPos = place(child, depth + 1, childTop);
      const rows = child.actualRows ?? child.estimateRows;
      const isActual = child.actualRows !== undefined;
      const logScale = rows !== undefined && rows > 0 ? Math.log10(rows + 1) : 0;
      const strokeWidth = Math.min(7, Math.max(1.5, 1.5 + logScale * 1.1));

      // Data flows from child (right) into parent (left)
      edges.push({
        id: `${child.id}->${node.id}`,
        fromX: chPos.x,
        fromY: chPos.y + CARD_H / 2,
        toX: x + CARD_W,
        toY: y + CARD_H / 2,
        rows,
        isActual,
        strokeWidth,
      });
      childTop += chH + V_GAP;
    }

    return { x, y };
  };

  for (const root of roots) {
    const h = measure(root);
    place(root, 0, cursorY);
    cursorY += h + V_GAP * 1.5;
  }

  return {
    nodes: positioned,
    edges,
    width: Math.max(400, maxX + PAD),
    height: Math.max(200, cursorY + PAD),
  };
}

// --- Syntax Highlighting for Raw XML / JSON ---

function highlightJsonLines(raw: string): React.ReactNode {
  let formatted = raw;
  try {
    formatted = JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    // keep raw
  }
  const tokenRegex =
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(formatted)) !== null) {
    if (match.index > lastIndex) {
      parts.push(formatted.slice(lastIndex, match.index));
    }
    const token = match[0];
    let cls = 'text-sky-700 dark:text-sky-300';
    if (token.startsWith('"')) {
      cls = match[2]
        ? 'font-semibold text-indigo-700 dark:text-indigo-300'
        : 'text-emerald-700 dark:text-emerald-300';
    } else if (/^(true|false|null)$/.test(token)) {
      cls = 'text-violet-700 dark:text-violet-300';
    } else {
      cls = 'text-amber-700 dark:text-amber-300';
    }
    parts.push(
      <span key={idx++} className={cls}>
        {token}
      </span>,
    );
    lastIndex = match.index + token.length;
  }
  if (lastIndex < formatted.length) {
    parts.push(formatted.slice(lastIndex));
  }
  return parts;
}

function prettyFormatXml(raw: string): string {
  const cleaned = raw.replace(/>\s+</g, '><').trim();
  const tokens = cleaned.replace(/(>)(<)(\/*)/g, '$1\n$2$3').split('\n');
  let indent = 0;
  return tokens
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      if (trimmed.startsWith('</')) {
        indent = Math.max(0, indent - 1);
      }
      const pad = '  '.repeat(indent);
      if (
        trimmed.startsWith('<') &&
        !trimmed.startsWith('</') &&
        !trimmed.startsWith('<?') &&
        !trimmed.startsWith('<!') &&
        !trimmed.endsWith('/>') &&
        !trimmed.includes('</')
      ) {
        indent += 1;
      }
      return `${pad}${trimmed}`;
    })
    .filter(Boolean)
    .join('\n');
}

function highlightXml(raw: string): React.ReactNode {
  const formatted = prettyFormatXml(raw);
  const tokenRegex = /(<\/?[A-Za-z0-9_:-]+)|(\/?>)|([A-Za-z0-9_:-]+)(=)("[^"]*")/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(formatted)) !== null) {
    if (match.index > lastIndex) {
      parts.push(formatted.slice(lastIndex, match.index));
    }
    if (match[1]) {
      parts.push(
        <span key={idx++} className="font-semibold text-indigo-700 dark:text-indigo-300">
          {match[1]}
        </span>,
      );
    } else if (match[2]) {
      parts.push(
        <span key={idx++} className="text-indigo-600 dark:text-indigo-400">
          {match[2]}
        </span>,
      );
    } else if (match[3]) {
      parts.push(
        <React.Fragment key={idx++}>
          <span className="text-sky-700 dark:text-sky-300">{match[3]}</span>
          <span className="text-slate-400">{match[4]}</span>
          <span className="text-emerald-700 dark:text-emerald-300">{match[5]}</span>
        </React.Fragment>,
      );
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < formatted.length) {
    parts.push(formatted.slice(lastIndex));
  }
  return parts;
}

// --- DDL Statement Card ---

const DdlStatementCard: React.FC<{
  stmt: ParsedStatementPlan;
  locale: Locale;
}> = ({ stmt, locale }) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  return (
    <div className="mx-auto my-3 max-w-2xl rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 dark:border-indigo-900/60 dark:bg-indigo-950/25">
      <div className="flex flex-wrap items-center gap-2">
        <FileCode2 className="h-4 w-4 text-indigo-500" />
        <span className="rounded-md bg-indigo-600 px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
          {stmt.statementType}
        </span>
        <span className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
          <Info className="h-3.5 w-3.5 text-indigo-500" />
          {t('sql.planDdlExplanation')}
        </span>
      </div>
      {stmt.statementText && (
        <pre className="mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-white p-3 font-mono text-xs text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
          {stmt.statementText}
        </pre>
      )}
    </div>
  );
};

// --- Operator Details Side Panel ---

const OperatorDetailsPanel: React.FC<{
  node: PlanNode;
  locale: Locale;
  onClose: () => void;
}> = ({ node, locale, onClose }) => {
  const t = (key: TranslationKey) => translate(locale, key);

  return (
    <div className="flex w-72 shrink-0 flex-col border-l border-slate-200 bg-slate-50/80 text-xs dark:border-slate-800 dark:bg-slate-950/80">
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <div className="flex items-center gap-1.5 min-w-0">
          {pickOperatorIcon(node.physicalOp)}
          <span className="truncate font-semibold text-slate-800 dark:text-slate-100">
            {node.physicalOp}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {node.warnings.length > 0 && (
          <div className="space-y-1">
            {node.warnings.map((w, i) => (
              <div
                key={i}
                className={`flex items-start gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] ${
                  w.severity === 'warning'
                    ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200'
                    : 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200'
                }`}
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{w.message}</span>
              </div>
            ))}
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px]">
          {node.nodeId !== undefined && (
            <>
              <dt className="text-slate-400">Node ID</dt>
              <dd className="font-mono text-right">{node.nodeId}</dd>
            </>
          )}
          {node.logicalOp && node.logicalOp !== node.physicalOp && (
            <>
              <dt className="text-slate-400">{t('sql.planDetailLogicalOp')}</dt>
              <dd className="font-mono text-right">{node.logicalOp}</dd>
            </>
          )}
          {node.objectName && (
            <>
              <dt className="text-slate-400">{t('sql.planColObject')}</dt>
              <dd className="truncate font-mono text-right" title={node.objectName}>
                {node.objectName}
              </dd>
            </>
          )}
          {node.indexName && (
            <>
              <dt className="text-slate-400">Index</dt>
              <dd className="truncate font-mono text-right text-emerald-700 dark:text-emerald-300" title={node.indexName}>
                {node.indexName}
              </dd>
            </>
          )}
          {node.costPercent !== undefined && (
            <>
              <dt className="text-slate-400">{t('sql.planColCostPct')}</dt>
              <dd className="font-mono font-semibold text-right">
                {node.costPercent.toFixed(1)}%
              </dd>
            </>
          )}
          {node.selfCost !== undefined && (
            <>
              <dt className="text-slate-400">{t('sql.planDetailSelfCost')}</dt>
              <dd className="font-mono text-right">{formatCost(node.selfCost)}</dd>
            </>
          )}
          {node.subtreeCost !== undefined && (
            <>
              <dt className="text-slate-400">{t('sql.planDetailSubtreeCost')}</dt>
              <dd className="font-mono text-right">{formatCost(node.subtreeCost)}</dd>
            </>
          )}
          {node.estimateCPU !== undefined && (
            <>
              <dt className="text-slate-400">Est. CPU</dt>
              <dd className="font-mono text-right">{formatCost(node.estimateCPU)}</dd>
            </>
          )}
          {node.estimateIO !== undefined && (
            <>
              <dt className="text-slate-400">Est. I/O</dt>
              <dd className="font-mono text-right">{formatCost(node.estimateIO)}</dd>
            </>
          )}
          {node.estimateRows !== undefined && (
            <>
              <dt className="text-slate-400">{t('sql.planColEstRows')}</dt>
              <dd className="font-mono text-right">{formatRows(node.estimateRows)}</dd>
            </>
          )}
          {node.actualRows !== undefined && (
            <>
              <dt className="text-slate-400">{t('sql.planColActualRows')}</dt>
              <dd className="font-mono font-semibold text-right text-emerald-700 dark:text-emerald-300">
                {formatRows(node.actualRows)}
              </dd>
            </>
          )}
          {node.actualExecutions !== undefined && (
            <>
              <dt className="text-slate-400">{t('sql.planDetailExecutions')}</dt>
              <dd className="font-mono text-right">{node.actualExecutions}</dd>
            </>
          )}
          {node.actualElapsedMs !== undefined && (
            <>
              <dt className="text-slate-400">{t('sql.planColTime')}</dt>
              <dd className="font-mono text-right text-amber-700 dark:text-amber-300">
                {formatMs(node.actualElapsedMs)}
              </dd>
            </>
          )}
        </dl>

        {node.predicate && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              {t('sql.planDetailPredicate')}
            </div>
            <div className="break-words rounded-lg border border-slate-200 bg-white p-2 font-mono text-[10px] text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
              {node.predicate}
            </div>
          </div>
        )}

        {node.outputList && node.outputList.length > 0 && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              {t('sql.planDetailOutput')}
            </div>
            <div className="flex flex-wrap gap-1">
              {node.outputList.map((col, idx) => (
                <span
                  key={idx}
                  className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  {col}
                </span>
              ))}
            </div>
          </div>
        )}

        {node.extra && (
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
            {node.extra}
          </div>
        )}
      </div>
    </div>
  );
};

// --- Collapsible Tree Table Row ---

const PlanTreeRow: React.FC<{
  node: PlanNode;
  depth: number;
  selectedId: string | null;
  onSelect: (node: PlanNode) => void;
}> = ({ node, depth, selectedId, onSelect }) => {
  const [expanded, setExpanded] = useState(true);
  const hasChildren = node.children.length > 0;
  const pct = node.costPercent ?? 0;
  const isSelected = selectedId === node.id;
  const hasWarn = node.warnings.some((w) => w.severity === 'warning');

  return (
    <>
      <tr
        onClick={() => onSelect(node)}
        className={`cursor-pointer border-b border-slate-100 text-xs transition dark:border-slate-800/70 ${
          isSelected
            ? 'bg-indigo-50/90 dark:bg-indigo-950/50'
            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
        }`}
      >
        <td className="py-1.5 pr-2" style={{ paddingLeft: `${depth * 18 + 10}px` }}>
          <div className="flex items-center gap-1.5">
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded((v) => !v);
                }}
                className="rounded p-0.5 hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                {expanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </button>
            ) : (
              <span className="inline-block w-4" />
            )}
            {pickOperatorIcon(node.physicalOp)}
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              {node.physicalOp}
            </span>
            {node.warnings.length > 0 && (
              <span
                title={node.warnings.map((w) => w.message).join('\n')}
                className={`inline-flex items-center gap-0.5 rounded px-1 py-0.2 text-[9px] font-semibold ${
                  hasWarn
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                    : 'bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300'
                }`}
              >
                <AlertTriangle className="h-2.5 w-2.5" />
                {node.warnings.length}
              </span>
            )}
          </div>
        </td>
        <td className="px-2 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
          <div className="flex flex-wrap items-center gap-1">
            {node.objectName && <span>{node.objectName}</span>}
            {node.indexName && (
              <span className="rounded bg-emerald-100 px-1 py-0.2 text-[10px] text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                {node.indexName}
              </span>
            )}
            {!node.objectName && !node.indexName && <span className="text-slate-400">—</span>}
          </div>
        </td>
        <td className="w-32 px-2 py-1.5 font-mono text-[11px]">
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className={`h-full rounded-full ${costBarColor(pct)}`}
                style={{ width: `${Math.max(pct > 0 ? 4 : 0, Math.min(100, pct))}%` }}
              />
            </div>
            <span className="w-10 text-right font-semibold">{pct.toFixed(0)}%</span>
          </div>
        </td>
        <td className="px-2 py-1.5 text-right font-mono text-[11px] text-slate-600 dark:text-slate-300">
          {formatRows(node.estimateRows)}
        </td>
        <td className="px-2 py-1.5 text-right font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
          {formatRows(node.actualRows)}
        </td>
        <td className="px-2 py-1.5 text-right font-mono text-[11px] text-amber-700 dark:text-amber-300">
          {formatMs(node.actualElapsedMs)}
        </td>
      </tr>
      {expanded &&
        node.children.map((ch) => (
          <PlanTreeRow
            key={ch.id}
            node={ch}
            depth={depth + 1}
            selectedId={selectedId}
            onSelect={onSelect}
          />
        ))}
    </>
  );
};

// --- Main Viewer Component ---

export const ExplainPlanViewer: React.FC<ExplainPlanViewerProps> = ({
  plan,
  loading = false,
  engine,
  locale,
  canRun = true,
  onRunExplain,
}) => {
  const [viewMode, setViewMode] = useState<PlanViewMode>('diagram');
  const [zoom, setZoom] = useState<number>(1);
  const [selectedNode, setSelectedNode] = useState<PlanNode | null>(null);
  const [copiedRaw, setCopiedRaw] = useState(false);

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const parsed = useMemo(() => (plan ? parseExecutionPlan(plan) : null), [plan]);

  useEffect(() => {
    setSelectedNode(null);
    setZoom(1);
  }, [plan]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
          <span>{t('common.loading')}</span>
        </div>
      </div>
    );
  }

  if (!plan || !parsed) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-lg text-center">
          <GitBranch className="mx-auto mb-2.5 h-8 w-8 text-indigo-500/80" />
          <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
            {t('sql.noPlanYet')}
          </p>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {engine === 'mssql' ? t('sql.planEmptyHintMssql') : t('sql.planEmptyHintPg')}
          </p>
          {onRunExplain && (
            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={!canRun}
                onClick={() => onRunExplain(false)}
                title={
                  engine === 'mssql'
                    ? t('sql.explainMssqlEstimatedTooltip')
                    : t('sql.explainPgEstimatedTooltip')
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t('sql.buildEstimatedPlan')}
              </button>
              <button
                type="button"
                disabled={!canRun}
                onClick={() => onRunExplain(true)}
                title={
                  engine === 'mssql'
                    ? t('sql.explainMssqlActualTooltip')
                    : t('sql.explainPgActualTooltip')
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-40 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/70"
              >
                <Play className="h-3.5 w-3.5" />
                {t('sql.buildActualPlan')}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const handleCopyRaw = async () => {
    try {
      await navigator.clipboard.writeText(plan.rawPlan);
      setCopiedRaw(true);
      setTimeout(() => setCopiedRaw(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const hasOperatorTrees = parsed.statements.some((s) => s.rootNodes.length > 0);
  const rawFormatLabel = plan.format.toUpperCase();

  return (
    <div className="flex h-full flex-col">
      {/* Sub-tabs & Plan Summary Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-950/60">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setViewMode('diagram')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
              viewMode === 'diagram'
                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            {t('sql.planDiagram')}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('tree')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
              viewMode === 'tree'
                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            <ListTree className="h-3.5 w-3.5" />
            {t('sql.planTree')}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('raw')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
              viewMode === 'raw'
                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            {t('sql.planRaw')} ({rawFormatLabel})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
          <span
            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
              parsed.isActual
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
            }`}
          >
            {parsed.isActual ? t('sql.planBadgeActual') : t('sql.planBadgeEstimated')}
          </span>
          {parsed.totalCost > 0 && (
            <span>
              {t('sql.planCost')}: <strong>{formatCost(parsed.totalCost)}</strong>
            </span>
          )}
          {parsed.planningTimeMs !== undefined && (
            <span>Planning: {parsed.planningTimeMs.toFixed(2)} ms</span>
          )}
          {parsed.executionTimeMs !== undefined && (
            <span>Execution: {parsed.executionTimeMs.toFixed(2)} ms</span>
          )}

          {viewMode === 'diagram' && hasOperatorTrees && (
            <div className="ml-1 flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1 py-0.5 dark:border-slate-700 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.15).toFixed(2)))}
                title="Zoom out"
                className="rounded p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-9 text-center text-[10px]">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.75, +(z + 0.15).toFixed(2)))}
                title="Zoom in"
                className="rounded p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Plus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                title="Reset zoom"
                className="rounded p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          )}

          {viewMode === 'raw' && (
            <button
              type="button"
              onClick={() => void handleCopyRaw()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              {copiedRaw ? (
                <Check className="h-3 w-3 text-emerald-500" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedRaw ? t('common.copied') : t('common.copy')}
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* VIEW 1: Visual Diagram */}
        {viewMode === 'diagram' && (
          <>
            <div className="flex-1 overflow-auto p-3">
              {parsed.parseError && parsed.statements.length === 0 && (
                <div className="mx-auto my-4 max-w-lg rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  {parsed.parseError}
                </div>
              )}

              {parsed.statements.map((stmt, sIdx) => {
                if (stmt.isDdl || stmt.rootNodes.length === 0) {
                  return <DdlStatementCard key={sIdx} stmt={stmt} locale={locale} />;
                }

                const layout = layoutStatementTree(stmt.rootNodes);

                return (
                  <div key={sIdx} className="mb-4 last:mb-0">
                    {/* Statement header if multiple statements or SQL text available */}
                    {(parsed.statements.length > 1 || stmt.statementText) && (
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-950">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="shrink-0 rounded bg-indigo-100 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                            {stmt.statementType}
                          </span>
                          {stmt.statementText && (
                            <span
                              className="truncate font-mono text-slate-600 dark:text-slate-300"
                              title={stmt.statementText}
                            >
                              {stmt.statementText}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">
                          {t('sql.planDataFlowHint')}
                        </span>
                      </div>
                    )}

                    {/* Missing Index recommendation banner */}
                    {stmt.missingIndexes.length > 0 && (
                      <div className="mb-2 rounded-xl border border-emerald-300 bg-emerald-50/80 px-3 py-2 text-[11px] text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200">
                        <div className="font-semibold">{t('sql.planMissingIndex')}</div>
                        {stmt.missingIndexes.map((mi, idx) => (
                          <div key={idx} className="mt-0.5 font-mono text-[10px]">
                            {mi}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Interactive Zoomable Diagram Canvas */}
                    <div
                      className="relative rounded-xl border border-slate-200/80 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-950/40"
                      style={{
                        width: `${Math.ceil(layout.width * zoom)}px`,
                        height: `${Math.ceil(layout.height * zoom)}px`,
                        minWidth: '100%',
                      }}
                    >
                      <div
                        style={{
                          width: `${layout.width}px`,
                          height: `${layout.height}px`,
                          transform: `scale(${zoom})`,
                          transformOrigin: 'top left',
                          position: 'relative',
                        }}
                      >
                        {/* SVG Arrows (Data flows right-to-left from child to parent) */}
                        <svg
                          width={layout.width}
                          height={layout.height}
                          className="pointer-events-none absolute inset-0"
                        >
                          <defs>
                            <marker
                              id={`plan-arrow-${sIdx}`}
                              markerWidth="8"
                              markerHeight="8"
                              refX="7"
                              refY="4"
                              orient="auto"
                            >
                              <path d="M 0 1 L 7 4 L 0 7 Z" fill="#6366f1" />
                            </marker>
                          </defs>
                          {layout.edges.map((edge) => {
                            const midX = (edge.fromX + edge.toX) / 2;
                            const d = `M ${edge.fromX} ${edge.fromY} C ${midX} ${edge.fromY}, ${midX} ${edge.toY}, ${edge.toX + 4} ${edge.toY}`;
                            return (
                              <g key={edge.id}>
                                <path
                                  d={d}
                                  fill="none"
                                  stroke={edge.isActual ? '#6366f1' : '#94a3b8'}
                                  strokeOpacity={0.75}
                                  strokeWidth={edge.strokeWidth}
                                  markerEnd={`url(#plan-arrow-${sIdx})`}
                                />
                              </g>
                            );
                          })}
                        </svg>

                        {/* Row count badges on arrows */}
                        {layout.edges.map((edge) => {
                          if (edge.rows === undefined) return null;
                          const labelX = (edge.fromX + edge.toX) / 2;
                          const labelY = (edge.fromY + edge.toY) / 2;
                          return (
                            <div
                              key={`lbl-${edge.id}`}
                              style={{
                                position: 'absolute',
                                left: `${labelX}px`,
                                top: `${labelY}px`,
                                transform: 'translate(-50%, -50%)',
                              }}
                              className="pointer-events-none rounded border border-slate-200 bg-white/95 px-1.5 py-0.2 font-mono text-[9px] text-slate-600 shadow-xs dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-300"
                            >
                              {formatRows(edge.rows)}
                            </div>
                          );
                        })}

                        {/* Operator Cards */}
                        {layout.nodes.map(({ node, x, y }) => {
                          const pct = node.costPercent ?? 0;
                          const isSelected = selectedNode?.id === node.id;
                          const hasWarn = node.warnings.some((w) => w.severity === 'warning');
                          const hasAnyWarn = node.warnings.length > 0;

                          return (
                            <button
                              key={node.id}
                              type="button"
                              onClick={() => setSelectedNode(node)}
                              style={{
                                position: 'absolute',
                                left: `${x}px`,
                                top: `${y}px`,
                                width: `${CARD_W}px`,
                                height: `${CARD_H}px`,
                              }}
                              className={`flex flex-col justify-between rounded-xl border-2 bg-white p-2.5 text-left shadow-sm transition hover:shadow-md dark:bg-slate-900 ${
                                isSelected
                                  ? 'border-indigo-500 ring-2 ring-indigo-500/25'
                                  : hasWarn
                                    ? 'border-amber-400/90 dark:border-amber-600/80'
                                    : 'border-slate-200 hover:border-indigo-300 dark:border-slate-700 dark:hover:border-indigo-600'
                              }`}
                            >
                              {/* Top: Icon + Op Name + Warning */}
                              <div className="flex items-start justify-between gap-1.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="shrink-0">
                                    {pickOperatorIcon(node.physicalOp)}
                                  </span>
                                  <span
                                    className="truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100"
                                    title={node.physicalOp}
                                  >
                                    {node.physicalOp}
                                  </span>
                                </div>
                                {hasAnyWarn && (
                                  <span
                                    title={node.warnings.map((w) => w.message).join('\n')}
                                    className={`shrink-0 rounded px-1 py-0.2 ${
                                      hasWarn
                                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300'
                                        : 'bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300'
                                    }`}
                                  >
                                    <AlertTriangle className="h-3 w-3" />
                                  </span>
                                )}
                              </div>

                              {/* Middle: Object / Index */}
                              <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                {node.objectName || node.indexName ? (
                                  <span title={`${node.objectName ?? ''} ${node.indexName ?? ''}`}>
                                    {node.objectName ?? ''}
                                    {node.indexName ? (
                                      <span className="ml-1 text-emerald-600 dark:text-emerald-400">
                                        [{node.indexName}]
                                      </span>
                                    ) : null}
                                  </span>
                                ) : (
                                  <span className="opacity-60">
                                    {node.logicalOp && node.logicalOp !== node.physicalOp
                                      ? node.logicalOp
                                      : node.predicate ?? '\u00A0'}
                                  </span>
                                )}
                              </div>

                              {/* Bottom: Cost % Bar + Rows */}
                              <div className="space-y-1">
                                <div className="flex items-center justify-between font-mono text-[10px]">
                                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                                    {pct.toFixed(0)}%
                                  </span>
                                  <span className="text-slate-500 dark:text-slate-400">
                                    {node.actualRows !== undefined ? (
                                      <>
                                        <span className="text-slate-400">
                                          {formatRows(node.estimateRows)}
                                        </span>
                                        {' / '}
                                        <strong className="text-emerald-600 dark:text-emerald-400">
                                          {formatRows(node.actualRows)}
                                        </strong>
                                      </>
                                    ) : (
                                      <>est {formatRows(node.estimateRows)}</>
                                    )}
                                  </span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                                  <div
                                    className={`h-full rounded-full ${costBarColor(pct)}`}
                                    style={{
                                      width: `${Math.max(pct > 0 ? 4 : 0, Math.min(100, pct))}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedNode && (
              <OperatorDetailsPanel
                node={selectedNode}
                locale={locale}
                onClose={() => setSelectedNode(null)}
              />
            )}
          </>
        )}

        {/* VIEW 2: Collapsible Tree Table */}
        {viewMode === 'tree' && (
          <>
            <div className="flex-1 overflow-auto">
              {parsed.statements.map((stmt, sIdx) => {
                if (stmt.isDdl || stmt.rootNodes.length === 0) {
                  return (
                    <div key={sIdx} className="p-3">
                      <DdlStatementCard stmt={stmt} locale={locale} />
                    </div>
                  );
                }

                return (
                  <div key={sIdx} className="mb-3">
                    {parsed.statements.length > 1 && (
                      <div className="border-b border-slate-200 bg-slate-50 px-3 py-1 font-mono text-[11px] font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                        {stmt.statementType}
                        {stmt.statementText ? ` — ${stmt.statementText.slice(0, 100)}` : ''}
                      </div>
                    )}
                    <table className="w-full border-collapse text-left">
                      <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-1.5">{t('sql.planColOperator')}</th>
                          <th className="px-2 py-1.5">{t('sql.planColObject')}</th>
                          <th className="px-2 py-1.5">{t('sql.planColCostPct')}</th>
                          <th className="px-2 py-1.5 text-right">{t('sql.planColEstRows')}</th>
                          <th className="px-2 py-1.5 text-right">{t('sql.planColActualRows')}</th>
                          <th className="px-2 py-1.5 text-right">{t('sql.planColTime')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stmt.rootNodes.map((root) => (
                          <PlanTreeRow
                            key={root.id}
                            node={root}
                            depth={0}
                            selectedId={selectedNode?.id ?? null}
                            onSelect={setSelectedNode}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })}
            </div>

            {selectedNode && (
              <OperatorDetailsPanel
                node={selectedNode}
                locale={locale}
                onClose={() => setSelectedNode(null)}
              />
            )}
          </>
        )}

        {/* VIEW 3: Raw XML / JSON with syntax highlighting */}
        {viewMode === 'raw' && (
          <div className="flex-1 overflow-auto p-3">
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
              {plan.format.toLowerCase() === 'json'
                ? highlightJsonLines(plan.rawPlan)
                : highlightXml(plan.rawPlan)}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
