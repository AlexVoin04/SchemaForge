import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TableDefinition } from '../src/types/api.ts';
import {
  applyPrunedExpandedKeys,
  createEmptyExplorerCache,
  dbNodeKey,
  explorerDbSchemaKey,
  explorerTableDetailKey,
  pruneDeletedDatabases,
  pruneDeletedSchemas,
  pruneDeletedTables,
  refreshConnectionTree,
  refreshDatabaseSubtree,
  routinesFolderKey,
  schemaNodeKey,
  tableNodeKey,
  tablesFolderKey,
  viewsFolderKey,
  type ExplorerMetadataCache,
  type ExplorerRefreshFetchers,
} from '../src/utils/objectExplorerRefresh.ts';
import {
  containsDdl,
  detectDdlChanges,
  doesSchemaChangeAffectTable,
} from '../src/utils/sqlHelpers.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeTableDef(schema: string, name: string, colNames: string[]): TableDefinition {
  return {
    schema,
    name,
    columns: colNames.map((col, idx) => ({
      name: col,
      dataType: idx === 0 ? 'integer' : 'text',
      isNullable: idx !== 0,
      defaultValue: null,
      isPrimaryKey: idx === 0,
      isIdentity: false,
      maxLength: null,
      numericPrecision: null,
      numericScale: null,
      ordinalPosition: idx + 1,
    })),
    primaryKey: colNames.length > 0 ? [colNames[0]] : [],
    foreignKeys: [],
    indexes: [],
    constraints: [],
    triggers: [],
  };
}

// ============================================================================
// 1. Extended DDL detector tests
// ============================================================================

test('detectDdlChanges recognizes CREATE/ALTER/DROP for all supported object types', () => {
  const cases: Array<{ sql: string; flag: keyof ReturnType<typeof detectDdlChanges> }> = [
    { sql: 'CREATE TABLE public.students (id serial PRIMARY KEY);', flag: 'hasTableDdl' },
    { sql: 'create temp table tmp_x (a int);', flag: 'hasTableDdl' },
    { sql: 'ALTER TABLE IF EXISTS ONLY "public"."students" ADD COLUMN bio text;', flag: 'hasTableDdl' },
    { sql: 'DROP TABLE [dbo].[old_items], dbo.tmp_items;', flag: 'hasTableDdl' },
    { sql: 'CREATE OR REPLACE VIEW public.v_active AS SELECT 1;', flag: 'hasViewDdl' },
    { sql: 'create materialized view analytics.mv_sales as select 1;', flag: 'hasViewDdl' },
    { sql: 'DROP MATERIALIZED VIEW IF EXISTS analytics.mv_sales;', flag: 'hasViewDdl' },
    { sql: 'CREATE SCHEMA IF NOT EXISTS lab05;', flag: 'hasSchemaDdl' },
    { sql: 'DROP SCHEMA lab05 CASCADE;', flag: 'hasSchemaDdl' },
    { sql: 'CREATE OR REPLACE FUNCTION public.calc(x int) RETURNS int AS $$ SELECT x; $$ LANGUAGE sql;', flag: 'hasRoutineDdl' },
    { sql: 'CREATE OR ALTER PROCEDURE dbo.sp_sync AS BEGIN SELECT 1; END;', flag: 'hasRoutineDdl' },
    { sql: 'DROP PROC dbo.sp_sync;', flag: 'hasRoutineDdl' },
    { sql: 'CREATE UNIQUE NONCLUSTERED INDEX ix_email ON dbo.users (email);', flag: 'hasIndexDdl' },
    { sql: 'DROP INDEX ix_email ON dbo.users;', flag: 'hasIndexDdl' },
    { sql: 'CREATE OR REPLACE TRIGGER tr_upd BEFORE UPDATE ON public.users EXECUTE FUNCTION fn();', flag: 'hasTriggerDdl' },
    { sql: 'CREATE TYPE public.mood AS ENUM (\'ok\', \'sad\');', flag: 'hasTypeDdl' },
    { sql: 'CREATE DATABASE edu_test;', flag: 'hasDatabaseDdl' },
  ];

  for (const tc of cases) {
    const res = detectDdlChanges(tc.sql);
    assert.equal(res[tc.flag], true, `Expected ${tc.flag}=true for: ${tc.sql}`);
    assert.equal(res.hasAnyDdl, true, `Expected hasAnyDdl=true for: ${tc.sql}`);
    assert.equal(containsDdl(tc.sql), true);
  }
});

