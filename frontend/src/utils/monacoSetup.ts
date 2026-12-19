import type * as MonacoTypes from 'monaco-editor';
import * as monacoApi from 'monaco-editor/editor/editor.api';
import { conf as sqlConf, language as sqlLanguage } from 'monaco-editor/languages/definitions/sql/sql';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import { loader } from '@monaco-editor/react';
import type { DbEngine } from '../types/api';
import { useAppStore } from '../store/useAppStore';

const monaco = monacoApi as unknown as typeof MonacoTypes;

// Configure Monaco web worker locally (zero external CDN requests; works offline & in Tauri).
if (typeof self !== 'undefined') {
  (self as unknown as { MonacoEnvironment?: { getWorker: () => Worker } }).MonacoEnvironment = {
    getWorker() {
      return new editorWorker();
    },
  };
}

loader.config({ monaco });

const COMMON_SQL_KEYWORDS = [
  'SELECT',
  'FROM',
  'WHERE',
  'JOIN',
  'INNER JOIN',
  'LEFT JOIN',
  'RIGHT JOIN',
  'FULL OUTER JOIN',
  'CROSS JOIN',
  'ON',
  'GROUP BY',
  'HAVING',
  'ORDER BY',
  'ASC',
  'DESC',
  'DISTINCT',
  'AS',
  'AND',
  'OR',
  'NOT',
  'IN',
  'EXISTS',
  'BETWEEN',
  'LIKE',
  'IS NULL',
  'IS NOT NULL',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'UNION',
  'UNION ALL',
  'INTERSECT',
  'EXCEPT',
  'WITH',
  'INSERT INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE FROM',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
  'TRUNCATE TABLE',
  'CREATE INDEX',
  'CREATE VIEW',
  'PRIMARY KEY',
  'FOREIGN KEY',
  'REFERENCES',
  'CONSTRAINT',
  'DEFAULT',
  'NULL',
  'NOT NULL',
  'UNIQUE',
  'CHECK',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'COALESCE',
  'NULLIF',
  'CAST',
];

const POSTGRES_KEYWORDS = [
  'LIMIT',
  'OFFSET',
  'RETURNING',
  'ILIKE',
  'ON CONFLICT',
  'DO NOTHING',
  'DO UPDATE SET',
  'SERIAL',
  'BIGSERIAL',
  'JSONB',
  'TEXT',
  'BOOLEAN',
  'TIMESTAMPTZ',
  'UUID',
  'EXPLAIN',
  'ANALYZE',
  'CURRENT_DATABASE',
  'CURRENT_USER',
  'NOW',
  'GENERATE_SERIES',
  'STRING_AGG',
  'ARRAY_AGG',
  'CREATE OR REPLACE FUNCTION',
  'LANGUAGE plpgsql',
];

const MSSQL_KEYWORDS = [
  'TOP',
  'GO',
  'EXEC',
  'EXECUTE',
  'DECLARE',
  'PRINT',
  'BEGIN TRANSACTION',
  'COMMIT TRANSACTION',
  'ROLLBACK TRANSACTION',
  'TRY',
  'CATCH',
  'NVARCHAR',
  'DATETIME2',
  'UNIQUEIDENTIFIER',
  'BIT',
  'IDENTITY',
  'ISNULL',
  'GETDATE',
  'SYSDATETIME',
  'DB_NAME',
  'SUSER_SNAME',
  'OBJECT_ID',
  'OFFSET',
  'FETCH NEXT',
  'ROWS ONLY',
  'OUTPUT',
  'MERGE',
  'CREATE PROCEDURE',
  'CREATE OR ALTER PROCEDURE',
  'SET NOCOUNT ON',
];

let completionRegistered = false;

