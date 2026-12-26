import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CellValue, ColumnInfo } from '../src/types/api.ts';
import {
  clampColumnWidth,
  computeAutoFitColumnWidth,
  DEFAULT_COLUMN_WIDTH,
  findNextEditableCell,
  formatCellTextForWidth,
  getEditorSessionKey,
  isSameEditingCell,
  isStrictlyReadOnlyIdentity,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  resetColumnWidth,
  toggleAutoFitColumnWidth,
} from '../src/utils/dataGridHelpers.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeColumn(overrides: Partial<ColumnInfo> & { name: string; dataType: string }): ColumnInfo {
  return {
    isNullable: true,
    defaultValue: null,
    isPrimaryKey: false,
    isIdentity: false,
    maxLength: null,
    numericPrecision: null,
    numericScale: null,
    ordinalPosition: 1,
    ...overrides,
  };
}

test('dataGridHelpers preserves stable editor session keys and Tab navigation across editable cells', () => {
  const columns: ColumnInfo[] = [
    makeColumn({
      name: 'id',
      dataType: 'integer',
      isPrimaryKey: true,
      isIdentity: true,
      identityGeneration: 'always',
      isNullable: false,
    }),
    makeColumn({ name: 'created_at', dataType: 'timestamp with time zone', isNullable: false }),
    makeColumn({ name: 'payload', dataType: 'jsonb', isNullable: true }),
  ];

  assert.equal(isStrictlyReadOnlyIdentity(columns[0], 'postgres'), true);
  assert.equal(isStrictlyReadOnlyIdentity(columns[1], 'postgres'), false);

  const target = {
    rowKey: 'row_0',
    colName: 'created_at',
    initialText: '2026-12-27T00:45:00Z',
  };
  assert.equal(isSameEditingCell(target, 'row_0', 'created_at'), true);
  assert.equal(isSameEditingCell(target, 'row_0', 'payload'), false);
  assert.equal(getEditorSessionKey('row_0', 'created_at'), 'row_0::created_at');

  const rows = [
    { rowKey: 'row_0', deleted: false },
    { rowKey: 'row_1', deleted: true },
    { rowKey: 'row_2', deleted: false },
  ];

  const canEdit = (row: (typeof rows)[number], col: ColumnInfo) =>
    !row.deleted && !isStrictlyReadOnlyIdentity(col, 'postgres');

  // Tab from created_at -> payload in same row
  const nextSameRow = findNextEditableCell(rows, columns, 'row_0', 'created_at', 1, canEdit);
  assert.deepEqual(nextSameRow, {
    rowKey: 'row_0',
    colName: 'payload',
    rowIndex: 0,
    colIndex: 2,
  });

  // Tab from payload wraps past deleted row_1 and read-only id to row_2.created_at
  const nextWrapped = findNextEditableCell(rows, columns, 'row_0', 'payload', 1, canEdit);
  assert.deepEqual(nextWrapped, {
    rowKey: 'row_2',
    colName: 'created_at',
    rowIndex: 2,
    colIndex: 1,
  });

  // Shift+Tab from row_2.created_at jumps back to row_0.payload
  const prevWrapped = findNextEditableCell(rows, columns, 'row_2', 'created_at', -1, canEdit);
  assert.deepEqual(prevWrapped, {
    rowKey: 'row_0',
    colName: 'payload',
    rowIndex: 0,
    colIndex: 2,
  });
});

