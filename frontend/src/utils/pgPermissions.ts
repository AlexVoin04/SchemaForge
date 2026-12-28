import type { DatabaseInfo, DbEngine, SchemaInfo } from '../types/api';

export interface SchemaCreateRestriction {
  blocked: boolean;
  ownerName?: string;
}

/**
 * Checks whether creating a new table in the selected schema is known to be denied
 * based on loaded schema metadata (`canCreate === false`).
 */
export function getSchemaCreateRestriction(params: {
  isNewTable: boolean;
  database: string;
  schema: string;
  schemas?: SchemaInfo[];
  databases?: DatabaseInfo[];
}): SchemaCreateRestriction {
  const { isNewTable, database, schema, schemas, databases } = params;
  if (!isNewTable || !database || !schema || !schemas || schemas.length === 0) {
    return { blocked: false };
  }
  const targetSchema = schemas.find((s) => s.name === schema);
  if (targetSchema?.canCreate !== false) {
    return { blocked: false };
  }
  const dbInfo = databases?.find((d) => d.name === database);
  const ownerName = dbInfo?.ownerName?.trim() || undefined;
  return { blocked: true, ownerName };
}

/**
 * Filters non-system databases for the Student Setup `REVOKE CONNECT FROM PUBLIC` list
 * by a case-insensitive substring match against the database name.
 */
export function filterStudentSetupDatabases(
  databases: DatabaseInfo[],
  query: string,
): DatabaseInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return databases;
  return databases.filter((db) => db.name.toLowerCase().includes(q));
}

/**
 * Returns the names of databases whose `PUBLIC CONNECT` privilege is still open
 * (`publicConnectAllowed !== false`).
 */
export function selectOpenDatabaseNames(databases: DatabaseInfo[]): string[] {
  return databases
    .filter((db) => db.publicConnectAllowed !== false)
    .map((db) => db.name);
}

/**
 * Computes `(selected / open / total)` counters for the Student Setup database picker.
 */
export function getStudentSetupDbStats(
  userDatabases: DatabaseInfo[],
  selectedDbNames: string[],
): { selected: number; open: number; total: number } {
  const selectedSet = new Set(selectedDbNames);
  let selected = 0;
  let open = 0;
  for (const db of userDatabases) {
    if (db.publicConnectAllowed !== false) {
      open += 1;
    }
    if (selectedSet.has(db.name)) {
      selected += 1;
    }
  }
  return { selected, open, total: userDatabases.length };
}

/**
 * Determines whether Student Setup can request a preview or apply changes.
 * In PostgreSQL, closing at least one database is allowed even with 0 logins selected.
 */
export function canSubmitStudentSetup(params: {
  engine: DbEngine;
  selectedLoginsCount: number;
  selectedRevokeDbsCount: number;
}): boolean {
  if (params.engine === 'postgres') {
    return params.selectedLoginsCount > 0 || params.selectedRevokeDbsCount > 0;
  }
  return params.selectedLoginsCount > 0;
}
