import type { ConnectionCapabilities, DatabaseInfo, ObjectKind, ScriptKind } from '../types/api';

export type DataTransferModalTab = 'export' | 'import' | 'sql';

export interface DataTransferModalState {
  isOpen: boolean;
  initialTab: DataTransferModalTab;
  connectionId?: string;
  database?: string;
  schema?: string;
  table?: string;
  exportSourceKind?: 'table' | 'schema' | 'query';
  sqlQuery?: string;
  queryName?: string;
  importTargetMode?: 'existing' | 'new';
  refreshToken: number;
}

export type OpenDataTransferModalParams = Partial<
  Omit<DataTransferModalState, 'isOpen' | 'refreshToken'>
>;

export type ExplorerNodeKind =
  | ObjectKind
  | 'server'
  | 'database'
  | 'schema'
  | 'tablesFolder'
  | 'viewsFolder'
  | 'routinesFolder';

export type ExplorerMenuActionId =
  | 'refreshDatabases'
  | 'newQueryServer'
  | 'createDatabase'
  | 'openServerAdmin'
  | 'disconnect'
  | 'newQueryHere'
  | 'runSqlFile'
  | 'exportDatabase'
  | 'importData'
  | 'openAdmin'
  | 'refresh'
  | 'dropDatabase'
  | 'createTable'
  | 'openErd'
  | 'exportSchema'
  | 'importIntoNewTable'
  | 'exportSchemaTables'
  | 'selectTop1000'
  | 'openDataEditor'
  | 'editTableStructure'
  | 'openTableOnErd'
  | 'exportTable'
  | 'importIntoTable'
  | 'generateScript'
  | 'scriptCreate'
  | 'scriptSelect'
  | 'scriptInsert'
  | 'scriptUpdate'
  | 'scriptDelete'
  | 'copyName'
  | 'truncate'
  | 'drop';

export interface ExplorerMenuEntry {
  kind: 'item' | 'submenu' | 'separator';
  id: string;
  actionId?: ExplorerMenuActionId;
  labelKey?: string;
  scriptKind?: ScriptKind;
  disabled?: boolean;
  danger?: boolean;
  warning?: boolean;
  children?: ExplorerMenuEntry[];
}

export interface ExplorerMenuContext {
  nodeKind: ExplorerNodeKind;
  connectionId: string;
  database: string;
  schema?: string;
  name?: string;
  dbInfo?: DatabaseInfo;
  capabilities?: ConnectionCapabilities | null;
}

export function canAccessAdminFromCaps(caps?: ConnectionCapabilities | null): boolean {
  return Boolean(caps && (caps.isAdmin || caps.canManageRoles || caps.canViewActivity));
}

export function canCreateDatabaseFromCaps(caps?: ConnectionCapabilities | null): boolean {
  return Boolean(caps?.isAdmin || caps?.canCreateDb);
}

export function canDropDatabaseFromContext(
  dbInfo?: DatabaseInfo,
  caps?: ConnectionCapabilities | null,
): boolean {
  return Boolean(
    dbInfo && !dbInfo.isSystem && (dbInfo.isOwner || caps?.isAdmin || caps?.canDropAnyDb),
  );
}

export function formatObjectQualifiedName(schema: string | undefined, name: string): string {
  return schema ? `${schema}.${name}` : name;
}

