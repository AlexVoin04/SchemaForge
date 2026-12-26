import type {
  DatabaseInfo,
  RoutineInfo,
  SchemaInfo,
  TableDefinition,
  TableInfo,
  ViewInfo,
} from '../types/api';

export interface ExplorerMetadataCache {
  databases?: DatabaseInfo[];
  schemasByDb: Record<string, SchemaInfo[]>;
  tablesByDbSchema: Record<string, TableInfo[]>;
  viewsByDbSchema: Record<string, ViewInfo[]>;
  routinesByDbSchema: Record<string, RoutineInfo[]>;
  tableDetailsByKey: Record<string, TableDefinition>;
}

export function createEmptyExplorerCache(): ExplorerMetadataCache {
  return {
    schemasByDb: {},
    tablesByDbSchema: {},
    viewsByDbSchema: {},
    routinesByDbSchema: {},
    tableDetailsByKey: {},
  };
}

export function explorerDbSchemaKey(database: string, schema: string): string {
  return `${database}::${schema}`;
}

export function explorerTableDetailKey(database: string, schema: string, table: string): string {
  return `${database}::${schema}::${table}`;
}

export function connNodeKey(connId: string): string {
  return `conn:${connId}`;
}

export function dbNodeKey(connId: string, database: string): string {
  return `db:${connId}:${database}`;
}

export function schemaNodeKey(connId: string, database: string, schema: string): string {
  return `schema:${connId}:${database}:${schema}`;
}

export function tablesFolderKey(connId: string, database: string, schema: string): string {
  return `folder:tables:${connId}:${database}:${schema}`;
}

export function viewsFolderKey(connId: string, database: string, schema: string): string {
  return `folder:views:${connId}:${database}:${schema}`;
}

export function routinesFolderKey(connId: string, database: string, schema: string): string {
  return `folder:routines:${connId}:${database}:${schema}`;
}

export function tableNodeKey(
  connId: string,
  database: string,
  schema: string,
  table: string,
): string {
  return `table:${connId}:${database}:${schema}:${table}`;
}

function cloneCache(cache?: ExplorerMetadataCache): ExplorerMetadataCache {
  if (!cache) return createEmptyExplorerCache();
  return {
    databases: cache.databases ? [...cache.databases] : undefined,
    schemasByDb: { ...cache.schemasByDb },
    tablesByDbSchema: { ...cache.tablesByDbSchema },
    viewsByDbSchema: { ...cache.viewsByDbSchema },
    routinesByDbSchema: { ...cache.routinesByDbSchema },
    tableDetailsByKey: { ...cache.tableDetailsByKey },
  };
}

function isKeyForDatabase(key: string, connId: string, database: string): boolean {
  const dbKey = dbNodeKey(connId, database);
  if (key === dbKey) return true;
  return (
    key.startsWith(`schema:${connId}:${database}:`) ||
    key.startsWith(`folder:tables:${connId}:${database}:`) ||
    key.startsWith(`folder:views:${connId}:${database}:`) ||
    key.startsWith(`folder:routines:${connId}:${database}:`) ||
    key.startsWith(`table:${connId}:${database}:`)
  );
}

function isKeyForSchema(key: string, connId: string, database: string, schema: string): boolean {
  return (
    key === schemaNodeKey(connId, database, schema) ||
    key === tablesFolderKey(connId, database, schema) ||
    key === viewsFolderKey(connId, database, schema) ||
    key === routinesFolderKey(connId, database, schema) ||
    key.startsWith(`table:${connId}:${database}:${schema}:`)
  );
}

function isKeyForTable(
  key: string,
  connId: string,
  database: string,
  schema: string,
  table: string,
): boolean {
  const tKey = tableNodeKey(connId, database, schema, table);
  return key === tKey || key.startsWith(`${tKey}:`);
}