test('detectDdlChanges ignores comments, string literals, and quoted identifiers', () => {
  const nonDdlSql = `
    -- CREATE TABLE commented_out (id int);
    /* ALTER TABLE nested /* DROP VIEW v1; */ DROP SCHEMA s1; */
    SELECT 'CREATE TABLE in_string (id int)' AS a,
           $$DROP FUNCTION in_dollar_quote()$$ AS b,
           E'it\\'s ALTER PROCEDURE in_escape' AS c,
           "create table" AS d
    FROM public.orders;
    INSERT INTO logs (msg) VALUES ('DROP TABLE users');
    UPDATE notes SET body = 'CREATE INDEX ix ON t(c)';
  `;
  const res = detectDdlChanges(nonDdlSql);
  assert.equal(res.hasAnyDdl, false);
  assert.equal(res.hasObjectDdl, false);
  assert.equal(res.hasDatabaseDdl, false);
  assert.deepEqual(res.affectedTables, []);
  assert.deepEqual(res.affectedSchemas, []);
});

test('detectDdlChanges parses multi-batch GO scripts and extracts affected schemas/tables', () => {
  const script = `
    -- Batch 1 creates table
    CREATE TABLE [dbo].[Orders] (Id INT PRIMARY KEY);
    GO
    /* Batch 2 alters table and adds index */
    ALTER TABLE "dbo"."Customers" ADD Email NVARCHAR(255);
    CREATE INDEX ix_orders_cust ON dbo.Orders (Id);
    GO
    CREATE VIEW reporting.v_orders AS SELECT * FROM dbo.Orders;
    GO
    SELECT * FROM nonexistent_table_that_errors;
  `;

  const res = detectDdlChanges(script);
  assert.equal(res.hasAnyDdl, true);
  assert.equal(res.hasTableDdl, true);
  assert.equal(res.hasIndexDdl, true);
  assert.equal(res.hasViewDdl, true);
  assert.equal(res.hasDatabaseDdl, false);
  assert.deepEqual(res.affectedSchemas.sort(), ['dbo', 'reporting']);
  assert.deepEqual(
    res.affectedTables.map((t) => `${t.schema ?? ''}.${t.name}`).sort(),
    ['dbo.Customers', 'dbo.Orders'],
  );
});

test('doesSchemaChangeAffectTable matches target table accurately', () => {
  const target = {
    connectionId: 'c1',
    database: 'college_db',
    schema: 'public',
    table: 'students',
  };

  assert.equal(
    doesSchemaChangeAffectTable(
      {
        connectionId: 'c1',
        database: 'college_db',
        schemas: ['public'],
        affectedTables: [{ schema: 'public', name: 'students' }],
      },
      target,
    ),
    true,
  );

  // Different table explicitly parsed -> no reload
  assert.equal(
    doesSchemaChangeAffectTable(
      {
        connectionId: 'c1',
        database: 'college_db',
        schemas: ['public'],
        affectedTables: [{ schema: 'public', name: 'courses' }],
      },
      target,
    ),
    false,
  );

  // Different database -> no reload
  assert.equal(
    doesSchemaChangeAffectTable(
      {
        connectionId: 'c1',
        database: 'other_db',
        schemas: ['public'],
        affectedTables: [{ schema: 'public', name: 'students' }],
      },
      target,
    ),
    false,
  );

  // Broad schema drop affects open tables in that schema
  assert.equal(
    doesSchemaChangeAffectTable(
      {
        connectionId: 'c1',
        database: 'college_db',
        schemas: ['public'],
        refreshDatabase: true,
        includeSchemas: true,
        broadTableChange: true,
      },
      target,
    ),
    true,
  );
});

// ============================================================================
// 2. Object Explorer atomic refresh & pruning tests
// ============================================================================