test('dataGridHelpers clamps, auto-fits, toggles, and resets column widths cleanly', () => {
  assert.equal(clampColumnWidth(20), MIN_COLUMN_WIDTH);
  assert.equal(clampColumnWidth(2500), MAX_COLUMN_WIDTH);
  assert.equal(clampColumnWidth(Number.NaN), DEFAULT_COLUMN_WIDTH);
  assert.equal(clampColumnWidth(245.6), 246);

  const uuidCol = makeColumn({ name: 'session_uuid', dataType: 'uuid', isNullable: false });
  const shortCol = makeColumn({ name: 'ok', dataType: 'bool', isNullable: false });

  const uuidCells: CellValue[] = [
    { type: 'uuid', value: '550e8400-e29b-41d4-a716-446655440000' },
    { type: 'null' },
  ];
  const uuidWidth = computeAutoFitColumnWidth(uuidCol, uuidCells);
  assert.ok(uuidWidth >= 280 && uuidWidth <= MAX_COLUMN_WIDTH, `unexpected uuid width: ${uuidWidth}`);

  const shortWidth = computeAutoFitColumnWidth(shortCol, [{ type: 'bool', value: true }]);
  assert.ok(shortWidth >= MIN_COLUMN_WIDTH && shortWidth < DEFAULT_COLUMN_WIDTH);

  // Very long text is capped by display truncation and MAX_COLUMN_WIDTH
  const hugeText = 'x'.repeat(500);
  assert.equal(formatCellTextForWidth({ type: 'text', value: hugeText }).length, 121);
  const hugeWidth = computeAutoFitColumnWidth(
    makeColumn({ name: 'notes', dataType: 'text' }),
    [{ type: 'text', value: hugeText }],
  );
  assert.equal(hugeWidth, MAX_COLUMN_WIDTH);

  // Double-click toggle applies auto-fit width, then resets back to default on second double-click
  const afterFirstDblClick = toggleAutoFitColumnWidth({}, 'col_session_uuid', uuidWidth);
  assert.equal(afterFirstDblClick.col_session_uuid, uuidWidth);

  const afterSecondDblClick = toggleAutoFitColumnWidth(
    afterFirstDblClick,
    'col_session_uuid',
    uuidWidth,
  );
  assert.equal('col_session_uuid' in afterSecondDblClick, false);

  // Explicit reset removes only the targeted column override
  const multiSizing = { col_a: 300, col_b: 420 };
  const afterReset = resetColumnWidth(multiSizing, 'col_a');
  assert.deepEqual(afterReset, { col_b: 420 });
});

test('EditableDataGrid keeps tableColumns independent from editingCell and draft state', () => {
  const source = readFileSync(
    resolve(__dirname, '../src/components/EditableDataGrid.tsx'),
    'utf8',
  );
  // columnHelper must be declared at module scope, not inside the component body
  assert.match(source, /\nconst columnHelper = createColumnHelper<GridRowModel>\(\);/);
  // tableColumns memo must depend only on [data?.columns]
  assert.match(source, /const tableColumns = useMemo\([\s\S]*?\}, \[data\?\.columns\]\);/);
  // InlineCellEditor owns local draftText state
  assert.match(source, /const InlineCellEditor:[\s\S]*?const \[draftText, setDraftText\] = useState\(initialText\);/);
  // Column resizing is enabled on TanStack Table
  assert.match(source, /enableColumnResizing:\s*true/);
  assert.match(source, /columnResizeMode:\s*'onChange'/);
});

test('ChangeOwnPasswordModal uses three independent password visibility states', () => {
  const source = readFileSync(
    resolve(__dirname, '../src/components/ChangeOwnPasswordModal.tsx'),
    'utf8',
  );
  assert.match(source, /\[showCurrentPassword,\s*setShowCurrentPassword\]/);
  assert.match(source, /\[showNewPassword,\s*setShowNewPassword\]/);
  assert.match(source, /\[showConfirmPassword,\s*setShowConfirmPassword\]/);
  assert.doesNotMatch(source, /showPasswords/);
  assert.match(source, /INVALID_CURRENT_PASSWORD/);
});

test('i18n ru.json and en.json have exact key parity (0 missing or extra keys)', () => {
  const ru = JSON.parse(
    readFileSync(resolve(__dirname, '../src/i18n/ru.json'), 'utf8'),
  ) as Record<string, string>;
  const en = JSON.parse(
    readFileSync(resolve(__dirname, '../src/i18n/en.json'), 'utf8'),
  ) as Record<string, string>;

  const ruKeys = Object.keys(ru).sort();
  const enKeys = Object.keys(en).sort();
  const missingInEn = ruKeys.filter((k) => !(k in en));
  const missingInRu = enKeys.filter((k) => !(k in ru));

  assert.deepEqual(missingInEn, [], `Keys in ru.json missing from en.json: ${missingInEn.join(', ')}`);
  assert.deepEqual(missingInRu, [], `Keys in en.json missing from ru.json: ${missingInRu.join(', ')}`);
});
