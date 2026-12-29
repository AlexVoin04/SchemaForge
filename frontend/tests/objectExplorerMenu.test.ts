import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConnectionCapabilities, DatabaseInfo } from '../src/types/api.ts';
import {
  buildExplorerContextMenu,
  computeMenuPosition,
  computeSubmenuPosition,
  formatObjectQualifiedName,
  getTransferModalParamsForNode,
  type ExplorerMenuEntry,
} from '../src/utils/objectExplorerMenu.ts';

function makeCaps(overrides: Partial<ConnectionCapabilities> = {}): ConnectionCapabilities {
  return {
    engine: 'postgres',
    currentUser: 'student1',
    isAdmin: false,
    canCreateDb: false,
    canDropAnyDb: false,
    canManageRoles: false,
    canViewActivity: false,
    ownedDatabases: [],
    accessibleDatabases: [],
    ...overrides,
  };
}

function makeDb(overrides: Partial<DatabaseInfo> = {}): DatabaseInfo {
  return {
    name: 'HotelManagement',
    isSystem: false,
    hasAccess: true,
    isOwner: false,
    ...overrides,
  };
}

function assertCleanSeparators(entries: ExplorerMenuEntry[]): void {
  if (entries.length === 0) return;
  assert.notEqual(entries[0].kind, 'separator', 'menu must not start with separator');
  assert.notEqual(
    entries[entries.length - 1].kind,
    'separator',
    'menu must not end with separator',
  );
  for (let i = 1; i < entries.length; i++) {
    assert.ok(
      !(entries[i - 1].kind === 'separator' && entries[i].kind === 'separator'),
      'menu must not have consecutive separators',
    );
  }
}

test('Server menu shows createDatabase only when permitted and places disconnect last', () => {
  const limited = buildExplorerContextMenu({
    nodeKind: 'server',
    connectionId: 'c1',
    database: 'postgres',
    capabilities: makeCaps(),
  });
  assertCleanSeparators(limited);
  assert.equal(limited.some((e) => e.id === 'createDatabase'), false);
  assert.equal(limited.some((e) => e.id === 'openServerAdmin'), false);
  assert.equal(limited[limited.length - 1].id, 'disconnect');
  assert.equal(limited[limited.length - 1].danger, true);

  const creator = buildExplorerContextMenu({
    nodeKind: 'server',
    connectionId: 'c1',
    database: 'postgres',
    capabilities: makeCaps({ canCreateDb: true }),
  });
  assertCleanSeparators(creator);
  assert.equal(creator.some((e) => e.id === 'createDatabase'), true);
  assert.equal(creator.some((e) => e.id === 'openServerAdmin'), false);
  assert.equal(creator[creator.length - 1].id, 'disconnect');

  const admin = buildExplorerContextMenu({
    nodeKind: 'server',
    connectionId: 'c1',
    database: 'postgres',
    capabilities: makeCaps({ isAdmin: true, canCreateDb: true, canManageRoles: true }),
  });
  assertCleanSeparators(admin);
  assert.deepEqual(
    admin.filter((e) => e.kind !== 'separator').map((e) => e.id),
    ['refreshDatabases', 'newQueryServer', 'createDatabase', 'openServerAdmin', 'disconnect'],
  );
});