export function getTransferModalParamsForNode(
  ctx: ExplorerMenuContext,
  intent: 'export' | 'import' | 'sql' | 'importNew',
): OpenDataTransferModalParams | null {
  const { nodeKind, connectionId, database, schema, name } = ctx;

  if (nodeKind === 'database') {
    if (ctx.dbInfo && ctx.dbInfo.hasAccess === false) return null;
    if (intent === 'sql') {
      return { initialTab: 'sql', connectionId, database };
    }
    if (intent === 'export') {
      return { initialTab: 'export', connectionId, database, exportSourceKind: 'schema' };
    }
    if (intent === 'import') {
      return { initialTab: 'import', connectionId, database };
    }
    return null;
  }

  if (nodeKind === 'schema' && schema) {
    if (intent === 'export') {
      return {
        initialTab: 'export',
        connectionId,
        database,
        schema,
        exportSourceKind: 'schema',
      };
    }
    if (intent === 'import') {
      return { initialTab: 'import', connectionId, database, schema };
    }
    return null;
  }

  if (nodeKind === 'tablesFolder' && schema) {
    if (intent === 'importNew' || intent === 'import') {
      return {
        initialTab: 'import',
        connectionId,
        database,
        schema,
        importTargetMode: 'new',
      };
    }
    if (intent === 'export') {
      return {
        initialTab: 'export',
        connectionId,
        database,
        schema,
        exportSourceKind: 'schema',
      };
    }
    return null;
  }

  if (nodeKind === 'table' && schema && name) {
    if (intent === 'export') {
      return {
        initialTab: 'export',
        connectionId,
        database,
        schema,
        table: name,
        exportSourceKind: 'table',
      };
    }
    if (intent === 'import') {
      return {
        initialTab: 'import',
        connectionId,
        database,
        schema,
        table: name,
        importTargetMode: 'existing',
      };
    }
    return null;
  }

  return null;
}

function normalizeSeparators(entries: ExplorerMenuEntry[]): ExplorerMenuEntry[] {
  const result: ExplorerMenuEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'separator') {
      if (result.length === 0) continue;
      if (result[result.length - 1].kind === 'separator') continue;
      result.push(entry);
    } else {
      result.push(entry);
    }
  }
  while (result.length > 0 && result[result.length - 1].kind === 'separator') {
    result.pop();
  }
  return result;
}

function sep(id: string): ExplorerMenuEntry {
  return { kind: 'separator', id };
}

function item(
  id: ExplorerMenuActionId,
  labelKey: string,
  opts?: Partial<Pick<ExplorerMenuEntry, 'disabled' | 'danger' | 'warning' | 'scriptKind'>>,
): ExplorerMenuEntry {
  return {
    kind: 'item',
    id,
    actionId: id,
    labelKey,
    ...opts,
  };
}