test('refreshConnectionTree reloads all expanded branches and prunes deleted nodes without losing surviving tables', async () => {
  const connId = 'conn-1';
  const db = 'college_db';
  const deletedDb = 'old_db';
  const schema = 'public';
  const deletedSchema = 'legacy';

  const initialCache: ExplorerMetadataCache = {
    databases: [
      { name: db, isSystem: false, hasAccess: true, isOwner: true },
      { name: deletedDb, isSystem: false, hasAccess: true, isOwner: true },
    ],
    schemasByDb: {
      [db]: [
        { name: schema, isSystem: false },
        { name: deletedSchema, isSystem: false },
      ],
      [deletedDb]: [{ name: 'public', isSystem: false }],
    },
    tablesByDbSchema: {
      [explorerDbSchemaKey(db, schema)]: [
        { schema, name: 'students', tableType: 'BASE TABLE' },
        { schema, name: 'dropped_tbl', tableType: 'BASE TABLE' },
      ],
      [explorerDbSchemaKey(db, deletedSchema)]: [
        { schema: deletedSchema, name: 'old_tbl', tableType: 'BASE TABLE' },
      ],
    },
    viewsByDbSchema: {
      [explorerDbSchemaKey(db, schema)]: [{ schema, name: 'v_students' }],
    },
    routinesByDbSchema: {
      [explorerDbSchemaKey(db, schema)]: [{ schema, name: 'fn_count', routineType: 'FUNCTION' }],
    },
    tableDetailsByKey: {
      [explorerTableDetailKey(db, schema, 'students')]: makeTableDef(schema, 'students', ['id', 'name']),
      [explorerTableDetailKey(db, schema, 'dropped_tbl')]: makeTableDef(schema, 'dropped_tbl', ['id']),
    },
  };

  const initialExpanded: Record<string, boolean> = {
    [`conn:${connId}`]: true,
    [dbNodeKey(connId, db)]: true,
    [dbNodeKey(connId, deletedDb)]: true,
    [schemaNodeKey(connId, db, schema)]: true,
    [schemaNodeKey(connId, db, deletedSchema)]: true,
    [tablesFolderKey(connId, db, schema)]: true,
    [viewsFolderKey(connId, db, schema)]: true,
    [routinesFolderKey(connId, db, schema)]: true,
    [tableNodeKey(connId, db, schema, 'students')]: true,
    [`${tableNodeKey(connId, db, schema, 'students')}:cols`]: true,
    [tableNodeKey(connId, db, schema, 'dropped_tbl')]: true,
    [`${tableNodeKey(connId, db, schema, 'dropped_tbl')}:cols`]: true,
  };

  const called: string[] = [];
  const fetchers: ExplorerRefreshFetchers = {
    listDatabases: async () => {
      called.push('listDatabases');
      // Assert initial cache was NOT cleared before server answered
      assert.equal(initialCache.tablesByDbSchema[explorerDbSchemaKey(db, schema)].length, 2);
      return [{ name: db, isSystem: false, hasAccess: true, isOwner: true }];
    },
    listSchemas: async (_c, database) => {
      called.push(`listSchemas:${database}`);
      return [{ name: schema, isSystem: false }];
    },
    listTables: async (_c, database, sc) => {
      called.push(`listTables:${database}.${sc}`);
      return [
        { schema: sc, name: 'students', tableType: 'BASE TABLE' },
        { schema: sc, name: 'courses', tableType: 'BASE TABLE' },
      ];
    },
    listViews: async (_c, database, sc) => {
      called.push(`listViews:${database}.${sc}`);
      return [
        { schema: sc, name: 'v_students' },
        { schema: sc, name: 'v_courses' },
      ];
    },
    listRoutines: async (_c, database, sc) => {
      called.push(`listRoutines:${database}.${sc}`);
      return [{ schema: sc, name: 'fn_count', routineType: 'FUNCTION' }];
    },
    getTableDetails: async (_c, database, sc, tbl) => {
      called.push(`getTableDetails:${database}.${sc}.${tbl}`);
      return makeTableDef(sc, tbl, ['id', 'name', 'email']);
    },
    loadCapabilities: async () => {
      called.push('loadCapabilities');
    },
  };

  const res = await refreshConnectionTree(fetchers, connId, initialCache, initialExpanded);
  assert.deepEqual(res.errors, []);

  // All expanded branches were reloaded
  assert.ok(called.includes('listDatabases'));
  assert.ok(called.includes('loadCapabilities'));
  assert.ok(called.includes(`listSchemas:${db}`));
  assert.ok(called.includes(`listTables:${db}.${schema}`));
  assert.ok(called.includes(`listViews:${db}.${schema}`));
  assert.ok(called.includes(`listRoutines:${db}.${schema}`));
  assert.ok(called.includes(`getTableDetails:${db}.${schema}.students`));
  // Dropped table details were NOT requested
  assert.ok(!called.includes(`getTableDetails:${db}.${schema}.dropped_tbl`));

  // Surviving tables + newly added table are present; columns updated
  assert.deepEqual(
    res.cache.tablesByDbSchema[explorerDbSchemaKey(db, schema)].map((t) => t.name),
    ['students', 'courses'],
  );
  assert.deepEqual(
    res.cache.tableDetailsByKey[explorerTableDetailKey(db, schema, 'students')].columns.map(
      (c) => c.name,
    ),
    ['id', 'name', 'email'],
  );
  assert.equal(res.cache.tableDetailsByKey[explorerTableDetailKey(db, schema, 'dropped_tbl')], undefined);
  assert.equal(res.cache.schemasByDb[deletedDb], undefined);
  assert.equal(res.cache.tablesByDbSchema[explorerDbSchemaKey(db, deletedSchema)], undefined);

  // Pruned expanded removes deleted DB/schema/table while keeping surviving expanded nodes
  const nextExpanded = applyPrunedExpandedKeys(initialExpanded, res.prunedKeys);
  assert.equal(nextExpanded[dbNodeKey(connId, db)], true);
  assert.equal(nextExpanded[schemaNodeKey(connId, db, schema)], true);
  assert.equal(nextExpanded[tablesFolderKey(connId, db, schema)], true);
  assert.equal(nextExpanded[tableNodeKey(connId, db, schema, 'students')], true);
  assert.equal(nextExpanded[`${tableNodeKey(connId, db, schema, 'students')}:cols`], true);

  assert.equal(dbNodeKey(connId, deletedDb) in nextExpanded, false);
  assert.equal(schemaNodeKey(connId, db, deletedSchema) in nextExpanded, false);
  assert.equal(tableNodeKey(connId, db, schema, 'dropped_tbl') in nextExpanded, false);
  assert.equal(`${tableNodeKey(connId, db, schema, 'dropped_tbl')}:cols` in nextExpanded, false);
});

