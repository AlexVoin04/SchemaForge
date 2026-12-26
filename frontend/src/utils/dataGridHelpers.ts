import type { CellValue, ColumnInfo, DbEngine } from '../types/api';

export const ACTIONS_COLUMN_WIDTH = 72;
export const DEFAULT_COLUMN_WIDTH = 180;
export const MIN_COLUMN_WIDTH = 80;
export const MAX_COLUMN_WIDTH = 900;

export interface EditingCellTarget {
  rowKey: string;
  colName: string;
  initialText: string;
}

export function isStrictlyReadOnlyIdentity(col: ColumnInfo, engine: DbEngine): boolean {
  if (col.identityGeneration === 'always' || col.identityGeneration === 'identity') {
    return true;
  }
  if (col.identityGeneration === 'serial' || col.identityGeneration === 'byDefault') {
    return false;
  }
  if (!col.isIdentity) return false;
  if (engine === 'mssql') return true;
  const isSerial =
    col.dataType.toLowerCase().includes('serial') ||
    (col.defaultValue?.toLowerCase().startsWith('nextval(') ?? false);
  return !isSerial;
}

export function clampColumnWidth(
  width: number,
  min = MIN_COLUMN_WIDTH,
  max = MAX_COLUMN_WIDTH,
): number {
  if (!Number.isFinite(width)) return DEFAULT_COLUMN_WIDTH;
  return Math.round(Math.max(min, Math.min(max, width)));
}

export function formatCellTextForWidth(cell: CellValue | undefined): string {
  if (!cell || cell.type === 'null') return 'NULL';
  if (cell.type === 'bool') return cell.value ? 'true' : 'false';
  if (cell.type === 'text' && cell.value === '') return '"" (empty)';
  const raw = cell.type === 'json' ? JSON.stringify(cell.value) : String(cell.value);
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
}

/**
 * Estimates a comfortable column width in pixels based on the column header
 * (name + data type metadata) and currently visible row cell values.
 */
export function computeAutoFitColumnWidth(
  col: Pick<ColumnInfo, 'name' | 'dataType' | 'isPrimaryKey' | 'isNullable'>,
  visibleCells: (CellValue | undefined)[],
  opts?: { min?: number; max?: number },
): number {
  const min = opts?.min ?? MIN_COLUMN_WIDTH;
  const max = opts?.max ?? MAX_COLUMN_WIDTH;

  const titleWidth = col.name.length * 7.8 + (col.isPrimaryKey ? 18 : 0) + 44;
  const subtitleText = `${col.dataType}${col.isNullable ? ' • NULL' : ''}`;
  const subtitleWidth = subtitleText.length * 6.4 + 44;

  let maxCellWidth = 0;
  for (const cell of visibleCells) {
    const text = formatCellTextForWidth(cell);
    // Monospace 12px glyphs average ~7.4px; include horizontal padding and expand icon space.
    const estimated = text.length * 7.4 + 42;
    if (estimated > maxCellWidth) {
      maxCellWidth = estimated;
    }
  }

  return clampColumnWidth(Math.max(titleWidth, subtitleWidth, maxCellWidth), min, max);
}

/**
 * Applies the auto-fit width to `colId` in TanStack Table's `columnSizing` map.
 * If the column is already sized to `autoFitWidth` (within 2px), resets it back to
 * the default width by removing its override.
 */
export function toggleAutoFitColumnWidth(
  currentSizing: Record<string, number>,
  colId: string,
  autoFitWidth: number,
  defaultWidth = DEFAULT_COLUMN_WIDTH,
): Record<string, number> {
  const target = clampColumnWidth(autoFitWidth);
  const current = currentSizing[colId];
  const next = { ...currentSizing };

  if (current !== undefined && Math.abs(current - target) <= 2) {
    delete next[colId];
    return next;
  }

  if (current === undefined && Math.abs(defaultWidth - target) <= 2) {
    return next;
  }

  next[colId] = target;
  return next;
}

export function resetColumnWidth(
  currentSizing: Record<string, number>,
  colId: string,
): Record<string, number> {
  if (!(colId in currentSizing)) return currentSizing;
  const next = { ...currentSizing };
  delete next[colId];
  return next;
}

export function isSameEditingCell(
  target: EditingCellTarget | null,
  rowKey: string,
  colName: string,
): boolean {
  return target !== null && target.rowKey === rowKey && target.colName === colName;
}

export function getEditorSessionKey(rowKey: string, colName: string): string {
  return `${rowKey}::${colName}`;
}

/**
 * Finds the next or previous editable cell coordinate (for Tab / Shift+Tab navigation)
 * scanning left-to-right across columns and wrapping across rows.
 */
export function findNextEditableCell<TRow extends { rowKey: string }>(
  rows: TRow[],
  columns: ColumnInfo[],
  currentRowKey: string,
  currentColName: string,
  direction: 1 | -1,
  canEdit: (row: TRow, col: ColumnInfo) => boolean,
): { rowKey: string; colName: string; rowIndex: number; colIndex: number } | null {
  const startRowIdx = rows.findIndex((r) => r.rowKey === currentRowKey);
  const startColIdx = columns.findIndex((c) => c.name === currentColName);
  if (startRowIdx < 0 || startColIdx < 0 || rows.length === 0 || columns.length === 0) {
    return null;
  }

  const totalCells = rows.length * columns.length;
  let flatIdx = startRowIdx * columns.length + startColIdx;

  for (let step = 1; step < totalCells; step++) {
    flatIdx += direction;
    if (flatIdx < 0 || flatIdx >= totalCells) {
      return null;
    }
    const rIdx = Math.floor(flatIdx / columns.length);
    const cIdx = flatIdx % columns.length;
    const row = rows[rIdx];
    const col = columns[cIdx];
    if (canEdit(row, col)) {
      return {
        rowKey: row.rowKey,
        colName: col.name,
        rowIndex: rIdx,
        colIndex: cIdx,
      };
    }
  }

  return null;
}
