import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Square,
  Trash2,
  Users,
  Wand2,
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
import {
  applyRangeSelection,
  canDeleteRole,
  canDropDatabase,
  canSignalSession,
  computeFacetCounts,
  filterItems,
  getHeaderCheckboxState,
  getRoleAttributeKeys,
  getRoleAttributeWeight,
  naturalCompare,
  pruneSelection,
  roleHasDbCreator,
  setsEqual,
  sortItems,
  toggleSelectAllVisible,
  toggleSort,
  type FilterSelections,
  type SortState,
} from '../utils/adminTable';
import { AdminToolbar, type FilterSection } from './admin/AdminToolbar';
import { BulkActionBar } from './admin/BulkActionBar';
import {
  BulkConfirmModal,
  type BulkConfirmItem,
  type BulkExecutionReport,
} from './admin/BulkConfirmModal';
import { BulkCreateRolesModal } from './admin/BulkCreateRolesModal';
import { ResetPasswordModal } from './admin/ResetPasswordModal';
import { IndeterminateCheckbox, SortableTableHeader } from './admin/SortableTableHeader';
import { CreateDatabaseModal, DropDatabaseModal } from './DatabaseModals';
import { StudentSetupModal } from './StudentSetupModal';

type AdminSubTab = 'databases' | 'roles' | 'activity';
type DbSortKey = 'name' | 'owner' | 'type';
type RoleSortKey = 'name' | 'roleType' | 'attributes' | 'membership';
type ActivitySortKey = 'pid' | 'username' | 'database' | 'state' | 'durationMs';

const NO_OWNER_VALUE = '__no_owner__';
const NO_MEMBERSHIP_VALUE = '__no_membership__';

const PG_TABLE_PRIVS = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'ALL PRIVILEGES',
];
const PG_SCHEMA_PRIVS = ['USAGE', 'CREATE', 'ALL PRIVILEGES'];
const MSSQL_TABLE_PRIVS = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'ALTER',
  'REFERENCES',
  'CONTROL',
];
const MSSQL_SCHEMA_PRIVS = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'EXECUTE',
  'ALTER',
  'CONTROL',
];