test('refreshConnectionTree preserves existing cache when API request fails', async () => {
  const connId = 'conn-err';
  const db = 'app_db';
  const schema = 'public';
  const cache: ExplorerMetadataCache = {
    ...createEmptyExplorerCache(),
    databases: [{ name: db, isSystem: false, hasAccess: true, isOwner: true }],
    schemasByDb: { [db]: [{ name: schema, isSystem: false }] },
    tablesByDbSchema: {
      [explorerDbSchemaKey(db, schema)]: [{ schema, name: 'users', tableType: 'BASE TABLE' }],
    },
  };
  const expanded = {
    [dbNodeKey(connId, db)]: true,
    [schemaNodeKey(connId, db, schema)]: true,
    [tablesFolderKey(connId, db, schema)]: true,
  };

  const fetchers: ExplorerRefreshFetchers = {
    listDatabases: async () => [{ name: db, isSystem: false, hasAccess: true, isOwner: true }],
    listSchemas: async () => [{ name: schema, isSystem: false }],
    listTables: async () => {
      throw new Error('network timeout');
    },
    listViews: async () => [],
    listRoutines: async () => [],
    getTableDetails: async () => {
      throw new Error('unused');
    },
  };

  const res = await refreshConnectionTree(fetchers, connId, cache, expanded);
  assert.equal(res.errors.length, 1);
  // Existing table list must remain intact instead of showing "No objects"
  assert.deepEqual(
    res.cache.tablesByDbSchema[explorerDbSchemaKey(db, schema)].map((t) => t.name),
    ['users'],
  );
});

