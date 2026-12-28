import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  Loader2,
  Lock,
  Play,
  Search,
  ShieldCheck,
  Wand2,
  X,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type {
  ConnectionCapabilities,
  ConnectionSummary,
  DatabaseInfo,
  RoleInfo,
  StudentSetupApplyResponse,
  StudentSetupPreviewResponse,
} from '../types/api';
import {
  canSubmitStudentSetup,
  filterStudentSetupDatabases,
  getStudentSetupDbStats,
  selectOpenDatabaseNames,
} from '../utils/pgPermissions';
import { Badge, Button, inputClasses } from './ui';

interface StudentSetupModalProps {
  connection: ConnectionSummary;
  capabilities?: ConnectionCapabilities;
  roles: RoleInfo[];
  databases: DatabaseInfo[];
  locale: Locale;
  initialSelectedLogins?: string[];
  onClose: () => void;
  onApplied: () => void | Promise<void>;
}

function isProtectedFromSetup(
  role: RoleInfo,
  currentUser: string,
  engine: 'postgres' | 'mssql',
): boolean {
  if (!role.isLogin) return true;
  if (role.isSystem) return true;
  if (role.isDeletable === false) return true;
  if (role.isSuperuser || role.canCreateRole) return true;
  const lower = role.name.trim().toLowerCase();
  if (currentUser && lower === currentUser.trim().toLowerCase()) return true;
  if (
    lower === 'sa' ||
    lower === 'postgres' ||
    lower === 'public' ||
    lower === 'guest' ||
    lower === 'dbo' ||
    lower === 'sys' ||
    lower === 'information_schema' ||
    lower.startsWith('pg_') ||
    lower.startsWith('##') ||
    lower.startsWith('nt ')
  ) {
    return true;
  }
  if (
    engine === 'mssql' &&
    role.memberOf.some((m) => {
      const ml = m.toLowerCase();
      return ml === 'sysadmin' || ml === 'securityadmin';
    })
  ) {
    return true;
  }
  return false;
}

