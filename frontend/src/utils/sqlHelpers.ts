import type { DatabaseInfo } from '../types/api';

const HIDDEN_SYSTEM_DATABASES = new Set([
  'model',
  'msdb',
  'tempdb',
  'template0',
  'template1',
]);

/**
 * Strips SQL comments (`-- ...`, nested `/* ... *\/`) and string literals
 * (`'...'`, `E'...'`, `$$...$$`, `$tag$...$tag$`), replacing them with spaces so
 * adjacent tokens never merge accidentally.
 */
export function stripSqlCommentsAndStrings(sql: string): string {
  const out: string[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    // Single-line comment: -- ... \n
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') {
        i += 1;
      }
      out.push(' ');
      continue;
    }

    // Block comment (supports nesting for PostgreSQL): /* ... */
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (sql[i] === '/' && i + 1 < len && sql[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (sql[i] === '*' && i + 1 < len && sql[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out.push(' ');
      continue;
    }

    // PostgreSQL escape string literal: E'...' / e'...'
    if ((ch === 'E' || ch === 'e') && next === "'") {
      const prev = i > 0 ? sql[i - 1] : '';
      const prevIsIdent = /[A-Za-z0-9_$]/.test(prev);
      if (!prevIsIdent) {
        i += 2;
        while (i < len) {
          if (sql[i] === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (sql[i] === "'") {
            if (i + 1 < len && sql[i + 1] === "'") {
              i += 2;
              continue;
            }
            i += 1;
            break;
          }
          i += 1;
        }
        out.push(' ');
        continue;
      }
    }

    // Single-quoted string literal: '...' (with '' escape)
    if (ch === "'") {
      i += 1;
      while (i < len) {
        if (sql[i] === "'") {
          if (i + 1 < len && sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out.push(' ');
      continue;
    }

    // PostgreSQL dollar-quoted string: $$...$$ or $tag$...$tag$
    if (ch === '$') {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        if (endIdx >= 0) {
          i = endIdx + tag.length;
        } else {
          i = len;
        }
        out.push(' ');
        continue;
      }
    }

    out.push(ch);
    i += 1;
  }

  return out.join('');
}

/**
 * Summary of DDL operations detected in a SQL script (ignoring comments and strings).
 */
export interface DdlChangeSummary {
  hasAnyDdl: boolean;
  hasObjectDdl: boolean;
  hasDatabaseDdl: boolean;
  hasSchemaDdl: boolean;
  hasTableDdl: boolean;
  hasViewDdl: boolean;
  hasRoutineDdl: boolean;
  hasIndexDdl: boolean;
  hasTriggerDdl: boolean;
  hasTypeDdl: boolean;
  affectedSchemas: string[];
  affectedTables: Array<{ schema?: string; name: string }>;
}

function unquoteSqlIdent(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  if (trimmed.length >= 2 && trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1).replace(/]]/g, ']');
  }
  return trimmed;
}

const IDENT_PART = String.raw`(?:"(?:[^"]|"")+"|\[(?:[^\]]|]])+\]|[A-Za-z_][A-Za-z0-9_$]*)`;
const QUALIFIED_IDENT_RE_SRC = `(?:(${IDENT_PART})\\s*\\.\\s*)?(${IDENT_PART})`;

function parseQualifiedTableTarget(
  rawSchema: string | undefined,
  rawName: string | undefined,
): { schema?: string; name: string } | null {
  if (!rawName) return null;
  const name = unquoteSqlIdent(rawName);
  if (!name) return null;
  const upper = name.toUpperCase();
  // Skip keywords if regex accidentally grabbed one
  if (upper === 'IF' || upper === 'EXISTS' || upper === 'NOT' || upper === 'ONLY' || upper === 'ON') {
    return null;
  }
  const schema = rawSchema ? unquoteSqlIdent(rawSchema) : undefined;
  return schema ? { schema, name } : { name };
}

function stripDoubleQuotedIdentsForKeywordScan(sql: string): string {
  // Replace "..." with placeholder spaces so column/alias names like "create table"
  // do not trigger false DDL detection, while preserving actual DDL tokens outside quotes.
  return sql.replace(/"(?:[^"]|"")*"/g, ' ');
}

