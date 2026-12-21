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

  // Keep selected logins valid if roles reload
  useEffect(() => {
    setSelectedLogins((prev) => {
      const allowed = new Set(selectableLogins);
      const filtered = prev.filter((name) => allowed.has(name));
      if (initialSelectedLogins && initialSelectedLogins.length > 0) {
        return filtered;
      }
      return filtered.length > 0 ? filtered : selectableLogins;
    });
  }, [selectableLogins, initialSelectedLogins]);

  const filteredLogins = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return loginRoles;
    return loginRoles.filter((r) => r.name.toLowerCase().includes(q));
  }, [loginRoles, search]);

  const fetchPreview = useCallback(async () => {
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
    if (applying) return;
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <Wand2 className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {t('admin.studentSetupTitle')}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {t('admin.studentSetupSubtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* 1. Login Picker */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-slate-800 dark:text-slate-100">
                {t('admin.studentSetupSelectLogins')} ({selectedLogins.length}/
                {selectableLogins.length})
              </h4>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('common.search')}
                    className="rounded-lg border border-slate-200 bg-white py-1 pl-7 pr-2.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedLogins(selectableLogins)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  {t('erd.selectAll')}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedLogins([])}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  {t('erd.selectNone')}
                </button>
              </div>
            </div>

            <div className="max-h-52 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                  <tr>
                    <th className="w-9 px-3 py-2"></th>
                    <th className="px-3 py-2">{t('admin.roleName')}</th>
                    <th className="px-3 py-2">{t('admin.studentSetupStatus')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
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
                            ? 'bg-slate-50/70 text-slate-400 dark:bg-slate-950/40 dark:text-slate-500'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }
                      >
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            disabled={protectedLogin}
                            checked={checked}
                            onChange={() => toggleLogin(r.name)}
                            className="rounded accent-indigo-600 disabled:opacity-40"
                          />
                        </td>
                        <td className="px-3 py-2 font-mono font-medium">{r.name}</td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {protectedLogin && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <Lock className="h-2.5 w-2.5" />
                                {t('admin.protectedBadge')}
                              </span>
                            )}
                            {r.isSuperuser && (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                {isPg ? 'SUPERUSER' : 'sysadmin'}
                              </span>
                            )}
                            {hasDbCreator && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                dbcreator
                              </span>
                            )}
                            {inStudentRole && (
                              <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                <ShieldCheck className="h-2.5 w-2.5" />
                                {effectiveRoleName}
                              </span>
                            )}
                            {r.canCreateDb && !r.isSuperuser && !hasDbCreator && !inStudentRole && (
                              <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                                {isPg ? 'CREATEDB' : 'CREATE ANY DB'}
                              </span>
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
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3 dark:border-slate-800 dark:bg-slate-950/50">
            <h4 className="font-semibold text-slate-800 dark:text-slate-100">
              {t('admin.studentSetupOptions')}
            </h4>

            {!isPg ? (
              <div className="space-y-2.5">
                <div className="max-w-xs">
                  <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.studentSetupRoleName')}
                  </label>
                  <input
                    type="text"
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="student_role"
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={removeDbCreator}
                    onChange={(e) => setRemoveDbCreator(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.studentSetupRemoveDbCreator')}</span>
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={grantCreateAnyDb}
                    onChange={(e) => setGrantCreateAnyDb(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.studentSetupGrantCreateAnyDb')}</span>
                </label>

                <div className="space-y-1">
                  <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={denyViewAnyDb}
                      onChange={(e) => setDenyViewAnyDb(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    <span>{t('admin.studentSetupDenyViewAnyDb')}</span>
                  </label>
                  <p className="ml-6 text-[11px] text-amber-700 dark:text-amber-300">
                    {t('admin.studentSetupDenyViewHint')}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={grantCreateAnyDb}
                    onChange={(e) => setGrantCreateAnyDb(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>{t('admin.studentSetupPgGrantCreateDb')}</span>
                </label>

                {userDatabases.length > 0 && (
                  <div>
                    <div className="mb-1.5 font-medium text-slate-700 dark:text-slate-200">
                      {t('admin.studentSetupPgRevokePublicDbs')}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {userDatabases.map((db) => {
                        const checked = revokeDbs.includes(db.name);
                        return (
                          <label
                            key={db.name}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] ${
                              checked
                                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/50 dark:text-indigo-200'
                                : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRevokeDb(db.name)}
                              className="rounded accent-indigo-600"
                            />
                            <span>{db.name}</span>
                          </label>
                        );
                      })}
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
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  {t('admin.sqlPreview')}
                </span>
                {preview && (
                  <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {t('admin.studentSetupSummary', {
                      logins: preview.affectedLogins.length,
                      removed: preview.dbcreatorRemovals.length,
                    })}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void fetchPreview()}
                  disabled={previewLoading}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  {previewLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Eye className="h-3 w-3" />
                  )}
                  {t('admin.sqlPreview')}
                </button>
                <button
                  type="button"
                  disabled={!preview?.sql}
                  onClick={() => void handleCopySql()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                  {copied ? t('common.copied') : t('common.copy')}
                </button>
              </div>
            </div>

            <pre className="max-h-56 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-emerald-300 dark:border-slate-800">
              {preview?.sql || '-- ...'}
            </pre>

            {previewError && (
              <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{previewError}</span>
              </div>
            )}
          </div>

          {/* 4. Apply Execution Report */}
          {applyResult && (
            <div
              className={`rounded-xl border p-3.5 space-y-2 ${
                applyResult.ok
                  ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30'
                  : 'border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/30'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {applyResult.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                )}
                <span>
                  {t('admin.studentSetupAppliedSummary', {
                    ok: applyResult.succeededSteps,
                    fail: applyResult.failedSteps,
                  })}
                </span>
              </div>
              <div className="max-h-40 space-y-1 overflow-y-auto font-mono text-[11px]">
                {applyResult.steps.map((step, idx) => (
                  <div
                    key={idx}
                    className={`rounded px-2 py-1 ${
                      step.ok
                        ? 'bg-emerald-100/60 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200'
                        : 'bg-rose-100/80 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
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
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {t('common.close')}
          </button>
          <button
            type="button"
            disabled={applying || !preview || preview.statements.length === 0}
            onClick={() => void handleApply()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {t('admin.studentSetupApplyBtn')}
          </button>
        </div>
      </div>
    </div>
  );
};