export const StudentSetupModal: React.FC<StudentSetupModalProps> = ({
  connection,
  capabilities,
  roles,
  databases,
  locale,
  initialSelectedLogins,
  onClose,
  onApplied,
}) => {
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const isPg = connection.engine === 'postgres';
  const currentUser = capabilities?.currentUser ?? connection.username;

  const loginRoles = useMemo(() => roles.filter((r) => r.isLogin), [roles]);

  const selectableLogins = useMemo(
    () =>
      loginRoles
        .filter((r) => !isProtectedFromSetup(r, currentUser, connection.engine))
        .map((r) => r.name),
    [loginRoles, currentUser, connection.engine],
  );

  const userDatabases = useMemo(
    () => databases.filter((db) => !db.isSystem),
    [databases],
  );

  const [roleName, setRoleName] = useState('student_role');
  const [selectedLogins, setSelectedLogins] = useState<string[]>(() => {
    if (initialSelectedLogins && initialSelectedLogins.length > 0) {
      const allowed = new Set(selectableLogins);
      return initialSelectedLogins.filter((name) => allowed.has(name));
    }
    return selectableLogins;
  });
  const [search, setSearch] = useState('');
  const [dbSearch, setDbSearch] = useState('');
  const [removeDbCreator, setRemoveDbCreator] = useState(true);
  const [grantCreateAnyDb, setGrantCreateAnyDb] = useState(true);
  const [denyViewAnyDb, setDenyViewAnyDb] = useState(false);
  const [revokeDbs, setRevokeDbs] = useState<string[]>([]);

  const [preview, setPreview] = useState<StudentSetupPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<StudentSetupApplyResponse | null>(null);
  const [copied, setCopied] = useState(false);

  // Keep selected logins valid if roles reload (without overwriting an intentionally empty selection)
  useEffect(() => {
    setSelectedLogins((prev) => {
      const allowed = new Set(selectableLogins);
      const filtered = prev.filter((name) => allowed.has(name));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [selectableLogins]);

  const filteredLogins = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return loginRoles;
    return loginRoles.filter((r) => r.name.toLowerCase().includes(q));
  }, [loginRoles, search]);

  const filteredUserDatabases = useMemo(
    () => filterStudentSetupDatabases(userDatabases, dbSearch),
    [userDatabases, dbSearch],
  );

  const dbStats = useMemo(
    () => getStudentSetupDbStats(userDatabases, revokeDbs),
    [userDatabases, revokeDbs],
  );

  const canSubmit = canSubmitStudentSetup({
    engine: connection.engine,
    selectedLoginsCount: selectedLogins.length,
    selectedRevokeDbsCount: revokeDbs.length,
  });

  const fetchPreview = useCallback(async () => {
    if (!canSubmit) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await apiClient.previewStudentSetup(connection.id, {
        roleName: isPg ? undefined : roleName.trim() || 'student_role',
        targetLogins: selectedLogins,
        removeDbCreator,
        grantCreateAnyDb,
        denyViewAnyDb,
        revokePublicConnectDatabases: isPg ? revokeDbs : [],
      });
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setPreviewError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setPreviewLoading(false);
    }
  }, [
    canSubmit,
    connection.id,
    isPg,
    roleName,
    selectedLogins,
    removeDbCreator,
    grantCreateAnyDb,
    denyViewAnyDb,
    revokeDbs,
    t,
  ]);

  // Auto-generate preview whenever options or selections change
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchPreview();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [fetchPreview]);

  const handleApply = async () => {
    if (applying || !canSubmit) return;
    setApplying(true);
    setPreviewError(null);
    setApplyResult(null);
    try {
      const res = await apiClient.applyStudentSetup(connection.id, {
        roleName: isPg ? undefined : roleName.trim() || 'student_role',
        targetLogins: selectedLogins,
        removeDbCreator,
        grantCreateAnyDb,
        denyViewAnyDb,
        revokePublicConnectDatabases: isPg ? revokeDbs : [],
      });
      setApplyResult(res);
      if (isPg && res.ok && res.revokedDatabases && res.revokedDatabases.length > 0) {
        const closedSet = new Set(res.revokedDatabases);
        setRevokeDbs((prev) => prev.filter((name) => !closedSet.has(name)));
      }
      await onApplied();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setApplying(false);
    }
  };

  const handleCopySql = async () => {
    if (!preview?.sql) return;
    try {
      await navigator.clipboard.writeText(preview.sql);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const toggleLogin = (name: string) => {
    setSelectedLogins((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name],
    );
  };

  const toggleRevokeDb = (dbName: string) => {
    setRevokeDbs((prev) =>
      prev.includes(dbName) ? prev.filter((x) => x !== dbName) : [...prev, dbName],
    );
  };

  const effectiveRoleName = roleName.trim() || 'student_role';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="wb-elevated flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-[var(--radius-lg)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--accent)]">
              <Wand2 className="h-3.5 w-3.5" />
            </div>
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--text)]">
                {t('admin.studentSetupTitle')}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                {t('admin.studentSetupSubtitle')}
              </p>
            </div>
          </div>
          <Button variant="ghost" size="icon-xs" onClick={onClose} title={t('common.close')}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto bg-[var(--bg-elevated)] p-4 space-y-4 text-xs">
          {/* 1. Login Picker */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-[var(--text)] tabular-nums">
                {t('admin.studentSetupSelectLogins')} ({selectedLogins.length}/
                {selectableLogins.length})
              </h4>
              <div className="flex items-center gap-1.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('common.search')}
                    className={inputClasses('h-6 pl-7 pr-2.5 w-44')}
                  />
                </div>
                <Button variant="secondary" size="xs" onClick={() => setSelectedLogins(selectableLogins)}>
                  {t('erd.selectAll')}
                </Button>
                <Button variant="secondary" size="xs" onClick={() => setSelectedLogins([])}>
                  {t('erd.selectNone')}
                </Button>
              </div>
            </div>

            <div className="max-h-52 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-canvas)]">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[11px] uppercase tracking-wide text-[var(--text-muted)]">
                  <tr>
                    <th className="w-9 px-3 py-1.5"></th>
                    <th className="px-3 py-1.5">{t('admin.roleName')}</th>
                    <th className="px-3 py-1.5">{t('admin.studentSetupStatus')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredLogins.map((r) => {
                    const protectedLogin = isProtectedFromSetup(r, currentUser, connection.engine);
                    const checked = !protectedLogin && selectedLogins.includes(r.name);
                    const hasDbCreator =
                      r.isDbCreator === true ||
                      r.memberOf.some((m) => m.toLowerCase() === 'dbcreator');
                    const inStudentRole =
                      !isPg &&
                      r.memberOf.some(
                        (m) => m.toLowerCase() === effectiveRoleName.toLowerCase(),
                      );

                    return (
                      <tr
                        key={r.name}
                        className={
                          protectedLogin
                            ? 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                            : checked
                              ? 'bg-[var(--accent-subtle)] hover:bg-[var(--bg-hover)]'
                              : 'hover:bg-[var(--bg-hover)]'
                        }
                      >
                        <td className="px-3 py-1.5">
                          <input
                            type="checkbox"
                            disabled={protectedLogin}
                            checked={checked}
                            onChange={() => toggleLogin(r.name)}
                            className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)] disabled:opacity-40"
                          />
                        </td>
                        <td className="px-3 py-1.5 font-mono font-medium">{r.name}</td>
                        <td className="px-3 py-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {protectedLogin && (
                              <Badge tone="neutral">
                                <Lock className="h-2.5 w-2.5" />
                                {t('admin.protectedBadge')}
                              </Badge>
                            )}
                            {r.isSuperuser && (
                              <Badge tone="danger" className="font-mono">
                                {isPg ? 'SUPERUSER' : 'sysadmin'}
                              </Badge>
                            )}
                            {hasDbCreator && (
                              <Badge tone="warning" className="font-mono">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                dbcreator
                              </Badge>
                            )}
                            {inStudentRole && (
                              <Badge tone="success" className="font-mono">
                                <ShieldCheck className="h-2.5 w-2.5" />
                                {effectiveRoleName}
                              </Badge>
                            )}
                            {r.canCreateDb && !r.isSuperuser && !hasDbCreator && !inStudentRole && (
                              <Badge tone="neutral" className="font-mono">
                                {isPg ? 'CREATEDB' : 'CREATE ANY DB'}
                              </Badge>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2. Engine-specific Settings */}
          <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
            <h4 className="font-semibold text-[var(--text)]">
              {t('admin.studentSetupOptions')}
            </h4>

            {!isPg ? (
              <div className="space-y-2">
                <div className="max-w-xs">
                  <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                    {t('admin.studentSetupRoleName')}
                  </label>
                  <input
                    type="text"
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="student_role"
                    className={inputClasses('w-full font-mono')}
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={removeDbCreator}
                    onChange={(e) => setRemoveDbCreator(e.target.checked)}
                    className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                  />
                  <span>{t('admin.studentSetupRemoveDbCreator')}</span>
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={grantCreateAnyDb}
                    onChange={(e) => setGrantCreateAnyDb(e.target.checked)}
                    className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                  />
                  <span>{t('admin.studentSetupGrantCreateAnyDb')}</span>
                </label>

                <div className="space-y-1">
                  <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
                    <input
                      type="checkbox"
                      checked={denyViewAnyDb}
                      onChange={(e) => setDenyViewAnyDb(e.target.checked)}
                      className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                    />
                    <span>{t('admin.studentSetupDenyViewAnyDb')}</span>
                  </label>
                  <p className="ml-6 text-[11px] text-[var(--warning)]">
                    {t('admin.studentSetupDenyViewHint')}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={grantCreateAnyDb}
                    onChange={(e) => setGrantCreateAnyDb(e.target.checked)}
                    className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                  />
                  <span>{t('admin.studentSetupPgGrantCreateDb')}</span>
                </label>

                {userDatabases.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-medium text-[var(--text-secondary)] tabular-nums">
                        {t('admin.studentSetupPgRevokePublicDbs')}{' '}
                        <span className="font-mono text-[11px] text-[var(--text-muted)]">
                          {t('admin.studentSetupDbStats', dbStats)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                          <input
                            type="text"
                            value={dbSearch}
                            onChange={(e) => setDbSearch(e.target.value)}
                            placeholder={t('admin.studentSetupDbSearchPlaceholder')}
                            className={inputClasses('h-6 pl-7 pr-2.5 w-40')}
                          />
                        </div>
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => setRevokeDbs(selectOpenDatabaseNames(userDatabases))}
                        >
                          {t('admin.studentSetupDbSelectAllOpen')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => setRevokeDbs([])}
                        >
                          {t('erd.selectNone')}
                        </Button>
                      </div>
                    </div>

                    <div className="max-h-52 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2">
                      {filteredUserDatabases.length === 0 ? (
                        <div className="py-3 text-center text-[11px] text-[var(--text-muted)]">
                          {t('admin.studentSetupDbNoMatch')}
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {filteredUserDatabases.map((db) => {
                            const checked = revokeDbs.includes(db.name);
                            const isClosed = db.publicConnectAllowed === false;
                            const isOpen = db.publicConnectAllowed === true;
                            const ownerTitle = db.ownerName
                              ? t('admin.studentSetupDbOwnerTooltip', { owner: db.ownerName })
                              : undefined;
                            return (
                              <label
                                key={db.name}
                                title={ownerTitle}
                                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 font-mono text-[11px] transition-colors ${
                                  checked
                                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                                    : isClosed
                                      ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
                                      : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleRevokeDb(db.name)}
                                  className="h-3 w-3 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                                />
                                <span>{db.name}</span>
                                {isOpen && (
                                  <Badge tone="neutral" className="font-sans text-[9px] py-0 px-1">
                                    {t('admin.studentSetupDbStatusOpen')}
                                  </Badge>
                                )}
                                {isClosed && (
                                  <Badge
                                    tone="neutral"
                                    className="font-sans text-[9px] py-0 px-1 text-[var(--text-muted)] opacity-80"
                                  >
                                    <Lock className="h-2.5 w-2.5" />
                                    {t('admin.studentSetupDbStatusClosed')}
                                  </Badge>
                                )}
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 3. SQL Preview */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--text)]">
                  {t('admin.sqlPreview')}
                </span>
                {preview && (
                  <Badge tone="neutral" className="tabular-nums">
                    {isPg
                      ? t('admin.studentSetupSummaryPg', {
                          logins: preview.affectedLoginsCount ?? preview.affectedLogins.length,
                          revoked: preview.revokedDatabasesCount ?? preview.revokedDatabases.length,
                        })
                      : t('admin.studentSetupSummary', {
                          logins: preview.affectedLoginsCount ?? preview.affectedLogins.length,
                          removed: preview.dbcreatorRemovals.length,
                        })}
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => void fetchPreview()}
                  disabled={previewLoading || !canSubmit}
                >
                  {previewLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Eye className="h-3 w-3" />
                  )}
                  {t('admin.sqlPreview')}
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={!preview?.sql}
                  onClick={() => void handleCopySql()}
                >
                  {copied ? <Check className="h-3 w-3 text-[var(--run)]" /> : <Copy className="h-3 w-3" />}
                  {copied ? t('common.copied') : t('common.copy')}
                </Button>
              </div>
            </div>

            <pre className="max-h-56 overflow-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-canvas)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text)]">
              {preview?.sql || '-- ...'}
            </pre>

            {previewError && (
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-subtle)] p-2.5 text-[var(--danger)]">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{previewError}</span>
              </div>
            )}
          </div>

          {/* 4. Apply Execution Report */}
          {applyResult && (
            <div
              className={`rounded-[var(--radius-md)] border p-3 space-y-2 ${
                applyResult.ok
                  ? 'border-[var(--run)] bg-[var(--run-subtle)]'
                  : 'border-[var(--warning)] bg-[var(--warning-subtle)]'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold text-[var(--text)]">
                {applyResult.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-[var(--run)]" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-[var(--warning)]" />
                )}
                <span className="tabular-nums">
                  {isPg
                    ? t('admin.studentSetupAppliedSummaryPg', {
                        ok: applyResult.succeededSteps,
                        fail: applyResult.failedSteps,
                        revoked:
                          applyResult.revokedDatabasesCount ??
                          applyResult.revokedDatabases?.length ??
                          0,
                      })
                    : t('admin.studentSetupAppliedSummary', {
                        ok: applyResult.succeededSteps,
                        fail: applyResult.failedSteps,
                      })}
                </span>
              </div>
              <div className="max-h-40 space-y-1 overflow-y-auto font-mono text-[11px]">
                {applyResult.steps.map((step, idx) => (
                  <div
                    key={idx}
                    className={`rounded-[var(--radius-sm)] border px-2 py-1 ${
                      step.ok
                        ? 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text)]'
                        : 'border-[var(--danger)] bg-[var(--danger-subtle)] text-[var(--danger)]'
                    }`}
                  >
                    <div className="truncate">{step.sql}</div>
                    {step.error && <div className="mt-0.5 text-[10px] font-sans">{step.error}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={applying || !canSubmit || !preview || preview.statements.length === 0}
            onClick={() => void handleApply()}
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {t('admin.studentSetupApplyBtn')}
          </Button>
        </div>
      </div>
    </div>
  );
};
