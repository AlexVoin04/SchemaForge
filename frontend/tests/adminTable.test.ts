import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyRangeSelection,
  canDeleteRole,
  canDropDatabase,
  computeFacetCounts,
  filterItems,
  getHeaderCheckboxState,
  getRoleAttributeKeys,
  getRoleAttributeWeight,
  isBulkConfirmValid,
  naturalCompare,
  pruneSelection,
  sortItems,
  toggleFilterOption,
  toggleSelectAllVisible,
  toggleSort,
} from '../src/utils/adminTable.ts';

test('naturalCompare sorts numeric suffixes in logical order', () => {
  const dbs = ['db10', 'db2', 'db1', 'DB3', 'db20'];
  assert.deepEqual(dbs.sort(naturalCompare), ['db1', 'db2', 'DB3', 'db10', 'db20']);

  const tests = ['test-10', 'test-2', 'test-01', 'test-11', 'test-3'];
  assert.deepEqual(tests.sort(naturalCompare), [
    'test-01',
    'test-2',
    'test-3',
    'test-10',
    'test-11',
  ]);
});

test('sortItems sorts strings naturally, numbers numerically, and puts nulls last', () => {
  const rows = [
    { name: 'db10', durationMs: 250 },
    { name: 'db2', durationMs: null as number | null },
    { name: 'db1', durationMs: 40 },
    { name: 'db3', durationMs: 1200 },
  ];

  const byNameAsc = sortItems(rows, { key: 'name', direction: 'asc' }, (r) => r.name);
  assert.deepEqual(
    byNameAsc.map((r) => r.name),
    ['db1', 'db2', 'db3', 'db10'],
  );

  const byDurationAsc = sortItems(
    rows,
    { key: 'durationMs', direction: 'asc' },
    (r) => r.durationMs,
  );
  assert.deepEqual(
    byDurationAsc.map((r) => r.durationMs),
    [40, 250, 1200, null],
  );

  const byDurationDesc = sortItems(
    rows,
    { key: 'durationMs', direction: 'desc' },
    (r) => r.durationMs,
  );
  assert.deepEqual(
    byDurationDesc.map((r) => r.durationMs),
    [1200, 250, 40, null],
  );

  assert.deepEqual(
    sortItems(rows, null, (r) => r.name),
    rows,
  );
});

test('toggleSort cycles asc -> desc -> null (or asc -> desc when allowUnsorted=false)', () => {
  let state = toggleSort(null, 'name');
  assert.deepEqual(state, { key: 'name', direction: 'asc' });
  state = toggleSort(state, 'name');
  assert.deepEqual(state, { key: 'name', direction: 'desc' });
  state = toggleSort(state, 'name');
  assert.equal(state, null);

  const locked = toggleSort({ key: 'name', direction: 'desc' }, 'name', false);
  assert.deepEqual(locked, { key: 'name', direction: 'asc' });

  const switched = toggleSort({ key: 'name', direction: 'desc' }, 'owner');
  assert.deepEqual(switched, { key: 'owner', direction: 'asc' });
});

test('filterItems combines search query with OR-within-section and AND-between-sections', () => {
  const dbs = [
    { name: 'lab_01', isSystem: false, ownerName: 'alice' },
    { name: 'lab_02', isSystem: false, ownerName: 'bob' },
    { name: 'exam_01', isSystem: false, ownerName: 'alice' },
    { name: 'shop_db', isSystem: false, ownerName: 'carol' },
    { name: 'master', isSystem: true, ownerName: 'sa' },
    { name: 'model', isSystem: true, ownerName: 'sa' },
  ];

  const getSearch = (d: (typeof dbs)[number]) => [d.name, d.ownerName];
  const getFilters = (d: (typeof dbs)[number], section: string) => {
    if (section === 'type') return [d.isSystem ? 'system' : 'user'];
    if (section === 'owner') return [d.ownerName];
    return [];
  };

  // OR within owner (alice OR bob) AND type=user
  const res1 = filterItems(
    dbs,
    '',
    { type: ['user'], owner: ['alice', 'bob'] },
    getSearch,
    getFilters,
  );
  assert.deepEqual(
    res1.map((d) => d.name),
    ['lab_01', 'lab_02', 'exam_01'],
  );

  // Add text search "01"
  const res2 = filterItems(
    dbs,
    '01',
    { type: ['user'], owner: ['alice', 'bob'] },
    getSearch,
    getFilters,
  );
  assert.deepEqual(
    res2.map((d) => d.name),
    ['lab_01', 'exam_01'],
  );

  // Contradictory AND filters return empty
  const res3 = filterItems(
    dbs,
    '',
    { type: ['system'], owner: ['alice'] },
    getSearch,
    getFilters,
  );
  assert.deepEqual(res3, []);

  // Faceted counts for `owner` respect `type: ['user']` while ignoring `owner` itself
  const ownerCounts = computeFacetCounts(
    dbs,
    '',
    { type: ['user'], owner: ['alice'] },
    'owner',
    getSearch,
    getFilters,
  );
  assert.equal(ownerCounts.get('alice'), 2);
  assert.equal(ownerCounts.get('bob'), 1);
  assert.equal(ownerCounts.get('carol'), 1);
  assert.equal(ownerCounts.get('sa'), undefined);
});