/**
 * Analyzes a SQL script (PostgreSQL or T-SQL, including multi-batch `GO` scripts)
 * for DDL commands (`CREATE / ALTER / DROP` for `DATABASE`, `SCHEMA`, `TABLE`, `VIEW`,
 * `MATERIALIZED VIEW`, `FUNCTION`, `PROCEDURE`/`PROC`, `INDEX`, `TRIGGER`, `TYPE`).
 * Comments (`--`, nested `/* *\/`) and string literals are ignored.
 */
export function detectDdlChanges(sql: string): DdlChangeSummary {
  const empty: DdlChangeSummary = {
    hasAnyDdl: false,
    hasObjectDdl: false,
    hasDatabaseDdl: false,
    hasSchemaDdl: false,
    hasTableDdl: false,
    hasViewDdl: false,
    hasRoutineDdl: false,
    hasIndexDdl: false,
    hasTriggerDdl: false,
    hasTypeDdl: false,
    affectedSchemas: [],
    affectedTables: [],
  };
  if (!sql || !sql.trim()) return empty;

  const cleaned = stripSqlCommentsAndStrings(sql);
  const scan = stripDoubleQuotedIdentsForKeywordScan(cleaned);

  const hasDatabaseDdl = /\b(?:create|drop|alter)\s+database\b/i.test(scan);
  const hasSchemaDdl = /\b(?:create|drop|alter)\s+schema\b/i.test(scan);
  const hasTableDdl =
    /\bcreate\s+(?:(?:global|local)\s+)?(?:(?:temp|temporary|unlogged|external)\s+)?table\b/i.test(scan) ||
    /\balter\s+(?:external\s+)?table\b/i.test(scan) ||
    /\bdrop\s+(?:(?:temp|temporary|external)\s+)?table\b/i.test(scan);
  const hasViewDdl =
    /\bcreate\s+(?:or\s+(?:replace|alter)\s+)?(?:(?:temp|temporary)\s+)?(?:recursive\s+)?(?:materialized\s+)?view\b/i.test(scan) ||
    /\balter\s+(?:materialized\s+)?view\b/i.test(scan) ||
    /\bdrop\s+(?:materialized\s+)?view\b/i.test(scan);
  const hasRoutineDdl =
    /\bcreate\s+(?:or\s+(?:replace|alter)\s+)?(?:function|procedure|proc)\b/i.test(scan) ||
    /\b(?:alter|drop)\s+(?:function|procedure|proc)\b/i.test(scan);
  const hasIndexDdl =
    /\bcreate\s+(?:unique\s+)?(?:(?:clustered|nonclustered)\s+)?index\b/i.test(scan) ||
    /\b(?:alter|drop)\s+index\b/i.test(scan);
  const hasTriggerDdl =
    /\bcreate\s+(?:or\s+(?:replace|alter)\s+)?(?:constraint\s+)?trigger\b/i.test(scan) ||
    /\b(?:alter|drop)\s+trigger\b/i.test(scan);
  const hasTypeDdl =
    /\bcreate\s+(?:or\s+replace\s+)?type\b/i.test(scan) ||
    /\b(?:alter|drop)\s+type\b/i.test(scan);

  const affectedSchemasSet = new Set<string>();
  const affectedTablesMap = new Map<string, { schema?: string; name: string }>();

  const addSchema = (raw?: string) => {
    if (!raw) return;
    const name = unquoteSqlIdent(raw);
    if (name) affectedSchemasSet.add(name);
  };

  const addTable = (schema: string | undefined, name: string) => {
    const key = `${(schema ?? '').toLowerCase()}::${name.toLowerCase()}`;
    if (!affectedTablesMap.has(key)) {
      affectedTablesMap.set(key, schema ? { schema, name } : { name });
    }
    if (schema) affectedSchemasSet.add(schema);
  };

  // Extract schemas from CREATE/ALTER/DROP SCHEMA [IF [NOT] EXISTS] <schema>
  const schemaRe = new RegExp(
    `\\b(?:create|alter|drop)\\s+schema\\s+(?:if\\s+(?:not\\s+)?exists\\s+)?(${IDENT_PART})`,
    'gi',
  );
  for (const m of cleaned.matchAll(schemaRe)) {
    const candidate = unquoteSqlIdent(m[1] ?? '');
    if (candidate && candidate.toUpperCase() !== 'AUTHORIZATION') {
      addSchema(candidate);
    }
  }

  // Extract tables from CREATE / ALTER TABLE
  const createTableRe = new RegExp(
    `\\bcreate\\s+(?:(?:global|local)\\s+)?(?:(?:temp|temporary|unlogged|external)\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?${QUALIFIED_IDENT_RE_SRC}`,
    'gi',
  );
  for (const m of cleaned.matchAll(createTableRe)) {
    const parsed = parseQualifiedTableTarget(m[1], m[2]);
    if (parsed) addTable(parsed.schema, parsed.name);
  }

  const alterTableRe = new RegExp(
    `\\balter\\s+(?:external\\s+)?table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${QUALIFIED_IDENT_RE_SRC}`,
    'gi',
  );
  for (const m of cleaned.matchAll(alterTableRe)) {
    const parsed = parseQualifiedTableTarget(m[1], m[2]);
    if (parsed) addTable(parsed.schema, parsed.name);
  }

  // Extract comma-separated tables from DROP TABLE [IF EXISTS] t1, schema.t2 ...
  const dropTableClauseRe =
    /\bdrop\s+(?:(?:temp|temporary|external)\s+)?table\s+(?:if\s+exists\s+)?([^;\r\n]+)/gi;
  const singleTargetRe = new RegExp(`^\\s*${QUALIFIED_IDENT_RE_SRC}`, 'i');
  for (const m of cleaned.matchAll(dropTableClauseRe)) {
    const listPart = (m[1] ?? '').split(/\b(?:cascade|restrict|go)\b/i)[0] ?? '';
    for (const item of listPart.split(',')) {
      const tm = singleTargetRe.exec(item);
      if (tm) {
        const parsed = parseQualifiedTableTarget(tm[1], tm[2]);
        if (parsed) addTable(parsed.schema, parsed.name);
      }
    }
  }

  // Extract tables referenced by CREATE/ALTER/DROP INDEX ... ON <table>
  const indexOnRe = new RegExp(
    `\\b(?:create\\s+(?:unique\\s+)?(?:(?:clustered|nonclustered)\\s+)?index|alter\\s+index|drop\\s+index)\\b[^;]*?\\bon\\s+(?:only\\s+)?${QUALIFIED_IDENT_RE_SRC}`,
    'gi',
  );
  for (const m of cleaned.matchAll(indexOnRe)) {
    const parsed = parseQualifiedTableTarget(m[1], m[2]);
    if (parsed) addTable(parsed.schema, parsed.name);
  }

  // Extract tables referenced by CREATE/DROP TRIGGER ... ON <table>
  const triggerOnRe = new RegExp(
    `\\b(?:create\\s+(?:or\\s+(?:replace|alter)\\s+)?(?:constraint\\s+)?trigger|drop\\s+trigger)\\b[^;]*?\\bon\\s+${QUALIFIED_IDENT_RE_SRC}`,
    'gi',
  );
  for (const m of cleaned.matchAll(triggerOnRe)) {
    const parsed = parseQualifiedTableTarget(m[1], m[2]);
    if (parsed) addTable(parsed.schema, parsed.name);
  }

  // Extract schema qualifiers from VIEW / FUNCTION / PROCEDURE / TYPE statements
  const otherObjRe = new RegExp(
    `\\b(?:create|alter|drop)\\s+(?:or\\s+(?:replace|alter)\\s+)?(?:(?:temp|temporary)\\s+)?(?:recursive\\s+)?(?:materialized\\s+)?(?:view|function|procedure|proc|type)\\s+(?:if\\s+(?:not\\s+)?exists\\s+)?${QUALIFIED_IDENT_RE_SRC}`,
    'gi',
  );
  for (const m of cleaned.matchAll(otherObjRe)) {
    if (m[1]) addSchema(m[1]);
  }

  const hasObjectDdl =
    hasSchemaDdl ||
    hasTableDdl ||
    hasViewDdl ||
    hasRoutineDdl ||
    hasIndexDdl ||
    hasTriggerDdl ||
    hasTypeDdl;
  const hasAnyDdl = hasDatabaseDdl || hasObjectDdl;

  return {
    hasAnyDdl,
    hasObjectDdl,
    hasDatabaseDdl,
    hasSchemaDdl,
    hasTableDdl,
    hasViewDdl,
    hasRoutineDdl,
    hasIndexDdl,
    hasTriggerDdl,
    hasTypeDdl,
    affectedSchemas: Array.from(affectedSchemasSet),
    affectedTables: Array.from(affectedTablesMap.values()),
  };
}

