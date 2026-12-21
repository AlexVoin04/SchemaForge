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
 * Returns true if any statement/batch in `sql` contains a database-level DDL command
 * (`CREATE DATABASE`, `DROP DATABASE`, `ALTER DATABASE`), ignoring comments and
 * string literals across multi-batch scripts (including `GO`-separated T-SQL).
 */
export function containsDatabaseDdl(sql: string): boolean {
  if (!sql || !sql.trim()) return false;
  const cleaned = stripSqlCommentsAndStrings(sql);
  return /\b(?:create|drop|alter)\s+database\b/i.test(cleaned);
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