function getKnownDatabasesForPruning(
  cache: ExplorerMetadataCache,
  expanded: Record<string, boolean>,
  connId: string,
): Set<string> {
  const dbs = new Set<string>();
  for (const db of cache.databases ?? []) dbs.add(db.name);
  for (const db of Object.keys(cache.schemasByDb)) dbs.add(db);
  for (const key of Object.keys(cache.tablesByDbSchema)) {
    const idx = key.indexOf('::');
    if (idx > 0) dbs.add(key.slice(0, idx));
  }
  for (const key of Object.keys(cache.viewsByDbSchema)) {
    const idx = key.indexOf('::');
    if (idx > 0) dbs.add(key.slice(0, idx));
  }
  for (const key of Object.keys(cache.routinesByDbSchema)) {
    const idx = key.indexOf('::');
    if (idx > 0) dbs.add(key.slice(0, idx));
  }
  for (const key of Object.keys(cache.tableDetailsByKey)) {
    const idx = key.indexOf('::');
    if (idx > 0) dbs.add(key.slice(0, idx));
  }
  const dbPrefix = `db:${connId}:`;
  for (const k of Object.keys(expanded)) {
    if (k.startsWith(dbPrefix)) dbs.add(k.slice(dbPrefix.length));
  }
  return dbs;
}

/**
 * Removes deleted or inaccessible databases from both the cache and `prunedExpandedKeys`,
 * without touching surviving databases.
 */
export function pruneDeletedDatabases(
  cache: ExplorerMetadataCache,
  expanded: Record<string, boolean>,
  connId: string,
  freshDatabases: DatabaseInfo[],
): { cache: ExplorerMetadataCache; prunedKeys: string[] } {
  const next = cloneCache(cache);
  next.databases = freshDatabases;

  const accessible = new Set(
    freshDatabases.filter((db) => db.hasAccess !== false).map((db) => db.name),
  );
  const knownDbs = getKnownDatabasesForPruning(cache, expanded, connId);
  const prunedSet = new Set<string>();

  for (const dbName of knownDbs) {
    if (accessible.has(dbName)) continue;
    const dbPrefix = `${dbName}::`;
    delete next.schemasByDb[dbName];
    for (const k of Object.keys(next.tablesByDbSchema)) {
      if (k.startsWith(dbPrefix)) delete next.tablesByDbSchema[k];
    }
    for (const k of Object.keys(next.viewsByDbSchema)) {
      if (k.startsWith(dbPrefix)) delete next.viewsByDbSchema[k];
    }
    for (const k of Object.keys(next.routinesByDbSchema)) {
      if (k.startsWith(dbPrefix)) delete next.routinesByDbSchema[k];
    }
    for (const k of Object.keys(next.tableDetailsByKey)) {
      if (k.startsWith(dbPrefix)) delete next.tableDetailsByKey[k];
    }
    for (const k of Object.keys(expanded)) {
      if (isKeyForDatabase(k, connId, dbName)) prunedSet.add(k);
    }
  }

  return { cache: next, prunedKeys: Array.from(prunedSet) };
}

/**
 * Removes deleted schemas inside `database` from both the cache and `prunedKeys`,
 * preserving all surviving schemas and their expanded state.
 */
export function pruneDeletedSchemas(
  cache: ExplorerMetadataCache,
  expanded: Record<string, boolean>,
  connId: string,
  database: string,
  freshSchemas: SchemaInfo[],
): { cache: ExplorerMetadataCache; prunedKeys: string[] } {
  const next = cloneCache(cache);
  next.schemasByDb[database] = freshSchemas;

  const valid = new Set(freshSchemas.map((s) => s.name));
  const dbPrefix = `${database}::`;
  const knownSchemas = new Set<string>();

  for (const s of cache.schemasByDb[database] ?? []) knownSchemas.add(s.name);
  for (const key of [
    ...Object.keys(cache.tablesByDbSchema),
    ...Object.keys(cache.viewsByDbSchema),
    ...Object.keys(cache.routinesByDbSchema),
    ...Object.keys(cache.tableDetailsByKey),
  ]) {
    if (!key.startsWith(dbPrefix)) continue;
    const rest = key.slice(dbPrefix.length);
    const sep = rest.indexOf('::');
    knownSchemas.add(sep >= 0 ? rest.slice(0, sep) : rest);
  }

  const prunedSet = new Set<string>();
  for (const schemaName of knownSchemas) {
    if (valid.has(schemaName)) continue;
    const dsKey = explorerDbSchemaKey(database, schemaName);
    const detailPrefix = `${database}::${schemaName}::`;
    delete next.tablesByDbSchema[dsKey];
    delete next.viewsByDbSchema[dsKey];
    delete next.routinesByDbSchema[dsKey];
    for (const k of Object.keys(next.tableDetailsByKey)) {
      if (k.startsWith(detailPrefix)) delete next.tableDetailsByKey[k];
    }
    for (const k of Object.keys(expanded)) {
      if (isKeyForSchema(k, connId, database, schemaName)) prunedSet.add(k);
    }
  }

  return { cache: next, prunedKeys: Array.from(prunedSet) };
}

