import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import { translate, type Locale, type TranslationKey } from '../../i18n';
import type { ConnectionSummary, ResetPasswordResponse } from '../../types/api';
import {
  buildCredentialsCsv,
  buildCredentialsFilename,
  buildCredentialsTsv,
  DEFAULT_TEMP_PASSWORD,
  generateClientPassword,
  triggerBlobDownload,
  type CredentialRow,
} from '../../utils/credentials';

interface ResetPasswordModalProps {
  connection: ConnectionSummary;
  logins: string[];
  locale: Locale;
  isPrivilegedTarget?: boolean;
  onClose: () => void;
}

export const ResetPasswordModal: React.FC<ResetPasswordModalProps> = ({
  connection,
  logins,
  locale,
  isPrivilegedTarget = false,
  onClose,
}) => {
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const isPg = connection.engine === 'postgres';

  const [newPassword, setNewPassword] = useState(DEFAULT_TEMP_PASSWORD);
  const [showPassword, setShowPassword] = useState(true);
  const [mustChange, setMustChange] = useState(false);
  const [unlock, setUnlock] = useState(false);
  const [confirmPrivileged, setConfirmPrivileged] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ResetPasswordResponse | null>(null);
  const [copiedPwd, setCopiedPwd] = useState(false);
  const [copiedTable, setCopiedTable] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);

  const maskedSqlPreview = useMemo(() => {
    const sample = logins[0] ?? 'student';
    if (isPg) {
      return `ALTER ROLE "${sample}" WITH PASSWORD '********';`;
    }
    if (mustChange) {
      return `ALTER LOGIN [${sample}] WITH PASSWORD = N'********' MUST_CHANGE${
        unlock ? ' UNLOCK' : ''
      }, CHECK_POLICY = ON, CHECK_EXPIRATION = ON;`;
    }
    return `ALTER LOGIN [${sample}] WITH PASSWORD = N'********'${unlock ? ' UNLOCK' : ''};`;
  }, [logins, isPg, mustChange, unlock]);

  const succeededRows: CredentialRow[] = useMemo(() => {
    if (!result) return [];
    return result.results
      .filter((r) => r.status === 'ok')
      .map((r, idx) => ({
        groupName: 'reset',
        number: idx + 1,
        login: r.login,
        password: newPassword,
        note: mustChange
          ? locale === 'ru'
            ? 'Сброшен (MUST_CHANGE)'
            : 'Reset (MUST_CHANGE)'
          : locale === 'ru'
            ? 'Сброшен'
            : 'Reset',
      }));
  }, [result, newPassword, mustChange, locale]);

  const exportMeta = useMemo(
    () => ({
      serverName: connection.name,
      host: connection.host,
      port: connection.port,
      engine: connection.engine,
    }),
    [connection],
  );

  const handleReset = async () => {
    if (submitting || !newPassword || logins.length === 0) return;
    if (isPrivilegedTarget && logins.length === 1 && !confirmPrivileged) return;

    setSubmitting(true);
    setError(null);
    try {
      const res = await apiClient.resetPasswords(connection.id, {
        logins,
        newPassword,
        mustChangeOnFirstLogin: !isPg && mustChange,
        unlock: !isPg && unlock,
        confirmPrivileged: isPrivilegedTarget && logins.length === 1 ? confirmPrivileged : false,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyPassword = async () => {
    try {
      await navigator.clipboard.writeText(newPassword);
      setCopiedPwd(true);
      window.setTimeout(() => setCopiedPwd(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleCopyTable = async () => {
    try {
      await navigator.clipboard.writeText(buildCredentialsTsv(exportMeta, succeededRows));
      setCopiedTable(true);
      window.setTimeout(() => setCopiedTable(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleDownloadCsv = () => {
    const csv = buildCredentialsCsv(exportMeta, succeededRows);
    triggerBlobDownload(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      buildCredentialsFilename('password_reset', 'csv'),
    );
  };

  const handleDownloadXlsx = async () => {
    if (exportingXlsx || succeededRows.length === 0) return;
    setExportingXlsx(true);
    try {
      const { blob, filename } = await apiClient.exportCredentialsXlsx({
        serverName: exportMeta.serverName,
        host: exportMeta.host,
        port: exportMeta.port,
        engine: exportMeta.engine,
        entries: succeededRows,
      });
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setExportingXlsx(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <KeyRound className="h-4 w-4 text-amber-500" />
            <span>{t('admin.resetPwdTitle', { count: logins.length })}</span>
          </h3>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Target logins */}
          <div>
            <div className="mb-1 font-medium text-slate-600 dark:text-slate-300">
              {t('admin.resetPwdTargets')}
            </div>
            <div className="max-h-28 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-950/60">
              <div className="flex flex-wrap gap-1.5">
                {logins.map((login) => (
                  <span
                    key={login}
                    className="rounded bg-white px-2 py-0.5 font-semibold text-slate-800 shadow-sm dark:bg-slate-800 dark:text-slate-100"
                  >
                    {login}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {!result ? (
            <>
              <div className="space-y-1.5">
                <label className="block font-medium text-slate-700 dark:text-slate-200">
                  {t('admin.newPasswordLabel')}
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-3 pr-8 font-mono dark:border-slate-700 dark:bg-slate-800"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyPassword()}
                    title={t('common.copy')}
                    className="rounded-lg border border-slate-200 p-2 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    {copiedPwd ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setNewPassword(generateClientPassword(12))}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('admin.pwdGenerateBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewPassword(DEFAULT_TEMP_PASSWORD)}
                    className="rounded-md border border-slate-200 px-2 py-1 font-mono text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    {t('admin.resetPwdRestoreDefault', { pwd: DEFAULT_TEMP_PASSWORD })}
                  </button>
                </div>
              </div>

              {!isPg ? (
                <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                  <div className="space-y-1">
                    <label className="flex cursor-pointer items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={mustChange}
                        onChange={(e) => setMustChange(e.target.checked)}
                        className="rounded accent-amber-600"
                      />
                      <span>{t('admin.mustChangeLabel')}</span>
                    </label>
                    <p className="ml-6 flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{t('admin.mustChangeWarning18488')}</span>
                    </p>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={unlock}
                      onChange={(e) => setUnlock(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    <span>{t('admin.resetPwdUnlock')}</span>
                  </label>
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-950/50 dark:text-slate-300">
                  {t('admin.pgNoMustChangeNote')}
                </div>
              )}

              {isPrivilegedTarget && logins.length === 1 && (
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-2.5 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                  <input
                    type="checkbox"
                    checked={confirmPrivileged}
                    onChange={(e) => setConfirmPrivileged(e.target.checked)}
                    className="mt-0.5 rounded accent-rose-600"
                  />
                  <span>{t('admin.resetPwdConfirmPrivileged')}</span>
                </label>
              )}

              <div>
                <label className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
                  {t('admin.sqlPreview')}
                </label>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-amber-300">
                  {maskedSqlPreview}
                </pre>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div
                className={`flex items-center gap-2 rounded-xl border p-3 font-semibold ${
                  result.failedCount === 0
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200'
                    : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                }`}
              >
                {result.failedCount === 0 ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                )}
                <span>
                  {t('admin.bulkResultSummary', {
                    ok: result.succeededCount,
                    fail: result.failedCount,
                  })}
                </span>
              </div>

              {result.note && (
                <div className="rounded-lg border border-sky-200 bg-sky-50 p-2.5 text-[11px] text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200">
                  {result.note}
                </div>
              )}

              <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
                {result.results.map((r) => (
                  <div
                    key={r.login}
                    className={`rounded px-2.5 py-1.5 text-[11px] ${
                      r.status === 'ok'
                        ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
                        : 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono font-semibold">
                      <span>{r.login}</span>
                      <span>{r.status === 'ok' ? 'OK' : t('admin.statusError')}</span>
                    </div>
                    {r.error && <div className="mt-0.5 text-[10px]">{r.error}</div>}
                  </div>
                ))}
              </div>

              {succeededRows.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyTable()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                  >
                    {copiedTable ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <ClipboardCopy className="h-3 w-3" />
                    )}
                    {copiedTable ? t('common.copied') : t('admin.exportCopyTsv')}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                  >
                    <Download className="h-3 w-3" />
                    {t('admin.exportCsv')}
                  </button>
                  <button
                    type="button"
                    disabled={exportingXlsx}
                    onClick={() => void handleDownloadXlsx()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                  >
                    {exportingXlsx ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <FileSpreadsheet className="h-3 w-3" />
                    )}
                    {t('admin.exportXlsx')}
                  </button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">
          {!result ? (
            <>
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={
                  submitting ||
                  !newPassword ||
                  (isPrivilegedTarget && logins.length === 1 && !confirmPrivileged)
                }
                onClick={() => void handleReset()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-40"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('admin.resetPwdSubmitBtn')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {t('common.close')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
