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
import { Badge, Button } from './ui';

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
  if (pct >= 65) return 'bg-[var(--danger)]';
  if (pct >= 35) return 'bg-[var(--warning)]';
  if (pct >= 15) return 'bg-[var(--accent)]';
  return 'bg-[var(--run)]';
}

function pickOperatorIcon(physicalOp: string): React.ReactNode {
  const lower = physicalOp.toLowerCase();
  const baseCls = 'h-3.5 w-3.5 text-[var(--text-secondary)]';
  if (lower.includes('seek')) return <KeyRound className="h-3.5 w-3.5 text-[var(--run)]" />;
  if (lower.includes('table scan') || lower.includes('seq scan')) {
    return <Table2 className="h-3.5 w-3.5 text-[var(--warning)]" />;
  }
  if (lower.includes('scan')) return <Search className={baseCls} />;
  if (lower.includes('join') || lower.includes('nested loops') || lower.includes('hash match') || lower.includes('merge')) {
    return <GitMerge className={baseCls} />;
  }
  if (lower.includes('sort') || lower.includes('top')) {
    return <ArrowUpDown className="h-3.5 w-3.5 text-[var(--warning)]" />;
  }
  if (lower.includes('aggregate') || lower.includes('group')) {
    return <Sigma className={baseCls} />;
  }
  if (lower.includes('filter')) return <Filter className={baseCls} />;
  if (lower.includes('compute') || lower.includes('result') || lower.includes('project')) {
    return <Cpu className={baseCls} />;
  }
  if (lower.includes('insert') || lower.includes('update') || lower.includes('delete') || lower.includes('modify')) {
    return <Database className="h-3.5 w-3.5 text-[var(--danger)]" />;
  }
  return <Layers className={baseCls} />;
}

// --- Tree layout for interactive visual diagram (SSMS right-to-left data flow) ---