test('pruneSelection removes hidden and protected/non-deletable rows on filter change', () => {
  const dbs = [
    { name: 'db1', isSystem: false, isOwner: true },
    { name: 'db2', isSystem: false, isOwner: false },
    { name: 'master', isSystem: true, isOwner: true },
  ];
  const caps = { isAdmin: false, canDropAnyDb: false };

  const visibleSelectable = dbs
    .filter((d) => canDropDatabase(d, caps))
    .map((d) => d.name);
  assert.deepEqual(visibleSelectable, ['db1']);

  const initialSelection = new Set(['db1', 'db2', 'master', 'hidden_db']);
  const pruned = pruneSelection(initialSelection, visibleSelectable);
  assert.deepEqual([...pruned], ['db1']);

  // Role protection check
  assert.equal(canDeleteRole({ isDeletable: false, isSystem: false }), false);
  assert.equal(canDeleteRole({ isDeletable: true, isSystem: true }), false);
  assert.equal(canDeleteRole({ isDeletable: true, isSystem: false }), true);
  assert.equal(canDeleteRole({}), true);
});

test('applyRangeSelection handles Shift+Click forward/backward and skips protected items', () => {
  const ordered = ['r1', 'sys_sa', 'r2', 'r3', 'sys_public', 'r4'];
  const selectable = new Set(['r1', 'r2', 'r3', 'r4']);

  // Click r1
  const step1 = applyRangeSelection({
    orderedKeys: ordered,
    selectableSet: selectable,
    currentSelected: new Set(),
    clickedKey: 'r1',
    lastClickedKey: null,
    shiftKey: false,
  });
  assert.deepEqual([...step1.nextSelected], ['r1']);
  assert.equal(step1.nextLastClicked, 'r1');

  // Shift+Click r3 -> selects r1, r2, r3 and SKIPS sys_sa
  const step2 = applyRangeSelection({
    orderedKeys: ordered,
    selectableSet: selectable,
    currentSelected: step1.nextSelected,
    clickedKey: 'r3',
    lastClickedKey: step1.nextLastClicked,
    shiftKey: true,
  });
  assert.deepEqual([...step2.nextSelected], ['r1', 'r2', 'r3']);
  assert.equal(step2.nextLastClicked, 'r3');

  // Backward Shift+Click r2 (currently selected) -> unselects r2..r3
  const step3 = applyRangeSelection({
    orderedKeys: ordered,
    selectableSet: selectable,
    currentSelected: step2.nextSelected,
    clickedKey: 'r2',
    lastClickedKey: step2.nextLastClicked,
    shiftKey: true,
  });
  assert.deepEqual([...step3.nextSelected], ['r1']);

  // Clicking a protected item does not select it
  const step4 = applyRangeSelection({
    orderedKeys: ordered,
    selectableSet: selectable,
    currentSelected: step3.nextSelected,
    clickedKey: 'sys_sa',
    lastClickedKey: step3.nextLastClicked,
    shiftKey: false,
  });
  assert.deepEqual([...step4.nextSelected], ['r1']);
});

test('getHeaderCheckboxState and toggleSelectAllVisible handle empty, partial, and full selection', () => {
  assert.deepEqual(getHeaderCheckboxState(new Set(), []), {
    checked: false,
    indeterminate: false,
    disabled: true,
  });

  const visible = ['a', 'b', 'c'];
  assert.deepEqual(getHeaderCheckboxState(new Set(['a']), visible), {
    checked: false,
    indeterminate: true,
    disabled: false,
  });

  const all = toggleSelectAllVisible(new Set(['a']), visible);
  assert.deepEqual([...all], ['a', 'b', 'c']);
  assert.deepEqual(getHeaderCheckboxState(all, visible), {
    checked: true,
    indeterminate: false,
    disabled: false,
  });

  const none = toggleSelectAllVisible(all, visible);
  assert.deepEqual([...none], []);
});

test('isBulkConfirmValid requires exact count or DELETE/УДАЛИТЬ when count >= 2', () => {
  assert.equal(isBulkConfirmValid('', 1), true);
  assert.equal(isBulkConfirmValid('', 3), false);
  assert.equal(isBulkConfirmValid('2', 3), false);
  assert.equal(isBulkConfirmValid('3', 3), true);
  assert.equal(isBulkConfirmValid(' 3 ', 3), true);
  assert.equal(isBulkConfirmValid('delete', 3), true);
  assert.equal(isBulkConfirmValid('УДАЛИТЬ', 3), true);
  assert.equal(isBulkConfirmValid('удалить', 4), true);
});

test('role attribute weight and filter helpers classify privileges properly', () => {
  const superRole = {
    isLogin: true,
    isSuperuser: true,
    isDbCreator: false,
    canCreateDb: true,
    canCreateRole: true,
    isDeletable: false,
    isSystem: true,
    memberOf: [],
  };
  const studentRole = {
    isLogin: true,
    isSuperuser: false,
    isDbCreator: false,
    canCreateDb: true,
    canCreateRole: false,
    isDeletable: true,
    isSystem: false,
    memberOf: ['student_role'],
  };

  assert.ok(getRoleAttributeWeight(superRole) > getRoleAttributeWeight(studentRole));
  assert.deepEqual(getRoleAttributeKeys(superRole), [
    'login',
    'superuser',
    'createdb',
    'createrole',
    'protected',
  ]);
  assert.deepEqual(getRoleAttributeKeys(studentRole), ['login', 'createdb', 'deletable']);

  const toggled = toggleFilterOption({}, 'type', 'user');
  assert.deepEqual(toggled, { type: ['user'] });
  const cleared = toggleFilterOption(toggled, 'type', 'user');
  assert.deepEqual(cleared, {});
});
