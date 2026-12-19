import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Square,
  Trash2,
  Users,
  X,
  XOctagon,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import { useAppStore } from '../store/useAppStore';
import type {
  ActivitySession,
  DatabaseInfo,
  PermissionAction,
  PermissionEntry,
  PermissionTargetKind,
  RoleInfo,
  SchemaInfo,
  TableInfo,
} from '../types/api';

type AdminSubTab = 'databases' | 'roles' | 'activity';

const PG_TABLE_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'ALL PRIVILEGES'];
const PG_SCHEMA_PRIVS = ['USAGE', 'CREATE', 'ALL PRIVILEGES'];
const MSSQL_TABLE_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'ALTER', 'REFERENCES', 'CONTROL'];
const MSSQL_SCHEMA_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'EXECUTE', 'ALTER', 'CONTROL'];

export const AdminPanel: React.FC = () => {
  const {
    locale,
    connections,
    activeConnectionId,
    adminTarget,
    notifyDatabasesChanged,
  } = useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const activeConn =
    connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;

  const [subTab, setSubTab] = useState<AdminSubTab>('databases');
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // --- Databases state ---
  const [databases, setDatabases] = useState<DatabaseInfo[]>([]);
  const [loadingDbs, setLoadingDbs] = useState(false);

  // Create DB Modal
  const [showCreateDb, setShowCreateDb] = useState(false);
  const [newDbName, setNewDbName] = useState('');
  const [newDbEncoding, setNewDbEncoding] = useState('');
  const [newDbCollation, setNewDbCollation] = useState('');
  const [newDbOwner, setNewDbOwner] = useState('');
  const [createDbSql, setCreateDbSql] = useState('');
  const [creatingDb, setCreatingDb] = useState(false);
  const [createDbError, setCreateDbError] = useState<string | null>(null);

  // Drop DB Modal
  const [dropDbTarget, setDropDbTarget] = useState<string | null>(null);
  const [dropDbConfirm, setDropDbConfirm] = useState('');
  const [dropDbForce, setDropDbForce] = useState(false);
  const [dropDbSql, setDropDbSql] = useState('');
  const [droppingDb, setDroppingDb] = useState(false);
  const [dropDbError, setDropDbError] = useState<string | null>(null);

  // --- Roles & Permissions state ---
  const [selectedDb, setSelectedDb] = useState<string>(activeConn?.database ?? '');
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [loadingRoles, setLoadingRoles] = useState(false);

  // Create Role Modal
  const [showCreateRole, setShowCreateRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRolePassword, setNewRolePassword] = useState('');
  const [newRoleCanLogin, setNewRoleCanLogin] = useState(true);
  const [newRoleSuperuser, setNewRoleSuperuser] = useState(false);
  const [newRoleCreateDb, setNewRoleCreateDb] = useState(false);
  const [newRoleCreateRole, setNewRoleCreateRole] = useState(false);
  const [newRoleTargetDb, setNewRoleTargetDb] = useState('');
  const [createRoleSql, setCreateRoleSql] = useState('');
  const [creatingRole, setCreatingRole] = useState(false);
  const [createRoleError, setCreateRoleError] = useState<string | null>(null);

  // Drop Role Modal
  const [dropRoleTarget, setDropRoleTarget] = useState<RoleInfo | null>(null);
  const [dropRoleSql, setDropRoleSql] = useState('');
  const [droppingRole, setDroppingRole] = useState(false);

  // Permissions state
  const [schemas, setSchemas] = useState<SchemaInfo[]>([]);
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [permAction, setPermAction] = useState<PermissionAction>('grant');
  const [permTargetKind, setPermTargetKind] = useState<PermissionTargetKind>('table');
  const [permSchema, setPermSchema] = useState('');
  const [permTable, setPermTable] = useState('');
  const [permGrantee, setPermGrantee] = useState('');
  const [permPrivs, setPermPrivs] = useState<string[]>(['SELECT']);
  const [permGrantOption, setPermGrantOption] = useState(false);
  const [permSqlPreview, setPermSqlPreview] = useState('');
  const [applyingPerm, setApplyingPerm] = useState(false);
  const [permissions, setPermissions] = useState<PermissionEntry[]>([]);
  const [loadingPerms, setLoadingPerms] = useState(false);

  // --- Activity Monitor state ---
  const [sessions, setSessions] = useState<ActivitySession[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(5);
  const [showIdle, setShowIdle] = useState<boolean>(true);
  const [activitySearch, setActivitySearch] = useState<string>('');
  const [signalBusyPid, setSignalBusyPid] = useState<number | null>(null);

  const isPg = activeConn?.engine === 'postgres';

  const loadDatabases = useCallback(async () => {
    if (!activeConn) return;
    setLoadingDbs(true);
    setBannerError(null);
    try {
      const res = await apiClient.listDatabases(activeConn.id);
      setDatabases(res.databases);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoadingDbs(false);
    }
  }, [activeConn, t]);

  const loadRoles = useCallback(async () => {
    if (!activeConn) return;
    setLoadingRoles(true);
    setBannerError(null);
    try {
      const res = await apiClient.listRoles(activeConn.id, selectedDb || undefined);
      setRoles(res.roles);
      setPermGrantee((prev) => prev || res.roles[0]?.name || '');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoadingRoles(false);
    }
  }, [activeConn, selectedDb, t]);

  const loadPermissions = useCallback(async () => {
    if (!activeConn) return;
    setLoadingPerms(true);
    try {
      const res = await apiClient.listPermissions(activeConn.id, {
        database: selectedDb || undefined,
        schema: permSchema || undefined,
        table: permTargetKind === 'table' && permTable ? permTable : undefined,
      });
      setPermissions(res.permissions);
    } catch {
      setPermissions([]);
    } finally {
      setLoadingPerms(false);
    }
  }, [activeConn, selectedDb, permSchema, permTargetKind, permTable]);

  const loadActivity = useCallback(async () => {
    if (!activeConn) return;
    setLoadingActivity(true);
    try {
      const res = await apiClient.listActivity(activeConn.id);
      setSessions(res.sessions);
      setBannerError(null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoadingActivity(false);
    }
  }, [activeConn, t]);

  // Sync active connection defaults
  useEffect(() => {
    if (!activeConn) return;
    setSelectedDb(activeConn.database || '');
    setBannerError(null);
    setBannerSuccess(null);
    void loadDatabases();
  }, [activeConn, loadDatabases]);

  // Handle jump target from ObjectExplorer (e.g. Create DB / Drop DB modal)
  useEffect(() => {
    if (!adminTarget) return;
    setSubTab(adminTarget.subTab);
    if (adminTarget.database) setSelectedDb(adminTarget.database);
    if (adminTarget.modal === 'createDb') {
      setNewDbName('');
      setNewDbEncoding(activeConn?.engine === 'postgres' ? 'UTF8' : '');
      setNewDbCollation('');
      setNewDbOwner('');
      setCreateDbError(null);
      setShowCreateDb(true);
    } else if (adminTarget.modal === 'dropDb' && adminTarget.targetDb) {
      setDropDbTarget(adminTarget.targetDb);
      setDropDbConfirm('');
      setDropDbForce(false);
      setDropDbError(null);
    }
  }, [adminTarget, activeConn?.engine]);

  // Load tab data when switching sub-tabs
  useEffect(() => {
    if (!activeConn) return;
    if (subTab === 'databases') {
      void loadDatabases();
    } else if (subTab === 'roles') {
      void loadRoles();
    } else if (subTab === 'activity') {
      void loadActivity();
    }
  }, [subTab, activeConn, loadDatabases, loadRoles, loadActivity]);

  // Auto-refresh Activity Monitor
  useEffect(() => {
    if (subTab !== 'activity' || autoRefreshSec <= 0 || !activeConn) return;
    const timer = window.setInterval(() => {
      void loadActivity();
    }, autoRefreshSec * 1000);
    return () => window.clearInterval(timer);
  }, [subTab, autoRefreshSec, activeConn, loadActivity]);

  // Load schemas & tables for Permissions editor
  useEffect(() => {
    if (!activeConn || subTab !== 'roles' || !selectedDb) return;
    let cancelled = false;
    apiClient
      .listSchemas(activeConn.id, selectedDb)
      .then((res) => {
        if (cancelled) return;
        const userSchemas = res.schemas.filter((s) => !s.isSystem);
        const list = userSchemas.length > 0 ? userSchemas : res.schemas;
        setSchemas(list);
        setPermSchema((prev) => {
          if (prev && list.some((s) => s.name === prev)) return prev;
          const pref = isPg ? 'public' : 'dbo';
          return list.find((s) => s.name === pref)?.name ?? list[0]?.name ?? '';
        });
      })
      .catch(() => {
        if (!cancelled) setSchemas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, subTab, selectedDb, isPg]);

  useEffect(() => {
    if (!activeConn || subTab !== 'roles' || !selectedDb || !permSchema) return;
    let cancelled = false;
    apiClient
      .listTables(activeConn.id, permSchema, selectedDb)
      .then((res) => {
        if (cancelled) return;
        setTables(res.tables);
        setPermTable((prev) => {
          if (prev && res.tables.some((tb) => tb.name === prev)) return prev;
          return res.tables[0]?.name ?? '';
        });
      })
      .catch(() => {
        if (!cancelled) setTables([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, subTab, selectedDb, permSchema]);

  useEffect(() => {
    if (subTab === 'roles' && activeConn) {
      void loadPermissions();
    }
  }, [subTab, activeConn, loadPermissions]);

  // Live SQL Preview: Create DB
  useEffect(() => {
    if (!activeConn || !showCreateDb || !newDbName.trim()) {
      setCreateDbSql('');
      return;
    }
    let cancelled = false;
    apiClient
      .previewCreateDatabase(activeConn.id, {
        name: newDbName.trim(),
        encoding: newDbEncoding.trim() || undefined,
        collation: newDbCollation.trim() || undefined,
        owner: newDbOwner.trim() || undefined,
      })
      .then((res) => {
        if (!cancelled) setCreateDbSql(res.sql);
      })
      .catch(() => {
        if (!cancelled) setCreateDbSql('');
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, showCreateDb, newDbName, newDbEncoding, newDbCollation, newDbOwner]);

  // Live SQL Preview: Drop DB
  useEffect(() => {
    if (!activeConn || !dropDbTarget) {
      setDropDbSql('');
      return;
    }
    let cancelled = false;
    apiClient
      .previewDropDatabase(activeConn.id, {
        name: dropDbTarget,
        confirmName: dropDbTarget,
        forceDisconnect: dropDbForce,
      })
      .then((res) => {
        if (!cancelled) setDropDbSql(res.sql);
      })
      .catch(() => {
        if (!cancelled) setDropDbSql('');
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, dropDbTarget, dropDbForce]);

  // Live SQL Preview: Create Role
  useEffect(() => {
    if (!activeConn || !showCreateRole || !newRoleName.trim()) {
      setCreateRoleSql('');
      return;
    }
    let cancelled = false;
    apiClient
      .previewCreateRole(activeConn.id, {
        name: newRoleName.trim(),
        password: newRolePassword || undefined,
        canLogin: newRoleCanLogin,
        isSuperuser: newRoleSuperuser,
        canCreateDb: newRoleCreateDb,
        canCreateRole: newRoleCreateRole,
        database: newRoleTargetDb.trim() || undefined,
      })
      .then((res) => {
        if (!cancelled) setCreateRoleSql(res.sql);
      })
      .catch(() => {
        if (!cancelled) setCreateRoleSql('');
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeConn,
    showCreateRole,
    newRoleName,
    newRolePassword,
    newRoleCanLogin,
    newRoleSuperuser,
    newRoleCreateDb,
    newRoleCreateRole,
    newRoleTargetDb,
  ]);

  // Live SQL Preview: Drop Role
  useEffect(() => {
    if (!activeConn || !dropRoleTarget) {
      setDropRoleSql('');
      return;
    }
    let cancelled = false;
    apiClient
      .previewDropRole(activeConn.id, {
        name: dropRoleTarget.name,
        database: selectedDb || undefined,
        isLogin: dropRoleTarget.isLogin,
      })
      .then((res) => {
        if (!cancelled) setDropRoleSql(res.sql);
      })
      .catch(() => {
        if (!cancelled) setDropRoleSql('');
      });
    return () => {
      cancelled = true;
    };
  }, [activeConn, dropRoleTarget, selectedDb]);

  // Live SQL Preview: Permissions
  useEffect(() => {
    if (
      !activeConn ||
      subTab !== 'roles' ||
      !permSchema ||
      !permGrantee.trim() ||
      permPrivs.length === 0 ||
      (permTargetKind === 'table' && !permTable)
    ) {
      setPermSqlPreview('');
      return;
    }
    let cancelled = false;
    apiClient
      .previewPermission(activeConn.id, {
        database: selectedDb || undefined,
        action: permAction,
        targetKind: permTargetKind,
        schema: permSchema,
        table: permTargetKind === 'table' ? permTable : undefined,
        grantee: permGrantee.trim(),
        privileges: permPrivs,
        withGrantOption: permGrantOption,
      })
      .then((res) => {
        if (!cancelled) setPermSqlPreview(res.sql);
      })
      .catch(() => {
        if (!cancelled) setPermSqlPreview('');
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeConn,
    subTab,
    selectedDb,
    permAction,
    permTargetKind,
    permSchema,
    permTable,
    permGrantee,
    permPrivs,
    permGrantOption,
  ]);

  const availablePrivileges = useMemo(() => {
    if (isPg) {
      return permTargetKind === 'table' ? PG_TABLE_PRIVS : PG_SCHEMA_PRIVS;
    }
    return permTargetKind === 'table' ? MSSQL_TABLE_PRIVS : MSSQL_SCHEMA_PRIVS;
  }, [isPg, permTargetKind]);

  // Reset selected privileges when target kind switches so only valid ones remain selected
  useEffect(() => {
    setPermPrivs((prev) => {
      const valid = prev.filter((p) => availablePrivileges.includes(p));
      return valid.length > 0 ? valid : [availablePrivileges[0]];
    });
  }, [availablePrivileges]);

  const filteredActivity = useMemo(() => {
    const q = activitySearch.trim().toLowerCase();
    return sessions.filter((s) => {
      const stateLower = s.state.toLowerCase();
      if (!showIdle && (stateLower === 'idle' || stateLower === 'sleeping')) {
        return false;
      }
      if (!q) return true;
      return (
        String(s.pid).includes(q) ||
        s.username.toLowerCase().includes(q) ||
        s.database.toLowerCase().includes(q) ||
        s.query.toLowerCase().includes(q) ||
        s.applicationName.toLowerCase().includes(q)
      );
    });
  }, [sessions, showIdle, activitySearch]);

  // --- Action handlers ---
  const handleCreateDb = async () => {
    if (!activeConn || !newDbName.trim()) return;
    setCreatingDb(true);
    setCreateDbError(null);
    try {
      await apiClient.createDatabase(activeConn.id, {
        name: newDbName.trim(),
        encoding: newDbEncoding.trim() || undefined,
        collation: newDbCollation.trim() || undefined,
        owner: newDbOwner.trim() || undefined,
      });
      const created = newDbName.trim();
      setShowCreateDb(false);
      setBannerSuccess(t('admin.dbCreated', { name: created }));
      await loadDatabases();
      notifyDatabasesChanged(activeConn.id);
    } catch (err) {
      setCreateDbError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setCreatingDb(false);
    }
  };

  const handleDropDb = async () => {
    if (!activeConn || !dropDbTarget || dropDbConfirm.trim() !== dropDbTarget) return;
    setDroppingDb(true);
    setDropDbError(null);
    try {
      await apiClient.dropDatabase(activeConn.id, {
        name: dropDbTarget,
        confirmName: dropDbConfirm.trim(),
        forceDisconnect: dropDbForce,
      });
      const dropped = dropDbTarget;
      setDropDbTarget(null);
      setBannerSuccess(t('admin.dbDropped', { name: dropped }));
      await loadDatabases();
      notifyDatabasesChanged(activeConn.id);
    } catch (err) {
      setDropDbError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setDroppingDb(false);
    }
  };

  const handleCreateRole = async () => {
    if (!activeConn || !newRoleName.trim()) return;
    setCreatingRole(true);
    setCreateRoleError(null);
    try {
      await apiClient.createRole(activeConn.id, {
        name: newRoleName.trim(),
        password: newRolePassword || undefined,
        canLogin: newRoleCanLogin,
        isSuperuser: newRoleSuperuser,
        canCreateDb: newRoleCreateDb,
        canCreateRole: newRoleCreateRole,
        database: newRoleTargetDb.trim() || undefined,
      });
      const created = newRoleName.trim();
      setShowCreateRole(false);
      setNewRolePassword('');
      setBannerSuccess(t('admin.roleCreated', { name: created }));
      await loadRoles();
    } catch (err) {
      setCreateRoleError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setCreatingRole(false);
    }
  };

  const handleDropRole = async () => {
    if (!activeConn || !dropRoleTarget) return;
    setDroppingRole(true);
    setBannerError(null);
    try {
      await apiClient.dropRole(activeConn.id, {
        name: dropRoleTarget.name,
        database: selectedDb || undefined,
        isLogin: dropRoleTarget.isLogin,
      });
      const dropped = dropRoleTarget.name;
      setDropRoleTarget(null);
      setBannerSuccess(t('admin.roleDropped', { name: dropped }));
      await loadRoles();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setDroppingRole(false);
    }
  };

  const handleApplyPermission = async () => {
    if (!activeConn || !permSqlPreview) return;
    setApplyingPerm(true);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      await apiClient.applyPermission(activeConn.id, {
        database: selectedDb || undefined,
        action: permAction,
        targetKind: permTargetKind,
        schema: permSchema,
        table: permTargetKind === 'table' ? permTable : undefined,
        grantee: permGrantee.trim(),
        privileges: permPrivs,
        withGrantOption: permGrantOption,
      });
      setBannerSuccess(t('admin.permApplied'));
      await loadPermissions();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setApplyingPerm(false);
    }
  };

  const handleSignalSession = async (pid: number, kind: 'cancel' | 'terminate') => {
    if (!activeConn) return;
    const msg =
      kind === 'cancel'
        ? t('admin.confirmCancel', { pid })
        : t('admin.confirmTerminate', { pid });
    if (!window.confirm(msg)) return;

    setSignalBusyPid(pid);
    setBannerError(null);
    try {
      if (kind === 'cancel') {
        await apiClient.cancelBackendSession(activeConn.id, pid);
      } else {
        await apiClient.terminateBackendSession(activeConn.id, pid);
      }
      setBannerSuccess(t('admin.signalSent', { pid }));
      await loadActivity();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSignalBusyPid(null);
    }
  };

  if (!activeConn) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-slate-500 dark:text-slate-400">
        {t('admin.noConnection')}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-slate-50 dark:bg-slate-950">
      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('databases')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'databases'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            {t('admin.tabDatabases')}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('roles')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'roles'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {t('admin.tabRoles')}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('activity')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'activity'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            {t('admin.tabActivity')}
          </button>
        </div>

        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
          {activeConn.engine === 'postgres' ? 'PostgreSQL' : 'SQL Server'} • {activeConn.host}:
          {activeConn.port}
        </span>
      </div>

      {/* Banners */}
      {(bannerError || bannerSuccess) && (
        <div className="px-5 pt-3 space-y-2">
          {bannerError && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{bannerError}</span>
              </div>
              <button type="button" onClick={() => setBannerError(null)}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {bannerSuccess && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{bannerSuccess}</span>
              </div>
              <button type="button" onClick={() => setBannerSuccess(null)}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5">
        {/* =================== SUBTAB 1: DATABASES =================== */}
        {subTab === 'databases' && (
          <div className="mx-auto max-w-4xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                {t('admin.databasesTitle')}
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadDatabases()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingDbs ? 'animate-spin' : ''}`} />
                  {t('common.refresh')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNewDbName('');
                    setNewDbEncoding(isPg ? 'UTF8' : '');
                    setNewDbCollation('');
                    setNewDbOwner('');
                    setCreateDbError(null);
                    setShowCreateDb(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('admin.createDb')}
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">{t('admin.dbName')}</th>
                    <th className="px-4 py-2.5">{t('admin.roleType')}</th>
                    <th className="px-4 py-2.5 text-right">{t('admin.colActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {databases.map((db) => (
                    <tr key={db.name} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-mono font-medium text-slate-800 dark:text-slate-100">
                        <span className="inline-flex items-center gap-2">
                          <Database className="h-3.5 w-3.5 text-indigo-500" />
                          {db.name}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            db.isSystem
                              ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          }`}
                        >
                          {db.isSystem ? t('admin.dbSystemBadge') : t('admin.dbUserBadge')}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {!db.isSystem && (
                          <button
                            type="button"
                            onClick={() => {
                              setDropDbTarget(db.name);
                              setDropDbConfirm('');
                              setDropDbForce(false);
                              setDropDbError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3 w-3" />
                            {t('admin.dropDb')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* =================== SUBTAB 2: ROLES & PERMISSIONS =================== */}
        {subTab === 'roles' && (
          <div className="mx-auto max-w-6xl space-y-6">
            {/* Roles table */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                  <Users className="h-4 w-4 text-indigo-500" />
                  {t('admin.rolesTitle')}
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadRoles()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingRoles ? 'animate-spin' : ''}`} />
                    {t('common.refresh')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewRoleName('');
                      setNewRolePassword('');
                      setNewRoleCanLogin(true);
                      setNewRoleSuperuser(false);
                      setNewRoleCreateDb(false);
                      setNewRoleCreateRole(false);
                      setNewRoleTargetDb(selectedDb);
                      setCreateRoleError(null);
                      setShowCreateRole(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('admin.createRole')}
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2">{t('admin.roleName')}</th>
                      <th className="px-3 py-2">{t('admin.roleType')}</th>
                      <th className="px-3 py-2">{t('admin.roleAttributes')}</th>
                      <th className="px-3 py-2">{t('admin.roleMemberships')}</th>
                      <th className="px-3 py-2 text-right">{t('admin.colActions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {roles.map((r) => (
                      <tr key={r.name} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono font-medium">{r.name}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {r.roleType}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            {r.isLogin && (
                              <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                LOGIN
                              </span>
                            )}
                            {r.isSuperuser && (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                SUPERUSER
                              </span>
                            )}
                            {r.canCreateDb && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                CREATEDB
                              </span>
                            )}
                            {r.canCreateRole && (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                CREATEROLE
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {r.memberOf.join(', ') || '—'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => setDropRoleTarget(r)}
                            className="inline-flex items-center gap-1 rounded border border-rose-200 px-2 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3 w-3" />
                            {t('common.delete')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* GRANT / REVOKE Permissions */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                <Shield className="h-4 w-4 text-indigo-500" />
                {t('admin.permissionsTitle')}
              </h3>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t('transfer.database')}
                  </label>
                  <select
                    value={selectedDb}
                    onChange={(e) => setSelectedDb(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    {databases
                      .filter((d) => !d.isSystem)
                      .map((db) => (
                        <option key={db.name} value={db.name}>
                          {db.name}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t('admin.permAction')}
                  </label>
                  <select
                    value={permAction}
                    onChange={(e) => setPermAction(e.target.value as PermissionAction)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="grant">{t('admin.permGrant')}</option>
                    <option value="revoke">{t('admin.permRevoke')}</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t('admin.permTarget')}
                  </label>
                  <select
                    value={permTargetKind}
                    onChange={(e) => setPermTargetKind(e.target.value as PermissionTargetKind)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="table">{t('admin.permTargetTable')}</option>
                    <option value="schema">{t('admin.permTargetSchema')}</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t('transfer.schema')}
                  </label>
                  <select
                    value={permSchema}
                    onChange={(e) => setPermSchema(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    {schemas.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                {permTargetKind === 'table' ? (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t('transfer.table')}
                    </label>
                    <select
                      value={permTable}
                      onChange={(e) => setPermTable(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      {tables.map((tb) => (
                        <option key={tb.name} value={tb.name}>
                          {tb.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t('admin.permGrantee')}
                    </label>
                    <select
                      value={permGrantee}
                      onChange={(e) => setPermGrantee(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      {roles.map((r) => (
                        <option key={r.name} value={r.name}>
                          {r.name}
                        </option>
                      ))}
                      <option value="PUBLIC">PUBLIC</option>
                    </select>
                  </div>
                )}
              </div>

              {permTargetKind === 'table' && (
                <div className="mt-3 max-w-xs">
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t('admin.permGrantee')}
                  </label>
                  <select
                    value={permGrantee}
                    onChange={(e) => setPermGrantee(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    {roles.map((r) => (
                      <option key={r.name} value={r.name}>
                        {r.name}
                      </option>
                    ))}
                    <option value="PUBLIC">PUBLIC</option>
                  </select>
                </div>
              )}

              {/* Privileges checkboxes */}
              <div className="mt-4">
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  {t('admin.permPrivileges')}
                </label>
                <div className="flex flex-wrap gap-2">
                  {availablePrivileges.map((priv) => {
                    const checked = permPrivs.includes(priv);
                    return (
                      <label
                        key={priv}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-mono ${
                          checked
                            ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/50 dark:text-indigo-200'
                            : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setPermPrivs((prev) => [...prev, priv]);
                            } else {
                              setPermPrivs((prev) => prev.filter((x) => x !== priv));
                            }
                          }}
                          className="rounded accent-indigo-600"
                        />
                        <span>{priv}</span>
                      </label>
                    );
                  })}
                </div>
                {permAction === 'grant' && (
                  <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={permGrantOption}
                      onChange={(e) => setPermGrantOption(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    <span>{t('admin.permWithGrantOption')}</span>
                  </label>
                )}
              </div>

              {/* Live SQL Preview */}
              <div className="mt-4">
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  {t('admin.sqlPreview')}
                </label>
                <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-xs text-emerald-300 dark:border-slate-800">
                  {permSqlPreview || '-- ...'}
                </pre>
              </div>

              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  disabled={!permSqlPreview || applyingPerm}
                  onClick={() => void handleApplyPermission()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {applyingPerm ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5" />
                  )}
                  {t('admin.permApply')}
                </button>
              </div>

              {/* Current granted permissions list */}
              <div className="mt-6">
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {t('admin.permCurrentList')}
                  </h4>
                  {loadingPerms && <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />}
                </div>
                {permissions.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    {t('admin.permNoEntries')}
                  </div>
                ) : (
                  <div className="max-h-60 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs font-mono">
                      <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-1.5">{t('admin.permGrantee')}</th>
                          <th className="px-3 py-1.5">{t('admin.permTarget')}</th>
                          <th className="px-3 py-1.5">{t('admin.permPrivileges')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {permissions.map((p, idx) => (
                          <tr key={`${p.grantee}-${p.schema}-${p.objectName ?? ''}-${p.privilege}-${idx}`}>
                            <td className="px-3 py-1.5 font-medium">{p.grantee}</td>
                            <td className="px-3 py-1.5 text-slate-600 dark:text-slate-300">
                              {p.objectType} {p.schema}
                              {p.objectName ? `.${p.objectName}` : ''}
                            </td>
                            <td className="px-3 py-1.5 text-indigo-600 dark:text-indigo-300">
                              {p.privilege}
                              {p.isGrantable ? ' (GRANT OPT)' : ''}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* =================== SUBTAB 3: ACTIVITY MONITOR =================== */}
        {subTab === 'activity' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                <Activity className="h-4 w-4 text-indigo-500" />
                {t('admin.activityTitle')}
              </h3>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={activitySearch}
                    onChange={(e) => setActivitySearch(e.target.value)}
                    placeholder={t('common.search')}
                    className="rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={showIdle}
                    onChange={(e) => setShowIdle(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.showIdle')}</span>
                </label>

                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400">
                    {t('admin.autoRefresh')}:
                  </span>
                  <select
                    value={autoRefreshSec}
                    onChange={(e) => setAutoRefreshSec(Number(e.target.value))}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value={0}>{t('admin.refreshOff')}</option>
                    <option value={3}>3s</option>
                    <option value={5}>5s</option>
                    <option value={10}>10s</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => void loadActivity()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingActivity ? 'animate-spin' : ''}`} />
                  {t('common.refresh')}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
              {filteredActivity.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  {t('admin.noSessions')}
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2">{t('admin.colPid')}</th>
                      <th className="px-3 py-2">{t('admin.colUser')}</th>
                      <th className="px-3 py-2">{t('admin.colDb')}</th>
                      <th className="px-3 py-2">{t('admin.colState')}</th>
                      <th className="px-3 py-2">{t('admin.colWait')}</th>
                      <th className="px-3 py-2">{t('admin.colDuration')}</th>
                      <th className="px-3 py-2">{t('admin.colApp')}</th>
                      <th className="px-3 py-2">{t('admin.colQuery')}</th>
                      <th className="px-3 py-2 text-right">{t('admin.colActions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredActivity.map((s) => {
                      const isActive =
                        s.state.toLowerCase() === 'active' || s.state.toLowerCase() === 'running';
                      const busy = signalBusyPid === s.pid;
                      return (
                        <tr key={s.pid} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">
                            {s.pid}
                            {s.isCurrent && (
                              <span className="ml-1.5 rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                {t('admin.currentSessionBadge')}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono">{s.username}</td>
                          <td className="px-3 py-2 font-mono">{s.database}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                isActive
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                              }`}
                            >
                              {s.state}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {s.waitEvent ?? '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap">
                            {s.durationMs !== undefined && s.durationMs !== null
                              ? `${s.durationMs} ms`
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400 max-w-[140px] truncate">
                            {s.applicationName || s.clientAddr}
                          </td>
                          <td
                            title={s.query}
                            className="px-3 py-2 font-mono text-[11px] max-w-xs truncate text-slate-700 dark:text-slate-200"
                          >
                            {s.query || '—'}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={s.isCurrent || busy || !isPg}
                                title={
                                  !isPg
                                    ? t('admin.mssqlCancelUnsupported')
                                    : t('admin.cancelQueryBtn')
                                }
                                onClick={() => void handleSignalSession(s.pid, 'cancel')}
                                className="inline-flex items-center gap-1 rounded border border-amber-300 px-2 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-40 dark:border-amber-900/60 dark:text-amber-300 dark:hover:bg-amber-950/40"
                              >
                                <Square className="h-3 w-3" />
                                <span className="hidden xl:inline">{t('admin.cancelQueryBtn')}</span>
                              </button>
                              <button
                                type="button"
                                disabled={s.isCurrent || busy}
                                title={t('admin.terminateBtn')}
                                onClick={() => void handleSignalSession(s.pid, 'terminate')}
                                className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40"
                              >
                                <XOctagon className="h-3 w-3" />
                                <span className="hidden xl:inline">{t('admin.terminateBtn')}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </div>

      {/* =================== MODAL: CREATE DATABASE =================== */}
      {showCreateDb && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{t('admin.createDb')}</h3>
              <button type="button" onClick={() => setShowCreateDb(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">{t('admin.dbName')} *</label>
                <input
                  type="text"
                  value={newDbName}
                  onChange={(e) => setNewDbName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              {isPg && (
                <div>
                  <label className="mb-1 block font-medium">{t('admin.dbEncoding')}</label>
                  <input
                    type="text"
                    value={newDbEncoding}
                    onChange={(e) => setNewDbEncoding(e.target.value)}
                    placeholder="UTF8"
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium">{t('admin.dbCollation')}</label>
                <input
                  type="text"
                  value={newDbCollation}
                  onChange={(e) => setNewDbCollation(e.target.value)}
                  placeholder={isPg ? 'C.UTF-8' : 'Cyrillic_General_CI_AS'}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium">{t('admin.dbOwner')}</label>
                <input
                  type="text"
                  value={newDbOwner}
                  onChange={(e) => setNewDbOwner(e.target.value)}
                  placeholder={t('admin.dbOptionalPlaceholder')}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium">{t('admin.sqlPreview')}</label>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-300">
                  {createDbSql || '-- ...'}
                </pre>
              </div>

              {createDbError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                  {createDbError}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateDb(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!newDbName.trim() || creatingDb}
                onClick={() => void handleCreateDb()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {creatingDb && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('admin.createDb')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================== MODAL: DROP DATABASE (TYPE-NAME CONFIRM) =================== */}
      {dropDbTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-5 shadow-xl dark:border-rose-900/60 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-300">
                <AlertTriangle className="h-4 w-4" />
                {t('admin.dropDbTitle', { name: dropDbTarget })}
              </h3>
              <button type="button" onClick={() => setDropDbTarget(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">
              {t('admin.dropDbWarning')}
            </p>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">
                  {t('admin.dropDbConfirmLabel')}{' '}
                  <code className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                    {dropDbTarget}
                  </code>
                </label>
                <input
                  type="text"
                  value={dropDbConfirm}
                  onChange={(e) => setDropDbConfirm(e.target.value)}
                  placeholder={dropDbTarget}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={dropDbForce}
                  onChange={(e) => setDropDbForce(e.target.checked)}
                  className="rounded accent-rose-600"
                />
                <span>{t('admin.dropDbForce')}</span>
              </label>

              <div>
                <label className="mb-1 block font-medium">{t('admin.sqlPreview')}</label>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-rose-300">
                  {dropDbSql || '-- ...'}
                </pre>
              </div>

              {dropDbError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                  {dropDbError}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDropDbTarget(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={dropDbConfirm.trim() !== dropDbTarget || droppingDb}
                onClick={() => void handleDropDb()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-40"
              >
                {droppingDb && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('admin.dropDb')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================== MODAL: CREATE ROLE / LOGIN =================== */}
      {showCreateRole && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{t('admin.createRole')}</h3>
              <button type="button" onClick={() => setShowCreateRole(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">{t('admin.roleName')} *</label>
                <input
                  type="text"
                  value={newRoleName}
                  onChange={(e) => setNewRoleName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium">{t('admin.rolePassword')}</label>
                <input
                  type="password"
                  value={newRolePassword}
                  onChange={(e) => setNewRolePassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div className="space-y-1.5 pt-1">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newRoleCanLogin}
                    onChange={(e) => setNewRoleCanLogin(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.roleCanLogin')}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newRoleSuperuser}
                    onChange={(e) => setNewRoleSuperuser(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.roleSuperuser')}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newRoleCreateDb}
                    onChange={(e) => setNewRoleCreateDb(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.roleCreateDb')}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newRoleCreateRole}
                    onChange={(e) => setNewRoleCreateRole(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.roleCreateRole')}</span>
                </label>
              </div>

              {!isPg && (
                <div>
                  <label className="mb-1 block font-medium">{t('admin.roleTargetDb')}</label>
                  <input
                    type="text"
                    value={newRoleTargetDb}
                    onChange={(e) => setNewRoleTargetDb(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium">{t('admin.sqlPreview')}</label>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-300">
                  {createRoleSql || '-- ...'}
                </pre>
              </div>

              {createRoleError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                  {createRoleError}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateRole(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!newRoleName.trim() || creatingRole}
                onClick={() => void handleCreateRole()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {creatingRole && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('admin.createRole')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================== MODAL: DROP ROLE =================== */}
      {dropRoleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-5 shadow-xl dark:border-rose-900/60 dark:bg-slate-900">
            <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-300">
              {t('admin.dropRole')}
            </h3>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              {t('admin.dropRoleConfirm', { name: dropRoleTarget.name })}
            </p>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-rose-300">
              {dropRoleSql || '-- ...'}
            </pre>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDropRoleTarget(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={droppingRole}
                onClick={() => void handleDropRole()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {droppingRole && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('common.delete')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
