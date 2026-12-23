import type {
  DbEngine,
  MssqlAuthMode,
  PresetImportMode,
  PresetServer,
  PresetServerInput,
  SslMode,
} from '../types/api';

const VALID_ENGINES = new Set<DbEngine>(['postgres', 'mssql']);
const VALID_SSL_MODES = new Set<SslMode>([
  'disable',
  'prefer',
  'require',
  'verify-ca',
  'verify-full',
]);
const VALID_MSSQL_AUTH = new Set<MssqlAuthMode>([
  'sqlLogin',
  'windowsIntegrated',
  'windowsCredentials',
]);

export function slugifyPresetId(raw: string): string {
  let out = '';
  let prevDash = false;
  for (const ch of raw.trim()) {
    const code = ch.charCodeAt(0);
    const isAsciiAlphaNum =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122);
    if (isAsciiAlphaNum) {
      out += ch.toLowerCase();
      prevDash = false;
    } else if (
      (ch === '-' || ch === '_' || ch === '.' || /\s/.test(ch)) &&
      !prevDash &&
      out.length > 0
    ) {
      out += '-';
      prevDash = true;
    }
  }
  out = out.replace(/-+$/, '');
  if (out.length > 64) {
    out = out.slice(0, 64).replace(/-+$/, '');
  }
  return out;
}

export function ensureUniquePresetId(
  desired: string | undefined,
  name: string,
  engine: DbEngine,
  host: string,
  takenIds: ReadonlySet<string>,
): string {
  const fromDesired = desired ? slugifyPresetId(desired) : '';
  const fromName = slugifyPresetId(name);
  const fromHost = slugifyPresetId(`${engine}-${host}`);
  const base = fromDesired || fromName || fromHost || `${engine}-server`;

  if (!takenIds.has(base)) {
    return base;
  }

  let suffix = 2;
  while (takenIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

export type PresetValidationResult =
  | { ok: true; value: PresetServerInput; hadPassword: boolean }
  | { ok: false; error: string };

/**
 * Validates and sanitizes an untrusted server preset object.
 * Strictly strips any unknown fields including `password`.
 */
export function validatePresetServerInput(raw: unknown): PresetValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Entry must be a JSON object' };
  }

  const rec = raw as Record<string, unknown>;
  const hadPassword = Object.prototype.hasOwnProperty.call(rec, 'password');

  const id =
    typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : undefined;

  if (typeof rec.name !== 'string' || rec.name.trim().length === 0) {
    return { ok: false, error: 'Missing required field "name"' };
  }
  const name = rec.name.trim();
  if (name.length > 120) {
    return { ok: false, error: 'Field "name" exceeds 120 characters' };
  }

  if (typeof rec.engine !== 'string' || !VALID_ENGINES.has(rec.engine as DbEngine)) {
    return { ok: false, error: 'Field "engine" must be "postgres" or "mssql"' };
  }
  const engine = rec.engine as DbEngine;

  if (typeof rec.host !== 'string' || rec.host.trim().length === 0) {
    return { ok: false, error: 'Missing required field "host"' };
  }
  const host = rec.host.trim();
  if (host.length > 255 || /[\s\u0000-\u001F]/.test(host)) {
    return { ok: false, error: 'Field "host" contains invalid characters' };
  }

  const rawPort = rec.port;
  const port = typeof rawPort === 'number' ? rawPort : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Field "port" must be an integer between 1 and 65535' };
  }

  let defaultDatabase: string | undefined;
  if (rec.defaultDatabase !== undefined && rec.defaultDatabase !== null) {
    if (typeof rec.defaultDatabase !== 'string') {
      return { ok: false, error: 'Field "defaultDatabase" must be a string' };
    }
    const trimmed = rec.defaultDatabase.trim();
    if (trimmed.length > 255) {
      return { ok: false, error: 'Field "defaultDatabase" exceeds 255 characters' };
    }
    if (trimmed.length > 0) defaultDatabase = trimmed;
  }

  let defaultUsername: string | undefined;
  if (rec.defaultUsername !== undefined && rec.defaultUsername !== null) {
    if (typeof rec.defaultUsername !== 'string') {
      return { ok: false, error: 'Field "defaultUsername" must be a string' };
    }
    const trimmed = rec.defaultUsername.trim();
    if (trimmed.length > 255) {
      return { ok: false, error: 'Field "defaultUsername" exceeds 255 characters' };
    }
    if (trimmed.length > 0) defaultUsername = trimmed;
  }

  let trustServerCertificate = false;
  if (rec.trustServerCertificate !== undefined && rec.trustServerCertificate !== null) {
    if (typeof rec.trustServerCertificate !== 'boolean') {
      return { ok: false, error: 'Field "trustServerCertificate" must be a boolean' };
    }
    trustServerCertificate = rec.trustServerCertificate;
  }

  let sslMode: SslMode = 'prefer';
  if (rec.sslMode !== undefined && rec.sslMode !== null) {
    if (typeof rec.sslMode !== 'string' || !VALID_SSL_MODES.has(rec.sslMode as SslMode)) {
      return { ok: false, error: 'Field "sslMode" has an invalid value' };
    }
    sslMode = rec.sslMode as SslMode;
  }

  let mssqlAuth: MssqlAuthMode = 'sqlLogin';
  if (rec.mssqlAuth !== undefined && rec.mssqlAuth !== null) {
    if (typeof rec.mssqlAuth !== 'string' || !VALID_MSSQL_AUTH.has(rec.mssqlAuth as MssqlAuthMode)) {
      return { ok: false, error: 'Field "mssqlAuth" has an invalid value' };
    }
    mssqlAuth = rec.mssqlAuth as MssqlAuthMode;
  }

  const value: PresetServerInput = {
    ...(id ? { id } : {}),
    name,
    engine,
    host,
    port,
    ...(defaultDatabase ? { defaultDatabase } : {}),
    ...(defaultUsername ? { defaultUsername } : {}),
    trustServerCertificate,
    sslMode,
    mssqlAuth,
  };

  return { ok: true, value, hadPassword };
}

