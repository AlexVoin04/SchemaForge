import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TableSpec } from '../src/types/api.ts';
import {
  closeAllTabs,
  closeOtherTabs,
  closeTabById,
  createEmptyDataPendingChanges,
  formatDesignerTabTitle,
  formatErdTabTitle,
  handleTabsOnDisconnect,
  hasDataPendingChanges,
  openOrFocusDataTab,
  openOrFocusDesignerTab,
  openOrFocusErdTab,
  transitionDesignerTabToEdit,
  type DataGridTab,
  type DesignerTab,
  type ErdTab,
} from '../src/utils/workspaceTabs.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeSeqIdFactory(prefix = 'tab'): () => string {
  let seq = 0;
  return () => `${prefix}-${++seq}`;
}

function makeTableSpec(schema: string, name: string): TableSpec {
  return {
    schema,
    name,
    originalSchema: null,
    originalName: null,
    columns: [
      {
        name: 'id',
        originalName: null,
        dataType: 'integer',
        isNullable: false,
        defaultValue: null,
        isPrimaryKey: true,
        isIdentity: true,
        identityStrategy: 'always',
        isUnique: false,
        comment: null,
        ordinalPosition: 1,
      },
    ],
    primaryKey: ['id'],
    primaryKeyName: null,
    foreignKeys: [],
    indexes: [],
    checkConstraints: [],
    uniqueConstraints: [],
    comment: null,
  };
}

test('Data Grid tabs deduplicate by (connectionId, database, schema, table) and isolate per connection', () => {
  const nextId = makeSeqIdFactory('data');
  let tabs: DataGridTab[] = [];

  const first = openOrFocusDataTab(
    tabs,
    {
      connectionId: 'conn-1',
      database: 'natk-shedule',
      schema: 'public',
      table: 'building',
      schemaRevision: 1,
      connInfo: { connectionLabel: 'postgres@127.0.0.1', engine: 'postgres' },
    },
    nextId,
    1000,
  );
  assert.equal(first.reused, false);
  assert.equal(first.tabs.length, 1);
  assert.equal(first.activeTabId, 'data-1');
  tabs = first.tabs;

  // Opening the same table again (even with different case) switches to existing tab without duplicate
  const dup = openOrFocusDataTab(
    tabs,
    {
      connectionId: 'conn-1',
      database: 'NATK-SHEDULE',
      schema: 'PUBLIC',
      table: 'BUILDING',
      schemaRevision: 1,
    },
    nextId,
    2000,
  );
  assert.equal(dup.reused, true);
  assert.equal(dup.tabs.length, 1);
  assert.equal(dup.activeTabId, 'data-1');

  // Same table name on a different connection creates a separate tab
  const otherConn = openOrFocusDataTab(
    dup.tabs,
    {
      connectionId: 'conn-2',
      database: 'natk-shedule',
      schema: 'public',
      table: 'building',
      schemaRevision: 1,
    },
    nextId,
    3000,
  );
  assert.equal(otherConn.reused, false);
  assert.equal(otherConn.tabs.length, 2);
  assert.equal(otherConn.activeTabId, 'data-2');

  // Different table on conn-1 creates a third tab
  const secondTable = openOrFocusDataTab(
    otherConn.tabs,
    {
      connectionId: 'conn-1',
      database: 'natk-shedule',
      schema: 'public',
      table: 'rooms',
      schemaRevision: 1,
    },
    nextId,
    4000,
  );
  assert.equal(secondTable.reused, false);
  assert.equal(secondTable.tabs.length, 3);
  assert.equal(secondTable.activeTabId, 'data-3');
});

