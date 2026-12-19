import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Code2, GitBranch, Layers } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { ExplainNode, ExplainResult } from '../types/api';

interface ExplainPlanViewerProps {
  plan: ExplainResult | null;
  locale: Locale;
}

function findMaxCost(nodes: ExplainNode[]): number {
  let max = 0;
  const walk = (node: ExplainNode) => {
    if (node.totalCost && node.totalCost > max) max = node.totalCost;
    for (const c of node.children) walk(c);
  };
  for (const n of nodes) walk(n);
  return max > 0 ? max : 1;
}

interface NodeCardProps {
  node: ExplainNode;
  maxCost: number;
  depth: number;
  locale: Locale;
}

const NodeCard: React.FC<NodeCardProps> = ({ node, maxCost, depth, locale }) => {
  const [expanded, setExpanded] = useState(true);
  const t = (key: TranslationKey) => translate(locale, key);

  const costPct =
    node.totalCost !== undefined ? Math.min(100, Math.max(4, (node.totalCost / maxCost) * 100)) : 0;

  return (
    <div className={depth > 0 ? 'ml-5 border-l border-slate-200 pl-3 dark:border-slate-700' : ''}>
      <div className="my-1.5 rounded-xl border border-slate-200 bg-slate-50/80 p-2.5 text-xs dark:border-slate-700/80 dark:bg-slate-900/80">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {node.children.length > 0 ? (
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                className="rounded p-0.5 hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                {expanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <Layers className="h-3.5 w-3.5 text-slate-400" />
            )}
            <span className="font-semibold text-indigo-700 dark:text-indigo-300">
              {node.nodeType}
            </span>
            {node.relationName && (
              <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                {node.relationName}
              </span>
            )}
            {node.indexName && (
              <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[11px] text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                idx: {node.indexName}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
            {node.totalCost !== undefined && (
              <span>
                {t('sql.planCost')}: <strong>{node.totalCost.toFixed(2)}</strong>
              </span>
            )}
            {node.planRows !== undefined && (
              <span>
                {t('sql.planRows')}: <strong>{Math.round(node.planRows)}</strong>
              </span>
            )}
            {node.actualRows !== undefined && (
              <span className="text-emerald-700 dark:text-emerald-300">
                {t('sql.planActualRows')}: <strong>{Math.round(node.actualRows)}</strong>
              </span>
            )}
            {node.actualTimeMs !== undefined && (
              <span className="text-amber-700 dark:text-amber-300">
                {t('sql.planTime')}: <strong>{node.actualTimeMs.toFixed(2)} ms</strong>
              </span>
            )}
          </div>
        </div>

        {node.totalCost !== undefined && (
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
            <div
              className="h-full rounded-full bg-indigo-500 transition-all"
              style={{ width: `${costPct}%` }}
            />
          </div>
        )}

        {(node.filter || node.extra) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {node.filter && (
              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                {node.filter}
              </span>
            )}
            {node.extra && <span>{node.extra}</span>}
          </div>
        )}
      </div>

      {expanded &&
        node.children.map((child, idx) => (
          <NodeCard
            key={`${child.nodeType}-${idx}`}
            node={child}
            maxCost={maxCost}
            depth={depth + 1}
            locale={locale}
          />
        ))}
    </div>
  );
};

export const ExplainPlanViewer: React.FC<ExplainPlanViewerProps> = ({ plan, locale }) => {
  const [viewMode, setViewMode] = useState<'tree' | 'raw'>('tree');
  const t = (key: TranslationKey) => translate(locale, key);

  if (!plan) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-slate-500 dark:text-slate-400">
        {t('sql.noPlanYet')}
      </div>
    );
  }

  const maxCost = findMaxCost(plan.nodes);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-slate-800">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewMode('tree')}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${
              viewMode === 'tree'
                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            {t('sql.planTree')}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('raw')}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${
              viewMode === 'raw'
                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            {t('sql.planRaw')} ({plan.format.toUpperCase()})
          </button>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">
          {plan.planningTimeMs !== undefined && (
            <span>Planning: {plan.planningTimeMs.toFixed(2)} ms</span>
          )}
          {plan.executionTimeMs !== undefined && (
            <span>Execution: {plan.executionTimeMs.toFixed(2)} ms</span>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-auto p-3">
        {viewMode === 'tree' && plan.nodes.length > 0 ? (
          plan.nodes.map((node, i) => (
            <NodeCard
              key={`${node.nodeType}-${i}`}
              node={node}
              maxCost={maxCost}
              depth={0}
              locale={locale}
            />
          ))
        ) : (
          <pre className="whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
            {plan.rawPlan}
          </pre>
        )}
      </div>
    </div>
  );
};
