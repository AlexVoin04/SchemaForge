import assert from 'node:assert/strict';
import test from 'node:test';
import type { DatabaseInfo, SchemaInfo } from '../src/types/api.ts';
import {
  canSubmitStudentSetup,
  filterStudentSetupDatabases,
  getSchemaCreateRestriction,
  getStudentSetupDbStats,
  selectOpenDatabaseNames,
} from '../src/utils/pgPermissions.ts';

const SAMPLE_DBS: DatabaseInfo[] = [
  {
    name: 'college_db',
    isSystem: false,
    hasAccess: true,
    isOwner: false,
    ownerName: 'postgres',
    publicConnectAllowed: true,
    onlyPublicConnect: true,
  },
  {
    name: 'lab_stud1',
    isSystem: false,
    hasAccess: true,
    isOwner: false,
    ownerName: 'stud1',
    publicConnectAllowed: true,
    onlyPublicConnect: false,
  },
  {
    name: 'lab_stud2',
    isSystem: false,
    hasAccess: true,
    isOwner: false,
    ownerName: 'stud2',
    publicConnectAllowed: false,
    onlyPublicConnect: false,
  },
  {
    name: 'legacy_db',
    isSystem: false,
    hasAccess: true,
    isOwner: true,
    ownerName: 'postgres',
    // publicConnectAllowed omitted intentionally
  },
];

const SAMPLE_SCHEMAS: SchemaInfo[] = [
  { name: 'public', isSystem: false, canCreate: false },
  { name: 'my_schema', isSystem: false, canCreate: true },
  { name: 'unknown_schema', isSystem: false },
];

test('filterStudentSetupDatabases performs case-insensitive substring filtering', () => {
  assert.deepEqual(
    filterStudentSetupDatabases(SAMPLE_DBS, '').map((d) => d.name),
    ['college_db', 'lab_stud1', 'lab_stud2', 'legacy_db'],
  );
  assert.deepEqual(
    filterStudentSetupDatabases(SAMPLE_DBS, '  STUD  ').map((d) => d.name),
    ['lab_stud1', 'lab_stud2'],
  );
  assert.deepEqual(filterStudentSetupDatabases(SAMPLE_DBS, 'nonexistent'), []);
});

test('selectOpenDatabaseNames picks only databases with publicConnectAllowed !== false', () => {
  assert.deepEqual(selectOpenDatabaseNames(SAMPLE_DBS), [
    'college_db',
    'lab_stud1',
    'legacy_db',
  ]);
});

test('getStudentSetupDbStats computes selected / open / total accurately', () => {
  assert.deepEqual(getStudentSetupDbStats(SAMPLE_DBS, []), {
    selected: 0,
    open: 3,
    total: 4,
  });
  assert.deepEqual(getStudentSetupDbStats(SAMPLE_DBS, ['lab_stud1', 'lab_stud2', 'missing']), {
    selected: 2,
    open: 3,
    total: 4,
  });
});

test('canSubmitStudentSetup allows DB-only revoke in PostgreSQL and requires logins in MSSQL', () => {
  assert.equal(
    canSubmitStudentSetup({
      engine: 'postgres',
      selectedLoginsCount: 0,
      selectedRevokeDbsCount: 0,
    }),
    false,
  );
  assert.equal(
    canSubmitStudentSetup({
      engine: 'postgres',
      selectedLoginsCount: 0,
      selectedRevokeDbsCount: 2,
    }),
    true,
  );
  assert.equal(
    canSubmitStudentSetup({
      engine: 'postgres',
      selectedLoginsCount: 1,
      selectedRevokeDbsCount: 0,
    }),
    true,
  );
  assert.equal(
    canSubmitStudentSetup({
      engine: 'mssql',
      selectedLoginsCount: 0,
      selectedRevokeDbsCount: 2,
    }),
    false,
  );
  assert.equal(
    canSubmitStudentSetup({
      engine: 'mssql',
      selectedLoginsCount: 1,
      selectedRevokeDbsCount: 0,
    }),
    true,
  );
});

test('getSchemaCreateRestriction blocks only new tables on schemas with canCreate === false', () => {
  // Foreign schema without CREATE -> blocked with ownerName
  assert.deepEqual(
    getSchemaCreateRestriction({
      isNewTable: true,
      database: 'college_db',
      schema: 'public',
      schemas: SAMPLE_SCHEMAS,
      databases: SAMPLE_DBS,
    }),
    { blocked: true, ownerName: 'postgres' },
  );

  // Foreign schema when DB ownerName is unknown -> blocked without ownerName
  assert.deepEqual(
    getSchemaCreateRestriction({
      isNewTable: true,
      database: 'unknown_db',
      schema: 'public',
      schemas: SAMPLE_SCHEMAS,
      databases: SAMPLE_DBS,
    }),
    { blocked: true, ownerName: undefined },
  );

  // Own schema with canCreate === true -> allowed
  assert.deepEqual(
    getSchemaCreateRestriction({
      isNewTable: true,
      database: 'college_db',
      schema: 'my_schema',
      schemas: SAMPLE_SCHEMAS,
      databases: SAMPLE_DBS,
    }),
    { blocked: false },
  );

  // Schema without canCreate field (e.g. MSSQL or older cache) -> allowed
  assert.deepEqual(
    getSchemaCreateRestriction({
      isNewTable: true,
      database: 'college_db',
      schema: 'unknown_schema',
      schemas: SAMPLE_SCHEMAS,
      databases: SAMPLE_DBS,
    }),
    { blocked: false },
  );

  // Editing an existing table -> not blocked by new-table CREATE check
  assert.deepEqual(
    getSchemaCreateRestriction({
      isNewTable: false,
      database: 'college_db',
      schema: 'public',
      schemas: SAMPLE_SCHEMAS,
      databases: SAMPLE_DBS,
    }),
    { blocked: false },
  );

  // Schemas not loaded yet -> allowed until metadata arrives
  assert.deepEqual(
    getSchemaCreateRestriction({
      isNewTable: true,
      database: 'college_db',
      schema: 'public',
      schemas: [],
      databases: SAMPLE_DBS,
    }),
    { blocked: false },
  );
});
