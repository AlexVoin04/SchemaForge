/**
 * Pure helpers for opening and saving `.sql` files in the SQL editor.
 */

export type SqlFileEncoding = 'utf-8' | 'utf-8-bom' | 'windows-1251';

export interface DecodedSqlFile {
  text: string;
  encoding: SqlFileEncoding;
}

/**
 * Decodes raw bytes of a `.sql` file:
 * 1. UTF-8 with BOM (`EF BB BF`) — strips BOM and decodes as UTF-8.
 * 2. Strict UTF-8 (`fatal: true`).
 * 3. Fallback to Windows-1251 (`cp1251`) for legacy SSMS / educational scripts.
 */
export function decodeSqlBytes(input: Uint8Array | ArrayBuffer): DecodedSqlFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);

  const hasUtf8Bom =
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf;

  if (hasUtf8Bom) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(3));
    return { text, encoding: 'utf-8-bom' };
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, encoding: 'utf-8' };
  } catch {
    const text = new TextDecoder('windows-1251').decode(bytes);
    return { text, encoding: 'windows-1251' };
  }
}

/**
 * Builds the default filename for saving a SQL editor tab:
 * - If the tab is associated with an existing file (`fileName`), reuses that name.
 * - Otherwise formats `query_<db>_YYYY-MM-DD.sql`.
 */
export function buildDefaultSqlFileName(options: {
  fileName?: string | null;
  database?: string | null;
  date?: Date;
}): string {
  const existing = options.fileName?.trim();
  if (existing) {
    return existing;
  }

  const rawDb = (options.database ?? '').trim();
  const sanitizedDb =
    rawDb.replace(/[^a-zA-Z0-9_\-\u0400-\u04FF]+/g, '_').replace(/^_+|_+$/g, '') || 'db';

  const d = options.date ?? new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');

  return `query_${sanitizedDb}_${yyyy}-${mm}-${dd}.sql`;
}