export const AdminPanel: React.FC = () => {
  const {
    locale,
    connections,
    activeConnectionId,
    adminTarget,
    capabilitiesByConn,
    notifyDatabasesChanged,
    loadCapabilities,
    setActiveTab,
  } = useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const activeConn =
    connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;

  const caps = activeConn ? capabilitiesByConn[activeConn.id] : undefined;
  const canViewDatabasesTab = Boolean(
    caps && (caps.isAdmin || caps.canCreateDb || caps.canDropAnyDb),
  );
  const canViewRolesTab = Boolean(caps && (caps.isAdmin || caps.canManageRoles));
  const canViewActivityTab = Boolean(caps && (caps.isAdmin || caps.canViewActivity));

  const [subTab, setSubTab] = useState<AdminSubTab>('databases');
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // --- Databases state ---
  const [databases, setDatabases] = useState<DatabaseInfo[]>([]);
  const [loadingDbs, setLoadingDbs] = useState(false);
  const [dbSearch, setDbSearch] = useState('');
  const [dbFilters, setDbFilters] = useState<FilterSelections>({});
  const [dbSort, setDbSort] = useState<SortState<DbSortKey> | null>({
    key: 'name',
    direction: 'asc',
  });
  const [selectedDbs, setSelectedDbs] = useState<Set<string>>(() => new Set());
  const [lastClickedDb, setLastClickedDb] = useState<string | null>(null);
  const [bulkDropDbItems, setBulkDropDbItems] = useState<BulkConfirmItem[] | null>(null);
  const [bulkDropDbForce, setBulkDropDbForce] = useState(false);

  // Reusable Create / Drop DB Modals
  const [showCreateDb, setShowCreateDb] = useState(false);
  const [dropDbTarget, setDropDbTarget] = useState<string | null>(null);

  // Bulk Student Setup Modal
  const [showStudentSetup, setShowStudentSetup] = useState(false);
  const [studentSetupInitialLogins, setStudentSetupInitialLogins] = useState<
    string[] | undefined
  >(undefined);

  // Bulk Group Account Creation & Password Reset Modals
  const [showBulkCreateRoles, setShowBulkCreateRoles] = useState(false);
  const [resetPwdTarget, setResetPwdTarget] = useState<{
    logins: string[];
    isPrivileged: boolean;
  } | null>(null);

  // --- Roles & Permissions state ---
  const [selectedDb, setSelectedDb] = useState<string>(activeConn?.database ?? '');
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [loadingRoles, setLoadingRoles] = useState(false);
  const [roleSearch, setRoleSearch] = useState('');
  const [roleFilters, setRoleFilters] = useState<FilterSelections>({});
  const [roleSort, setRoleSort] = useState<SortState<RoleSortKey> | null>({
    key: 'name',
    direction: 'asc',
  });
  const [selectedRoles, setSelectedRoles] = useState<Set<string>>(() => new Set());
  const [lastClickedRole, setLastClickedRole] = useState<string | null>(null);
  const [bulkDropRoleItems, setBulkDropRoleItems] = useState<BulkConfirmItem[] | null>(null);

  // Create Role Modal
  const [showCreateRole, setShowCreateRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRolePassword, setNewRolePassword] = useState('');
  const [newRoleCanLogin, setNewRoleCanLogin] = useState(true);
  const [newRoleSuperuser, setNewRoleSuperuser] = useState(false);
  const [newRoleCreateDb, setNewRoleCreateDb] = useState(false);
  const [newRoleDbCreator, setNewRoleDbCreator] = useState(false);
  const [newRoleDenyViewAnyDb, setNewRoleDenyViewAnyDb] = useState(false);
  const [newRoleAddToStudentRole, setNewRoleAddToStudentRole] = useState(false);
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
  const [activityFilters, setActivityFilters] = useState<FilterSelections>({});
  const [activitySort, setActivitySort] = useState<SortState<ActivitySortKey> | null>({
    key: 'durationMs',
    direction: 'desc',
  });
  const [selectedPids, setSelectedPids] = useState<Set<number>>(() => new Set());
  const [lastClickedPid, setLastClickedPid] = useState<number | null>(null);
  const [bulkSignalModal, setBulkSignalModal] = useState<{
    kind: 'cancel' | 'terminate';
    items: BulkConfirmItem[];
  } | null>(null);
  const [signalBusyPid, setSignalBusyPid] = useState<number | null>(null);

  const isPg = activeConn?.engine === 'postgres';

  // --- Data loaders ---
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

  // Auto-clear banners after 5 seconds so notifications never stick
  useEffect(() => {
    if (!bannerSuccess && !bannerError) return;
    const timer = window.setTimeout(() => {
      setBannerSuccess(null);
      setBannerError(null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [bannerSuccess, bannerError]);

  // Clear banners when switching subtabs
  useEffect(() => {
    setBannerError(null);
    setBannerSuccess(null);
  }, [subTab]);

  // Ensure selected subtab is allowed by current capabilities
  useEffect(() => {
    if (!caps) return;
    const allowed: AdminSubTab[] = [];
    if (canViewDatabasesTab) allowed.push('databases');
    if (canViewRolesTab) allowed.push('roles');
    if (canViewActivityTab) allowed.push('activity');
    if (allowed.length === 0) {
      setActiveTab('sql');
      return;
    }
    if (!allowed.includes(subTab)) {
      setSubTab(allowed[0]);
    }
  }, [caps, canViewDatabasesTab, canViewRolesTab, canViewActivityTab, subTab, setActiveTab]);

  const studentRoleExists = useMemo(
    () =>
      !isPg &&
      roles.some(
        (r) =>
          !r.isLogin &&
          r.roleType.toUpperCase() === 'SERVER_ROLE' &&
          r.name.toLowerCase() === 'student_role',
      ),
    [isPg, roles],
  );

  // Sync active connection defaults & clear stale selections
  useEffect(() => {
    if (!activeConn) return;
    setSelectedDb(activeConn.database || '');
    setBannerError(null);
    setBannerSuccess(null);
    setSelectedDbs(new Set());
    setSelectedRoles(new Set());
    setSelectedPids(new Set());
    setLastClickedDb(null);
    setLastClickedRole(null);
    setLastClickedPid(null);
    void loadDatabases();
  }, [activeConn, loadDatabases]);

  // Handle jump target from ObjectExplorer
  useEffect(() => {
    if (!adminTarget) return;
    if (
      (adminTarget.subTab === 'databases' && canViewDatabasesTab) ||
      (adminTarget.subTab === 'roles' && canViewRolesTab) ||
      (adminTarget.subTab === 'activity' && canViewActivityTab)
    ) {
      setSubTab(adminTarget.subTab);
    }
    if (adminTarget.database) setSelectedDb(adminTarget.database);
    if (adminTarget.modal === 'createDb' && (caps?.isAdmin || caps?.canCreateDb)) {
      setShowCreateDb(true);
    } else if (adminTarget.modal === 'dropDb' && adminTarget.targetDb) {
      setDropDbTarget(adminTarget.targetDb);
    }
  }, [
    adminTarget,
    canViewDatabasesTab,
    canViewRolesTab,
    canViewActivityTab,
    caps?.isAdmin,
    caps?.canCreateDb,
  ]);

  // Load tab data when switching sub-tabs
  useEffect(() => {
    if (!activeConn) return;
    if (subTab === 'databases' && canViewDatabasesTab) {
      void loadDatabases();
    } else if (subTab === 'roles' && canViewRolesTab) {
      void loadRoles();
    } else if (subTab === 'activity' && canViewActivityTab) {
      void loadActivity();
    }
  }, [
    subTab,
    activeConn,
    canViewDatabasesTab,
    canViewRolesTab,
    canViewActivityTab,
    loadDatabases,
    loadRoles,
    loadActivity,
  ]);

  // Auto-refresh Activity Monitor
  useEffect(() => {
    if (subTab !== 'activity' || !canViewActivityTab || autoRefreshSec <= 0 || !activeConn) return;
    const timer = window.setInterval(() => {
      void loadActivity();
    }, autoRefreshSec * 1000);
    return () => window.clearInterval(timer);
  }, [subTab, canViewActivityTab, autoRefreshSec, activeConn, loadActivity]);

  // Load schemas & tables for Permissions editor
  useEffect(() => {
    if (!activeConn || subTab !== 'roles' || !canViewRolesTab || !selectedDb) return;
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
  }, [activeConn, subTab, canViewRolesTab, selectedDb, isPg]);

  useEffect(() => {
    if (!activeConn || subTab !== 'roles' || !canViewRolesTab || !selectedDb || !permSchema) return;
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
  }, [activeConn, subTab, canViewRolesTab, selectedDb, permSchema]);

  useEffect(() => {
    if (subTab === 'roles' && canViewRolesTab && activeConn) {
      void loadPermissions();
    }
  }, [subTab, canViewRolesTab, activeConn, loadPermissions]);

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
        isDbCreator: !isPg ? newRoleDbCreator : false,
        denyViewAnyDb: !isPg ? newRoleDenyViewAnyDb : false,
        addToRole: !isPg && newRoleAddToStudentRole ? 'student_role' : undefined,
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
    isPg,
    showCreateRole,
    newRoleName,
    newRolePassword,
    newRoleCanLogin,
    newRoleSuperuser,
    newRoleCreateDb,
    newRoleDbCreator,
    newRoleDenyViewAnyDb,
    newRoleAddToStudentRole,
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

  useEffect(() => {
    setPermPrivs((prev) => {
      const valid = prev.filter((p) => availablePrivileges.includes(p));
      return valid.length > 0 ? valid : [availablePrivileges[0]];
    });
  }, [availablePrivileges]);

  // =========================================================================
  // SUBTAB 1: Databases — Filter, Sort & Selection
  // =========================================================================
  const dbSearchFields = useCallback(
    (db: DatabaseInfo) => [db.name, db.ownerName],
    [],
  );

  const dbFilterValues = useCallback((db: DatabaseInfo, sectionId: string): string[] => {
    if (sectionId === 'type') return [db.isSystem ? 'system' : 'user'];
    if (sectionId === 'owner') {
      const owner = db.ownerName?.trim();
      return [owner || NO_OWNER_VALUE];
    }
    if (sectionId === 'access') {
      const values: string[] = [];
      if (db.hasAccess) values.push('accessible');
      if (db.isOwner) values.push('owned');
      return values;
    }
    return [];
  }, []);

  const dbFilterSections = useMemo<FilterSection[]>(() => {
    const typeCounts = computeFacetCounts(
      databases,
      dbSearch,
      dbFilters,
      'type',
      dbSearchFields,
      dbFilterValues,
    );
    const ownerCounts = computeFacetCounts(
      databases,
      dbSearch,
      dbFilters,
      'owner',
      dbSearchFields,
      dbFilterValues,
    );
    const accessCounts = computeFacetCounts(
      databases,
      dbSearch,
      dbFilters,
      'access',
      dbSearchFields,
      dbFilterValues,
    );

    const uniqueOwners = Array.from(
      new Set(databases.map((d) => d.ownerName?.trim() || NO_OWNER_VALUE)),
    ).sort((a, b) => {
      if (a === NO_OWNER_VALUE) return 1;
      if (b === NO_OWNER_VALUE) return -1;
      return naturalCompare(a, b);
    });

    const sections: FilterSection[] = [
      {
        id: 'type',
        title: t('admin.filterSectionType'),
        options: [
          { value: 'user', label: t('admin.dbUserBadge'), count: typeCounts.get('user') ?? 0 },
          {
            value: 'system',
            label: t('admin.dbSystemBadge'),
            count: typeCounts.get('system') ?? 0,
          },
        ],
      },
      {
        id: 'owner',
        title: t('admin.filterSectionOwner'),
        options: uniqueOwners.map((owner) => ({
          value: owner,
          label: owner === NO_OWNER_VALUE ? t('admin.filterUnknownOwner') : owner,
          count: ownerCounts.get(owner) ?? 0,
        })),
      },
      {
        id: 'access',
        title: t('admin.filterSectionAccess'),
        options: [
          {
            value: 'accessible',
            label: t('admin.filterAccessAccessible'),
            count: accessCounts.get('accessible') ?? 0,
          },
          {
            value: 'owned',
            label: t('admin.filterAccessOwned'),
            count: accessCounts.get('owned') ?? 0,
          },
        ],
      },
    ];
    return sections;
  }, [databases, dbSearch, dbFilters, dbSearchFields, dbFilterValues, t]);

  const visibleDatabases = useMemo(() => {
    const filtered = filterItems(databases, dbSearch, dbFilters, dbSearchFields, dbFilterValues);
    return sortItems(filtered, dbSort, (db, key) => {
      if (key === 'name') return db.name;
      if (key === 'owner') return db.ownerName ?? null;
      return db.isSystem ? t('admin.dbSystemBadge') : t('admin.dbUserBadge');
    });
  }, [databases, dbSearch, dbFilters, dbSort, dbSearchFields, dbFilterValues, t]);

  const visibleDbOrderedKeys = useMemo(
    () => visibleDatabases.map((d) => d.name),
    [visibleDatabases],
  );
  const visibleDbSelectableKeys = useMemo(
    () => visibleDatabases.filter((d) => canDropDatabase(d, caps)).map((d) => d.name),
    [visibleDatabases, caps],
  );
  const visibleDbSelectableSet = useMemo(
    () => new Set(visibleDbSelectableKeys),
    [visibleDbSelectableKeys],
  );

  // Auto-prune DB selection when search/filters/data change
  useEffect(() => {
    setSelectedDbs((prev) => {
      const next = pruneSelection(prev, visibleDbSelectableKeys);
      return setsEqual(prev, next) ? prev : next;
    });
  }, [visibleDbSelectableKeys]);

  const dbHeaderCheck = useMemo(
    () => getHeaderCheckboxState(selectedDbs, visibleDbSelectableKeys),
    [selectedDbs, visibleDbSelectableKeys],
  );

  const handleDbRowCheck = (dbName: string, shiftKey: boolean) => {
    const { nextSelected, nextLastClicked } = applyRangeSelection({
      orderedKeys: visibleDbOrderedKeys,
      selectableSet: visibleDbSelectableSet,
      currentSelected: selectedDbs,
      clickedKey: dbName,
      lastClickedKey: lastClickedDb,
      shiftKey,
    });
    setSelectedDbs(nextSelected);
    setLastClickedDb(nextLastClicked);
  };

  // =========================================================================
  // SUBTAB 2: Roles — Filter, Sort & Selection
  // =========================================================================
  const roleSearchFields = useCallback(
    (r: RoleInfo) => [
      r.name,
      r.roleType,
      ...r.memberOf,
      r.isLogin ? 'LOGIN' : '',
      r.isSuperuser ? (isPg ? 'SUPERUSER' : 'sysadmin') : '',
      roleHasDbCreator(r) ? 'dbcreator' : '',
      r.canCreateDb ? (isPg ? 'CREATEDB' : 'CREATE ANY DB') : '',
      r.canCreateRole ? (isPg ? 'CREATEROLE' : 'securityadmin') : '',
      !canDeleteRole(r) ? t('admin.protectedBadge') : '',
    ],
    [isPg, t],
  );

  const roleFilterValues = useCallback((r: RoleInfo, sectionId: string): string[] => {
    if (sectionId === 'roleType') return [r.roleType || 'ROLE'];
    if (sectionId === 'attr') return getRoleAttributeKeys(r);
    if (sectionId === 'membership') {
      return r.memberOf.length > 0 ? r.memberOf : [NO_MEMBERSHIP_VALUE];
    }
    return [];
  }, []);

  const roleFilterSections = useMemo<FilterSection[]>(() => {
    const typeCounts = computeFacetCounts(
      roles,
      roleSearch,
      roleFilters,
      'roleType',
      roleSearchFields,
      roleFilterValues,
    );
    const attrCounts = computeFacetCounts(
      roles,
      roleSearch,
      roleFilters,
      'attr',
      roleSearchFields,
      roleFilterValues,
    );
    const memberCounts = computeFacetCounts(
      roles,
      roleSearch,
      roleFilters,
      'membership',
      roleSearchFields,
      roleFilterValues,
    );

    const uniqueTypes = Array.from(new Set(roles.map((r) => r.roleType || 'ROLE'))).sort(
      naturalCompare,
    );
    const membershipSet = new Set<string>();
    let hasNoMembership = false;
    for (const r of roles) {
      if (r.memberOf.length === 0) {
        hasNoMembership = true;
      } else {
        for (const m of r.memberOf) membershipSet.add(m);
      }
    }
    const uniqueMemberships = Array.from(membershipSet).sort(naturalCompare);
    if (hasNoMembership) uniqueMemberships.push(NO_MEMBERSHIP_VALUE);

    return [
      {
        id: 'roleType',
        title: t('admin.filterSectionType'),
        options: uniqueTypes.map((rt) => ({
          value: rt,
          label: rt,
          count: typeCounts.get(rt) ?? 0,
        })),
      },
      {
        id: 'attr',
        title: t('admin.filterSectionAttributes'),
        options: [
          { value: 'login', label: t('admin.filterAttrLogin'), count: attrCounts.get('login') ?? 0 },
          {
            value: 'superuser',
            label: t('admin.filterAttrSuperuser'),
            count: attrCounts.get('superuser') ?? 0,
          },
          {
            value: 'dbcreator',
            label: t('admin.filterAttrDbCreator'),
            count: attrCounts.get('dbcreator') ?? 0,
          },
          {
            value: 'createdb',
            label: t('admin.filterAttrCreateDb'),
            count: attrCounts.get('createdb') ?? 0,
          },
          {
            value: 'createrole',
            label: t('admin.filterAttrCreateRole'),
            count: attrCounts.get('createrole') ?? 0,
          },
          {
            value: 'protected',
            label: t('admin.filterAttrProtected'),
            count: attrCounts.get('protected') ?? 0,
          },
          {
            value: 'deletable',
            label: t('admin.filterAttrDeletable'),
            count: attrCounts.get('deletable') ?? 0,
          },
        ],
      },
      {
        id: 'membership',
        title: t('admin.filterSectionMembership'),
        options: uniqueMemberships.map((m) => ({
          value: m,
          label: m === NO_MEMBERSHIP_VALUE ? t('admin.filterNoMembership') : m,
          count: memberCounts.get(m) ?? 0,
        })),
      },
    ];
  }, [roles, roleSearch, roleFilters, roleSearchFields, roleFilterValues, t]);

  const visibleRoles = useMemo(() => {
    const filtered = filterItems(roles, roleSearch, roleFilters, roleSearchFields, roleFilterValues);
    return sortItems(filtered, roleSort, (r, key) => {
      if (key === 'name') return r.name;
      if (key === 'roleType') return r.roleType;
      if (key === 'attributes') return getRoleAttributeWeight(r);
      return r.memberOf.length > 0 ? r.memberOf.join(', ') : null;
    });
  }, [roles, roleSearch, roleFilters, roleSort, roleSearchFields, roleFilterValues]);

  const visibleRoleOrderedKeys = useMemo(() => visibleRoles.map((r) => r.name), [visibleRoles]);
  const visibleRoleSelectableKeys = useMemo(
    () => visibleRoles.filter(canDeleteRole).map((r) => r.name),
    [visibleRoles],
  );
  const visibleRoleSelectableSet = useMemo(
    () => new Set(visibleRoleSelectableKeys),
    [visibleRoleSelectableKeys],
  );

  // Auto-prune role selection when search/filters/data change
  useEffect(() => {
    setSelectedRoles((prev) => {
      const next = pruneSelection(prev, visibleRoleSelectableKeys);
      return setsEqual(prev, next) ? prev : next;
    });
  }, [visibleRoleSelectableKeys]);

  const roleHeaderCheck = useMemo(
    () => getHeaderCheckboxState(selectedRoles, visibleRoleSelectableKeys),
    [selectedRoles, visibleRoleSelectableKeys],
  );

  const selectedLoginNamesForWizard = useMemo(
    () =>
      roles
        .filter((r) => selectedRoles.has(r.name) && r.isLogin)
        .map((r) => r.name),
    [roles, selectedRoles],
  );

  const handleRoleRowCheck = (roleName: string, shiftKey: boolean) => {
    const { nextSelected, nextLastClicked } = applyRangeSelection({
      orderedKeys: visibleRoleOrderedKeys,
      selectableSet: visibleRoleSelectableSet,
      currentSelected: selectedRoles,
      clickedKey: roleName,
      lastClickedKey: lastClickedRole,
      shiftKey,
    });
    setSelectedRoles(nextSelected);
    setLastClickedRole(nextLastClicked);
  };

  // =========================================================================
  // SUBTAB 3: Activity Monitor — Filter, Sort & Selection
  // =========================================================================
  const sessionsAfterIdleToggle = useMemo(() => {
    if (showIdle) return sessions;
    return sessions.filter((s) => {
      const stateLower = s.state.toLowerCase();
      return stateLower !== 'idle' && stateLower !== 'sleeping';
    });
  }, [sessions, showIdle]);

  const activitySearchFields = useCallback(
    (s: ActivitySession) => [
      s.pid,
      s.username,
      s.database,
      s.query,
      s.applicationName,
      s.clientAddr,
      s.state,
    ],
    [],
  );

  const activityFilterValues = useCallback((s: ActivitySession, sectionId: string): string[] => {
    if (sectionId === 'state') return [s.state || 'unknown'];
    if (sectionId === 'user') return [s.username || '—'];
    if (sectionId === 'database') return [s.database || '—'];
    return [];
  }, []);

  const activityFilterSections = useMemo<FilterSection[]>(() => {
    const stateCounts = computeFacetCounts(
      sessionsAfterIdleToggle,
      activitySearch,
      activityFilters,
      'state',
      activitySearchFields,
      activityFilterValues,
    );
    const userCounts = computeFacetCounts(
      sessionsAfterIdleToggle,
      activitySearch,
      activityFilters,
      'user',
      activitySearchFields,
      activityFilterValues,
    );
    const dbCounts = computeFacetCounts(
      sessionsAfterIdleToggle,
      activitySearch,
      activityFilters,
      'database',
      activitySearchFields,
      activityFilterValues,
    );

    const uniqueStates = Array.from(
      new Set(sessionsAfterIdleToggle.map((s) => s.state || 'unknown')),
    ).sort(naturalCompare);
    const uniqueUsers = Array.from(
      new Set(sessionsAfterIdleToggle.map((s) => s.username || '—')),
    ).sort(naturalCompare);
    const uniqueDbs = Array.from(
      new Set(sessionsAfterIdleToggle.map((s) => s.database || '—')),
    ).sort(naturalCompare);

    return [
      {
        id: 'state',
        title: t('admin.filterSectionState'),
        options: uniqueStates.map((st) => ({
          value: st,
          label: st,
          count: stateCounts.get(st) ?? 0,
        })),
      },
      {
        id: 'user',
        title: t('admin.filterSectionUser'),
        options: uniqueUsers.map((u) => ({
          value: u,
          label: u,
          count: userCounts.get(u) ?? 0,
        })),
      },
      {
        id: 'database',
        title: t('admin.filterSectionDatabase'),
        options: uniqueDbs.map((d) => ({
          value: d,
          label: d,
          count: dbCounts.get(d) ?? 0,
        })),
      },
    ];
  }, [
    sessionsAfterIdleToggle,
    activitySearch,
    activityFilters,
    activitySearchFields,
    activityFilterValues,
    t,
  ]);

  const visibleActivity = useMemo(() => {
    const filtered = filterItems(
      sessionsAfterIdleToggle,
      activitySearch,
      activityFilters,
      activitySearchFields,
      activityFilterValues,
    );
    return sortItems(filtered, activitySort, (s, key) => {
      if (key === 'pid') return s.pid;
      if (key === 'username') return s.username;
      if (key === 'database') return s.database;
      if (key === 'state') return s.state;
      return s.durationMs ?? null;
    });
  }, [
    sessionsAfterIdleToggle,
    activitySearch,
    activityFilters,
    activitySort,
    activitySearchFields,
    activityFilterValues,
  ]);

  const visiblePidOrderedKeys = useMemo(() => visibleActivity.map((s) => s.pid), [visibleActivity]);
  const visiblePidSelectableKeys = useMemo(
    () => visibleActivity.filter(canSignalSession).map((s) => s.pid),
    [visibleActivity],
  );
  const visiblePidSelectableSet = useMemo(
    () => new Set(visiblePidSelectableKeys),
    [visiblePidSelectableKeys],
  );

  // Preserve selection across auto-refresh only for still-visible non-current PIDs
  useEffect(() => {
    setSelectedPids((prev) => {
      const next = pruneSelection(prev, visiblePidSelectableKeys);
      return setsEqual(prev, next) ? prev : next;
    });
  }, [visiblePidSelectableKeys]);

  const activityHeaderCheck = useMemo(
    () => getHeaderCheckboxState(selectedPids, visiblePidSelectableKeys),
    [selectedPids, visiblePidSelectableKeys],
  );

  const handleActivityRowCheck = (pid: number, shiftKey: boolean) => {
    const { nextSelected, nextLastClicked } = applyRangeSelection({
      orderedKeys: visiblePidOrderedKeys,
      selectableSet: visiblePidSelectableSet,
      currentSelected: selectedPids,
      clickedKey: pid,
      lastClickedKey: lastClickedPid,
      shiftKey,
    });
    setSelectedPids(nextSelected);
    setLastClickedPid(nextLastClicked);
  };

  // --- Single & Bulk Action handlers ---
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
        isDbCreator: !isPg ? newRoleDbCreator : false,
        denyViewAnyDb: !isPg ? newRoleDenyViewAnyDb : false,
        addToRole: !isPg && newRoleAddToStudentRole ? 'student_role' : undefined,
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

  const openBulkDropDatabasesModal = () => {
    const items: BulkConfirmItem[] = visibleDatabases
      .filter((db) => selectedDbs.has(db.name) && canDropDatabase(db, caps))
      .map((db) => ({
        key: db.name,
        label: db.name,
        meta: db.ownerName || '—',
      }));
    if (items.length === 0) return;
    setBulkDropDbForce(false);
    setBulkDropDbItems(items);
  };

  const executeBulkDropDatabases = async (
    items: BulkConfirmItem[],
    onProgress: (done: number, total: number, currentLabel: string) => void,
  ): Promise<BulkExecutionReport> => {
    if (!activeConn) return { succeededKeys: [], errors: [] };
    const succeededKeys: string[] = [];
    const errors: BulkExecutionReport['errors'] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      onProgress(i, items.length, item.label);
      try {
        await apiClient.dropDatabase(activeConn.id, {
          name: item.key,
          confirmName: item.key,
          forceDisconnect: bulkDropDbForce,
        });
        succeededKeys.push(item.key);
      } catch (err) {
        errors.push({
          key: item.key,
          label: item.label,
          error: err instanceof Error ? err.message : t('common.error'),
        });
      }
      onProgress(i + 1, items.length, item.label);
    }

    // Remove succeeded keys, leave failed items selected
    setSelectedDbs((prev) => {
      const next = new Set(prev);
      for (const k of succeededKeys) next.delete(k);
      return next;
    });

    // Single refresh for AdminPanel, ObjectExplorer, and capabilities
    await loadDatabases();
    notifyDatabasesChanged(activeConn.id);

    setBannerSuccess(
      t('admin.bulkDropDbDone', { ok: succeededKeys.length, fail: errors.length }),
    );
    return { succeededKeys, errors };
  };

  const openBulkDropRolesModal = () => {
    const items: BulkConfirmItem[] = visibleRoles
      .filter((r) => selectedRoles.has(r.name) && canDeleteRole(r))
      .map((r) => ({
        key: r.name,
        label: r.name,
        meta: r.roleType,
      }));
    if (items.length === 0) return;
    setBulkDropRoleItems(items);
  };

  const executeBulkDropRoles = async (
    items: BulkConfirmItem[],
    onProgress: (done: number, total: number, currentLabel: string) => void,
  ): Promise<BulkExecutionReport> => {
    if (!activeConn) return { succeededKeys: [], errors: [] };
    const succeededKeys: string[] = [];
    const errors: BulkExecutionReport['errors'] = [];
    const roleMap = new Map(roles.map((r) => [r.name, r]));

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const role = roleMap.get(item.key);
      onProgress(i, items.length, item.label);
      try {
        await apiClient.dropRole(activeConn.id, {
          name: item.key,
          database: selectedDb || undefined,
          isLogin: role?.isLogin ?? true,
        });
        succeededKeys.push(item.key);
      } catch (err) {
        errors.push({
          key: item.key,
          label: item.label,
          error: err instanceof Error ? err.message : t('common.error'),
        });
      }
      onProgress(i + 1, items.length, item.label);
    }

    setSelectedRoles((prev) => {
      const next = new Set(prev);
      for (const k of succeededKeys) next.delete(k);
      return next;
    });

    await loadRoles();
    setBannerSuccess(
      t('admin.bulkDropRoleDone', { ok: succeededKeys.length, fail: errors.length }),
    );
    return { succeededKeys, errors };
  };

  const openBulkSignalModal = (kind: 'cancel' | 'terminate') => {
    const items: BulkConfirmItem[] = visibleActivity
      .filter((s) => selectedPids.has(s.pid) && canSignalSession(s))
      .map((s) => ({
        key: String(s.pid),
        label: `PID ${s.pid} (${s.username || '—'})`,
        meta: s.database || s.state,
      }));
    if (items.length === 0) return;
    setBulkSignalModal({ kind, items });
  };

  const executeBulkSignal = async (
    kind: 'cancel' | 'terminate',
    items: BulkConfirmItem[],
    onProgress: (done: number, total: number, currentLabel: string) => void,
  ): Promise<BulkExecutionReport> => {
    if (!activeConn) return { succeededKeys: [], errors: [] };
    const succeededKeys: string[] = [];
    const errors: BulkExecutionReport['errors'] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const pid = Number(item.key);
      onProgress(i, items.length, item.label);
      try {
        if (kind === 'cancel') {
          await apiClient.cancelBackendSession(activeConn.id, pid);
        } else {
          await apiClient.terminateBackendSession(activeConn.id, pid);
        }
        succeededKeys.push(item.key);
      } catch (err) {
        errors.push({
          key: item.key,
          label: item.label,
          error: err instanceof Error ? err.message : t('common.error'),
        });
      }
      onProgress(i + 1, items.length, item.label);
    }

    setSelectedPids((prev) => {
      const next = new Set(prev);
      for (const k of succeededKeys) next.delete(Number(k));
      return next;
    });

    await loadActivity();
    setBannerSuccess(
      t('admin.bulkSignalDone', { ok: succeededKeys.length, fail: errors.length }),
    );
    return { succeededKeys, errors };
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
          {canViewDatabasesTab && (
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
          )}
          {canViewRolesTab && (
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
          )}
          {canViewActivityTab && (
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
          )}
        </div>

        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
          {activeConn.engine === 'postgres' ? 'PostgreSQL' : 'SQL Server'} • {activeConn.host}:
          {activeConn.port}
        </span>
      </div>

      {/* Banners */}
      {(bannerError || bannerSuccess) && (
        <div className="space-y-2 px-5 pt-3">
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
        {subTab === 'databases' && canViewDatabasesTab && (
          <div className="mx-auto max-w-5xl space-y-4">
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
                {(caps?.isAdmin || caps?.canCreateDb) && (
                  <button
                    type="button"
                    onClick={() => setShowCreateDb(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('admin.createDb')}
                  </button>
                )}
              </div>
            </div>

            <AdminToolbar
              locale={locale}
              searchQuery={dbSearch}
              onSearchChange={setDbSearch}
              searchPlaceholder={t('admin.dbSearchPlaceholder')}
              filterSections={dbFilterSections}
              filters={dbFilters}
              onFiltersChange={setDbFilters}
              visibleCount={visibleDatabases.length}
              totalCount={databases.length}
            />

            <BulkActionBar
              locale={locale}
              selectedCount={selectedDbs.size}
              onClearSelection={() => setSelectedDbs(new Set())}
            >
              <button
                type="button"
                onClick={openBulkDropDatabasesModal}
                className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
              >
                <Trash2 className="h-3 w-3" />
                {t('admin.bulkDeleteSelected', { count: selectedDbs.size })}
              </button>
            </BulkActionBar>

            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                  <tr>
                    <th className="w-10 px-3 py-2.5">
                      <IndeterminateCheckbox
                        checked={dbHeaderCheck.checked}
                        indeterminate={dbHeaderCheck.indeterminate}
                        disabled={dbHeaderCheck.disabled}
                        title={t('admin.selectAllVisibleTooltip')}
                        ariaLabel={t('admin.selectAllVisibleTooltip')}
                        onChange={() =>
                          setSelectedDbs((prev) =>
                            toggleSelectAllVisible(prev, visibleDbSelectableKeys),
                          )
                        }
                      />
                    </th>
                    <SortableTableHeader
                      label={t('admin.dbName')}
                      sortKey="name"
                      sort={dbSort}
                      onSort={(k) => setDbSort((prev) => toggleSort(prev, k, false))}
                      className="px-4 py-2.5"
                    />
                    <SortableTableHeader
                      label={t('admin.dbOwner')}
                      sortKey="owner"
                      sort={dbSort}
                      onSort={(k) => setDbSort((prev) => toggleSort(prev, k, true))}
                      className="px-4 py-2.5"
                    />
                    <SortableTableHeader
                      label={t('admin.roleType')}
                      sortKey="type"
                      sort={dbSort}
                      onSort={(k) => setDbSort((prev) => toggleSort(prev, k, true))}
                      className="px-4 py-2.5"
                    />
                    <th className="px-4 py-2.5 text-right uppercase tracking-wide">
                      {t('admin.colActions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleDatabases.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                      >
                        {t('admin.noMatchingDatabases')}
                      </td>
                    </tr>
                  ) : (
                    visibleDatabases.map((db) => {
                      const canDropThisDb = canDropDatabase(db, caps);
                      const checked = canDropThisDb && selectedDbs.has(db.name);
                      const disabledReason = db.isSystem
                        ? t('admin.dbSystemProtectedTooltip')
                        : !canDropThisDb
                          ? t('admin.dbNoDropPermissionTooltip')
                          : undefined;
                      return (
                        <tr
                          key={db.name}
                          className={`transition ${
                            checked
                              ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="px-3 py-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!canDropThisDb}
                              title={disabledReason}
                              onChange={() => {}}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!canDropThisDb) return;
                                handleDbRowCheck(db.name, e.shiftKey);
                              }}
                              className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600 disabled:cursor-not-allowed disabled:opacity-40"
                            />
                          </td>
                          <td className="px-4 py-2.5 font-mono font-medium text-slate-800 dark:text-slate-100">
                            <span className="inline-flex items-center gap-2">
                              <Database className="h-3.5 w-3.5 text-indigo-500" />
                              {db.name}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {db.ownerName || '—'}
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
                            {canDropThisDb && (
                              <button
                                type="button"
                                onClick={() => setDropDbTarget(db.name)}
                                className={`inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40 ${
                                  selectedDbs.size > 0 ? 'opacity-50 hover:opacity-100' : ''
                                }`}
                              >
                                <Trash2 className="h-3 w-3" />
                                {t('admin.dropDb')}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* =================== SUBTAB 2: ROLES & PERMISSIONS =================== */}
        {subTab === 'roles' && canViewRolesTab && (
          <div className="mx-auto max-w-6xl space-y-6">
            {/* Roles table */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                  <Users className="h-4 w-4 text-indigo-500" />
                  {t('admin.rolesTitle')}
                </h3>
                <div className="flex flex-wrap items-center gap-2">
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
                      setStudentSetupInitialLogins(undefined);
                      setShowStudentSetup(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    {t('admin.studentSetupBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBulkCreateRoles(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-sky-700"
                  >
                    <Users className="h-3.5 w-3.5" />
                    {t('admin.bulkCreateBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewRoleName('');
                      setNewRolePassword('');
                      setNewRoleCanLogin(true);
                      setNewRoleSuperuser(false);
                      setNewRoleCreateDb(false);
                      setNewRoleDbCreator(false);
                      setNewRoleDenyViewAnyDb(false);
                      setNewRoleAddToStudentRole(false);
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

              <AdminToolbar
                locale={locale}
                searchQuery={roleSearch}
                onSearchChange={setRoleSearch}
                searchPlaceholder={t('admin.rolesSearchPlaceholder')}
                filterSections={roleFilterSections}
                filters={roleFilters}
                onFiltersChange={setRoleFilters}
                visibleCount={visibleRoles.length}
                totalCount={roles.length}
              />

              <BulkActionBar
                locale={locale}
                selectedCount={selectedRoles.size}
                onClearSelection={() => setSelectedRoles(new Set())}
              >
                {selectedLoginNamesForWizard.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setStudentSetupInitialLogins(selectedLoginNamesForWizard);
                        setShowStudentSetup(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                    >
                      <Wand2 className="h-3 w-3" />
                      {t('admin.bulkConfigurePermissions', {
                        count: selectedLoginNamesForWizard.length,
                      })}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setResetPwdTarget({
                          logins: selectedLoginNamesForWizard,
                          isPrivileged: false,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
                    >
                      <KeyRound className="h-3 w-3" />
                      {t('admin.bulkResetPwdBtn', {
                        count: selectedLoginNamesForWizard.length,
                      })}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={openBulkDropRolesModal}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                >
                  <Trash2 className="h-3 w-3" />
                  {t('admin.bulkDeleteSelected', { count: selectedRoles.size })}
                </button>
              </BulkActionBar>

              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                    <tr>
                      <th className="w-10 px-3 py-2">
                        <IndeterminateCheckbox
                          checked={roleHeaderCheck.checked}
                          indeterminate={roleHeaderCheck.indeterminate}
                          disabled={roleHeaderCheck.disabled}
                          title={t('admin.selectAllVisibleTooltip')}
                          ariaLabel={t('admin.selectAllVisibleTooltip')}
                          onChange={() =>
                            setSelectedRoles((prev) =>
                              toggleSelectAllVisible(prev, visibleRoleSelectableKeys),
                            )
                          }
                        />
                      </th>
                      <SortableTableHeader
                        label={t('admin.roleName')}
                        sortKey="name"
                        sort={roleSort}
                        onSort={(k) => setRoleSort((prev) => toggleSort(prev, k, false))}
                        className="px-3 py-2"
                      />
                      <SortableTableHeader
                        label={t('admin.roleType')}
                        sortKey="roleType"
                        sort={roleSort}
                        onSort={(k) => setRoleSort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <SortableTableHeader
                        label={t('admin.roleAttributes')}
                        sortKey="attributes"
                        sort={roleSort}
                        onSort={(k) => setRoleSort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <SortableTableHeader
                        label={t('admin.roleMemberships')}
                        sortKey="membership"
                        sort={roleSort}
                        onSort={(k) => setRoleSort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <th className="px-3 py-2 text-right uppercase tracking-wide">
                        {t('admin.colActions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {visibleRoles.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                        >
                          {t('admin.noMatchingRoles')}
                        </td>
                      </tr>
                    ) : (
                      visibleRoles.map((r) => {
                        const canDelete = canDeleteRole(r);
                        const checked = canDelete && selectedRoles.has(r.name);
                        const hasDbCreator = roleHasDbCreator(r);
                        return (
                          <tr
                            key={r.name}
                            className={`transition ${
                              checked
                                ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!canDelete}
                                title={!canDelete ? t('admin.roleProtectedTooltip') : undefined}
                                onChange={() => {}}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!canDelete) return;
                                  handleRoleRowCheck(r.name, e.shiftKey);
                                }}
                                className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600 disabled:cursor-not-allowed disabled:opacity-40"
                              />
                            </td>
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
                                    {isPg ? 'SUPERUSER' : 'sysadmin'}
                                  </span>
                                )}
                                {hasDbCreator && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                    <AlertTriangle className="h-2.5 w-2.5" />
                                    dbcreator
                                  </span>
                                )}
                                {r.canCreateDb && !hasDbCreator && !r.isSuperuser && (
                                  <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                                    {isPg ? 'CREATEDB' : 'CREATE ANY DB'}
                                  </span>
                                )}
                                {r.canCreateRole && !r.isSuperuser && (
                                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                    {isPg ? 'CREATEROLE' : 'securityadmin'}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {r.memberOf.join(', ') || '—'}
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              {canDelete ? (
                                <div className="inline-flex items-center gap-1">
                                  {r.isLogin && (
                                    <button
                                      type="button"
                                      title={t('admin.resetPwdBtn')}
                                      onClick={() =>
                                        setResetPwdTarget({
                                          logins: [r.name],
                                          isPrivileged: Boolean(r.isSuperuser || r.canCreateRole),
                                        })
                                      }
                                      className={`inline-flex items-center gap-1 rounded border border-amber-300 px-2 py-0.5 text-[11px] font-medium text-amber-700 transition hover:bg-amber-50 dark:border-amber-900/60 dark:text-amber-300 dark:hover:bg-amber-950/40 ${
                                        selectedRoles.size > 0 ? 'opacity-50 hover:opacity-100' : ''
                                      }`}
                                    >
                                      <KeyRound className="h-3 w-3" />
                                      <span className="hidden lg:inline">{t('admin.resetPwdBtn')}</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setDropRoleTarget(r)}
                                    className={`inline-flex items-center gap-1 rounded border border-rose-200 px-2 py-0.5 text-[11px] font-medium text-rose-600 transition hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40 ${
                                      selectedRoles.size > 0 ? 'opacity-50 hover:opacity-100' : ''
                                    }`}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    {t('common.delete')}
                                  </button>
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                  <Lock className="h-2.5 w-2.5" />
                                  {t('admin.protectedBadge')}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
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
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-xs ${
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
                    <table className="w-full text-left font-mono text-xs">
                      <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-1.5">{t('admin.permGrantee')}</th>
                          <th className="px-3 py-1.5">{t('admin.permTarget')}</th>
                          <th className="px-3 py-1.5">{t('admin.permPrivileges')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {permissions.map((p, idx) => (
                          <tr
                            key={`${p.grantee}-${p.schema}-${p.objectName ?? ''}-${p.privilege}-${idx}`}
                          >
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
        {subTab === 'activity' && canViewActivityTab && (
          <div className="space-y-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
              <Activity className="h-4 w-4 text-indigo-500" />
              {t('admin.activityTitle')}
            </h3>

            <AdminToolbar
              locale={locale}
              searchQuery={activitySearch}
              onSearchChange={setActivitySearch}
              searchPlaceholder={t('admin.activitySearchPlaceholder')}
              filterSections={activityFilterSections}
              filters={activityFilters}
              onFiltersChange={setActivityFilters}
              visibleCount={visibleActivity.length}
              totalCount={sessions.length}
              rightSlot={
                <>
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={showIdle}
                      onChange={(e) => setShowIdle(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    <span>{t('admin.showIdle')}</span>
                  </label>

                  <div className="flex items-center gap-1.5 text-xs">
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
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loadingActivity ? 'animate-spin' : ''}`}
                    />
                    {t('common.refresh')}
                  </button>
                </>
              }
            />

            <BulkActionBar
              locale={locale}
              selectedCount={selectedPids.size}
              onClearSelection={() => setSelectedPids(new Set())}
            >
              <button
                type="button"
                disabled={!isPg}
                title={!isPg ? t('admin.mssqlCancelUnsupported') : undefined}
                onClick={() => openBulkSignalModal('cancel')}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-40"
              >
                <Square className="h-3 w-3" />
                {t('admin.bulkCancelQueries', { count: selectedPids.size })}
              </button>
              <button
                type="button"
                onClick={() => openBulkSignalModal('terminate')}
                className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
              >
                <XOctagon className="h-3 w-3" />
                {t('admin.bulkTerminateSessions', { count: selectedPids.size })}
              </button>
            </BulkActionBar>

            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
              {visibleActivity.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  {t('admin.noSessions')}
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                    <tr>
                      <th className="w-10 px-3 py-2">
                        <IndeterminateCheckbox
                          checked={activityHeaderCheck.checked}
                          indeterminate={activityHeaderCheck.indeterminate}
                          disabled={activityHeaderCheck.disabled}
                          title={t('admin.selectAllVisibleTooltip')}
                          ariaLabel={t('admin.selectAllVisibleTooltip')}
                          onChange={() =>
                            setSelectedPids((prev) =>
                              toggleSelectAllVisible(prev, visiblePidSelectableKeys),
                            )
                          }
                        />
                      </th>
                      <SortableTableHeader
                        label={t('admin.colPid')}
                        sortKey="pid"
                        sort={activitySort}
                        onSort={(k) => setActivitySort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <SortableTableHeader
                        label={t('admin.colUser')}
                        sortKey="username"
                        sort={activitySort}
                        onSort={(k) => setActivitySort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <SortableTableHeader
                        label={t('admin.colDb')}
                        sortKey="database"
                        sort={activitySort}
                        onSort={(k) => setActivitySort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <SortableTableHeader
                        label={t('admin.colState')}
                        sortKey="state"
                        sort={activitySort}
                        onSort={(k) => setActivitySort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <th className="px-3 py-2 uppercase tracking-wide">{t('admin.colWait')}</th>
                      <SortableTableHeader
                        label={t('admin.colDuration')}
                        sortKey="durationMs"
                        sort={activitySort}
                        onSort={(k) => setActivitySort((prev) => toggleSort(prev, k, true))}
                        className="px-3 py-2"
                      />
                      <th className="px-3 py-2 uppercase tracking-wide">{t('admin.colApp')}</th>
                      <th className="px-3 py-2 uppercase tracking-wide">{t('admin.colQuery')}</th>
                      <th className="px-3 py-2 text-right uppercase tracking-wide">
                        {t('admin.colActions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {visibleActivity.map((s) => {
                      const canSignal = canSignalSession(s);
                      const checked = canSignal && selectedPids.has(s.pid);
                      const isActive =
                        s.state.toLowerCase() === 'active' || s.state.toLowerCase() === 'running';
                      const busy = signalBusyPid === s.pid;
                      return (
                        <tr
                          key={s.pid}
                          className={`transition ${
                            checked
                              ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!canSignal}
                              title={
                                !canSignal ? t('admin.sessionCurrentProtectedTooltip') : undefined
                              }
                              onChange={() => {}}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!canSignal) return;
                                handleActivityRowCheck(s.pid, e.shiftKey);
                              }}
                              className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600 disabled:cursor-not-allowed disabled:opacity-40"
                            />
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold">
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
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px]">
                            {s.durationMs !== undefined && s.durationMs !== null
                              ? `${s.durationMs} ms`
                              : '—'}
                          </td>
                          <td className="max-w-[140px] truncate px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400">
                            {s.applicationName || s.clientAddr}
                          </td>
                          <td
                            title={s.query}
                            className="max-w-xs truncate px-3 py-2 font-mono text-[11px] text-slate-700 dark:text-slate-200"
                          >
                            {s.query || '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right">
                            <div
                              className={`inline-flex items-center gap-1 transition ${
                                selectedPids.size > 0 ? 'opacity-50 hover:opacity-100' : ''
                              }`}
                            >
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
        <CreateDatabaseModal
          connection={activeConn}
          capabilities={caps}
          locale={locale}
          onClose={() => setShowCreateDb(false)}
          onSuccess={async (created) => {
            setBannerSuccess(t('admin.dbCreated', { name: created }));
            await loadDatabases();
            notifyDatabasesChanged(activeConn.id);
          }}
        />
      )}

      {/* =================== MODAL: DROP DATABASE (TYPE-NAME CONFIRM) =================== */}
      {dropDbTarget && (
        <DropDatabaseModal
          connection={activeConn}
          databaseName={dropDbTarget}
          locale={locale}
          onClose={() => setDropDbTarget(null)}
          onSuccess={async (dropped) => {
            setBannerSuccess(t('admin.dbDropped', { name: dropped }));
            await loadDatabases();
            notifyDatabasesChanged(activeConn.id);
          }}
        />
      )}

      {/* =================== MODAL: BULK DROP DATABASES =================== */}
      {bulkDropDbItems && (
        <BulkConfirmModal
          locale={locale}
          title={t('admin.bulkDropDbTitle', { count: bulkDropDbItems.length })}
          description={t('admin.bulkDropDbDesc')}
          items={bulkDropDbItems}
          confirmButtonLabel={t('admin.bulkDeleteSelected', { count: bulkDropDbItems.length })}
          variant="danger"
          requireTypedConfirm
          optionalCheckbox={{
            label: t('admin.dropDbForce'),
            checked: bulkDropDbForce,
            onChange: setBulkDropDbForce,
          }}
          onExecute={(onProgress) => executeBulkDropDatabases(bulkDropDbItems, onProgress)}
          onClose={() => setBulkDropDbItems(null)}
        />
      )}

      {/* =================== MODAL: BULK DROP ROLES =================== */}
      {bulkDropRoleItems && (
        <BulkConfirmModal
          locale={locale}
          title={t('admin.bulkDropRoleTitle', { count: bulkDropRoleItems.length })}
          description={t('admin.bulkDropRoleDesc')}
          items={bulkDropRoleItems}
          confirmButtonLabel={t('admin.bulkDeleteSelected', { count: bulkDropRoleItems.length })}
          variant="danger"
          requireTypedConfirm
          onExecute={(onProgress) => executeBulkDropRoles(bulkDropRoleItems, onProgress)}
          onClose={() => setBulkDropRoleItems(null)}
        />
      )}

      {/* =================== MODAL: BULK SIGNAL SESSIONS =================== */}
      {bulkSignalModal && (
        <BulkConfirmModal
          locale={locale}
          title={
            bulkSignalModal.kind === 'cancel'
              ? t('admin.bulkCancelSessionsTitle', { count: bulkSignalModal.items.length })
              : t('admin.bulkTerminateSessionsTitle', { count: bulkSignalModal.items.length })
          }
          description={
            bulkSignalModal.kind === 'cancel'
              ? t('admin.bulkCancelSessionsDesc')
              : t('admin.bulkTerminateSessionsDesc')
          }
          items={bulkSignalModal.items}
          confirmButtonLabel={
            bulkSignalModal.kind === 'cancel'
              ? t('admin.bulkCancelQueries', { count: bulkSignalModal.items.length })
              : t('admin.bulkTerminateSessions', { count: bulkSignalModal.items.length })
          }
          variant={bulkSignalModal.kind === 'cancel' ? 'warning' : 'danger'}
          onExecute={(onProgress) =>
            executeBulkSignal(bulkSignalModal.kind, bulkSignalModal.items, onProgress)
          }
          onClose={() => setBulkSignalModal(null)}
        />
      )}

      {/* =================== MODAL: BULK STUDENT SETUP =================== */}
      {showStudentSetup && (
        <StudentSetupModal
          connection={activeConn}
          capabilities={caps}
          roles={roles}
          databases={databases}
          locale={locale}
          initialSelectedLogins={studentSetupInitialLogins}
          onClose={() => {
            setShowStudentSetup(false);
            setStudentSetupInitialLogins(undefined);
          }}
          onApplied={async () => {
            await Promise.all([
              loadRoles(),
              loadDatabases(),
              loadCapabilities(activeConn.id),
            ]);
            notifyDatabasesChanged(activeConn.id);
          }}
        />
      )}

      {/* =================== MODAL: CREATE ROLE / LOGIN =================== */}
      {showCreateRole && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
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

              <div className="space-y-2 pt-1">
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

                {isPg ? (
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={newRoleCreateDb}
                      onChange={(e) => setNewRoleCreateDb(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    <span>{t('admin.roleCreateDbPg')}</span>
                  </label>
                ) : (
                  <>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={newRoleCreateDb}
                        onChange={(e) => setNewRoleCreateDb(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      <span>{t('admin.roleCreateDbMssql')}</span>
                    </label>

                    {studentRoleExists && (
                      <label className="flex cursor-pointer items-center gap-2 text-emerald-700 dark:text-emerald-300">
                        <input
                          type="checkbox"
                          checked={newRoleAddToStudentRole}
                          onChange={(e) => setNewRoleAddToStudentRole(e.target.checked)}
                          className="rounded accent-emerald-600"
                        />
                        <span>{t('admin.roleAddToStudentRole')}</span>
                      </label>
                    )}

                    <div className="space-y-1">
                      <label className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={newRoleDenyViewAnyDb}
                          onChange={(e) => setNewRoleDenyViewAnyDb(e.target.checked)}
                          className="rounded accent-indigo-600"
                        />
                        <span>{t('admin.roleDenyViewAnyDb')}</span>
                      </label>
                      <p className="ml-6 text-[11px] text-slate-500 dark:text-slate-400">
                        {t('admin.studentSetupDenyViewHint')}
                      </p>
                    </div>

                    <div className="rounded-lg border border-amber-300/80 bg-amber-50/80 p-2.5 dark:border-amber-800/70 dark:bg-amber-950/30">
                      <label className="flex cursor-pointer items-center gap-2 font-medium text-amber-900 dark:text-amber-200">
                        <input
                          type="checkbox"
                          checked={newRoleDbCreator}
                          onChange={(e) => setNewRoleDbCreator(e.target.checked)}
                          className="rounded accent-amber-600"
                        />
                        <span>{t('admin.roleDbCreatorMssql')}</span>
                      </label>
                      <p className="ml-6 mt-1 flex items-start gap-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{t('admin.roleDbCreatorWarning')}</span>
                      </p>
                    </div>
                  </>
                )}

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

      {/* =================== MODAL: BULK CREATE GROUP ACCOUNTS =================== */}
      {showBulkCreateRoles && (
        <BulkCreateRolesModal
          connection={activeConn}
          existingRoles={roles}
          locale={locale}
          onClose={() => setShowBulkCreateRoles(false)}
          onCreated={async () => {
            await loadRoles();
          }}
        />
      )}

      {/* =================== MODAL: RESET PASSWORD =================== */}
      {resetPwdTarget && (
        <ResetPasswordModal
          connection={activeConn}
          logins={resetPwdTarget.logins}
          locale={locale}
          isPrivilegedTarget={resetPwdTarget.isPrivileged}
          onClose={() => setResetPwdTarget(null)}
        />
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