/**
 * Returns true if any statement/batch in `sql` contains a database-level DDL command
 * (`CREATE DATABASE`, `DROP DATABASE`, `ALTER DATABASE`), ignoring comments and
 * string literals across multi-batch scripts (including `GO`-separated T-SQL).
 */
export function containsDatabaseDdl(sql: string): boolean {
  if (!sql || !sql.trim()) return false;
  const cleaned = stripSqlCommentsAndStrings(sql);
  const scan = stripDoubleQuotedIdentsForKeywordScan(cleaned);
  return /\b(?:create|drop|alter)\s+database\b/i.test(scan);
}

/**
 * Returns true if any statement/batch in `sql` contains any recognized DDL command.
 */
export function containsDdl(sql: string): boolean {
  return detectDdlChanges(sql).hasAnyDdl;
}

export interface SchemaChangeMatcherInput {
  connectionId: string;
  database: string;
  schemas: string[];
  refreshDatabase?: boolean;
  includeSchemas?: boolean;
  broadTableChange?: boolean;
  affectedTables?: Array<{ schema?: string; name: string }>;
}

/**
 * Determines whether a schema change event might affect the specified open table
 * (used by EditableDataGrid to reload columns/types automatically).
 */
export function doesSchemaChangeAffectTable(
  change: SchemaChangeMatcherInput | null | undefined,
  target: { connectionId: string; database: string; schema: string; table: string } | null | undefined,
): boolean {
  if (!change || !target) return false;
  if (change.connectionId !== target.connectionId) return false;
  if (change.database.toLowerCase() !== target.database.toLowerCase()) return false;

  const targetSchemaLower = target.schema.toLowerCase();
  const targetTableLower = target.table.toLowerCase();

  const affected = change.affectedTables ?? [];
  if (affected.length > 0) {
    const matched = affected.some((item) => {
      if (item.name.toLowerCase() !== targetTableLower) return false;
      if (!item.schema) return true;
      return item.schema.toLowerCase() === targetSchemaLower;
    });
    if (matched) return true;
    // If explicit tables were parsed and this isn't a schema drop, don't trigger unrelated grids
    if (!change.includeSchemas) return false;
  }

  if (change.schemas.length > 0) {
    if (change.schemas.some((s) => s.toLowerCase() === targetSchemaLower)) {
      return Boolean(change.broadTableChange || change.includeSchemas || !change.refreshDatabase);
    }
    return false;
  }

  // Fallback for broad DDL (e.g. ALTER TABLE without parsed name or DROP SCHEMA)
  return Boolean(change.broadTableChange || change.includeSchemas);
}

