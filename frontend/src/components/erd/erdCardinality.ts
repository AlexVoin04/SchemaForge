/**
 * Pure geometry helpers for ERD crow's foot cardinality symbols.
 *
 * All coordinates are computed in fixed pixels strictly outside the node border/handle
 * along the handle's outward normal so symbols never scale with strokeWidth and never
 * overlap table columns.
 */

export type CardinalityDirection = 'left' | 'right' | 'top' | 'bottom';
export type CardinalityKind = 'one' | 'many';

export interface Point2D {
  x: number;
  y: number;
}

export interface Segment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface CardinalityGeometry {
  kind: CardinalityKind;
  direction: CardinalityDirection;
  anchor: Point2D;
  edgeAttach: Point2D;
  forkPath: string;
  segments: Segment2D[];
  points: Point2D[];
}

/** Distance from the handle anchor to the nearest part of the symbol (px). */
export const CARDINALITY_GAP = 1.5;
/** Total outward extent from anchor to where the connecting edge line attaches (px). */
export const CARDINALITY_ATTACH_OFFSET = 13.5;
/** Half-width of bars and crow's foot fork (px). Total span = 11 px. */
export const CARDINALITY_HALF_WIDTH = 5.5;

const ONE_BAR_OFFSETS: readonly [number, number] = [5.5, 9.5];
const MANY_APEX_OFFSET = 11.0;
const MANY_BAR_OFFSET = 13.5;
const MANY_BAR_HALF_WIDTH = 5.0;

export function getOutwardVector(direction: CardinalityDirection): {
  dx: number;
  dy: number;
  px: number;
  py: number;
} {
  switch (direction) {
    case 'right':
      return { dx: 1, dy: 0, px: 0, py: 1 };
    case 'left':
      return { dx: -1, dy: 0, px: 0, py: -1 };
    case 'bottom':
      return { dx: 0, dy: 1, px: -1, py: 0 };
    case 'top':
      return { dx: 0, dy: -1, px: 1, py: 0 };
  }
}

function project(
  anchor: Point2D,
  dx: number,
  dy: number,
  px: number,
  py: number,
  along: number,
  perp: number,
): Point2D {
  return {
    x: anchor.x + dx * along + px * perp,
    y: anchor.y + dy * along + py * perp,
  };
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Computes fixed-pixel inline SVG geometry for an ERD cardinality symbol (`one` = `||`
 * or `many` = crow's foot with bar) positioned strictly outside the node boundary.
 */
export function computeCardinalityGeometry(
  anchorX: number,
  anchorY: number,
  direction: CardinalityDirection,
  kind: CardinalityKind,
): CardinalityGeometry {
  const anchor: Point2D = { x: anchorX, y: anchorY };
  const { dx, dy, px, py } = getOutwardVector(direction);
  const edgeAttach = project(anchor, dx, dy, px, py, CARDINALITY_ATTACH_OFFSET, 0);

  const segments: Segment2D[] = [];
  const points: Point2D[] = [];

  const stemStart = project(anchor, dx, dy, px, py, CARDINALITY_GAP, 0);
  segments.push({
    x1: stemStart.x,
    y1: stemStart.y,
    x2: edgeAttach.x,
    y2: edgeAttach.y,
  });
  points.push(stemStart, edgeAttach);

  if (kind === 'one') {
    for (const barOffset of ONE_BAR_OFFSETS) {
      const a = project(anchor, dx, dy, px, py, barOffset, -CARDINALITY_HALF_WIDTH);
      const b = project(anchor, dx, dy, px, py, barOffset, CARDINALITY_HALF_WIDTH);
      segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      points.push(a, b);
    }

    return {
      kind,
      direction,
      anchor,
      edgeAttach,
      forkPath: '',
      segments,
      points,
    };
  }

  // Crow's foot ("many"): outer prongs at CARDINALITY_GAP near card border,
  // converging outward to MANY_APEX_OFFSET, with a perpendicular bar at MANY_BAR_OFFSET.
  const topTip = project(anchor, dx, dy, px, py, CARDINALITY_GAP, -CARDINALITY_HALF_WIDTH);
  const bottomTip = project(anchor, dx, dy, px, py, CARDINALITY_GAP, CARDINALITY_HALF_WIDTH);
  const apex = project(anchor, dx, dy, px, py, MANY_APEX_OFFSET, 0);
  const barA = project(anchor, dx, dy, px, py, MANY_BAR_OFFSET, -MANY_BAR_HALF_WIDTH);
  const barB = project(anchor, dx, dy, px, py, MANY_BAR_OFFSET, MANY_BAR_HALF_WIDTH);

  segments.push(
    { x1: topTip.x, y1: topTip.y, x2: apex.x, y2: apex.y },
    { x1: bottomTip.x, y1: bottomTip.y, x2: apex.x, y2: apex.y },
    { x1: barA.x, y1: barA.y, x2: barB.x, y2: barB.y },
  );
  points.push(topTip, bottomTip, apex, barA, barB);

  const forkPath = `M ${fmt(topTip.x)} ${fmt(topTip.y)} L ${fmt(apex.x)} ${fmt(apex.y)} L ${fmt(bottomTip.x)} ${fmt(bottomTip.y)}`;

  return {
    kind,
    direction,
    anchor,
    edgeAttach,
    forkPath,
    segments,
    points,
  };
}

/**
 * Verifies that every rendered point of a cardinality symbol lies strictly outside
 * the node boundary defined by `(anchor, direction)`.
 */
export function isCardinalityStrictlyOutside(geometry: CardinalityGeometry): boolean {
  const { dx, dy } = getOutwardVector(geometry.direction);
  return geometry.points.every((pt) => {
    const signedDist = (pt.x - geometry.anchor.x) * dx + (pt.y - geometry.anchor.y) * dy;
    return signedDist > 0;
  });
}
