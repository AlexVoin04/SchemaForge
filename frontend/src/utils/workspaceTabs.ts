import type {
  CellValue,
  DbEngine,
  FilterSpec,
  SortSpec,
  TableDataResponse,
  TableRef,
  TableSpec,
} from '../types/api';

export interface BaseWorkspaceTab {
  id: string;
  connectionId: string;
  isDirty: boolean;
  disconnected?: boolean;
  /** Cached short label (`user@host`) so context survives disconnect */
  connectionLabel?: string;
  /** Cached full address (`user@host:port`) for tooltip */
  connectionAddress?: string;
  engine?: DbEngine;
}

export interface DataGridPendingChanges {
  editedCells: Record<string, Record<string, CellValue>>;
  deletedRows: Record<string, boolean>;
  newRows: { id: string; values: Record<string, CellValue> }[];
}

export interface DataGridTab extends BaseWorkspaceTab {
  database: string;
  schema: string;
  table: string;
  data: TableDataResponse | null;
  page: number;
  pageSize: number;
  sort: SortSpec[];
  showFilters: boolean;
  draftFilters: FilterSpec[];
  appliedFilters: FilterSpec[];
  columnSizing: Record<string, number>;
  pendingChanges: DataGridPendingChanges;
  schemaOutdated: boolean;
  pendingReload?: boolean;
  lastSeenSchemaRevision: number;
  refreshToken: number;
  error: string | null;
  successMsg: string | null;
}

export type DesignerSubTab = 'columns' | 'fks' | 'indexes' | 'checks';
export type DesignerTabMode = 'create' | 'edit';

export interface DesignerTab extends BaseWorkspaceTab {
  mode: DesignerTabMode;
  database: string;
  schema: string;
  table?: string;
  originalSpec: TableSpec;
  draft: TableSpec;
  activeSubTab: DesignerSubTab;
  customTypeRows: Record<number, boolean>;
  fkTargetColsMap: Record<string, string[]>;
  loaded: boolean;
  validationErrors: string[];
  errorMsg: string | null;
  successMsg: string | null;
  refreshToken: number;
}

export interface ErdViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface ErdTab extends BaseWorkspaceTab {
  database: string;
  schema: string;
  fileName?: string;
  /** True when tab holds (or is loading) the full schema rather than a custom subset or JSON file */
  isFullSchema: boolean;
  loadedTables: string[];
  originalSpecs: Record<string, TableSpec>;
  workingSpecs: Record<string, TableSpec>;
  droppedTables: TableRef[];
  nodePositions: Record<string, { x: number; y: number }>;
  viewport?: ErdViewport;
  layoutDir: 'LR' | 'TB';
  focusTable?: string;
  focusToken: number;
  needsAutoLoad?: boolean;
}

export interface TabListResult<T extends BaseWorkspaceTab> {
  tabs: T[];
  activeTabId: string | null;
}

export interface OpenTabResult<T extends BaseWorkspaceTab> extends TabListResult<T> {
  tabId: string;
  reused: boolean;
}

export interface ConnectionDisplayInfo {
  connectionLabel?: string;
  connectionAddress?: string;
  engine?: DbEngine;
}

export function createEmptyDataPendingChanges(): DataGridPendingChanges {
  return {
    editedCells: {},
    deletedRows: {},
    newRows: [],
  };
}

export function hasDataPendingChanges(pending: DataGridPendingChanges): boolean {
  if (pending.newRows.length > 0) return true;
  if (Object.keys(pending.deletedRows).length > 0) return true;
  for (const rowKey of Object.keys(pending.editedCells)) {
    if (!pending.deletedRows[rowKey] && Object.keys(pending.editedCells[rowKey] ?? {}).length > 0) {
      return true;
    }
  }
  return false;
}