test('Database menu omits createDatabase and places dropDatabase at the very bottom with permission checks', () => {
  // Owner of user DB without admin rights
  const ownerMenu = buildExplorerContextMenu({
    nodeKind: 'database',
    connectionId: 'c1',
    database: 'my_lab',
    dbInfo: makeDb({ name: 'my_lab', isOwner: true, isSystem: false, hasAccess: true }),
    capabilities: makeCaps({ canCreateDb: true }),
  });
  assertCleanSeparators(ownerMenu);
  assert.equal(ownerMenu.some((e) => e.id === 'createDatabase'), false);
  assert.equal(ownerMenu.some((e) => e.id === 'openAdmin'), false);
  assert.equal(ownerMenu[ownerMenu.length - 1].id, 'dropDatabase');
  assert.equal(ownerMenu[ownerMenu.length - 1].danger, true);
  assert.deepEqual(
    ownerMenu.filter((e) => e.kind !== 'separator').map((e) => e.id),
    ['newQueryHere', 'runSqlFile', 'exportDatabase', 'importData', 'refresh', 'dropDatabase'],
  );

  // Admin on user DB sees openAdmin above refresh, dropDatabase at very bottom
  const adminMenu = buildExplorerContextMenu({
    nodeKind: 'database',
    connectionId: 'c1',
    database: 'college_db',
    dbInfo: makeDb({ name: 'college_db', isOwner: false, isSystem: false, hasAccess: true }),
    capabilities: makeCaps({ isAdmin: true, canDropAnyDb: true }),
  });
  assertCleanSeparators(adminMenu);
  assert.equal(adminMenu.some((e) => e.id === 'createDatabase'), false);
  assert.deepEqual(
    adminMenu.filter((e) => e.kind !== 'separator').map((e) => e.id),
    [
      'newQueryHere',
      'runSqlFile',
      'exportDatabase',
      'importData',
      'openAdmin',
      'refresh',
      'dropDatabase',
    ],
  );

  // System DB cannot be dropped even by admin
  const sysMenu = buildExplorerContextMenu({
    nodeKind: 'database',
    connectionId: 'c1',
    database: 'postgres',
    dbInfo: makeDb({ name: 'postgres', isSystem: true, isOwner: true, hasAccess: true }),
    capabilities: makeCaps({ isAdmin: true, canDropAnyDb: true }),
  });
  assertCleanSeparators(sysMenu);
  assert.equal(sysMenu.some((e) => e.id === 'dropDatabase'), false);

  // No-access DB hides query/script/export/import/refresh
  const noAccessMenu = buildExplorerContextMenu({
    nodeKind: 'database',
    connectionId: 'c1',
    database: 'other_student_db',
    dbInfo: makeDb({ name: 'other_student_db', hasAccess: false, isOwner: false }),
    capabilities: makeCaps(),
  });
  assert.equal(noAccessMenu.length, 0);
});

test('Schema and Tables Folder menus have distinct specialized items', () => {
  const schemaMenu = buildExplorerContextMenu({
    nodeKind: 'schema',
    connectionId: 'c1',
    database: 'HotelManagement',
    schema: 'public',
  });
  assertCleanSeparators(schemaMenu);
  assert.deepEqual(
    schemaMenu.filter((e) => e.kind !== 'separator').map((e) => e.id),
    ['createTable', 'openErd', 'newQueryHere', 'exportSchema', 'importData', 'refresh'],
  );

  const tablesFolderMenu = buildExplorerContextMenu({
    nodeKind: 'tablesFolder',
    connectionId: 'c1',
    database: 'HotelManagement',
    schema: 'public',
  });
  assertCleanSeparators(tablesFolderMenu);
  assert.deepEqual(
    tablesFolderMenu.filter((e) => e.kind !== 'separator').map((e) => e.id),
    ['createTable', 'importIntoNewTable', 'openErd', 'exportSchemaTables', 'refresh'],
  );

  const viewsFolderMenu = buildExplorerContextMenu({
    nodeKind: 'viewsFolder',
    connectionId: 'c1',
    database: 'HotelManagement',
    schema: 'public',
  });
  assert.deepEqual(viewsFolderMenu.map((e) => e.id), ['refresh']);

  const routinesFolderMenu = buildExplorerContextMenu({
    nodeKind: 'routinesFolder',
    connectionId: 'c1',
    database: 'HotelManagement',
    schema: 'public',
  });
  assert.deepEqual(routinesFolderMenu.map((e) => e.id), ['refresh']);
});

test('Table menu includes grouped actions, cascading Generate Script submenu (5 items), copyName, and refresh', () => {
  const tableMenu = buildExplorerContextMenu({
    nodeKind: 'table',
    connectionId: 'c1',
    database: 'HotelManagement',
    schema: 'public',
    name: 'guests',
  });
  assertCleanSeparators(tableMenu);
  assert.deepEqual(
    tableMenu.filter((e) => e.kind !== 'separator').map((e) => e.id),
    [
      'selectTop1000',
      'openDataEditor',
      'editTableStructure',
      'openTableOnErd',
      'exportTable',
      'importIntoTable',
      'generateScript',
      'copyName',
      'refresh',
      'truncate',
      'drop',
    ],
  );

  const submenu = tableMenu.find((e) => e.id === 'generateScript');
  assert.ok(submenu && submenu.kind === 'submenu' && submenu.children);
  assert.deepEqual(
    submenu.children.map((c) => c.scriptKind),
    ['create', 'select', 'insert', 'update', 'delete'],
  );
  assert.equal(tableMenu.find((e) => e.id === 'truncate')?.warning, true);
  assert.equal(tableMenu.find((e) => e.id === 'drop')?.danger, true);
});