export type ParseImportJsonResult =
  | { ok: true; servers: PresetServerInput[]; strippedPasswords: boolean }
  | { ok: false; error: string };

/**
 * Parses a presets JSON string. Supports both `{ "servers": [...] }` and a plain array `[...]`.
 * Explicitly strips any `password` fields.
 */
export function parsePresetsImportJson(rawText: string): ParseImportJsonResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'JSON is empty' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON',
    };
  }

  let list: unknown[];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as Record<string, unknown>).servers)
  ) {
    list = (parsed as { servers: unknown[] }).servers;
  } else {
    return {
      ok: false,
      error: 'Expected a JSON object with a "servers" array or a JSON array of servers',
    };
  }

  if (list.length === 0) {
    return { ok: false, error: 'The servers list is empty' };
  }
  if (list.length > 500) {
    return { ok: false, error: 'Too many servers in file (maximum 500)' };
  }

  const servers: PresetServerInput[] = [];
  let strippedPasswords = false;

  for (let i = 0; i < list.length; i += 1) {
    const res = validatePresetServerInput(list[i]);
    if (!res.ok) {
      return { ok: false, error: `Server #${i + 1}: ${res.error}` };
    }
    if (res.hadPassword) {
      strippedPasswords = true;
    }
    servers.push(res.value);
  }

  return { ok: true, servers, strippedPasswords };
}

export interface ExportPresetsOptions {
  includeUsernames: boolean;
  lockCustomHosts: boolean;
}

/**
 * Serializes selected server presets into a clean `presets.json` string.
 * Never includes passwords or UI-only metadata (`editable`, `source`, `isBrowserLocal`).
 */
export function buildPresetsExportJson(
  servers: PresetServer[],
  options: ExportPresetsOptions,
): string {
  const cleanedServers = servers.map((s) => {
    const out: Record<string, unknown> = {
      id: s.id,
      name: s.name,
      engine: s.engine,
      host: s.host,
      port: s.port,
    };
    if (s.defaultDatabase && s.defaultDatabase.trim()) {
      out.defaultDatabase = s.defaultDatabase.trim();
    }
    if (options.includeUsernames && s.defaultUsername && s.defaultUsername.trim()) {
      out.defaultUsername = s.defaultUsername.trim();
    }
    if (s.engine === 'mssql') {
      out.trustServerCertificate = Boolean(s.trustServerCertificate);
      if (s.mssqlAuth && s.mssqlAuth !== 'sqlLogin') {
        out.mssqlAuth = s.mssqlAuth;
      }
    } else {
      out.sslMode = s.sslMode ?? 'prefer';
    }
    return out;
  });

  const payload = {
    lockCustomHosts: Boolean(options.lockCustomHosts),
    servers: cleanedServers,
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

export interface MergeBrowserPresetsResult {
  servers: PresetServer[];
  added: number;
  updated: number;
  skipped: number;
}

export function mergeBrowserPresets(
  existingUser: PresetServer[],
  systemIds: ReadonlySet<string>,
  imported: PresetServerInput[],
  mode: PresetImportMode,
): MergeBrowserPresetsResult {
  const next: PresetServer[] = mode === 'replace' ? [] : existingUser.map((s) => ({ ...s }));
  let added = 0;
  let updated = 0;
  let skipped = 0;

  const taken = new Set<string>(systemIds);
  for (const s of next) {
    taken.add(s.id);
  }

  for (const input of imported) {
    const candidateId = input.id ? slugifyPresetId(input.id) : '';
    if (candidateId && systemIds.has(candidateId)) {
      skipped += 1;
      continue;
    }

    if (mode === 'merge' && candidateId) {
      const existingIdx = next.findIndex((s) => s.id === candidateId);
      if (existingIdx !== -1) {
        next[existingIdx] = {
          id: candidateId,
          name: input.name,
          engine: input.engine,
          host: input.host,
          port: input.port,
          defaultDatabase: input.defaultDatabase,
          defaultUsername: input.defaultUsername,
          trustServerCertificate: input.trustServerCertificate,
          sslMode: input.sslMode,
          mssqlAuth: input.mssqlAuth,
          editable: true,
          source: 'user',
          isBrowserLocal: true,
        };
        updated += 1;
        continue;
      }
    }

    const id = ensureUniquePresetId(
      candidateId || undefined,
      input.name,
      input.engine,
      input.host,
      taken,
    );
    taken.add(id);
    next.push({
      id,
      name: input.name,
      engine: input.engine,
      host: input.host,
      port: input.port,
      defaultDatabase: input.defaultDatabase,
      defaultUsername: input.defaultUsername,
      trustServerCertificate: input.trustServerCertificate,
      sslMode: input.sslMode,
      mssqlAuth: input.mssqlAuth,
      editable: true,
      source: 'user',
      isBrowserLocal: true,
    });
    added += 1;
  }

  return { servers: next, added, updated, skipped };
}
