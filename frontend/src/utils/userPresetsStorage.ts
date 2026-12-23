import type { PresetServer } from '../types/api';
import { validatePresetServerInput } from './presetsTransfer.ts';

export const USER_PRESETS_STORAGE_KEY = 'schemaforge.user_presets.v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StoragePair {
  local: StorageLike | null;
  session: StorageLike | null;
}

function getDefaultStorages(): StoragePair {
  let local: StorageLike | null = null;
  let session: StorageLike | null = null;
  try {
    if (typeof localStorage !== 'undefined') local = localStorage;
  } catch {
    local = null;
  }
  try {
    if (typeof sessionStorage !== 'undefined') session = sessionStorage;
  } catch {
    session = null;
  }
  return { local, session };
}

function sanitizeStoredList(raw: string | null): PresetServer[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: PresetServer[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const res = validatePresetServerInput(item);
      if (!res.ok) continue;
      const id = res.value.id ?? '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        name: res.value.name,
        engine: res.value.engine,
        host: res.value.host,
        port: res.value.port,
        defaultDatabase: res.value.defaultDatabase,
        defaultUsername: res.value.defaultUsername,
        trustServerCertificate: res.value.trustServerCertificate,
        sslMode: res.value.sslMode,
        mssqlAuth: res.value.mssqlAuth,
        editable: true,
        source: 'user',
        isBrowserLocal: true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function serializeForStorage(servers: PresetServer[]): string {
  const clean = servers.map((s) => ({
    id: s.id,
    name: s.name,
    engine: s.engine,
    host: s.host,
    port: s.port,
    ...(s.defaultDatabase ? { defaultDatabase: s.defaultDatabase } : {}),
    ...(s.defaultUsername ? { defaultUsername: s.defaultUsername } : {}),
    trustServerCertificate: Boolean(s.trustServerCertificate),
    sslMode: s.sslMode ?? 'prefer',
    mssqlAuth: s.mssqlAuth ?? 'sqlLogin',
  }));
  return JSON.stringify(clean);
}

/**
 * Checks whether persisted user presets exist in `localStorage`.
 */
export function hasPersistedUserPresets(storages: StoragePair = getDefaultStorages()): boolean {
  try {
    const raw = storages.local?.getItem(USER_PRESETS_STORAGE_KEY) ?? null;
    return sanitizeStoredList(raw).length > 0;
  } catch {
    return false;
  }
}

/**
 * Loads browser-local user presets for Web/Docker mode:
 * - `noPersist === false` -> reads from `localStorage`
 * - `noPersist === true`  -> reads from `sessionStorage`
 */
export function loadUserPresets(
  noPersist: boolean,
  storages: StoragePair = getDefaultStorages(),
): PresetServer[] {
  try {
    const target = noPersist ? storages.session : storages.local;
    return sanitizeStoredList(target?.getItem(USER_PRESETS_STORAGE_KEY) ?? null);
  } catch {
    return [];
  }
}

/**
 * Persists browser-local user presets cleanly (passwords are NEVER written):
 * - `noPersist === false` -> writes to `localStorage`, clears `sessionStorage` copy
 * - `noPersist === true`  -> writes to `sessionStorage`, removes `localStorage` copy
 */
export function saveUserPresets(
  servers: PresetServer[],
  noPersist: boolean,
  storages: StoragePair = getDefaultStorages(),
): void {
  const payload = serializeForStorage(servers);
  try {
    if (noPersist) {
      if (servers.length > 0) {
        storages.session?.setItem(USER_PRESETS_STORAGE_KEY, payload);
      } else {
        storages.session?.removeItem(USER_PRESETS_STORAGE_KEY);
      }
      storages.local?.removeItem(USER_PRESETS_STORAGE_KEY);
    } else {
      if (servers.length > 0) {
        storages.local?.setItem(USER_PRESETS_STORAGE_KEY, payload);
      } else {
        storages.local?.removeItem(USER_PRESETS_STORAGE_KEY);
      }
      storages.session?.removeItem(USER_PRESETS_STORAGE_KEY);
    }
  } catch {
    // ignore storage quota / private mode errors
  }
}

/**
 * Migrates user presets when toggling "Do not save data on this PC" (`noPersist`):
 * - Switching to `noPersist = true`: moves any `localStorage` servers into `sessionStorage`
 *   and deletes `localStorage` entry so nothing remains on disk.
 * - Switching to `noPersist = false`: moves `sessionStorage` servers into `localStorage`
 *   (preserving any existing `localStorage` items) and clears `sessionStorage` entry.
 */
export function migrateUserPresetsStorage(
  nextNoPersist: boolean,
  storages: StoragePair = getDefaultStorages(),
): PresetServer[] {
  const fromLocal = sanitizeStoredList(
    (() => {
      try {
        return storages.local?.getItem(USER_PRESETS_STORAGE_KEY) ?? null;
      } catch {
        return null;
      }
    })(),
  );
  const fromSession = sanitizeStoredList(
    (() => {
      try {
        return storages.session?.getItem(USER_PRESETS_STORAGE_KEY) ?? null;
      } catch {
        return null;
      }
    })(),
  );

  const merged: PresetServer[] = [];
  const seen = new Set<string>();
  const primary = nextNoPersist ? [...fromSession, ...fromLocal] : [...fromLocal, ...fromSession];
  for (const s of primary) {
    if (!seen.has(s.id)) {
      seen.add(s.id);
      merged.push(s);
    }
  }

  saveUserPresets(merged, nextNoPersist, storages);
  return merged;
}

/**
 * Handles session end cleanup:
 * - When `noPersist === true`: removes presets from BOTH `sessionStorage` and `localStorage`.
 * - When `noPersist === false`: keeps `localStorage` presets intact (only clears `sessionStorage` key).
 */
export function clearUserPresetsOnEndSession(
  noPersist: boolean,
  storages: StoragePair = getDefaultStorages(),
): PresetServer[] {
  try {
    storages.session?.removeItem(USER_PRESETS_STORAGE_KEY);
    if (noPersist) {
      storages.local?.removeItem(USER_PRESETS_STORAGE_KEY);
      return [];
    }
    return sanitizeStoredList(storages.local?.getItem(USER_PRESETS_STORAGE_KEY) ?? null);
  } catch {
    return [];
  }
}
