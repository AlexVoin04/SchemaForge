import React, { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { RotateCcw, Trash2 } from 'lucide-react';
import type { ForeignKeyAction } from '../../types/api';

export type ErdEdgeStatus = 'clean' | 'added' | 'deleted';

export interface ErdFkEdgeData extends Record<string, unknown> {
  fkName: string;
  sourceTableKey: string;
  sourceColumn: string;
  targetTableKey: string;
  targetColumn: string;
  cardinality: '1:1' | '1:N';
  onDelete: ForeignKeyAction;
  onUpdate: ForeignKeyAction;
  status: ErdEdgeStatus;
  isHovered: boolean;
  labels: {
    deleteFk: string;
    undoDeleteFk: string;
    addedBadge: string;
    deletedBadge: string;
  };
  onHover: (edgeId: string | null) => void;
  onSelect: (edgeId: string) => void;
  onDeleteFk: (edgeId: string) => void;
  onRestoreFk: (edgeId: string) => void;
}

export type ErdFkEdgeType = Edge<ErdFkEdgeData, 'erdFk'>;

const ErdFkEdgeComponent: React.FC<EdgeProps<ErdFkEdgeType>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}) => {
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 10,
  });

  if (!data) return null;

  const isActive = data.isHovered || !!selected;

  const strokeColor =
    data.status === 'deleted'
      ? '#f43f5e'
      : data.status === 'added'
        ? '#10b981'
        : isActive
          ? '#6366f1'
          : '#64748b';

  const variant =
    data.status === 'deleted'
      ? 'deleted'
      : data.status === 'added'
        ? 'added'
        : isActive
          ? 'active'
          : 'default';

  const markerStart =
    data.cardinality === '1:1'
      ? `url(#erd-one-${variant})`
      : `url(#erd-many-${variant})`;
  const markerEnd = `url(#erd-one-${variant})`;

  return (
    <>
      {/* Wide transparent hover & click hit target */}
      <path
        d={edgePath}
        fill="none"
        stroke="transparent"
        strokeWidth={18}
        className="react-flow__edge-interaction cursor-pointer"
        style={{ pointerEvents: 'stroke' }}
        onMouseEnter={() => data.onHover(id)}
        onMouseLeave={() => data.onHover(null)}
        onClick={(e) => {
          e.stopPropagation();
          data.onSelect(id);
        }}
      />

      <BaseEdge
        id={id}
        path={edgePath}
        markerStart={markerStart}
        markerEnd={markerEnd}
        style={{
          stroke: strokeColor,
          strokeWidth: isActive ? 2.6 : 1.6,
          strokeDasharray: data.status === 'deleted' ? '6 4' : undefined,
          transition: 'stroke 150ms, stroke-width 150ms',
          pointerEvents: 'none',
        }}
      />

      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: 'all',
            zIndex: isActive ? 1001 : 10,
          }}
          className="nodrag nopan"
          onMouseEnter={() => data.onHover(id)}
          onMouseLeave={() => data.onHover(null)}
          onClick={(e) => {
            e.stopPropagation();
            data.onSelect(id);
          }}
        >
          {isActive ? (
            <div className="flex flex-col items-center gap-1 rounded-xl border-2 border-indigo-400/90 bg-white px-2.5 py-1.5 text-[10px] shadow-2xl ring-2 ring-indigo-500/20 dark:border-indigo-500/80 dark:bg-slate-900">
              <div className="flex items-center gap-1.5">
                <span
                  className={`rounded px-1 py-0.2 font-mono text-[9px] font-bold ${
                    data.status === 'deleted'
                      ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300'
                      : data.status === 'added'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                        : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                  }`}
                >
                  {data.cardinality}
                </span>
                <span
                  className={`font-mono font-semibold text-slate-800 dark:text-slate-100 ${
                    data.status === 'deleted' ? 'line-through opacity-75' : ''
                  }`}
                >
                  {data.fkName}
                </span>
                {data.status === 'deleted' ? (
                  <button
                    type="button"
                    title={data.labels.undoDeleteFk}
                    onClick={(e) => {
                      e.stopPropagation();
                      data.onRestoreFk(id);
                    }}
                    className="rounded p-0.5 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/60"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                ) : (
                  <button
                    type="button"
                    title={data.labels.deleteFk}
                    onClick={(e) => {
                      e.stopPropagation();
                      data.onDeleteFk(id);
                    }}
                    className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
              <div className="whitespace-nowrap font-mono text-[9px] text-slate-600 dark:text-slate-300">
                {data.sourceColumn} → {data.targetColumn} · DEL: {data.onDelete} · UPD: {data.onUpdate}
              </div>
            </div>
          ) : (
            <div
              className={`cursor-pointer rounded border px-1.5 py-0.2 font-mono text-[9px] font-semibold shadow-xs transition hover:border-indigo-400 hover:text-indigo-600 ${
                data.status === 'deleted'
                  ? 'border-rose-300 bg-rose-50 text-rose-700 line-through dark:border-rose-800 dark:bg-rose-950/90 dark:text-rose-300'
                  : data.status === 'added'
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/90 dark:text-emerald-300'
                    : 'border-slate-200 bg-white/95 text-slate-500 dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-400'
              }`}
            >
              {data.cardinality}
            </div>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
};

export const ErdFkEdge = memo(ErdFkEdgeComponent);
