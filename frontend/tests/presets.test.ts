import assert from 'node:assert/strict';
import test from 'node:test';
import type { PresetServer } from '../src/types/api.ts';
import {
  buildPresetsExportJson,
  mergeBrowserPresets,
  parsePresetsImportJson,
} from '../src/utils/presetsTransfer.ts';
import {
  USER_PRESETS_STORAGE_KEY,
  clearUserPresetsOnEndSession,
  hasPersistedUserPresets,
  loadUserPresets,
  migrateUserPresetsStorage,
  saveUserPresets,
  type StorageLike,
} from '../src/utils/userPresetsStorage.ts';

function makeMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

test('parsePresetsImportJson accepts object and array forms, validates fields, and strips password', () => {
  const objJson = JSON.stringify({
    lockCustomHosts: false,
    servers: [
      {
        id: 'lab-mssql',
        name: 'Учебный SQL Server',
        engine: 'mssql',
        host: '10.20.0.11',
        port: 1433,
        defaultDatabase: 'master',
        defaultUsername: '24.101-01',
        trustServerCertificate: true,
        password: 'super-secret-password',
      },
    ],
  });

  const parsedObj = parsePresetsImportJson(objJson);
  assert.equal(parsedObj.ok, true);
  if (parsedObj.ok) {
    assert.equal(parsedObj.strippedPasswords, true);
    assert.equal(parsedObj.servers.length, 1);
    assert.equal(parsedObj.servers[0].defaultUsername, '24.101-01');
    assert.equal('password' in (parsedObj.servers[0] as unknown as Record<string, unknown>), false);
  }

  const arrJson = JSON.stringify([
    {
      name: 'PG Local',
      engine: 'postgres',
      host: '127.0.0.1',
      port: 5432,
      sslMode: 'prefer',
    },
  ]);
  const parsedArr = parsePresetsImportJson(arrJson);
  assert.equal(parsedArr.ok, true);
  if (parsedArr.ok) {
    assert.equal(parsedArr.strippedPasswords, false);
    assert.equal(parsedArr.servers.length, 1);
    assert.equal(parsedArr.servers[0].engine, 'postgres');
  }

  // Invalid cases
  assert.equal(parsePresetsImportJson('').ok, false);
  assert.equal(parsePresetsImportJson('{bad json').ok, false);
  assert.equal(parsePresetsImportJson('{"servers":[]}').ok, false);
  assert.equal(
    parsePresetsImportJson(
      JSON.stringify([{ name: 'Bad Port', engine: 'postgres', host: '127.0.0.1', port: 0 }]),
    ).ok,
    false,
  );
  assert.equal(
    parsePresetsImportJson(
      JSON.stringify([{ name: 'Bad Engine', engine: 'mysql', host: '127.0.0.1', port: 3306 }]),
    ).ok,
    false,
  );
  assert.equal(
    parsePresetsImportJson(
      JSON.stringify([{ name: 'No Host', engine: 'postgres', host: '   ', port: 5432 }]),
    ).ok,
    false,
  );
});

test('buildPresetsExportJson never includes passwords and respects includeUsernames and lockCustomHosts', () => {
  const servers: PresetServer[] = [
    {
      id: 'lab-mssql',
      name: 'Учебный SQL Server',
      engine: 'mssql',
      host: '10.20.0.11',
      port: 1433,
      defaultDatabase: 'master',
      defaultUsername: '24.101-01',
      trustServerCertificate: true,
      sslMode: 'prefer',
      mssqlAuth: 'sqlLogin',
      editable: true,
      source: 'user',
      isBrowserLocal: true,
    },
  ];
  // Simulate an accidentally attached password property at runtime
  (servers[0] as unknown as Record<string, unknown>).password = 'DO-NOT-EXPORT';

  const withoutUsernames = buildPresetsExportJson(servers, {
    includeUsernames: false,
    lockCustomHosts: false,
  });
  const parsedNoUser = JSON.parse(withoutUsernames) as {
    lockCustomHosts: boolean;
    servers: Record<string, unknown>[];
  };
  assert.equal(parsedNoUser.lockCustomHosts, false);
  assert.equal(parsedNoUser.servers[0].defaultUsername, undefined);
  assert.equal(parsedNoUser.servers[0].password, undefined);
  assert.equal(parsedNoUser.servers[0].editable, undefined);
  assert.equal(parsedNoUser.servers[0].source, undefined);
  assert.equal(parsedNoUser.servers[0].isBrowserLocal, undefined);
  assert.equal(withoutUsernames.includes('DO-NOT-EXPORT'), false);

  const withUsernamesLocked = buildPresetsExportJson(servers, {
    includeUsernames: true,
    lockCustomHosts: true,
  });
  const parsedWithUser = JSON.parse(withUsernamesLocked) as {
    lockCustomHosts: boolean;
    servers: Record<string, unknown>[];
  };
  assert.equal(parsedWithUser.lockCustomHosts, true);
  assert.equal(parsedWithUser.servers[0].defaultUsername, '24.101-01');
  assert.equal(withUsernamesLocked.includes('DO-NOT-EXPORT'), false);
});