/**
 * Returns the selectable database names strictly for `connectionId`,
 * filtered to `db.hasAccess === true` and hiding noisy internal system databases
 * (`model`, `msdb`, `tempdb`, `template0`, `template1`) unless currently selected.
 */
export function getAccessibleDatabasesForConnection(
  databasesByConnection: Record<string, DatabaseInfo[] | undefined>,
  connectionId: string,
  options?: {
    defaultDatabase?: string;
    currentDatabase?: string;
    includeHiddenSystem?: boolean;
  },
): string[] {
  if (!connectionId) return [];
  const list = databasesByConnection[connectionId];

  if (!list) {
    const fallback = options?.currentDatabase || options?.defaultDatabase;
    return fallback ? [fallback] : [];
  }

  const currentLower = options?.currentDatabase?.toLowerCase() ?? '';
  const defaultLower = options?.defaultDatabase?.toLowerCase() ?? '';

  const names: string[] = [];
  const seen = new Set<string>();

  for (const db of list) {
    if (db.hasAccess !== true) continue;
    const lower = db.name.toLowerCase();
    if (
      !options?.includeHiddenSystem &&
      db.isSystem &&
      HIDDEN_SYSTEM_DATABASES.has(lower) &&
      lower !== currentLower &&
      lower !== defaultLower
    ) {
      continue;
    }
    if (!seen.has(db.name)) {
      seen.add(db.name);
      names.push(db.name);
    }
  }

  return names;
}