test('Table Designer edit tabs deduplicate, create tabs allow multiples, and CREATE transitions create -> edit', () => {
  const nextId = makeSeqIdFactory('des');
  let tabs: DesignerTab[] = [];

  // Open edit tab for students
  const edit1 = openOrFocusDesignerTab(
    tabs,
    {
      connectionId: 'conn-1',
      database: 'college',
      schema: 'public',
      table: 'students',
      mode: 'edit',
      initialSpec: makeTableSpec('public', 'students'),
    },
    nextId,
  );
  assert.equal(edit1.reused, false);
  assert.equal(edit1.tabs.length, 1);
  assert.equal(edit1.tabs[0].loaded, false);
  tabs = edit1.tabs;

  // Re-opening edit tab for same table focuses existing tab
  const editDup = openOrFocusDesignerTab(
    tabs,
    {
      connectionId: 'conn-1',
      database: 'college',
      schema: 'public',
      table: 'students',
      mode: 'edit',
      initialSpec: makeTableSpec('public', 'students'),
    },
    nextId,
  );
  assert.equal(editDup.reused, true);
  assert.equal(editDup.tabs.length, 1);
  assert.equal(editDup.activeTabId, 'des-1');

  // Create two separate new-table tabs in mode: 'create'
  const create1 = openOrFocusDesignerTab(
    editDup.tabs,
    {
      connectionId: 'conn-1',
      database: 'college',
      schema: 'public',
      mode: 'create',
      initialSpec: makeTableSpec('public', 'new_table'),
    },
    nextId,
  );
  const create2 = openOrFocusDesignerTab(
    create1.tabs,
    {
      connectionId: 'conn-1',
      database: 'college',
      schema: 'public',
      mode: 'create',
      initialSpec: makeTableSpec('public', 'new_table'),
    },
    nextId,
  );
  assert.equal(create1.reused, false);
  assert.equal(create2.reused, false);
  assert.equal(create2.tabs.length, 3);
  assert.equal(create2.tabs[1].mode, 'create');
  assert.equal(create2.tabs[2].mode, 'create');

  // Dynamic title reflects default vs typed table name
  assert.equal(formatDesignerTabTitle(create2.tabs[1], 'Новая таблица'), '+ Новая таблица');
  const renamedDraftTab: DesignerTab = {
    ...create2.tabs[1],
    draft: { ...create2.tabs[1].draft, name: 'teachers' },
    isDirty: true,
  };
  assert.equal(formatDesignerTabTitle(renamedDraftTab, 'Новая таблица'), '+ teachers');

  // After CREATE TABLE succeeds, tab transitions create -> edit and clears dirty flag
  const savedSpec = {
    ...makeTableSpec('public', 'teachers'),
    originalSchema: 'public',
    originalName: 'teachers',
  };
  const transitioned = transitionDesignerTabToEdit(
    create2.tabs.map((t) => (t.id === 'des-2' ? renamedDraftTab : t)),
    'des-2',
    savedSpec,
  );
  const target = transitioned.find((t) => t.id === 'des-2')!;
  assert.equal(target.mode, 'edit');
  assert.equal(target.table, 'teachers');
  assert.equal(target.schema, 'public');
  assert.equal(target.isDirty, false);
  assert.equal(target.loaded, true);
  assert.equal(formatDesignerTabTitle(target, 'Новая таблица'), 'teachers');

  // Subsequent edit open for `teachers` now deduplicates onto the transitioned tab
  const afterTransition = openOrFocusDesignerTab(
    transitioned,
    {
      connectionId: 'conn-1',
      database: 'college',
      schema: 'public',
      table: 'teachers',
      mode: 'edit',
      initialSpec: makeTableSpec('public', 'teachers'),
    },
    nextId,
  );
  assert.equal(afterTransition.reused, true);
  assert.equal(afterTransition.activeTabId, 'des-2');
});

