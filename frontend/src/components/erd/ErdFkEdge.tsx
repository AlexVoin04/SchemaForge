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
      ? 'var(--danger)'
      : data.status === 'added'
        ? 'var(--run)'
        : isActive
          ? 'var(--accent)'
          : 'var(--text-muted)';

  const lineStrokeWidth = isActive ? 2.1 : 1.4;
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
            <div
              style={{ boxShadow: 'var(--shadow-popover)' }}
              className="flex max-w-[280px] flex-col items-center gap-1 rounded-[var(--radius-md)] border border-[var(--accent)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[10px]"
            >
              <div className="flex w-full min-w-0 items-center justify-center gap-1.5">
                <span
                  className={`shrink-0 rounded-[var(--radius-sm)] border px-1 py-0.2 font-mono text-[9px] font-semibold ${
                    data.status === 'deleted'
                      ? 'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)]'
                      : data.status === 'added'
                        ? 'border-[var(--run-border)] bg-[var(--run-subtle)] text-[var(--run)]'
                        : 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                  }`}
                >
                  {data.cardinality}
                </span>
                <span
                  title={data.fkName}
                  className={`min-w-0 break-all text-center font-mono font-semibold leading-tight text-[var(--text)] ${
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
                    className="shrink-0 rounded p-0.5 text-[var(--run)] hover:bg-[var(--run-subtle)]"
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
                    className="shrink-0 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--danger-subtle)] hover:text-[var(--danger)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center font-mono text-[9px] leading-tight text-[var(--text-secondary)]">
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
              className={`cursor-pointer rounded-[var(--radius-sm)] border px-1.5 py-0.2 font-mono text-[9px] font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] ${
                data.status === 'deleted'
                  ? 'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)] line-through'
                  : data.status === 'added'
                    ? 'border-[var(--run-border)] bg-[var(--run-subtle)] text-[var(--run)]'
                    : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-muted)]'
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
