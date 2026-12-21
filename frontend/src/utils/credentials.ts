export interface CredentialRow {
  groupName: string;
  number?: number;
  login: string;
  password: string;
  note?: string;
}

export interface CredentialServerMeta {
  serverName: string;
  host: string;
  port: number;
  engine: 'postgres' | 'mssql';
}

export const DEFAULT_TEMP_PASSWORD = 'Passw0rd';

export type GroupNameValidationError =
  | 'empty'
  | 'tooLong'
  | 'nulByte'
  | 'leadingDotOrHyphen'
  | 'doubleDot'
  | 'invalidChars';

/**
 * Validates a group prefix used to generate student logins (e.g. `0706`, `IS-21`, `24.101`).
 * Matches the backend validator in `crates/db-core/src/admin/credentials.rs`.
 */
export function validateGroupName(raw: string): GroupNameValidationError | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'empty';
  if (Array.from(trimmed).length > 64) return 'tooLong';
  if (trimmed.includes('\0')) return 'nulByte';
  if (trimmed.startsWith('.') || trimmed.startsWith('-')) return 'leadingDotOrHyphen';
  if (trimmed.includes('..')) return 'doubleDot';
  if (!/^[\p{L}\p{N}_.-]+$/u.test(trimmed)) return 'invalidChars';
  return null;
}

/**
 * Maps backend `INVALID_IDENTIFIER` messages for `groupName` to structured validation codes
 * so the UI can show a localized RU/EN message instead of raw English server text.
 */
export function mapGroupNameServerError(message: string): GroupNameValidationError | null {
  const lower = message.toLowerCase();
  if (!lower.includes('group name')) return null;
  if (lower.includes('empty')) return 'empty';
  if (lower.includes('64 characters')) return 'tooLong';
  if (lower.includes('nul')) return 'nulByte';
  if (lower.includes("start with '.' or '-'")) return 'leadingDotOrHyphen';
  if (lower.includes("'..'")) return 'doubleDot';
  if (lower.includes('may only contain')) return 'invalidChars';
  return null;
}

const PW_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const PW_LOWER = 'abcdefghijkmnpqrstuvwxyz';
const PW_DIGITS = '23456789';
const PW_SYMBOLS = '!#$%*_';

/**
 * Formats a server connection string for handouts (`host,port` for MSSQL, `host:port` for PG).
 */
export function formatConnectionString(meta: CredentialServerMeta): string {
  const host = meta.host.trim();
  if (!meta.port) return host;
  return meta.engine === 'mssql' ? `${host},${meta.port}` : `${host}:${meta.port}`;
}

/**
 * Formats login prefix sequence preview using the same auto-padding rules as the backend.
 */
export function resolvePadWidth(startNumber: number, count: number, padWidth: number | null): number {
  if (padWidth !== null && padWidth > 0) {
    return Math.max(1, Math.min(6, Math.trunc(padWidth)));
  }
  const end = Math.max(1, startNumber) + Math.max(1, count) - 1;
  return Math.max(2, String(end).length);
}

export function generateLoginPreviewList(opts: {
  groupName: string;
  startNumber: number;
  count: number;
  padWidth: number | null;
  separator: string;
}): Array<{ number: number; login: string }> {
  const cleanGroup = opts.groupName.trim();
  if (!cleanGroup) return [];
  const safeCount = Math.max(0, Math.min(200, Math.trunc(opts.count)));
  const safeStart = Math.max(1, Math.trunc(opts.startNumber));
  const width = resolvePadWidth(safeStart, safeCount, opts.padWidth);
  const sep = opts.separator;

  const list: Array<{ number: number; login: string }> = [];
  for (let i = 0; i < safeCount; i++) {
    const num = safeStart + i;
    list.push({
      number: num,
      login: `${cleanGroup}${sep}${String(num).padStart(width, '0')}`,
    });
  }
  return list;
}

/**
 * Client-side CSPRNG password generator (Web Crypto API) matching backend complexity rules:
 * no ambiguous 0/O/o/1/l/I characters and never begins with `=`, `+`, `-`, `@`.
 */