/**
 * Removes deleted tables inside `(database, schema)` from `tableDetailsByKey` and `prunedKeys`,
 * preserving all surviving tables and their expanded state.
 */
export function pruneDeletedTables(
  cache: ExplorerMetadataCache,
  expanded: Record<string, boolean>,
  connId: string,
  database: string,
  schema: string,
  freshTables: TableInfo[],
): { cache: ExplorerMetadataCache; prunedKeys: string[] } {
  const next = cloneCache(cache);
  const dsKey = explorerDbSchemaKey(database, schema);
  next.tablesByDbSchema[dsKey] = freshTables;

  const valid = new Set(freshTables.map((t) => t.name));
  const detailPrefix = `${database}::${schema}::`;
  const knownTables = new Set<string>();

  for (const t of cache.tablesByDbSchema[dsKey] ?? []) knownTables.add(t.name);
  for (const k of Object.keys(cache.tableDetailsByKey)) {
    if (k.startsWith(detailPrefix)) knownTables.add(k.slice(detailPrefix.length));
  }

  const prunedSet = new Set<string>();
  for (const tableName of knownTables) {
    if (valid.has(tableName)) continue;
    delete next.tableDetailsByKey[explorerTableDetailKey(database, schema, tableName)];
    for (const k of Object.keys(expanded)) {
      if (isKeyForTable(k, connId, database, schema, tableName)) prunedSet.add(k);
    }
  }

  return { cache: next, prunedKeys: Array.from(prunedSet) };
}

export function applyPrunedExpandedKeys(
  prev: Record<string, boolean>,
  prunedKeys: string[],
): Record<string, boolean> {
  if (prunedKeys.length === 0) return prev;
  let changed = false;
  const next = { ...prev };
  for (const key of prunedKeys) {
    if (key in next) {
      delete next[key];
      changed = true;
    }
  }
  return changed ? next : prev;
}

export interface ExplorerRefreshFetchers {
  listDatabases: (connId: string) => Promise<DatabaseInfo[]>;
  listSchemas: (connId: string, database: string) => Promise<SchemaInfo[]>;
  listTables: (connId: string, database: string, schema: string) => Promise<TableInfo[]>;
  listViews: (connId: string, database: string, schema: string) => Promise<ViewInfo[]>;
  listRoutines: (connId: string, database: string, schema: string) => Promise<RoutineInfo[]>;
  getTableDetails: (
    connId: string,
    database: string,
    schema: string,
    table: string,
  ) => Promise<TableDefinition>;
  loadCapabilities?: (connId: string) => Promise<unknown>;
}

