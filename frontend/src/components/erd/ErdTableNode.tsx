import React, { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  EyeOff,
  KeyRound,
  Link2,
  Pencil,
  RotateCcw,
  Table2,
  Trash2,
} from 'lucide-react';
import type { TableSpec } from '../../types/api';

export type ErdNodeStatus = 'clean' | 'new' | 'modified' | 'dropped';

export interface ErdTableNodeData extends Record<string, unknown> {
  tableKey: string;
  spec: TableSpec;
  status: ErdNodeStatus;
  fkSourceColumns: string[];
  highlightedColumns: string[];
  isHighlighted: boolean;
  labels: {
    newBadge: string;
    modifiedBadge: string;
    droppedBadge: string;
    editTooltip: string;
    dropTooltip: string;
    restoreTooltip: string;
    hideTooltip: string;
    notNullTitle: string;
    pkTitle: string;
    fkTitle: string;
    dragHint: string;
  };
  onEdit: (tableKey: string) => void;
  onToggleDrop: (tableKey: string) => void;
  onHideFromCanvas: (tableKey: string) => void;
}

export type ErdTableNodeType = Node<ErdTableNodeData, 'erdTable'>;

const ErdTableNodeComponent: React.FC<NodeProps<ErdTableNodeType>> = ({ data, selected }) => {
  const {
    tableKey,
    spec,
    status,
    fkSourceColumns,
    highlightedColumns,
    isHighlighted,
    labels,
    onEdit,
    onToggleDrop,
    onHideFromCanvas,
  } = data;

  const fkColSet = new Set(fkSourceColumns);
  const hlColSet = new Set(highlightedColumns);
  const pkSet = new Set(spec.primaryKey);

  const borderClass =
    status === 'dropped'
      ? 'border-rose-500/80 border-dashed opacity-70'
      : status === 'new'
        ? 'border-emerald-500'
        : status === 'modified'
          ? 'border-amber-500'
          : isHighlighted
            ? 'border-indigo-500 ring-2 ring-indigo-500/30'
            : selected
              ? 'border-indigo-500 ring-2 ring-indigo-400/25'
              : 'border-slate-300 dark:border-slate-700';

  const headerBg =
    status === 'dropped'
      ? 'bg-rose-50 text-rose-900 dark:bg-rose-950/60 dark:text-rose-200'
      : status === 'new'
        ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200'
        : status === 'modified'
          ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
          : 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100';

  return (
    <div
      className={`min-w-[270px] max-w-[330px] overflow-visible rounded-xl border-2 bg-white shadow-md transition dark:bg-slate-900 ${borderClass}`}
    >
      {/* Header */}
      <div
        className={`flex items-center justify-between gap-2 rounded-t-[10px] border-b border-slate-200 px-2.5 py-2 dark:border-slate-700/80 ${headerBg}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Table2 className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate font-mono text-[10px] opacity-65">{spec.schema}</div>
            <div
              className={`truncate font-mono text-xs font-semibold ${
                status === 'dropped' ? 'line-through' : ''
              }`}
            >
              {spec.name}
            </div>
          </div>
          {status !== 'clean' && (
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                status === 'new'
                  ? 'bg-emerald-600 text-white'
                  : status === 'modified'
                    ? 'bg-amber-500 text-white'
                    : 'bg-rose-600 text-white'
              }`}
            >
              {status === 'new'
                ? labels.newBadge
                : status === 'modified'
                  ? labels.modifiedBadge
                  : labels.droppedBadge}
            </span>
          )}
        </div>

        <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title={labels.editTooltip}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(tableKey);
            }}
            className="rounded p-1 text-slate-500 hover:bg-black/10 hover:text-indigo-600 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-indigo-300"
          >
            <Pencil className="h-3 w-3" />
          </button>
          <button
            type="button"
            title={status === 'dropped' ? labels.restoreTooltip : labels.dropTooltip}
            onClick={(e) => {
              e.stopPropagation();
              onToggleDrop(tableKey);
            }}
            className={`rounded p-1 hover:bg-black/10 dark:hover:bg-white/10 ${
              status === 'dropped'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-500 hover:text-rose-600 dark:text-slate-300 dark:hover:text-rose-400'
            }`}
          >
            {status === 'dropped' ? (
              <RotateCcw className="h-3 w-3" />
            ) : (
              <Trash2 className="h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            title={labels.hideTooltip}
            onClick={(e) => {
              e.stopPropagation();
              onHideFromCanvas(tableKey);
            }}
            className="rounded p-1 text-slate-400 hover:bg-black/10 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
          >
            <EyeOff className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Columns */}
      <div className="divide-y divide-slate-100 rounded-b-[10px] dark:divide-slate-800/70">
        {spec.columns.map((col) => {
          const isPk = col.isPrimaryKey || pkSet.has(col.name);
          const isFk = fkColSet.has(col.name);
          const isColHighlighted = hlColSet.has(col.name);

          return (
            <div
              key={col.name}
              title={labels.dragHint}
              className={`group relative flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] transition ${
                isColHighlighted
                  ? 'bg-indigo-100 text-indigo-950 dark:bg-indigo-950/90 dark:text-indigo-100'
                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
              }`}
            >
              {/* Loose source handles on both sides so user can drag FK from any column to any column */}
              <Handle
                type="source"
                position={Position.Left}
                id={`col:${col.name}:l`}
                className="erd-col-handle !h-2.5 !w-2.5 !-left-[6px] !border-2 !border-white !bg-indigo-500 opacity-30 transition group-hover:opacity-100 dark:!border-slate-900"
              />

              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="flex w-7 shrink-0 items-center gap-0.5">
                  {isPk && (
                    <span title={labels.pkTitle}>
                      <KeyRound className="h-3 w-3 text-amber-500" />
                    </span>
                  )}
                  {isFk && (
                    <span title={labels.fkTitle}>
                      <Link2 className="h-3 w-3 text-indigo-500 dark:text-indigo-400" />
                    </span>
                  )}
                </span>

                <span
                  className={`truncate font-mono ${
                    isPk
                      ? 'font-semibold text-slate-900 dark:text-slate-100'
                      : 'text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {col.name}
                </span>

                {!col.isNullable && (
                  <span
                    title={labels.notNullTitle}
                    className="shrink-0 rounded bg-slate-200/80 px-1 py-0.2 font-mono text-[8px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  >
                    NN
                  </span>
                )}
              </div>

              <span className="shrink-0 font-mono text-[10px] text-slate-400 dark:text-slate-500">
                {col.dataType}
              </span>

              <Handle
                type="source"
                position={Position.Right}
                id={`col:${col.name}:r`}
                className="erd-col-handle !h-2.5 !w-2.5 !-right-[6px] !border-2 !border-white !bg-indigo-500 opacity-30 transition group-hover:opacity-100 dark:!border-slate-900"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const ErdTableNode = memo(ErdTableNodeComponent);