test('View, function, and procedure menus include copyName', () => {
  const viewMenu = buildExplorerContextMenu({
    nodeKind: 'view',
    connectionId: 'c1',
    database: 'db',
    schema: 'public',
    name: 'v_guests',
  });
  assertCleanSeparators(viewMenu);
  assert.deepEqual(
    viewMenu.filter((e) => e.kind !== 'separator').map((e) => e.id),
    ['selectTop1000', 'scriptCreate', 'scriptSelect', 'copyName', 'drop'],
  );

  const fnMenu = buildExplorerContextMenu({
    nodeKind: 'function',
    connectionId: 'c1',
    database: 'db',
    schema: 'public',
    name: 'calc_total',
  });
  assertCleanSeparators(fnMenu);
  assert.deepEqual(
    fnMenu.filter((e) => e.kind !== 'separator').map((e) => e.id),
    ['scriptCreate', 'scriptSelect', 'copyName', 'drop'],
  );
  assert.equal(formatObjectQualifiedName('public', 'building'), 'public.building');
});

test('getTransferModalParamsForNode builds accurate modal context for every node type', () => {
  assert.deepEqual(
    getTransferModalParamsForNode(
      {
        nodeKind: 'database',
        connectionId: 'c1',
        database: 'HotelManagement',
        dbInfo: makeDb(),
      },
      'sql',
    ),
    { initialTab: 'sql', connectionId: 'c1', database: 'HotelManagement' },
  );

  assert.equal(
    getTransferModalParamsForNode(
      {
        nodeKind: 'database',
        connectionId: 'c1',
        database: 'locked_db',
        dbInfo: makeDb({ hasAccess: false }),
      },
      'export',
    ),
    null,
  );

  assert.deepEqual(
    getTransferModalParamsForNode(
      {
        nodeKind: 'schema',
        connectionId: 'c1',
        database: 'HotelManagement',
        schema: 'public',
      },
      'export',
    ),
    {
      initialTab: 'export',
      connectionId: 'c1',
      database: 'HotelManagement',
      schema: 'public',
      exportSourceKind: 'schema',
    },
  );

  assert.deepEqual(
    getTransferModalParamsForNode(
      {
        nodeKind: 'tablesFolder',
        connectionId: 'c1',
        database: 'HotelManagement',
        schema: 'public',
      },
      'importNew',
    ),
    {
      initialTab: 'import',
      connectionId: 'c1',
      database: 'HotelManagement',
      schema: 'public',
      importTargetMode: 'new',
    },
  );

  assert.deepEqual(
    getTransferModalParamsForNode(
      {
        nodeKind: 'table',
        connectionId: 'c1',
        database: 'HotelManagement',
        schema: 'public',
        name: 'guests',
      },
      'export',
    ),
    {
      initialTab: 'export',
      connectionId: 'c1',
      database: 'HotelManagement',
      schema: 'public',
      table: 'guests',
      exportSourceKind: 'table',
    },
  );

  assert.deepEqual(
    getTransferModalParamsForNode(
      {
        nodeKind: 'table',
        connectionId: 'c1',
        database: 'HotelManagement',
        schema: 'public',
        name: 'guests',
      },
      'import',
    ),
    {
      initialTab: 'import',
      connectionId: 'c1',
      database: 'HotelManagement',
      schema: 'public',
      table: 'guests',
      importTargetMode: 'existing',
    },
  );
});

test('Viewport positioning clamps menus and flips submenus left/up near edges', () => {
  const clamped = computeMenuPosition(1250, 760, 236, 300, 1280, 800, 8);
  assert.equal(clamped.left, 1036);
  assert.equal(clamped.top, 492);

  const subRight = computeSubmenuPosition(
    { left: 100, right: 336, top: 200, bottom: 226 },
    184,
    170,
    1280,
    800,
    8,
  );
  assert.equal(subRight.openLeft, false);
  assert.equal(subRight.left, 338);
  assert.equal(subRight.top, 196);

  const subFlipLeftUp = computeSubmenuPosition(
    { left: 1020, right: 1256, top: 700, bottom: 726 },
    184,
    170,
    1280,
    800,
    8,
  );
  assert.equal(subFlipLeftUp.openLeft, true);
  assert.equal(subFlipLeftUp.left, 834);
  assert.equal(subFlipLeftUp.top, 622);
});