export interface ExplorerRefreshResult {
  cache: ExplorerMetadataCache;
  prunedKeys: string[];
  errors: string[];
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Atomically refreshes a schema's objects (expanded folders + optional forced folders)
 * and reloads details for expanded tables (plus optional affected cached tables).
 * Existing cache entries are kept intact if a request fails.
 */
export async function refreshSchemaSubtree(
  fetchers: ExplorerRefreshFetchers,
  connId: string,
  database: string,
  schema: string,
  currentCache: ExplorerMetadataCache | undefined,
  expanded: Record<string, boolean>,
  options?: {
    refreshTables?: boolean;
    refreshViews?: boolean;
    refreshRoutines?: boolean;
    affectedTableNames?: string[];
  },
): Promise<ExplorerRefreshResult> {
  let next = cloneCache(currentCache);
  const prunedSet = new Set<string>();
  const errors: string[] = [];
  const dsKey = explorerDbSchemaKey(database, schema);

  const shouldRefreshTables =
    options?.refreshTables ?? Boolean(expanded[tablesFolderKey(connId, database, schema)]);
  const shouldRefreshViews =
    options?.refreshViews ?? Boolean(expanded[viewsFolderKey(connId, database, schema)]);
  const shouldRefreshRoutines =
    options?.refreshRoutines ?? Boolean(expanded[routinesFolderKey(connId, database, schema)]);

  const tasks: Promise<void>[] = [];

  if (shouldRefreshTables) {
    tasks.push(
      (async () => {
        try {
          const freshTables = await fetchers.listTables(connId, database, schema);
          const pruned = pruneDeletedTables(next, expanded, connId, database, schema, freshTables);
          next = {
            ...next,
            tablesByDbSchema: {
              ...next.tablesByDbSchema,
              [dsKey]: freshTables,
            },
            tableDetailsByKey: pruned.cache.tableDetailsByKey,
          };
          for (const k of pruned.prunedKeys) prunedSet.add(k);

          const affectedLower = new Set(
            (options?.affectedTableNames ?? []).map((n) => n.toLowerCase()),
          );

          const detailTargets = freshTables.filter((tbl) => {
            const detailKey = explorerTableDetailKey(database, schema, tbl.name);
            const isExpanded = Boolean(expanded[tableNodeKey(connId, database, schema, tbl.name)]);
            const isCached = detailKey in next.tableDetailsByKey;
            if (isExpanded) return true;
            if (isCached && affectedLower.has(tbl.name.toLowerCase())) return true;
            return false;
          });

          const nextDetails = { ...next.tableDetailsByKey };
          await Promise.all(
            detailTargets.map(async (tbl) => {
              try {
                const def = await fetchers.getTableDetails(connId, database, schema, tbl.name);
                nextDetails[explorerTableDetailKey(database, schema, tbl.name)] = def;
              } catch (err) {
                errors.push(errorMessage(err));
              }
            }),
          );
          next = { ...next, tableDetailsByKey: nextDetails };
        } catch (err) {
          errors.push(errorMessage(err));
        }
      })(),
    );
  }

  if (shouldRefreshViews) {
    tasks.push(
      (async () => {
        try {
          const freshViews = await fetchers.listViews(connId, database, schema);
          next = {
            ...next,
            viewsByDbSchema: {
              ...next.viewsByDbSchema,
              [dsKey]: freshViews,
            },
          };
        } catch (err) {
          errors.push(errorMessage(err));
        }
      })(),
    );
  }

  if (shouldRefreshRoutines) {
    tasks.push(
      (async () => {
        try {
          const freshRoutines = await fetchers.listRoutines(connId, database, schema);
          next = {
            ...next,
            routinesByDbSchema: {
              ...next.routinesByDbSchema,
              [dsKey]: freshRoutines,
            },
          };
        } catch (err) {
          errors.push(errorMessage(err));
        }
      })(),
    );
  }

  await Promise.all(tasks);
  return { cache: next, prunedKeys: Array.from(prunedSet), errors };
}

function mergeCacheSlices(
  base: ExplorerMetadataCache,
  database: string,
  schemas: SchemaInfo[],
  schemaResults: ExplorerRefreshResult[],
  expanded: Record<string, boolean>,
  connId: string,
): { cache: ExplorerMetadataCache; prunedKeys: string[] } {
  const pruned = pruneDeletedSchemas(base, expanded, connId, database, schemas);
  const next = cloneCache(pruned.cache);
  const prunedSet = new Set<string>(pruned.prunedKeys);

  for (const sr of schemaResults) {
    for (const k of sr.prunedKeys) prunedSet.add(k);
    for (const [dsKey, tables] of Object.entries(sr.cache.tablesByDbSchema)) {
      if (dsKey.startsWith(`${database}::`)) next.tablesByDbSchema[dsKey] = tables;
    }
    for (const [dsKey, views] of Object.entries(sr.cache.viewsByDbSchema)) {
      if (dsKey.startsWith(`${database}::`)) next.viewsByDbSchema[dsKey] = views;
    }
    for (const [dsKey, routines] of Object.entries(sr.cache.routinesByDbSchema)) {
      if (dsKey.startsWith(`${database}::`)) next.routinesByDbSchema[dsKey] = routines;
    }
    for (const [dk, def] of Object.entries(sr.cache.tableDetailsByKey)) {
      if (dk.startsWith(`${database}::`)) next.tableDetailsByKey[dk] = def;
    }
  }

  // Ensure any pruned table detail keys inside surviving schemas are removed
  for (const k of Object.keys(next.tableDetailsByKey)) {
    if (!k.startsWith(`${database}::`)) continue;
    const parts = k.split('::');
    if (parts.length < 3) continue;
    const [, sc, tbl] = parts;
    const dsKey = explorerDbSchemaKey(database, sc);
    const list = next.tablesByDbSchema[dsKey];
    if (list && !list.some((t) => t.name === tbl)) {
      delete next.tableDetailsByKey[k];
    }
  }

  return { cache: next, prunedKeys: Array.from(prunedSet) };
}

/**
 * Atomically refreshes a database's schemas and every currently expanded schema subtree
 * (plus cached schemas when `includeCachedSchemas` is true, e.g. after SQL DDL).
 */
export async function refreshDatabaseSubtree(
  fetchers: ExplorerRefreshFetchers,
  connId: string,
  database: string,
  currentCache: ExplorerMetadataCache | undefined,
  expanded: Record<string, boolean>,
  options?: {
    includeCachedSchemas?: boolean;
    refreshViews?: boolean;
    refreshRoutines?: boolean;
    affectedTableNames?: string[];
  },
): Promise<ExplorerRefreshResult> {
  const base = cloneCache(currentCache);
  const errors: string[] = [];

  let freshSchemas: SchemaInfo[];
  try {
    freshSchemas = await fetchers.listSchemas(connId, database);
  } catch (err) {
    errors.push(errorMessage(err));
    return { cache: base, prunedKeys: [], errors };
  }

  const prunedSchemas = pruneDeletedSchemas(base, expanded, connId, database, freshSchemas);
  const dbPrefix = `${database}::`;

  const targetSchemas = freshSchemas.filter((sc) => {
    const scOpen = Boolean(expanded[schemaNodeKey(connId, database, sc.name)]);
    if (scOpen) return true;
    if (options?.includeCachedSchemas) {
      const dsKey = `${dbPrefix}${sc.name}`;
      return (
        dsKey in prunedSchemas.cache.tablesByDbSchema ||
        dsKey in prunedSchemas.cache.viewsByDbSchema ||
        dsKey in prunedSchemas.cache.routinesByDbSchema
      );
    }
    return false;
  });

  const schemaResults = await Promise.all(
    targetSchemas.map((sc) => {
      const dsKey = explorerDbSchemaKey(database, sc.name);
      const tblOpen = Boolean(expanded[tablesFolderKey(connId, database, sc.name)]);
      const viewOpen = Boolean(expanded[viewsFolderKey(connId, database, sc.name)]);
      const rtOpen = Boolean(expanded[routinesFolderKey(connId, database, sc.name)]);
      return refreshSchemaSubtree(fetchers, connId, database, sc.name, prunedSchemas.cache, expanded, {
        refreshTables:
          tblOpen ||
          Boolean(options?.includeCachedSchemas && dsKey in prunedSchemas.cache.tablesByDbSchema),
        refreshViews:
          viewOpen ||
          Boolean(
            options?.includeCachedSchemas &&
              options?.refreshViews &&
              dsKey in prunedSchemas.cache.viewsByDbSchema,
          ),
        refreshRoutines:
          rtOpen ||
          Boolean(
            options?.includeCachedSchemas &&
              options?.refreshRoutines &&
              dsKey in prunedSchemas.cache.routinesByDbSchema,
          ),
        affectedTableNames: options?.affectedTableNames,
      });
    }),
  );

  for (const sr of schemaResults) errors.push(...sr.errors);
  const merged = mergeCacheSlices(base, database, freshSchemas, schemaResults, expanded, connId);
  return {
    cache: merged.cache,
    prunedKeys: merged.prunedKeys,
    errors,
  };
}

/**
 * Atomically refreshes a connection's databases, capabilities, and every currently
 * expanded database → schema → tables/views/routines → expanded table details.
 * Never clears the cache before fresh responses arrive.
 */
export async function refreshConnectionTree(
  fetchers: ExplorerRefreshFetchers,
  connId: string,
  currentCache: ExplorerMetadataCache | undefined,
  expanded: Record<string, boolean>,
): Promise<ExplorerRefreshResult> {
  const base = cloneCache(currentCache);
  const errors: string[] = [];

  const [dbsResult] = await Promise.allSettled([
    fetchers.listDatabases(connId),
    fetchers.loadCapabilities ? fetchers.loadCapabilities(connId) : Promise.resolve(undefined),
  ]);

  if (dbsResult.status === 'rejected') {
    errors.push(errorMessage(dbsResult.reason));
    return { cache: base, prunedKeys: [], errors };
  }

  const freshDatabases = dbsResult.value;
  const prunedDbs = pruneDeletedDatabases(base, expanded, connId, freshDatabases);
  const next = cloneCache(prunedDbs.cache);
  const prunedSet = new Set<string>(prunedDbs.prunedKeys);

  const openDatabases = freshDatabases.filter(
    (db) => db.hasAccess !== false && Boolean(expanded[dbNodeKey(connId, db.name)]),
  );

  const dbResults = await Promise.all(
    openDatabases.map((db) =>
      refreshDatabaseSubtree(fetchers, connId, db.name, next, expanded),
    ),
  );

  for (let i = 0; i < openDatabases.length; i += 1) {
    const dbName = openDatabases[i].name;
    const res = dbResults[i];
    errors.push(...res.errors);
    for (const k of res.prunedKeys) prunedSet.add(k);

    if (res.cache.schemasByDb[dbName]) {
      next.schemasByDb[dbName] = res.cache.schemasByDb[dbName];
    }
    const dbPrefix = `${dbName}::`;
    for (const k of Object.keys(next.tablesByDbSchema)) {
      if (k.startsWith(dbPrefix)) delete next.tablesByDbSchema[k];
    }
    for (const [k, v] of Object.entries(res.cache.tablesByDbSchema)) {
      if (k.startsWith(dbPrefix)) next.tablesByDbSchema[k] = v;
    }
    for (const k of Object.keys(next.viewsByDbSchema)) {
      if (k.startsWith(dbPrefix)) delete next.viewsByDbSchema[k];
    }
    for (const [k, v] of Object.entries(res.cache.viewsByDbSchema)) {
      if (k.startsWith(dbPrefix)) next.viewsByDbSchema[k] = v;
    }
    for (const k of Object.keys(next.routinesByDbSchema)) {
      if (k.startsWith(dbPrefix)) delete next.routinesByDbSchema[k];
    }
    for (const [k, v] of Object.entries(res.cache.routinesByDbSchema)) {
      if (k.startsWith(dbPrefix)) next.routinesByDbSchema[k] = v;
    }
    for (const k of Object.keys(next.tableDetailsByKey)) {
      if (k.startsWith(dbPrefix)) delete next.tableDetailsByKey[k];
    }
    for (const [k, v] of Object.entries(res.cache.tableDetailsByKey)) {
      if (k.startsWith(dbPrefix)) next.tableDetailsByKey[k] = v;
    }
  }

  return { cache: next, prunedKeys: Array.from(prunedSet), errors };
}
