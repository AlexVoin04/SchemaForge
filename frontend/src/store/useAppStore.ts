import { create } from 'zustand';
import { apiClient, bootstrapRuntime, clearSessionToken, setSessionToken } from '../api/client';
import type { Locale } from '../i18n';
import type {
  ConnectionRequest,
  ConnectionSummary,
  PresetsResponse,
  RuntimeMode,
  SessionInfo,
  WorkspaceTab,
} from '../types/api';

export type Theme = 'dark' | 'light';

const STORAGE_THEME_KEY = 'sf_theme';
const STORAGE_LOCALE_KEY = 'sf_locale';
const STORAGE_RECENT_KEY = 'sf_last_connection_meta';

function readInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

function readInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_LOCALE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    // ignore storage errors
  }
  return 'ru';
}

function applyThemeClass(theme: Theme): void {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
}

export interface LastConnectionHint {
  presetId?: string;
  engine?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
}

export function loadLastConnectionHint(): LastConnectionHint | null {
  try {
    const raw = localStorage.getItem(STORAGE_RECENT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as LastConnectionHint;
  } catch {
    return null;
  }
}

interface AppState {
  bootstrapped: boolean;
  bootstrapError: string | null;
  mode: RuntimeMode;
  version: string;
  theme: Theme;
  locale: Locale;
  doNotSaveOnThisPc: boolean;

  presets: PresetsResponse;
  session: SessionInfo | null;
  connections: ConnectionSummary[];
  activeConnectionId: string | null;
  activeTab: WorkspaceTab;
  showNewConnectionModal: boolean;
  loggingOut: boolean;

  bootstrap: () => Promise<void>;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  setDoNotSaveOnThisPc: (value: boolean) => void;
  setActiveConnectionId: (id: string | null) => void;
  setActiveTab: (tab: WorkspaceTab) => void;
  setShowNewConnectionModal: (show: boolean) => void;
  connect: (req: ConnectionRequest) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  endSession: () => Promise<void>;
}

const initialTheme = readInitialTheme();
applyThemeClass(initialTheme);

export const useAppStore = create<AppState>((set, get) => ({
  bootstrapped: false,
  bootstrapError: null,
  mode: 'web',
  version: '0.1.0',
  theme: initialTheme,
  locale: readInitialLocale(),
  doNotSaveOnThisPc: true,

  presets: {
    lockCustomHosts: false,
    servers: [],
    allowlistActive: false,
  },
  session: null,
  connections: [],
  activeConnectionId: null,
  activeTab: 'sql',
  showNewConnectionModal: false,
  loggingOut: false,

  bootstrap: async () => {
    try {
      const mode = await bootstrapRuntime();
      const [health, presets, session, conns] = await Promise.all([
        apiClient.fetchHealth(),
        apiClient.fetchPresets(),
        apiClient.fetchSession(),
        apiClient.listConnections(),
      ]);

      const firstId = conns.connections.length > 0 ? conns.connections[0].id : null;
      set({
        bootstrapped: true,
        bootstrapError: null,
        mode,
        version: health.version,
        presets,
        session,
        connections: conns.connections,
        activeConnectionId: firstId,
      });
    } catch (err) {
      set({
        bootstrapped: true,
        bootstrapError: err instanceof Error ? err.message : 'Failed to initialize SchemaForge',
      });
    }
  },

  setTheme: (theme) => {
    applyThemeClass(theme);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore
    }
    set({ theme });
  },

  toggleTheme: () => {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },

  setLocale: (locale) => {
    try {
      localStorage.setItem(STORAGE_LOCALE_KEY, locale);
    } catch {
      // ignore
    }
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
    set({ locale });
  },

  toggleLocale: () => {
    get().setLocale(get().locale === 'ru' ? 'en' : 'ru');
  },

  setDoNotSaveOnThisPc: (value) => {
    if (value) {
      try {
        localStorage.removeItem(STORAGE_RECENT_KEY);
      } catch {
        // ignore
      }
    }
    set({ doNotSaveOnThisPc: value });
  },

  setActiveConnectionId: (id) => set({ activeConnectionId: id }),

  setActiveTab: (tab) => set({ activeTab: tab }),

  setShowNewConnectionModal: (show) => set({ showNewConnectionModal: show }),

  connect: async (req) => {
    const res = await apiClient.createConnection(req);
    if (res.sessionToken) {
      setSessionToken(res.sessionToken);
    }

    // Never persist passwords under any circumstance.
    if (get().doNotSaveOnThisPc) {
      try {
        localStorage.removeItem(STORAGE_RECENT_KEY);
      } catch {
        // ignore
      }
    } else {
      try {
        const hint: LastConnectionHint = {
          presetId: req.presetId,
          engine: req.engine ?? res.connection.engine,
          host: req.host ?? res.connection.host,
          port: req.port ?? res.connection.port,
          database: req.database || res.connection.database,
          username: req.username || res.connection.username,
        };
        localStorage.setItem(STORAGE_RECENT_KEY, JSON.stringify(hint));
      } catch {
        // ignore
      }
    }

    const session = await apiClient.fetchSession().catch(() => null);
    set((state) => ({
      connections: [...state.connections, res.connection],
      activeConnectionId: res.connection.id,
      showNewConnectionModal: false,
      session,
    }));
  },

  disconnect: async (id) => {
    await apiClient.deleteConnection(id);
    const remaining = get().connections.filter((c) => c.id !== id);
    const nextActive =
      get().activeConnectionId === id
        ? remaining.length > 0
          ? remaining[0].id
          : null
        : get().activeConnectionId;

    const session = await apiClient.fetchSession().catch(() => null);
    set({
      connections: remaining,
      activeConnectionId: nextActive,
      session,
    });
  },

  endSession: async () => {
    set({ loggingOut: true });
    try {
      await apiClient.logoutSession();
    } catch {
      // Proceed with local cleanup even if backend request already expired.
    } finally {
      clearSessionToken();
      try {
        sessionStorage.clear();
        if (get().doNotSaveOnThisPc) {
          localStorage.removeItem(STORAGE_RECENT_KEY);
        }
      } catch {
        // ignore
      }
      set({
        connections: [],
        activeConnectionId: null,
        session: { active: false, connectionCount: 0, ttlSeconds: get().session?.ttlSeconds ?? 3600 },
        showNewConnectionModal: false,
        loggingOut: false,
        activeTab: 'sql',
      });
    }
  },
}));