function sameIdent(a: string | undefined, b: string | undefined): boolean {
  return (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
}

export function findMatchingDataTab(
  tabs: DataGridTab[],
  target: { connectionId: string; database: string; schema: string; table: string },
): DataGridTab | undefined {
  return tabs.find(
    (t) =>
      !t.disconnected &&
      t.connectionId === target.connectionId &&
      sameIdent(t.database, target.database) &&
      sameIdent(t.schema, target.schema) &&
      sameIdent(t.table, target.table),
  );
}

export function openOrFocusDataTab(
  tabs: DataGridTab[],
  target: {
    connectionId: string;
    database: string;
    schema: string;
    table: string;
    schemaRevision: number;
    connInfo?: ConnectionDisplayInfo;
  },
  idFactory: () => string,
  now = Date.now(),
): OpenTabResult<DataGridTab> {
  const existing = findMatchingDataTab(tabs, target);
  if (existing) {
    return {
      tabs,
      activeTabId: existing.id,
      tabId: existing.id,
      reused: true,
    };
  }

  const nextTab: DataGridTab = {
    id: idFactory(),
    connectionId: target.connectionId,
    connectionLabel: target.connInfo?.connectionLabel,
    connectionAddress: target.connInfo?.connectionAddress,
    engine: target.connInfo?.engine,
    database: target.database,
    schema: target.schema,
    table: target.table,
    isDirty: false,
    disconnected: false,
    data: null,
    page: 1,
    pageSize: 100,
    sort: [],
    showFilters: false,
    draftFilters: [],
    appliedFilters: [],
    columnSizing: {},
    pendingChanges: createEmptyDataPendingChanges(),
    schemaOutdated: false,
    pendingReload: true,
    lastSeenSchemaRevision: target.schemaRevision,
    refreshToken: now,
    error: null,
    successMsg: null,
  };

  return {
    tabs: [...tabs, nextTab],
    activeTabId: nextTab.id,
    tabId: nextTab.id,
    reused: false,
  };
}

export function findMatchingDesignerEditTab(
  tabs: DesignerTab[],
  target: { connectionId: string; database: string; schema: string; table: string },
): DesignerTab | undefined {
  return tabs.find(
    (t) =>
      !t.disconnected &&
      t.mode === 'edit' &&
      t.connectionId === target.connectionId &&
      sameIdent(t.database, target.database) &&
      sameIdent(t.schema, target.schema) &&
      sameIdent(t.table, target.table),
  );
}

export function openOrFocusDesignerTab(
  tabs: DesignerTab[],
  target: {
    connectionId: string;
    database: string;
    schema: string;
    table?: string;
    mode: DesignerTabMode;
    initialSpec: TableSpec;
    connInfo?: ConnectionDisplayInfo;
  },
  idFactory: () => string,
  now = Date.now(),
): OpenTabResult<DesignerTab> {
  if (target.mode === 'edit' && target.table) {
    const existing = findMatchingDesignerEditTab(tabs, {
      connectionId: target.connectionId,
      database: target.database,
      schema: target.schema,
      table: target.table,
    });
    if (existing) {
      return {
        tabs,
        activeTabId: existing.id,
        tabId: existing.id,
        reused: true,
      };
    }
  }

  const nextTab: DesignerTab = {
    id: idFactory(),
    connectionId: target.connectionId,
    connectionLabel: target.connInfo?.connectionLabel,
    connectionAddress: target.connInfo?.connectionAddress,
    engine: target.connInfo?.engine,
    mode: target.mode,
    database: target.database,
    schema: target.schema,
    table: target.mode === 'edit' ? target.table : undefined,
    originalSpec: target.initialSpec,
    draft: target.initialSpec,
    activeSubTab: 'columns',
    customTypeRows: {},
    fkTargetColsMap: {},
    loaded: target.mode === 'create',
    isDirty: false,
    disconnected: false,
    validationErrors: [],
    errorMsg: null,
    successMsg: null,
    refreshToken: now,
  };

  return {
    tabs: [...tabs, nextTab],
    activeTabId: nextTab.id,
    tabId: nextTab.id,
    reused: false,
  };
}

/**
 * Transitions a Table Designer tab from `create` mode to `edit` mode after `CREATE TABLE` succeeds
 * (or updates schema/table identity after renaming an existing table).
 */
export function transitionDesignerTabToEdit(
  tabs: DesignerTab[],
  tabId: string,
  savedSpec: TableSpec,
): DesignerTab[] {
  return tabs.map((t) => {
    if (t.id !== tabId) return t;
    return {
      ...t,
      mode: 'edit',
      schema: savedSpec.schema,
      table: savedSpec.name,
      originalSpec: savedSpec,
      draft: savedSpec,
      loaded: true,
      isDirty: false,
      validationErrors: [],
    };
  });
}

export function findMatchingErdTab(
  tabs: ErdTab[],
  target: {
    connectionId: string;
    database: string;
    schema: string;
    focusTable?: string;
  },
): ErdTab | undefined {
  const focusKey = target.focusTable
    ? `${target.schema}.${target.focusTable}`.toLowerCase()
    : null;

  if (focusKey) {
    // Prefer an existing tab for this schema that already contains the target table
    const withTable = tabs.find(
      (t) =>
        !t.disconnected &&
        t.connectionId === target.connectionId &&
        sameIdent(t.database, target.database) &&
        sameIdent(t.schema, target.schema) &&
        t.loadedTables.some((k) => k.toLowerCase() === focusKey),
    );
    if (withTable) return withTable;

    // Otherwise reuse a clean full-schema tab for this schema
    return tabs.find(
      (t) =>
        !t.disconnected &&
        t.connectionId === target.connectionId &&
        sameIdent(t.database, target.database) &&
        sameIdent(t.schema, target.schema) &&
        t.isFullSchema &&
        !t.fileName &&
        !t.isDirty,
    );
  }

  // Opening a schema: reuse only if a clean full-schema tab for the same schema exists
  return tabs.find(
    (t) =>
      !t.disconnected &&
      t.connectionId === target.connectionId &&
      sameIdent(t.database, target.database) &&
      sameIdent(t.schema, target.schema) &&
      t.isFullSchema &&
      !t.fileName &&
      !t.isDirty,
  );
}

export function openOrFocusErdTab(
  tabs: ErdTab[],
  target: {
    connectionId: string;
    database: string;
    schema: string;
    focusTable?: string;
    isBlank?: boolean;
    connInfo?: ConnectionDisplayInfo;
  },
  idFactory: () => string,
  now = Date.now(),
): OpenTabResult<ErdTab> {
  if (!target.isBlank) {
    const existing = findMatchingErdTab(tabs, target);
    if (existing) {
      const updatedTabs = target.focusTable
        ? tabs.map((t) =>
            t.id === existing.id
              ? { ...t, focusTable: target.focusTable, focusToken: now }
              : t,
          )
        : tabs;
      return {
        tabs: updatedTabs,
        activeTabId: existing.id,
        tabId: existing.id,
        reused: true,
      };
    }
  }

  const nextTab: ErdTab = {
    id: idFactory(),
    connectionId: target.connectionId,
    connectionLabel: target.connInfo?.connectionLabel,
    connectionAddress: target.connInfo?.connectionAddress,
    engine: target.connInfo?.engine,
    database: target.database,
    schema: target.schema,
    isFullSchema: !target.isBlank,
    loadedTables: [],
    originalSpecs: {},
    workingSpecs: {},
    droppedTables: [],
    nodePositions: {},
    viewport: undefined,
    layoutDir: 'LR',
    focusTable: target.focusTable,
    focusToken: target.focusTable ? now : 0,
    needsAutoLoad: !target.isBlank,
    isDirty: false,
    disconnected: false,
  };

  return {
    tabs: [...tabs, nextTab],
    activeTabId: nextTab.id,
    tabId: nextTab.id,
    reused: false,
  };
}

/**
 * Closes a single tab and picks the next logical active tab (right neighbor, then left neighbor, else null).
 */
export function closeTabById<T extends BaseWorkspaceTab>(
  tabs: T[],
  activeTabId: string | null,
  tabId: string,
): TabListResult<T> {
  const idx = tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return { tabs, activeTabId };
  const nextTabs = tabs.filter((t) => t.id !== tabId);
  let nextActive = activeTabId;
  if (activeTabId === tabId) {
    const fallback = nextTabs[idx] ?? nextTabs[idx - 1] ?? null;
    nextActive = fallback?.id ?? null;
  }
  return { tabs: nextTabs, activeTabId: nextActive };
}

/**
 * Closes all tabs except `keepTabId` and focuses `keepTabId` (if it exists).
 */
export function closeOtherTabs<T extends BaseWorkspaceTab>(
  tabs: T[],
  activeTabId: string | null,
  keepTabId: string,
): TabListResult<T> {
  const kept = tabs.find((t) => t.id === keepTabId);
  if (!kept) return { tabs, activeTabId };
  return {
    tabs: [kept],
    activeTabId: kept.id,
  };
}

/**
 * Closes all tabs in the section.
 */
export function closeAllTabs<T extends BaseWorkspaceTab>(): TabListResult<T> {
  return {
    tabs: [],
    activeTabId: null,
  };
}

/**
 * Handles connection disconnect for a tab list:
 * - Clean tabs bound to `connectionId` are closed automatically.
 * - Dirty tabs bound to `connectionId` are preserved and marked `disconnected: true`
 *   so users never lose unsaved work while DB actions remain safely blocked.
 * - Active tab stays unchanged if it survived; otherwise falls back to the nearest surviving tab.
 */
export function handleTabsOnDisconnect<T extends BaseWorkspaceTab>(
  tabs: T[],
  activeTabId: string | null,
  connectionId: string,
): TabListResult<T> {
  const prevActiveIdx = activeTabId ? tabs.findIndex((t) => t.id === activeTabId) : -1;
  const nextTabs: T[] = [];

  for (const tab of tabs) {
    if (tab.connectionId !== connectionId) {
      nextTabs.push(tab);
    } else if (tab.isDirty) {
      nextTabs.push({ ...tab, disconnected: true });
    }
    // Clean tabs for the disconnected connection are dropped.
  }

  let nextActive: string | null = activeTabId;
  if (!activeTabId || !nextTabs.some((t) => t.id === activeTabId)) {
    if (nextTabs.length === 0) {
      nextActive = null;
    } else if (prevActiveIdx >= 0) {
      const clamped = Math.min(prevActiveIdx, nextTabs.length - 1);
      nextActive = nextTabs[clamped]?.id ?? nextTabs[0].id;
    } else {
      nextActive = nextTabs[0].id;
    }
  }

  return {
    tabs: nextTabs,
    activeTabId: nextActive,
  };
}

/**
 * Formats a compact connection label (`user@host`) and full address (`user@host:port`).
 */
export function formatConnectionDisplay(conn?: {
  username: string;
  host: string;
  port: number;
  engine: DbEngine;
} | null): ConnectionDisplayInfo {
  if (!conn) return {};
  return {
    connectionLabel: `${conn.username}@${conn.host}`,
    connectionAddress: `${conn.username}@${conn.host}:${conn.port}`,
    engine: conn.engine,
  };
}

/**
 * Formats Designer tab title:
 * - edit mode: `table`
 * - create mode: `+ <draftName>` when user entered a custom name, else `+ <newTableLabel>`
 */
export function formatDesignerTabTitle(
  tab: Pick<DesignerTab, 'mode' | 'table' | 'draft'>,
  newTableLabel: string,
): string {
  if (tab.mode === 'edit') {
    return tab.table || tab.draft.name || newTableLabel;
  }
  const entered = tab.draft.name.trim();
  if (entered && entered !== 'new_table') {
    return `+ ${entered}`;
  }
  return `+ ${newTableLabel}`;
}

/**
 * Formats ERD tab title:
 * - JSON file loaded: `fileName`
 * - Subset of tables loaded (non-full-schema): `schema (N tbl)`
 * - Otherwise: `schema`
 */
export function formatErdTabTitle(
  tab: Pick<ErdTab, 'schema' | 'fileName' | 'isFullSchema' | 'loadedTables'>,
  tablesShortUnit: string,
  emptyLabel: string,
): string {
  if (tab.fileName) return tab.fileName;
  const schemaLabel = tab.schema || emptyLabel;
  if (!tab.isFullSchema && tab.loadedTables.length > 0) {
    return `${schemaLabel} (${tab.loadedTables.length} ${tablesShortUnit})`;
  }
  return schemaLabel;
}
