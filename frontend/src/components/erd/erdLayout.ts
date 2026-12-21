import dagre from '@dagrejs/dagre';
import { getNodesBounds, getViewportForBounds } from '@xyflow/react';
import { toPng, toSvg } from 'html-to-image';
import type { DbEngine, TableRef, TableSpec } from '../../types/api';
import type { ErdFkEdgeType } from './ErdFkEdge';
import type { ErdTableNodeType } from './ErdTableNode';

export interface DiagramJsonFile {
  version: 1;
  exportedAt: string;
  engine: DbEngine;
  database: string;
  schema: string;
  loadedTables: string[];
  originalSpecs: Record<string, TableSpec>;
  workingSpecs: Record<string, TableSpec>;
  droppedTables: TableRef[];
  nodePositions: Record<string, { x: number; y: number }>;
}

export function estimateNodeSize(node: ErdTableNodeType): { width: number; height: number } {
  const longestCol = node.data.spec.columns.reduce(
    (max, col) => Math.max(max, col.name.length + col.dataType.length + 12),
    node.data.spec.name.length + node.data.spec.schema.length + 8,
  );
  const width = Math.min(340, Math.max(276, longestCol * 7 + 50));
  const rowCount = Math.max(1, node.data.spec.columns.length);
  const height = 50 + rowCount * 30 + 10;
  return { width, height };
}

export function computeAutoLayout(
  nodes: ErdTableNodeType[],
  edges: ErdFkEdgeType[],
  direction: 'LR' | 'TB' = 'LR',
): Record<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({
    rankdir: direction,
    nodesep: direction === 'LR' ? 60 : 80,
    ranksep: direction === 'LR' ? 120 : 90,
    edgesep: 30,
    marginx: 40,
    marginy: 40,
  });
  g.setDefaultEdgeLabel(() => ({}));

  const sizes = new Map<string, { width: number; height: number }>();
  for (const node of nodes) {
    const size = estimateNodeSize(node);
    sizes.set(node.id, size);
    g.setNode(node.id, size);
  }

  for (const edge of edges) {
    if (edge.data?.status === 'deleted') continue;
    if (edge.source !== edge.target && sizes.has(edge.source) && sizes.has(edge.target)) {
      g.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(g);

  const positions: Record<string, { x: number; y: number }> = {};
  for (const node of nodes) {
    const layoutNode = g.node(node.id);
    const size = sizes.get(node.id) ?? { width: 290, height: 180 };
    if (layoutNode) {
      positions[node.id] = {
        x: Math.round(layoutNode.x - size.width / 2),
        y: Math.round(layoutNode.y - size.height / 2),
      };
    } else {
      positions[node.id] = { ...node.position };
    }
  }

  return positions;
}

export function downloadTextFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function exportDiagramJson(payload: Omit<DiagramJsonFile, 'version' | 'exportedAt'>): string {
  const doc: DiagramJsonFile = {
    version: 1,
    exportedAt: new Date().toISOString(),
    ...payload,
  };
  return JSON.stringify(doc, null, 2);
}

export function parseDiagramJson(raw: string): DiagramJsonFile {
  const parsed = JSON.parse(raw) as Partial<DiagramJsonFile>;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.loadedTables)) {
    throw new Error('Invalid ERD diagram JSON format');
  }
  return {
    version: 1,
    exportedAt: parsed.exportedAt ?? new Date().toISOString(),
    engine: parsed.engine === 'mssql' ? 'mssql' : 'postgres',
    database: typeof parsed.database === 'string' ? parsed.database : '',
    schema: typeof parsed.schema === 'string' ? parsed.schema : '',
    loadedTables: parsed.loadedTables.filter((t): t is string => typeof t === 'string'),
    originalSpecs:
      parsed.originalSpecs && typeof parsed.originalSpecs === 'object' ? parsed.originalSpecs : {},
    workingSpecs:
      parsed.workingSpecs && typeof parsed.workingSpecs === 'object' ? parsed.workingSpecs : {},
    droppedTables: Array.isArray(parsed.droppedTables) ? parsed.droppedTables : [],
    nodePositions:
      parsed.nodePositions && typeof parsed.nodePositions === 'object' ? parsed.nodePositions : {},
  };
}

export async function exportErdToImage(
  nodes: ErdTableNodeType[],
  format: 'png' | 'svg',
  isDark: boolean,
): Promise<string> {
  const viewportEl = document.querySelector<HTMLElement>('.react-flow__viewport');
  if (!viewportEl) {
    throw new Error('ERD canvas viewport not found');
  }
  if (nodes.length === 0) {
    throw new Error('No tables on the diagram to export');
  }

  const bounds = getNodesBounds(nodes);
  const padding = 60;
  const imgWidth = Math.max(800, Math.ceil(bounds.width + padding * 2));
  const imgHeight = Math.max(500, Math.ceil(bounds.height + padding * 2));
  const viewport = getViewportForBounds(bounds, imgWidth, imgHeight, 0.25, 2, 0.08);
  const bg = isDark ? '#1e1f22' : '#ffffff';

  const options = {
    backgroundColor: bg,
    width: imgWidth,
    height: imgHeight,
    style: {
      width: `${imgWidth}px`,
      height: `${imgHeight}px`,
      transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
    },
    filter: (node: Node) => {
      if (!(node instanceof HTMLElement)) return true;
      return !node.classList.contains('react-flow__handle');
    },
  };

  return format === 'png'
    ? toPng(viewportEl, { ...options, pixelRatio: 2 })
    : toSvg(viewportEl, options);
}
