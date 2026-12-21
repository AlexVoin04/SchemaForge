import type * as MonacoTypes from 'monaco-editor';
import * as monacoApi from 'monaco-editor/editor/editor.api';
import { conf as sqlConf, language as sqlLanguage } from 'monaco-editor/languages/definitions/sql/sql';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import { loader } from '@monaco-editor/react';
import type { DbEngine } from '../types/api';
import { type Theme, useAppStore } from '../store/useAppStore';

export const MONACO_THEME_DARK = 'schemaforge-dark';
export const MONACO_THEME_LIGHT = 'schemaforge-light';

export function getMonacoTheme(theme: Theme): string {
  return theme === 'dark' ? MONACO_THEME_DARK : MONACO_THEME_LIGHT;
}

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

function registerWorkbenchThemes(): void {
  monaco.editor.defineTheme(MONACO_THEME_DARK, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: 'dfe1e5', background: '1e1f22' },
      { token: 'keyword', foreground: 'cf8e6d' },
      { token: 'keyword.sql', foreground: 'cf8e6d' },
      { token: 'operator', foreground: 'a8adb5' },
      { token: 'operator.sql', foreground: 'a8adb5' },
      { token: 'string', foreground: '6aab73' },
      { token: 'string.sql', foreground: '6aab73' },
      { token: 'number', foreground: '2aacb8' },
      { token: 'number.sql', foreground: '2aacb8' },
      { token: 'comment', foreground: '7a7e85', fontStyle: 'italic' },
      { token: 'comment.sql', foreground: '7a7e85', fontStyle: 'italic' },
      { token: 'predefined', foreground: '56a8f5' },
      { token: 'predefined.sql', foreground: '56a8f5' },
      { token: 'type', foreground: '56a8f5' },
      { token: 'identifier', foreground: 'dfe1e5' },
      { token: 'identifier.quote', foreground: 'c77dbb' },
      { token: 'delimiter', foreground: 'a8adb5' },
    ],
    colors: {
      'editor.background': '#1e1f22',
      'editor.foreground': '#dfe1e5',
      'editorLineNumber.foreground': '#5c6068',
      'editorLineNumber.activeForeground': '#a8adb5',
      'editor.lineHighlightBackground': '#26282e',
      'editor.lineHighlightBorder': '#26282e',
      'editor.selectionBackground': '#2e436e',
      'editor.inactiveSelectionBackground': '#29354d',
      'editor.selectionHighlightBackground': '#2e436e66',
      'editorCursor.foreground': '#dfe1e5',
      'editorGutter.background': '#1e1f22',
      'editorIndentGuide.background1': '#313338',
      'editorIndentGuide.activeBackground1': '#4e5157',
      'editorWidget.background': '#2b2d30',
      'editorWidget.border': '#393b40',
      'editorSuggestWidget.background': '#2b2d30',
      'editorSuggestWidget.border': '#393b40',
      'editorSuggestWidget.selectedBackground': '#2e436e',
      'editorSuggestWidget.foreground': '#dfe1e5',
      'editorSuggestWidget.highlightForeground': '#589df6',
      'editorHoverWidget.background': '#2b2d30',
      'editorHoverWidget.border': '#393b40',
      'scrollbarSlider.background': '#8c919938',
      'scrollbarSlider.hoverBackground': '#8c91995c',
      'scrollbarSlider.activeBackground': '#8c919980',
    },
  });

  monaco.editor.defineTheme(MONACO_THEME_LIGHT, {
    base: 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: '1f2328', background: 'ffffff' },
      { token: 'keyword', foreground: '0033b3', fontStyle: 'bold' },
      { token: 'keyword.sql', foreground: '0033b3', fontStyle: 'bold' },
      { token: 'operator', foreground: '4c515a' },
      { token: 'operator.sql', foreground: '4c515a' },
      { token: 'string', foreground: '067d17' },
      { token: 'string.sql', foreground: '067d17' },
      { token: 'number', foreground: '1750eb' },
      { token: 'number.sql', foreground: '1750eb' },
      { token: 'comment', foreground: '8c9199', fontStyle: 'italic' },
      { token: 'comment.sql', foreground: '8c9199', fontStyle: 'italic' },
      { token: 'predefined', foreground: '00627a' },
      { token: 'predefined.sql', foreground: '00627a' },
      { token: 'type', foreground: '00627a' },
      { token: 'identifier', foreground: '1f2328' },
      { token: 'identifier.quote', foreground: '871094' },
      { token: 'delimiter', foreground: '4c515a' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#1f2328',
      'editorLineNumber.foreground': '#8c9199',
      'editorLineNumber.activeForeground': '#4c515a',
      'editor.lineHighlightBackground': '#f5f6f8',
      'editor.lineHighlightBorder': '#f5f6f8',
      'editor.selectionBackground': '#d4e2ff',
      'editor.inactiveSelectionBackground': '#e6e8ec',
      'editor.selectionHighlightBackground': '#d4e2ff80',
      'editorCursor.foreground': '#1f2328',
      'editorGutter.background': '#ffffff',
      'editorIndentGuide.background1': '#e3e5e9',
      'editorIndentGuide.activeBackground1': '#b9bcc4',
      'editorWidget.background': '#ffffff',
      'editorWidget.border': '#d3d5db',
      'editorSuggestWidget.background': '#ffffff',
      'editorSuggestWidget.border': '#d3d5db',
      'editorSuggestWidget.selectedBackground': '#d4e2ff',
      'editorSuggestWidget.foreground': '#1f2328',
      'editorSuggestWidget.highlightForeground': '#3574f0',
      'editorHoverWidget.background': '#ffffff',
      'editorHoverWidget.border': '#d3d5db',
      'scrollbarSlider.background': '#63697338',
      'scrollbarSlider.hoverBackground': '#63697360',
      'scrollbarSlider.activeBackground': '#63697385',
    },
  });
}

export function ensureMonacoSqlSetup(): void {
  if (completionRegistered) return;
  completionRegistered = true;

  registerWorkbenchThemes();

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