export function buildExplorerContextMenu(ctx: ExplorerMenuContext): ExplorerMenuEntry[] {
  const { nodeKind, dbInfo, capabilities } = ctx;
  const canCreateDb = canCreateDatabaseFromCaps(capabilities);
  const canAdmin = canAccessAdminFromCaps(capabilities);
  const hasAccess = dbInfo ? dbInfo.hasAccess !== false : true;
  const canDropDb = canDropDatabaseFromContext(dbInfo, capabilities);

  if (nodeKind === 'server') {
    const entries: ExplorerMenuEntry[] = [
      item('refreshDatabases', 'ctx.refreshDatabases'),
      item('newQueryServer', 'ctx.newQueryServer'),
    ];
    if (canCreateDb) {
      entries.push(item('createDatabase', 'ctx.createDatabase'));
    }
    if (canAdmin) {
      entries.push(item('openServerAdmin', 'ctx.openServerAdmin'));
    }
    entries.push(sep('srv-sep-1'));
    entries.push(item('disconnect', 'ctx.disconnect', { danger: true }));
    return normalizeSeparators(entries);
  }

  if (nodeKind === 'database') {
    const entries: ExplorerMenuEntry[] = [];
    if (hasAccess) {
      entries.push(item('newQueryHere', 'ctx.newQueryHere'));
      entries.push(item('runSqlFile', 'ctx.runSqlFile'));
      entries.push(sep('db-sep-1'));
      entries.push(item('exportDatabase', 'ctx.exportDatabase'));
      entries.push(item('importData', 'ctx.importData'));
      entries.push(sep('db-sep-2'));
    }
    if (canAdmin) {
      entries.push(item('openAdmin', 'ctx.openAdmin'));
    }
    if (hasAccess) {
      entries.push(item('refresh', 'common.refresh'));
    }
    if (canDropDb) {
      entries.push(sep('db-sep-3'));
      entries.push(item('dropDatabase', 'ctx.dropDatabase', { danger: true }));
    }
    return normalizeSeparators(entries);
  }

  if (nodeKind === 'schema') {
    if (!ctx.schema) return [];
    return normalizeSeparators([
      item('createTable', 'ctx.createTable'),
      item('openErd', 'ctx.openErd'),
      item('newQueryHere', 'ctx.newQueryServer'),
      sep('sc-sep-1'),
      item('exportSchema', 'ctx.exportSchema'),
      item('importData', 'ctx.importData'),
      sep('sc-sep-2'),
      item('refresh', 'common.refresh'),
    ]);
  }

  if (nodeKind === 'tablesFolder') {
    if (!ctx.schema) return [];
    return normalizeSeparators([
      item('createTable', 'ctx.createTable'),
      item('importIntoNewTable', 'ctx.importIntoNewTable'),
      item('openErd', 'ctx.openErd'),
      item('exportSchemaTables', 'ctx.exportSchemaTables'),
      sep('tf-sep-1'),
      item('refresh', 'common.refresh'),
    ]);
  }

  if (nodeKind === 'viewsFolder' || nodeKind === 'routinesFolder') {
    if (!ctx.schema) return [];
    return [item('refresh', 'common.refresh')];
  }

  if (nodeKind === 'table') {
    if (!ctx.schema || !ctx.name) return [];
    const scriptChildren: ExplorerMenuEntry[] = [
      item('scriptCreate', 'ctx.scriptCreate', { scriptKind: 'create' }),
      item('scriptSelect', 'ctx.scriptSelect', { scriptKind: 'select' }),
      item('scriptInsert', 'ctx.scriptInsert', { scriptKind: 'insert' }),
      item('scriptUpdate', 'ctx.scriptUpdate', { scriptKind: 'update' }),
      item('scriptDelete', 'ctx.scriptDelete', { scriptKind: 'delete' }),
    ];
    return normalizeSeparators([
      item('selectTop1000', 'ctx.selectTop1000'),
      item('openDataEditor', 'ctx.openDataEditor'),
      item('editTableStructure', 'ctx.editTableStructure'),
      item('openTableOnErd', 'ctx.openTableOnErd'),
      sep('tbl-sep-1'),
      item('exportTable', 'ctx.exportTable'),
      item('importIntoTable', 'ctx.importIntoTable'),
      sep('tbl-sep-2'),
      {
        kind: 'submenu',
        id: 'generateScript',
        actionId: 'generateScript',
        labelKey: 'ctx.generateScript',
        children: scriptChildren,
      },
      item('copyName', 'ctx.copyName'),
      item('refresh', 'common.refresh'),
      sep('tbl-sep-3'),
      item('truncate', 'ctx.truncate', { warning: true, scriptKind: 'truncate' }),
      item('drop', 'ctx.drop', { danger: true, scriptKind: 'drop' }),
    ]);
  }

  if (nodeKind === 'view' || nodeKind === 'function' || nodeKind === 'procedure') {
    if (!ctx.schema || !ctx.name) return [];
    const entries: ExplorerMenuEntry[] = [];
    if (nodeKind === 'view') {
      entries.push(item('selectTop1000', 'ctx.selectTop1000'));
    }
    entries.push(item('scriptCreate', 'ctx.scriptCreate', { scriptKind: 'create' }));
    entries.push(item('scriptSelect', 'ctx.scriptSelect', { scriptKind: 'select' }));
    entries.push(sep('obj-sep-1'));
    entries.push(item('copyName', 'ctx.copyName'));
    entries.push(sep('obj-sep-2'));
    entries.push(item('drop', 'ctx.drop', { danger: true, scriptKind: 'drop' }));
    return normalizeSeparators(entries);
  }

  return [];
}

export function computeMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin);
  return {
    left: Math.min(Math.max(margin, x), maxLeft),
    top: Math.min(Math.max(margin, y), maxTop),
  };
}

export function computeSubmenuPosition(
  anchorRect: { left: number; right: number; top: number; bottom: number },
  submenuWidth: number,
  submenuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { left: number; top: number; openLeft: boolean } {
  const fitsRight = anchorRect.right + submenuWidth + margin <= viewportWidth;
  const openLeft = !fitsRight && anchorRect.left - submenuWidth - margin >= margin;
  const rawLeft = openLeft ? anchorRect.left - submenuWidth - 2 : anchorRect.right + 2;
  const maxLeft = Math.max(margin, viewportWidth - submenuWidth - margin);
  const left = Math.min(Math.max(margin, rawLeft), maxLeft);

  const rawTop = anchorRect.top - 4;
  const maxTop = Math.max(margin, viewportHeight - submenuHeight - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  return { left, top, openLeft };
}