test('userPresetsStorage respects noPersist=true (sessionStorage only) vs noPersist=false (localStorage)', () => {
  const local = makeMemoryStorage();
  const session = makeMemoryStorage();
  const storages = { local, session };

  const sample: PresetServer[] = [
    {
      id: 'my-pg',
      name: 'My PG',
      engine: 'postgres',
      host: '127.0.0.1',
      port: 5432,
      defaultUsername: 'student',
      trustServerCertificate: false,
      sslMode: 'prefer',
      mssqlAuth: 'sqlLogin',
      editable: true,
      source: 'user',
      isBrowserLocal: true,
    },
  ];

  // noPersist = true -> stored ONLY in sessionStorage
  saveUserPresets(sample, true, storages);
  assert.equal(local.getItem(USER_PRESETS_STORAGE_KEY), null);
  assert.notEqual(session.getItem(USER_PRESETS_STORAGE_KEY), null);
  assert.equal(hasPersistedUserPresets(storages), false);
  assert.equal(loadUserPresets(true, storages).length, 1);
  assert.equal(loadUserPresets(false, storages).length, 0);

  // Switch noPersist -> false: migrates from sessionStorage to localStorage
  const migratedToLocal = migrateUserPresetsStorage(false, storages);
  assert.equal(migratedToLocal.length, 1);
  assert.notEqual(local.getItem(USER_PRESETS_STORAGE_KEY), null);
  assert.equal(session.getItem(USER_PRESETS_STORAGE_KEY), null);
  assert.equal(hasPersistedUserPresets(storages), true);

  // End session with noPersist = false -> keeps localStorage presets intact
  const keptAfterLogout = clearUserPresetsOnEndSession(false, storages);
  assert.equal(keptAfterLogout.length, 1);
  assert.notEqual(local.getItem(USER_PRESETS_STORAGE_KEY), null);

  // Switch noPersist -> true: moves to sessionStorage and wipes localStorage
  const migratedToSession = migrateUserPresetsStorage(true, storages);
  assert.equal(migratedToSession.length, 1);
  assert.equal(local.getItem(USER_PRESETS_STORAGE_KEY), null);
  assert.notEqual(session.getItem(USER_PRESETS_STORAGE_KEY), null);

  // End session with noPersist = true -> clears BOTH sessionStorage and localStorage
  const clearedAfterLogout = clearUserPresetsOnEndSession(true, storages);
  assert.equal(clearedAfterLogout.length, 0);
  assert.equal(local.getItem(USER_PRESETS_STORAGE_KEY), null);
  assert.equal(session.getItem(USER_PRESETS_STORAGE_KEY), null);
});

test('mergeBrowserPresets merges updates, skips system presets, and supports replace mode', () => {
  const existing: PresetServer[] = [
    {
      id: 'local-pg',
      name: 'Local PG',
      engine: 'postgres',
      host: '127.0.0.1',
      port: 5432,
      trustServerCertificate: false,
      sslMode: 'prefer',
      mssqlAuth: 'sqlLogin',
      editable: true,
      source: 'user',
      isBrowserLocal: true,
    },
  ];
  const systemIds = new Set(['org-mssql']);

  const merged = mergeBrowserPresets(
    existing,
    systemIds,
    [
      {
        id: 'org-mssql',
        name: 'Try Overwrite System',
        engine: 'mssql',
        host: '9.9.9.9',
        port: 1433,
        trustServerCertificate: true,
        sslMode: 'prefer',
        mssqlAuth: 'sqlLogin',
      },
      {
        id: 'local-pg',
        name: 'Local PG v2',
        engine: 'postgres',
        host: '127.0.0.1',
        port: 5433,
        trustServerCertificate: false,
        sslMode: 'require',
        mssqlAuth: 'sqlLogin',
      },
      {
        name: 'New Server',
        engine: 'mssql',
        host: '10.0.0.50',
        port: 1433,
        trustServerCertificate: true,
        sslMode: 'prefer',
        mssqlAuth: 'sqlLogin',
      },
    ],
    'merge',
  );

  assert.equal(merged.skipped, 1);
  assert.equal(merged.updated, 1);
  assert.equal(merged.added, 1);
  assert.equal(merged.servers.length, 2);
  assert.equal(merged.servers[0].port, 5433);
  assert.equal(merged.servers[1].id, 'new-server');

  const replaced = mergeBrowserPresets(
    merged.servers,
    systemIds,
    [
      {
        name: 'Only Replacement',
        engine: 'postgres',
        host: '10.1.1.1',
        port: 5432,
        trustServerCertificate: false,
        sslMode: 'prefer',
        mssqlAuth: 'sqlLogin',
      },
    ],
    'replace',
  );
  assert.equal(replaced.added, 1);
  assert.equal(replaced.servers.length, 1);
  assert.equal(replaced.servers[0].id, 'only-replacement');
});