test('ERD tabs reuse clean full-schema tabs, preserve dirty/subset tabs, and format titles accurately', () => {
  const nextId = makeSeqIdFactory('erd');
  let tabs: ErdTab[] = [];

  const first = openOrFocusErdTab(
    tabs,
    { connectionId: 'conn-1', database: 'shop', schema: 'public' },
    nextId,
    100,
  );
  assert.equal(first.reused, false);
  assert.equal(first.tabs[0].needsAutoLoad, true);
  assert.equal(first.tabs[0].isFullSchema, true);
  assert.equal(formatErdTabTitle(first.tabs[0], 'табл.', 'Новая диаграмма'), 'public');
  tabs = first.tabs;

  // Opening the same clean full-schema tab focuses it
  const reuse = openOrFocusErdTab(
    tabs,
    { connectionId: 'conn-1', database: 'shop', schema: 'public' },
    nextId,
    200,
  );
  assert.equal(reuse.reused, true);
  assert.equal(reuse.activeTabId, 'erd-1');

  // Opening a specific table focuses the same schema tab and sets focusTable + focusToken
  const focus = openOrFocusErdTab(
    reuse.tabs,
    { connectionId: 'conn-1', database: 'shop', schema: 'public', focusTable: 'orders' },
    nextId,
    300,
  );
  assert.equal(focus.reused, true);
  assert.equal(focus.activeTabId, 'erd-1');
  assert.equal(focus.tabs[0].focusTable, 'orders');
  assert.equal(focus.tabs[0].focusToken, 300);

  // If the existing tab has pending DDL diff (isDirty = true), opening the schema creates a new tab
  const dirtyTabs = focus.tabs.map((t) => ({ ...t, isDirty: true }));
  const second = openOrFocusErdTab(
    dirtyTabs,
    { connectionId: 'conn-1', database: 'shop', schema: 'public' },
    nextId,
    400,
  );
  assert.equal(second.reused, false);
  assert.equal(second.tabs.length, 2);
  assert.equal(second.activeTabId, 'erd-2');

  // Blank tab creation via '+' always creates a new tab without auto-loading
  const blank = openOrFocusErdTab(
    second.tabs,
    { connectionId: 'conn-1', database: 'shop', schema: 'public', isBlank: true },
    nextId,
    500,
  );
  assert.equal(blank.reused, false);
  assert.equal(blank.tabs.length, 3);
  assert.equal(blank.tabs[2].needsAutoLoad, false);
  assert.equal(blank.tabs[2].isFullSchema, false);

  // Title formatting for subset and loaded JSON file
  assert.equal(
    formatErdTabTitle(
      { schema: 'public', isFullSchema: false, loadedTables: ['public.a', 'public.b'] },
      'табл.',
      'Новая диаграмма',
    ),
    'public (2 табл.)',
  );
  assert.equal(
    formatErdTabTitle(
      { schema: 'public', fileName: 'lab03_erd.json', isFullSchema: false, loadedTables: ['public.a'] },
      'табл.',
      'Новая диаграмма',
    ),
    'lab03_erd.json',
  );
});

test('Closing single, other, and all tabs selects the next logical active tab', () => {
  const nextId = makeSeqIdFactory('d');
  let res = openOrFocusDataTab([], { connectionId: 'c1', database: 'db', schema: 's', table: 't1', schemaRevision: 0 }, nextId);
  res = openOrFocusDataTab(res.tabs, { connectionId: 'c1', database: 'db', schema: 's', table: 't2', schemaRevision: 0 }, nextId);
  res = openOrFocusDataTab(res.tabs, { connectionId: 'c1', database: 'db', schema: 's', table: 't3', schemaRevision: 0 }, nextId);
  assert.deepEqual(
    res.tabs.map((t) => t.id),
    ['d-1', 'd-2', 'd-3'],
  );

  // Closing active middle tab (d-2) activates right neighbor (d-3)
  const afterCloseMiddle = closeTabById(res.tabs, 'd-2', 'd-2');
  assert.deepEqual(
    afterCloseMiddle.tabs.map((t) => t.id),
    ['d-1', 'd-3'],
  );
  assert.equal(afterCloseMiddle.activeTabId, 'd-3');

  // Closing active rightmost tab (d-3) activates left neighbor (d-1)
  const afterCloseRight = closeTabById(afterCloseMiddle.tabs, 'd-3', 'd-3');
  assert.deepEqual(
    afterCloseRight.tabs.map((t) => t.id),
    ['d-1'],
  );
  assert.equal(afterCloseRight.activeTabId, 'd-1');

  // Closing inactive tab keeps active tab unchanged
  const afterCloseInactive = closeTabById(res.tabs, 'd-1', 'd-3');
  assert.equal(afterCloseInactive.activeTabId, 'd-1');
  assert.deepEqual(
    afterCloseInactive.tabs.map((t) => t.id),
    ['d-1', 'd-2'],
  );

  // Closing others keeps only the requested tab and focuses it
  const afterOthers = closeOtherTabs(res.tabs, 'd-1', 'd-2');
  assert.deepEqual(
    afterOthers.tabs.map((t) => t.id),
    ['d-2'],
  );
  assert.equal(afterOthers.activeTabId, 'd-2');

  // Closing all empties list and sets activeTabId to null
  const afterAll = closeAllTabs<DataGridTab>();
  assert.deepEqual(afterAll.tabs, []);
  assert.equal(afterAll.activeTabId, null);
});