const CARD_W = 220;
const CARD_H = 104;
const H_GAP = 68;
const V_GAP = 22;
const PAD = 20;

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
      const strokeWidth = Math.min(6, Math.max(1.5, 1.5 + logScale * 1.0));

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
    let cls = 'text-[var(--text)]';
    if (token.startsWith('"')) {
      cls = match[2] ? 'font-semibold text-[var(--accent)]' : 'text-[var(--run)]';
    } else if (/^(true|false|null)$/.test(token)) {
      cls = 'text-[var(--warning)]';
    } else {
      cls = 'text-[var(--text-secondary)]';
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
        <span key={idx++} className="font-semibold text-[var(--accent)]">
          {match[1]}
        </span>,
      );
    } else if (match[2]) {
      parts.push(
        <span key={idx++} className="text-[var(--accent)]">
          {match[2]}
        </span>,
      );
    } else if (match[3]) {
      parts.push(
        <React.Fragment key={idx++}>
          <span className="text-[var(--text-secondary)]">{match[3]}</span>
          <span className="text-[var(--text-muted)]">{match[4]}</span>
          <span className="text-[var(--run)]">{match[5]}</span>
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
    <div className="mx-auto my-3 max-w-2xl rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <FileCode2 className="h-4 w-4 text-[var(--text-secondary)]" />
        <Badge tone="accent" className="font-mono font-semibold">
          {stmt.statementType}
        </Badge>
        <span className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)]">
          <Info className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          {t('sql.planDdlExplanation')}
        </span>
      </div>
      {stmt.statementText && (
        <pre className="mt-2.5 overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2.5 font-mono text-xs text-[var(--text)]">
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
    <div className="flex w-72 shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg-surface)] text-xs">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {pickOperatorIcon(node.physicalOp)}
          <span className="truncate font-semibold text-[var(--text)]">
            {node.physicalOp}
          </span>
        </div>
        <Button variant="ghost" size="icon-xs" onClick={onClose}>
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {node.warnings.length > 0 && (
          <div className="space-y-1">
            {node.warnings.map((w, i) => (
              <div
                key={i}
                className={`flex items-start gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1.5 text-[11px] ${
                  w.severity === 'warning'
                    ? 'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning)]'
                    : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                }`}
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{w.message}</span>
              </div>
            ))}
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px] tabular-nums">
          {node.nodeId !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">Node ID</dt>
              <dd className="text-right font-mono text-[var(--text)]">{node.nodeId}</dd>
            </>
          )}
          {node.logicalOp && node.logicalOp !== node.physicalOp && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planDetailLogicalOp')}</dt>
              <dd className="text-right font-mono text-[var(--text)]">{node.logicalOp}</dd>
            </>
          )}
          {node.objectName && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planColObject')}</dt>
              <dd className="truncate text-right font-mono text-[var(--text)]" title={node.objectName}>
                {node.objectName}
              </dd>
            </>
          )}
          {node.indexName && (
            <>
              <dt className="text-[var(--text-muted)]">Index</dt>
              <dd className="truncate text-right font-mono text-[var(--run)]" title={node.indexName}>
                {node.indexName}
              </dd>
            </>
          )}
          {node.costPercent !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planColCostPct')}</dt>
              <dd className="text-right font-mono font-semibold text-[var(--text)]">
                {node.costPercent.toFixed(1)}%
              </dd>
            </>
          )}
          {node.selfCost !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planDetailSelfCost')}</dt>
              <dd className="text-right font-mono text-[var(--text)]">{formatCost(node.selfCost)}</dd>
            </>
          )}
          {node.subtreeCost !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planDetailSubtreeCost')}</dt>
              <dd className="text-right font-mono text-[var(--text)]">{formatCost(node.subtreeCost)}</dd>
            </>
          )}
          {node.estimateCPU !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">Est. CPU</dt>
              <dd className="text-right font-mono text-[var(--text)]">{formatCost(node.estimateCPU)}</dd>
            </>
          )}
          {node.estimateIO !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">Est. I/O</dt>
              <dd className="text-right font-mono text-[var(--text)]">{formatCost(node.estimateIO)}</dd>
            </>
          )}
          {node.estimateRows !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planColEstRows')}</dt>
              <dd className="text-right font-mono text-[var(--text)]">{formatRows(node.estimateRows)}</dd>
            </>
          )}
          {node.actualRows !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planColActualRows')}</dt>
              <dd className="text-right font-mono font-semibold text-[var(--run)]">
                {formatRows(node.actualRows)}
              </dd>
            </>
          )}
          {node.actualExecutions !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planDetailExecutions')}</dt>
              <dd className="text-right font-mono text-[var(--text)]">{node.actualExecutions}</dd>
            </>
          )}
          {node.actualElapsedMs !== undefined && (
            <>
              <dt className="text-[var(--text-muted)]">{t('sql.planColTime')}</dt>
              <dd className="text-right font-mono text-[var(--text)]">
                {formatMs(node.actualElapsedMs)}
              </dd>
            </>
          )}
        </dl>

        {node.predicate && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t('sql.planDetailPredicate')}
            </div>
            <div className="break-words rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] text-[var(--text)]">
              {node.predicate}
            </div>
          </div>
        )}

        {node.outputList && node.outputList.length > 0 && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t('sql.planDetailOutput')}
            </div>
            <div className="flex flex-wrap gap-1">
              {node.outputList.map((col, idx) => (
                <span
                  key={idx}
                  className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                >
                  {col}
                </span>
              ))}
            </div>
          </div>
        )}

        {node.extra && (
          <div className="font-mono text-[10px] text-[var(--text-muted)]">{node.extra}</div>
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
        className={`cursor-pointer border-b border-[var(--border-subtle)] text-xs transition-colors ${
          isSelected ? 'bg-[var(--bg-selected)]' : 'hover:bg-[var(--bg-hover)]'
        }`}
      >
        <td className="py-1 pr-2" style={{ paddingLeft: `${depth * 18 + 10}px` }}>
          <div className="flex items-center gap-1.5">
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded((v) => !v);
                }}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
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
            <span className="font-medium text-[var(--text)]">{node.physicalOp}</span>
            {node.warnings.length > 0 && (
              <Badge
                tone={hasWarn ? 'warning' : 'neutral'}
                title={node.warnings.map((w) => w.message).join('\n')}
                className="px-1 py-0 text-[9px]"
              >
                <AlertTriangle className="h-2.5 w-2.5" />
                {node.warnings.length}
              </Badge>
            )}
          </div>
        </td>
        <td className="px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-1">
            {node.objectName && <span>{node.objectName}</span>}
            {node.indexName && (
              <Badge tone="neutral" className="font-mono text-[10px]">
                {node.indexName}
              </Badge>
            )}
            {!node.objectName && !node.indexName && (
              <span className="text-[var(--text-muted)]">—</span>
            )}
          </div>
        </td>
        <td className="w-32 px-2 py-1 font-mono text-[11px] tabular-nums">
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-surface)]">
              <div
                className={`h-full rounded-full ${costBarColor(pct)}`}
                style={{ width: `${Math.max(pct > 0 ? 4 : 0, Math.min(100, pct))}%` }}
              />
            </div>
            <span className="w-9 text-right font-medium text-[var(--text)]">
              {pct.toFixed(0)}%
            </span>
          </div>
        </td>
        <td className="px-2 py-1 text-right font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
          {formatRows(node.estimateRows)}
        </td>
        <td className="px-2 py-1 text-right font-mono text-[11px] font-medium tabular-nums text-[var(--run)]">
          {formatRows(node.actualRows)}
        </td>
        <td className="px-2 py-1 text-right font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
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
      <div className="flex h-full items-center justify-center p-6 text-xs text-[var(--text-muted)]">
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
          <span>{t('common.loading')}</span>
        </div>
      </div>
    );
  }

  if (!plan || !parsed) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-lg text-center">
          <GitBranch className="mx-auto mb-2 h-7 w-7 text-[var(--text-muted)]" />
          <p className="text-xs font-medium text-[var(--text)]">{t('sql.noPlanYet')}</p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            {engine === 'mssql' ? t('sql.planEmptyHintMssql') : t('sql.planEmptyHintPg')}
          </p>
          {onRunExplain && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={!canRun}
                onClick={() => onRunExplain(false)}
                title={
                  engine === 'mssql'
                    ? t('sql.explainMssqlEstimatedTooltip')
                    : t('sql.explainPgEstimatedTooltip')
                }
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t('sql.buildEstimatedPlan')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!canRun}
                onClick={() => onRunExplain(true)}
                title={
                  engine === 'mssql'
                    ? t('sql.explainMssqlActualTooltip')
                    : t('sql.explainPgActualTooltip')
                }
              >
                <Play className="h-3.5 w-3.5 text-[var(--run)]" />
                {t('sql.buildActualPlan')}
              </Button>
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
    <div className="flex h-full flex-col bg-[var(--bg-canvas)]">
      {/* Sub-tabs & Plan Summary Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1 text-xs">
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'diagram', icon: <GitBranch className="h-3.5 w-3.5" />, label: t('sql.planDiagram') },
              { id: 'tree', icon: <ListTree className="h-3.5 w-3.5" />, label: t('sql.planTree') },
              { id: 'raw', icon: <Code2 className="h-3.5 w-3.5" />, label: `${t('sql.planRaw')} (${rawFormatLabel})` },
            ] as const
          ).map((item) => {
            const active = viewMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setViewMode(item.id)}
                className={`inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[var(--bg-selected)] text-[var(--text)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
          <Badge tone={parsed.isActual ? 'warning' : 'neutral'}>
            {parsed.isActual ? t('sql.planBadgeActual') : t('sql.planBadgeEstimated')}
          </Badge>
          {parsed.totalCost > 0 && (
            <span>
              {t('sql.planCost')}: <strong className="text-[var(--text)]">{formatCost(parsed.totalCost)}</strong>
            </span>
          )}
          {parsed.planningTimeMs !== undefined && (
            <span>Planning: {parsed.planningTimeMs.toFixed(2)} ms</span>
          )}
          {parsed.executionTimeMs !== undefined && (
            <span>Execution: {parsed.executionTimeMs.toFixed(2)} ms</span>
          )}

          {viewMode === 'diagram' && hasOperatorTrees && (
            <div className="ml-1 flex items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] px-1 py-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.15).toFixed(2)))}
                title="Zoom out"
                className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-9 text-center text-[10px] text-[var(--text)]">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.75, +(z + 0.15).toFixed(2)))}
                title="Zoom in"
                className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
              >
                <Plus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                title="Reset zoom"
                className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          )}

          {viewMode === 'raw' && (
            <Button variant="secondary" size="xs" onClick={() => void handleCopyRaw()}>
              {copiedRaw ? (
                <Check className="h-3 w-3 text-[var(--run)]" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedRaw ? t('common.copied') : t('common.copy')}
            </Button>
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
                <div className="mx-auto my-4 max-w-lg rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] p-3 text-xs text-[var(--warning)]">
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
                    {(parsed.statements.length > 1 || stmt.statementText) && (
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px]">
                        <div className="flex min-w-0 items-center gap-2">
                          <Badge tone="neutral" className="shrink-0 font-mono font-semibold">
                            {stmt.statementType}
                          </Badge>
                          {stmt.statementText && (
                            <span
                              className="truncate font-mono text-[var(--text-secondary)]"
                              title={stmt.statementText}
                            >
                              {stmt.statementText}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                          {t('sql.planDataFlowHint')}
                        </span>
                      </div>
                    )}

                    {stmt.missingIndexes.length > 0 && (
                      <div className="mb-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] px-3 py-2 text-[11px] text-[var(--text)]">
                        <div className="font-semibold text-[var(--run)]">
                          {t('sql.planMissingIndex')}
                        </div>
                        {stmt.missingIndexes.map((mi, idx) => (
                          <div key={idx} className="mt-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                            {mi}
                          </div>
                        ))}
                      </div>
                    )}

                    <div
                      className="relative rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)]"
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
                              <path d="M 0 1 L 7 4 L 0 7 Z" fill="var(--accent)" />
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
                                  stroke={edge.isActual ? 'var(--accent)' : 'var(--border-strong)'}
                                  strokeOpacity={0.8}
                                  strokeWidth={edge.strokeWidth}
                                  markerEnd={`url(#plan-arrow-${sIdx})`}
                                />
                              </g>
                            );
                          })}
                        </svg>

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
                              className="pointer-events-none rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.2 font-mono text-[9px] tabular-nums text-[var(--text-secondary)]"
                            >
                              {formatRows(edge.rows)}
                            </div>
                          );
                        })}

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
                              className={`flex flex-col justify-between rounded-[var(--radius-md)] border bg-[var(--bg-elevated)] p-2.5 text-left transition-colors ${
                                isSelected
                                  ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                                  : hasWarn
                                    ? 'border-[var(--warning)]'
                                    : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-1.5">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="shrink-0">
                                    {pickOperatorIcon(node.physicalOp)}
                                  </span>
                                  <span
                                    className="truncate text-[11px] font-semibold text-[var(--text)]"
                                    title={node.physicalOp}
                                  >
                                    {node.physicalOp}
                                  </span>
                                </div>
                                {hasAnyWarn && (
                                  <span
                                    title={node.warnings.map((w) => w.message).join('\n')}
                                    className={`shrink-0 rounded-[var(--radius-sm)] p-0.5 ${
                                      hasWarn
                                        ? 'bg-[var(--warning-subtle)] text-[var(--warning)]'
                                        : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                                    }`}
                                  >
                                    <AlertTriangle className="h-3 w-3" />
                                  </span>
                                )}
                              </div>

                              <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                                {node.objectName || node.indexName ? (
                                  <span title={`${node.objectName ?? ''} ${node.indexName ?? ''}`}>
                                    {node.objectName ?? ''}
                                    {node.indexName ? (
                                      <span className="ml-1 text-[var(--run)]">
                                        [{node.indexName}]
                                      </span>
                                    ) : null}
                                  </span>
                                ) : (
                                  <span className="opacity-70">
                                    {node.logicalOp && node.logicalOp !== node.physicalOp
                                      ? node.logicalOp
                                      : node.predicate ?? '\u00A0'}
                                  </span>
                                )}
                              </div>

                              <div className="space-y-1">
                                <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
                                  <span className="font-semibold text-[var(--text)]">
                                    {pct.toFixed(0)}%
                                  </span>
                                  <span className="text-[var(--text-muted)]">
                                    {node.actualRows !== undefined ? (
                                      <>
                                        <span>{formatRows(node.estimateRows)}</span>
                                        {' / '}
                                        <strong className="text-[var(--run)]">
                                          {formatRows(node.actualRows)}
                                        </strong>
                                      </>
                                    ) : (
                                      <>est {formatRows(node.estimateRows)}</>
                                    )}
                                  </span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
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
                      <div className="border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--text-secondary)]">
                        {stmt.statementType}
                        {stmt.statementText ? ` — ${stmt.statementText.slice(0, 100)}` : ''}
                      </div>
                    )}
                    <table className="w-full border-collapse text-left">
                      <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[11px] font-semibold text-[var(--text-secondary)]">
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
            <pre className="whitespace-pre-wrap break-words rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text)]">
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