export function generateClientPassword(length = 12): string {
  const len = Math.max(8, Math.min(32, Math.trunc(length)));
  const all = PW_UPPER + PW_LOWER + PW_DIGITS + PW_SYMBOLS;
  const randomIndex = (max: number): number => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % max;
  };

  const chars: string[] = [
    PW_UPPER[randomIndex(PW_UPPER.length)],
    PW_LOWER[randomIndex(PW_LOWER.length)],
    PW_DIGITS[randomIndex(PW_DIGITS.length)],
    PW_SYMBOLS[randomIndex(PW_SYMBOLS.length)],
  ];
  while (chars.length < len) {
    chars.push(all[randomIndex(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  if (/^[=+\-@]/.test(chars[0])) {
    const safeIdx = chars.findIndex((c) => !/^[=+\-@]/.test(c));
    if (safeIdx > 0) {
      const tmp = chars[0];
      chars[0] = chars[safeIdx];
      chars[safeIdx] = tmp;
    }
  }
  return chars.join('');
}

/**
 * Escapes a single CSV field per RFC 4180 using `;` delimiter and neutralizes
 * Excel formula injection on non-password fields.
 */
export function escapeCsvField(raw: string, neutralizeFormula = true): string {
  let value = raw;
  if (neutralizeFormula && value.length > 0 && /^[=+\-@]/.test(value)) {
    value = `'${value}`;
  }
  if (/[;"\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Builds a UTF-8 CSV with BOM (`\uFEFF`) and `;` delimiter for seamless opening in Russian Excel.
 */
export function buildCredentialsCsv(
  meta: CredentialServerMeta,
  entries: CredentialRow[],
): string {
  const engineLabel = meta.engine === 'postgres' ? 'PostgreSQL' : 'SQL Server';
  const connStr = formatConnectionString(meta);
  const headers = [
    'Группа',
    '№',
    'Логин',
    'Пароль',
    'СУБД',
    'Сервер (название)',
    'Хост / IP',
    'Порт',
    'Строка подключения',
    'Примечание',
  ];

  const lines: string[] = [headers.map((h) => escapeCsvField(h)).join(';')];
  for (const entry of entries) {
    lines.push(
      [
        escapeCsvField(entry.groupName),
        escapeCsvField(entry.number !== undefined ? String(entry.number) : '', false),
        escapeCsvField(entry.login),
        escapeCsvField(entry.password, true),
        escapeCsvField(engineLabel),
        escapeCsvField(meta.serverName),
        escapeCsvField(meta.host),
        escapeCsvField(meta.port ? String(meta.port) : '', false),
        escapeCsvField(connStr),
        escapeCsvField(entry.note ?? ''),
      ].join(';'),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * Builds TSV text suitable for direct copy-paste into Excel / Google Sheets.
 */
export function buildCredentialsTsv(
  meta: CredentialServerMeta,
  entries: CredentialRow[],
): string {
  const engineLabel = meta.engine === 'postgres' ? 'PostgreSQL' : 'SQL Server';
  const connStr = formatConnectionString(meta);
  const headers = ['Группа', '№', 'Логин', 'Пароль', 'СУБД', 'Сервер', 'Хост', 'Порт', 'Подключение'];
  const cleanCell = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
  const lines = [headers.join('\t')];
  for (const e of entries) {
    lines.push(
      [
        cleanCell(e.groupName),
        e.number !== undefined ? String(e.number) : '',
        cleanCell(e.login),
        cleanCell(e.password),
        engineLabel,
        cleanCell(meta.serverName),
        cleanCell(meta.host),
        meta.port ? String(meta.port) : '',
        cleanCell(connStr),
      ].join('\t'),
    );
  }
  return lines.join('\n');
}

/**
 * Builds a clean plain-text handout file with server header and aligned credentials.
 */
export function buildCredentialsTxt(
  meta: CredentialServerMeta,
  entries: CredentialRow[],
): string {
  const engineLabel = meta.engine === 'postgres' ? 'PostgreSQL' : 'SQL Server';
  const connStr = formatConnectionString(meta);
  const lines: string[] = [
    `SchemaForge — Учётные данные`,
    `Сервер: ${meta.serverName || meta.host}`,
    `СУБД: ${engineLabel}`,
    `Хост / Порт: ${connStr}`,
    `Количество записей: ${entries.length}`,
    '-'.repeat(56),
  ];

  for (const e of entries) {
    const numPrefix = e.number !== undefined ? `${String(e.number).padStart(2, '0')}. ` : '';
    lines.push(`${numPrefix}Логин: ${e.login}   |   Пароль: ${e.password}`);
  }
  lines.push('-'.repeat(56));
  lines.push('Рекомендация: смените пароль после первого входа через кнопку «Сменить пароль» в шапке.');
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Escapes HTML special characters for safe print-card rendering.
 */
function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds standalone print-friendly HTML containing cut-out student credential cards.
 */
export function buildPrintableCardsHtml(
  meta: CredentialServerMeta,
  entries: CredentialRow[],
): string {
  const engineLabel = meta.engine === 'postgres' ? 'PostgreSQL' : 'SQL Server';
  const connStr = formatConnectionString(meta);

  const cards = entries
    .map(
      (e) => `
      <div class="card">
        <div class="card-title">${escapeHtml(meta.serverName || engineLabel)}</div>
        <div class="meta">${escapeHtml(engineLabel)} • <strong>${escapeHtml(connStr)}</strong></div>
        <div class="field"><span>Логин:</span> <code>${escapeHtml(e.login)}</code></div>
        <div class="field"><span>Пароль:</span> <code>${escapeHtml(e.password)}</code></div>
        <div class="hint">Смените пароль при первом входе</div>
      </div>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<title>Карточки доступа — ${escapeHtml(entries[0]?.groupName || meta.serverName)}</title>
<style>
  body { font-family: Arial, sans-serif; margin: 16px; color: #0f172a; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
  .card {
    border: 1px dashed #64748b;
    border-radius: 8px;
    padding: 12px 14px;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .card-title { font-size: 13px; font-weight: 700; margin-bottom: 4px; }
  .meta { font-size: 11px; color: #334155; margin-bottom: 8px; }
  .field { font-size: 12px; margin: 4px 0; display: flex; justify-content: space-between; gap: 8px; }
  .field code { font-family: Consolas, monospace; font-size: 12px; font-weight: 700; background: #f1f5f9; padding: 1px 6px; border-radius: 4px; }
  .hint { margin-top: 8px; font-size: 10px; color: #475569; border-top: 1px solid #e2e8f0; padding-top: 4px; }
  @media print { body { margin: 8mm; } }
</style>
</head>
<body>
  <div class="grid">${cards}</div>
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function openPrintableCardsWindow(
  meta: CredentialServerMeta,
  entries: CredentialRow[],
): boolean {
  const html = buildPrintableCardsHtml(meta, entries);
  const win = window.open('', '_blank', 'noopener,noreferrer,width=900,height=700');
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  return true;
}

export function buildCredentialsFilename(groupName: string, ext: string): string {
  const sanitized = groupName
    .trim()
    .replace(/[^A-Za-z0-9А-Яа-яЁё_.-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[._-]+/, '')
    .replace(/\.+$/, '')
    .slice(0, 48);
  const stem = sanitized || 'group';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `credentials_${stem}_${ts}.${ext}`;
}