test('handleTabsOnDisconnect closes clean tabs, preserves & marks dirty tabs disconnected, and keeps other connections', () => {
  const nextId = makeSeqIdFactory('g');
  let tabs: DataGridTab[] = [];
  tabs = openOrFocusDataTab(tabs, { connectionId: 'conn-A', database: 'db1', schema: 'public', table: 'clean_tbl', schemaRevision: 0 }, nextId).tabs;
  tabs = openOrFocusDataTab(tabs, { connectionId: 'conn-A', database: 'db1', schema: 'public', table: 'dirty_tbl', schemaRevision: 0 }, nextId).tabs;
  tabs = openOrFocusDataTab(tabs, { connectionId: 'conn-B', database: 'db2', schema: 'public', table: 'other_tbl', schemaRevision: 0 }, nextId).tabs;

  // Mark second tab dirty
  tabs = tabs.map((t) =>
    t.id === 'g-2'
      ? {
          ...t,
          isDirty: true,
          pendingChanges: {
            ...createEmptyDataPendingChanges(),
            newRows: [{ id: 'new_1', values: {} }],
          },
        }
      : t,
  );
  assert.equal(hasDataPendingChanges(tabs[0].pendingChanges), false);
  assert.equal(hasDataPendingChanges(tabs[1].pendingChanges), true);

  // Disconnect conn-A while clean tab (g-1) is active
  const afterDisconnect = handleTabsOnDisconnect(tabs, 'g-1', 'conn-A');
  assert.deepEqual(
    afterDisconnect.tabs.map((t) => ({
      id: t.id,
      conn: t.connectionId,
      dirty: t.isDirty,
      disconnected: Boolean(t.disconnected),
    })),
    [
      { id: 'g-2', conn: 'conn-A', dirty: true, disconnected: true },
      { id: 'g-3', conn: 'conn-B', dirty: false, disconnected: false },
    ],
  );
  // Active tab falls back cleanly to surviving tab at index 0 (g-2)
  assert.equal(afterDisconnect.activeTabId, 'g-2');

  // Disconnecting conn-B drops clean g-3 while keeping g-2 active
  const afterSecondDisconnect = handleTabsOnDisconnect(
    afterDisconnect.tabs,
    afterDisconnect.activeTabId,
    'conn-B',
  );
  assert.deepEqual(
    afterSecondDisconnect.tabs.map((t) => t.id),
    ['g-2'],
  );
  assert.equal(afterSecondDisconnect.activeTabId, 'g-2');
});

test('ERD stability, TableDesigner modal independence, and i18n parity with zero empty values', () => {
  const erdSource = readFileSync(
    resolve(__dirname, '../src/components/erd/ErdEditor.tsx'),
    'utf8',
  );
  // Stable module-scope nodeTypes / edgeTypes + atomic useShallow selectors
  assert.match(erdSource, /\nconst nodeTypes = \{ erdTable: ErdTableNode \};/);
  assert.match(erdSource, /\nconst edgeTypes = \{ erdFk: ErdFkEdge \};/);
  assert.match(erdSource, /useShallow\(/);
  assert.match(erdSource, /elevateEdgesOnSelect=\{true\}/);

  const designerSource = readFileSync(
    resolve(__dirname, '../src/components/TableDesigner.tsx'),
    'utf8',
  );
  assert.match(designerSource, /if \(props\.modalMode\) \{\s*return <TableDesignerCore \{\.\.\.props\} modalMode \/>;\s*\}/);

  const ru = JSON.parse(
    readFileSync(resolve(__dirname, '../src/i18n/ru.json'), 'utf8'),
  ) as Record<string, string>;
  const en = JSON.parse(
    readFileSync(resolve(__dirname, '../src/i18n/en.json'), 'utf8'),
  ) as Record<string, string>;

  const ruKeys = Object.keys(ru).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(
    ruKeys.filter((k) => !(k in en)),
    [],
    'Missing keys in en.json',
  );
  assert.deepEqual(
    enKeys.filter((k) => !(k in ru)),
    [],
    'Missing keys in ru.json',
  );
  assert.deepEqual(
    ruKeys.filter((k) => !ru[k] || !ru[k].trim()),
    [],
    'Empty values in ru.json',
  );
  assert.deepEqual(
    enKeys.filter((k) => !en[k] || !en[k].trim()),
    [],
    'Empty values in en.json',
  );
});