export function ensureMonacoSqlSetup(): void {
  if (completionRegistered) return;
  completionRegistered = true;

  if (!monaco.languages.getLanguages().some((l) => l.id === 'sql')) {
    monaco.languages.register({ id: 'sql', extensions: ['.sql'], aliases: ['SQL', 'sql'] });
  }
  monaco.languages.setLanguageConfiguration(
    'sql',
    sqlConf as unknown as MonacoTypes.languages.LanguageConfiguration,
  );
  monaco.languages.setMonarchTokensProvider(
    'sql',
    sqlLanguage as unknown as MonacoTypes.languages.IMonarchLanguage,
  );

  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
    provideCompletionItems(model, position) {
      const state = useAppStore.getState();
      const activeTab = state.sqlTabs.find((t) => t.id === state.activeSqlTabId);
      const connId = activeTab?.connectionId ?? state.activeConnectionId;
      const conn = state.connections.find((c) => c.id === connId);
      const engine: DbEngine = conn?.engine ?? 'postgres';
      const database = activeTab?.database ?? conn?.database ?? '';
      const meta = connId ? state.metadata[connId] : undefined;

      const word = model.getWordUntilPosition(position);
      const range: MonacoTypes.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };

      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const dotMatch = /([A-Za-z0-9_"\[\]]+)\.\w*$/.exec(linePrefix);
      const qualifier = dotMatch ? dotMatch[1].replace(/["\[\]]/g, '') : null;

      const suggestions: MonacoTypes.languages.CompletionItem[] = [];
      const seen = new Set<string>();

      const push = (
        label: string,
        kind: MonacoTypes.languages.CompletionItemKind,
        detail: string,
        insertText?: string,
      ) => {
        const key = `${kind}:${label.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        suggestions.push({
          label,
          kind,
          detail,
          insertText: insertText ?? label,
          range,
        });
      };

      if (meta && database) {
        const dbPrefix = `${database}::`;

        // If user typed `<schema>.` or `<table>.`, prioritize matching tables/columns
        if (qualifier) {
          const schemaKey = `${database}::${qualifier}`;
          const schemaTables = meta.tablesByDbSchema[schemaKey] ?? [];
          for (const tbl of schemaTables) {
            push(tbl.name, monaco.languages.CompletionItemKind.Struct, `Table (${tbl.schema})`);
          }
          const schemaViews = meta.viewsByDbSchema[schemaKey] ?? [];
          for (const vw of schemaViews) {
            push(vw.name, monaco.languages.CompletionItemKind.Interface, `View (${vw.schema})`);
          }
          const schemaRoutines = meta.routinesByDbSchema[schemaKey] ?? [];
          for (const rt of schemaRoutines) {
            push(
              rt.name,
              monaco.languages.CompletionItemKind.Function,
              `${rt.routineType} (${rt.schema})`,
            );
          }

          // Match columns for `table.`
          for (const [detailKey, def] of Object.entries(meta.tableDetailsByKey)) {
            if (!detailKey.startsWith(dbPrefix)) continue;
            if (def.name.toLowerCase() === qualifier.toLowerCase()) {
              for (const col of def.columns) {
                push(
                  col.name,
                  monaco.languages.CompletionItemKind.Field,
                  `${col.dataType}${col.isPrimaryKey ? ' [PK]' : ''} (${def.schema}.${def.name})`,
                );
              }
            }
          }

          if (suggestions.length > 0) {
            return { suggestions };
          }
        }

        // Schemas
        const schemas = meta.schemasByDb[database] ?? [];
        for (const sc of schemas) {
          if (!sc.isSystem) {
            push(sc.name, monaco.languages.CompletionItemKind.Module, 'Schema');
          }
        }

        // Tables & Views
        for (const [key, tables] of Object.entries(meta.tablesByDbSchema)) {
          if (!key.startsWith(dbPrefix)) continue;
          for (const tbl of tables) {
            push(tbl.name, monaco.languages.CompletionItemKind.Struct, `Table (${tbl.schema})`);
            push(
              `${tbl.schema}.${tbl.name}`,
              monaco.languages.CompletionItemKind.Struct,
              'Table',
            );
          }
        }

        for (const [key, views] of Object.entries(meta.viewsByDbSchema)) {
          if (!key.startsWith(dbPrefix)) continue;
          for (const vw of views) {
            push(vw.name, monaco.languages.CompletionItemKind.Interface, `View (${vw.schema})`);
          }
        }

        for (const [key, routines] of Object.entries(meta.routinesByDbSchema)) {
          if (!key.startsWith(dbPrefix)) continue;
          for (const rt of routines) {
            push(
              rt.name,
              monaco.languages.CompletionItemKind.Function,
              `${rt.routineType} (${rt.schema})`,
            );
          }
        }

        // Columns from inspected tables
        for (const [key, def] of Object.entries(meta.tableDetailsByKey)) {
          if (!key.startsWith(dbPrefix)) continue;
          for (const col of def.columns) {
            push(
              col.name,
              monaco.languages.CompletionItemKind.Field,
              `${col.dataType} — ${def.schema}.${def.name}`,
            );
          }
        }
      }

      // Dialect keywords
      const dialectWords =
        engine === 'mssql'
          ? [...COMMON_SQL_KEYWORDS, ...MSSQL_KEYWORDS]
          : [...COMMON_SQL_KEYWORDS, ...POSTGRES_KEYWORDS];

      for (const kw of dialectWords) {
        push(
          kw,
          monaco.languages.CompletionItemKind.Keyword,
          engine === 'mssql' ? 'T-SQL' : 'PostgreSQL',
        );
      }

      return { suggestions };
    },
  });
}

export { monaco };
