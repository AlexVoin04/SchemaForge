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
      ? 'border border-dashed border-[var(--danger)] opacity-70'
      : status === 'new'
        ? 'border-[1.5px] border-[var(--run)]'
        : status === 'modified'
          ? 'border-[1.5px] border-[var(--warning)]'
          : isHighlighted || selected
            ? 'border-[1.5px] border-[var(--accent)] ring-1 ring-[var(--accent-border)]'
            : 'border border-[var(--border)]';

  const headerBg =
    status === 'dropped'
      ? 'bg-[var(--danger-subtle)] text-[var(--text)]'
      : status === 'new'
        ? 'bg-[var(--run-subtle)] text-[var(--text)]'
        : status === 'modified'
          ? 'bg-[var(--warning-subtle)] text-[var(--text)]'
          : 'bg-[var(--bg-surface)] text-[var(--text)]';

  return (
    <div
      style={{ boxShadow: 'var(--shadow-erd-card)' }}
      className={`min-w-[260px] max-w-[320px] overflow-visible rounded-[var(--radius-md)] bg-[var(--bg-elevated)] transition-colors ${borderClass}`}
    >
      {/* Header */}
      <div
        className={`flex items-center justify-between gap-2 rounded-t-[5px] border-b border-[var(--border)] px-2.5 py-1.5 ${headerBg}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Table2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
              {spec.schema}
            </div>
            <div
              className={`truncate font-mono text-xs font-semibold text-[var(--text)] ${
                status === 'dropped' ? 'line-through' : ''
              }`}
            >
              {spec.name}
            </div>
          </div>
          {status !== 'clean' && (
            <span
              className={`shrink-0 rounded-[var(--radius-sm)] border px-1 py-0.2 font-mono text-[9px] font-semibold uppercase ${
                status === 'new'
                  ? 'border-[var(--run-border)] bg-[var(--run-subtle)] text-[var(--run)]'
                  : status === 'modified'
                    ? 'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning)]'
                    : 'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)]'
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
            className="rounded-[var(--radius-sm)] p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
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
            className={`rounded-[var(--radius-sm)] p-1 ${
              status === 'dropped'
                ? 'text-[var(--run)] hover:bg-[var(--run-subtle)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--danger-subtle)] hover:text-[var(--danger)]'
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
            className="rounded-[var(--radius-sm)] p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
          >
            <EyeOff className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Columns */}
      <div className="divide-y divide-[var(--border-subtle)] rounded-b-[5px]">
        {spec.columns.map((col) => {
          const isPk = col.isPrimaryKey || pkSet.has(col.name);
          const isFk = fkColSet.has(col.name);
          const isColHighlighted = hlColSet.has(col.name);

          return (
            <div
              key={col.name}
              title={labels.dragHint}
              className={`group relative flex items-center justify-between gap-2 px-2.5 py-1 text-[11px] transition-colors ${
                isColHighlighted
                  ? 'bg-[var(--bg-selected)] text-[var(--text)]'
                  : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              {/* Loose source handles on both sides so user can drag FK from any column to any column */}
              <Handle
                type="source"
                position={Position.Left}
                id={`col:${col.name}:l`}
                className="erd-col-handle !h-2.5 !w-2.5 !-left-[6px] !border-2 !border-[var(--bg-elevated)] !bg-[var(--accent)] opacity-25 transition group-hover:opacity-100"
              />

              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="flex w-7 shrink-0 items-center gap-0.5">
                  {isPk && (
                    <span title={labels.pkTitle}>
                      <KeyRound className="h-3 w-3 text-[var(--pk)]" />
                    </span>
                  )}
                  {isFk && (
                    <span title={labels.fkTitle}>
                      <Link2 className="h-3 w-3 text-[var(--accent)]" />
                    </span>
                  )}
                </span>

                <span
                  className={`truncate font-mono ${
                    isPk ? 'font-semibold text-[var(--text)]' : 'text-[var(--text)]'
                  }`}
                >
                  {col.name}
                </span>

                {!col.isNullable && (
                  <span
                    title={labels.notNullTitle}
                    className="shrink-0 rounded-[2px] border border-[var(--border)] bg-[var(--bg-surface)] px-1 font-mono text-[8px] font-semibold text-[var(--text-muted)]"
                  >
                    NN
                  </span>
                )}
              </div>

              <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                {col.dataType}
              </span>

              <Handle
                type="source"
                position={Position.Right}
                id={`col:${col.name}:r`}
                className="erd-col-handle !h-2.5 !w-2.5 !-right-[6px] !border-2 !border-[var(--bg-elevated)] !bg-[var(--accent)] opacity-25 transition group-hover:opacity-100"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const ErdTableNode = memo(ErdTableNodeComponent);