test('refreshDatabaseSubtree reloads cached schemas and affected table details after DDL', async () => {
  const connId = 'conn-ddl';
  const db = 'college_db';
  const schema = 'public';
  const cache: ExplorerMetadataCache = {
    ...createEmptyExplorerCache(),
    schemasByDb: { [db]: [{ name: schema, isSystem: false }] },
    tablesByDbSchema: {
      [explorerDbSchemaKey(db, schema)]: [{ schema, name: 'orders', tableType: 'BASE TABLE' }],
    },
    tableDetailsByKey: {
      [explorerTableDetailKey(db, schema, 'orders')]: makeTableDef(schema, 'orders', ['id']),
    },
  };

  const fetchers: ExplorerRefreshFetchers = {
    listDatabases: async () => [],
    listSchemas: async () => [{ name: schema, isSystem: false }],
    listTables: async () => [
      { schema, name: 'orders', tableType: 'BASE TABLE' },
      { schema, name: 'invoices', tableType: 'BASE TABLE' },
    ],
    listViews: async () => [],
    listRoutines: async () => [],
    getTableDetails: async (_c, _db, sc, tbl) => makeTableDef(sc, tbl, ['id', 'total']),
  };

  // Even if folders aren't expanded in Explorer, cached schema & affected table reload for Monaco
  const res = await refreshDatabaseSubtree(fetchers, connId, db, cache, {}, {
    includeCachedSchemas: true,
    affectedTableNames: ['orders'],
  });
  assert.deepEqual(res.errors, []);
  assert.deepEqual(
    res.cache.tablesByDbSchema[explorerDbSchemaKey(db, schema)].map((t) => t.name),
    ['orders', 'invoices'],
  );
  assert.deepEqual(
    res.cache.tableDetailsByKey[explorerTableDetailKey(db, schema, 'orders')].columns.map(
      (c) => c.name,
    ),
    ['id', 'total'],
  );
});

test('prune helpers handle exact database/schema/table prefix matching safely', () => {
  const connId = 'c1';
  const cache: ExplorerMetadataCache = {
    ...createEmptyExplorerCache(),
    databases: [
      { name: 'app', isSystem: false, hasAccess: true, isOwner: true },
      { name: 'app2', isSystem: false, hasAccess: true, isOwner: true },
    ],
    schemasByDb: {
      app: [{ name: 's1', isSystem: false }],
      app2: [{ name: 's1', isSystem: false }],
    },
    tablesByDbSchema: {
      [explorerDbSchemaKey('app', 's1')]: [{ schema: 's1', name: 't', tableType: 'BASE TABLE' }],
      [explorerDbSchemaKey('app2', 's1')]: [{ schema: 's1', name: 't2', tableType: 'BASE TABLE' }],
    },
  };
  const expanded = {
    [dbNodeKey(connId, 'app')]: true,
    [dbNodeKey(connId, 'app2')]: true,
    [tableNodeKey(connId, 'app', 's1', 't')]: true,
    [tableNodeKey(connId, 'app', 's1', 't2')]: true,
  };

  const dbRes = pruneDeletedDatabases(cache, expanded, connId, [
    { name: 'app2', isSystem: false, hasAccess: true, isOwner: true },
  ]);
  assert.ok(dbRes.prunedKeys.includes(dbNodeKey(connId, 'app')));
  assert.ok(!dbRes.prunedKeys.includes(dbNodeKey(connId, 'app2')));

  const scRes = pruneDeletedSchemas(cache, expanded, connId, 'app', []);
  assert.ok(!scRes.prunedKeys.includes(dbNodeKey(connId, 'app2')));

  const tblRes = pruneDeletedTables(cache, expanded, connId, 'app', 's1', [
    { schema: 's1', name: 't2', tableType: 'BASE TABLE' },
  ]);
  assert.ok(tblRes.prunedKeys.includes(tableNodeKey(connId, 'app', 's1', 't')));
  assert.ok(!tblRes.prunedKeys.includes(tableNodeKey(connId, 'app', 's1', 't2')));
});

test('ObjectExplorer does not clear connection metadata on refresh', () => {
  const source = readFileSync(
    resolve(__dirname, '../src/components/ObjectExplorer.tsx'),
    'utf8',
  );
  assert.doesNotMatch(source, /clearConnectionMetadata\s*\(/);
  assert.match(source, /refreshConnectionTree\s*\(/);
  assert.match(source, /refreshDatabaseSubtree\s*\(/);
  assert.match(source, /refreshSchemaSubtree\s*\(/);
});
