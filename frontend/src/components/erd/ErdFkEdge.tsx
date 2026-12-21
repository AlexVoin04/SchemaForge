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
import {
  computeCardinalityGeometry,
  type CardinalityGeometry,
} from './erdCardinality';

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

const CardinalitySymbol: React.FC<{
  geometry: CardinalityGeometry;
  color: string;
  strokeWidth: number;
  role: 'start' | 'end';
}> = ({ geometry, color, strokeWidth, role }) => {
  const stem = geometry.segments[0];
  const extraSegments =
    geometry.kind === 'one' ? geometry.segments.slice(1) : [geometry.segments[geometry.segments.length - 1]];

  return (
    <g
      className="erd-cardinality-symbol"
      data-cardinality={geometry.kind}
      data-role={role}
      data-direction={geometry.direction}
      style={{ pointerEvents: 'none' }}
    >
      {stem && (
        <line
          x1={stem.x1}
          y1={stem.y1}
          x2={stem.x2}
          y2={stem.y2}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />
      )}
      {geometry.forkPath && (
        <path
          d={geometry.forkPath}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {extraSegments.map((seg, idx) => (
        <line
          key={idx}
          x1={seg.x1}
          y1={seg.y1}
          x2={seg.x2}
          y2={seg.y2}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />
      ))}
    </g>
  );
};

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
  const startKind = data?.cardinality === '1:1' ? 'one' : 'many';
  const startGeo = computeCardinalityGeometry(sourceX, sourceY, sourcePosition, startKind);
  const endGeo = computeCardinalityGeometry(targetX, targetY, targetPosition, 'one');

  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX: startGeo.edgeAttach.x,
    sourceY: startGeo.edgeAttach.y,
    sourcePosition,
    targetX: endGeo.edgeAttach.x,
    targetY: endGeo.edgeAttach.y,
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

  const lineStrokeWidth = isActive ? 2.2 : 1.5;
  const hitPath = `M ${sourceX} ${sourceY} L ${startGeo.edgeAttach.x} ${startGeo.edgeAttach.y} ${edgePath} M ${endGeo.edgeAttach.x} ${endGeo.edgeAttach.y} L ${targetX} ${targetY}`;

  return (
    <g className="erd-fk-edge-group">
      {/* Wide transparent hover & click hit target covering line and markers */}
      <path
        d={hitPath}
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
        style={{
          stroke: strokeColor,
          strokeWidth: lineStrokeWidth,
          strokeDasharray: data.status === 'deleted' ? '6 4' : undefined,
          transition: 'stroke 150ms',
          pointerEvents: 'none',
        }}
      />

      {/* Explicit inline cardinality symbols (no SVG <marker> / url(#...) references) */}
      <CardinalitySymbol
        geometry={startGeo}
        color={strokeColor}
        strokeWidth={lineStrokeWidth}
        role="start"
      />
      <CardinalitySymbol
        geometry={endGeo}
        color={strokeColor}
        strokeWidth={lineStrokeWidth}
        role="end"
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
            <div className="flex max-w-[280px] flex-col items-center gap-1 rounded-xl border-2 border-indigo-400/90 bg-white px-2.5 py-1.5 text-[10px] shadow-2xl ring-2 ring-indigo-500/20 dark:border-indigo-500/80 dark:bg-slate-900">
              <div className="flex w-full min-w-0 items-center justify-center gap-1.5">
                <span
                  className={`shrink-0 rounded px-1 py-0.2 font-mono text-[9px] font-bold ${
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
                  title={data.fkName}
                  className={`min-w-0 break-all text-center font-mono font-semibold leading-tight text-slate-800 dark:text-slate-100 ${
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
                    className="shrink-0 rounded p-0.5 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/60"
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
                    className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center font-mono text-[9px] leading-tight text-slate-600 dark:text-slate-300">
                <span className="break-all">
                  {data.sourceColumn} → {data.targetColumn}
                </span>
                <span className="opacity-40">·</span>
                <span className="whitespace-nowrap">DEL: {data.onDelete}</span>
                <span className="opacity-40">·</span>
                <span className="whitespace-nowrap">UPD: {data.onUpdate}</span>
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
    </g>
  );
};

export const ErdFkEdge = memo(ErdFkEdgeComponent);
