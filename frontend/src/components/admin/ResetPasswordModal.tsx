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
import { Badge, Button, inputClasses } from '../ui';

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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="wb-elevated flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-[var(--radius-lg)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-3">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
            <KeyRound className="h-4 w-4 text-[var(--text-secondary)]" />
            <span>{t('admin.resetPwdTitle', { count: logins.length })}</span>
          </h3>
          <Button variant="ghost" size="icon-xs" disabled={submitting} onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto bg-[var(--bg-elevated)] p-4 space-y-3.5 text-xs">
          {/* Target logins */}
          <div>
            <div className="mb-1 font-medium text-[var(--text-secondary)]">
              {t('admin.resetPwdTargets')}
            </div>
            <div className="max-h-28 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-2 font-mono text-[11px]">
              <div className="flex flex-wrap gap-1.5">
                {logins.map((login) => (
                  <Badge key={login} tone="neutral" className="font-mono text-[11px] text-[var(--text)]">
                    {login}
                  </Badge>
                ))}
              </div>
            </div>
          </div>

          {!result ? (
            <>
              <div className="space-y-1.5">
                <label className="block font-medium text-[var(--text-secondary)]">
                  {t('admin.newPasswordLabel')}
                </label>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className={inputClasses('w-full pr-8 font-mono')}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? t('password.hidePassword') : t('password.showPassword')}
                      title={showPassword ? t('password.hidePassword') : t('password.showPassword')}
                      aria-pressed={showPassword}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                    >
                      {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <Button
                    variant="secondary"
                    size="icon"
                    onClick={() => void handleCopyPassword()}
                    title={t('common.copy')}
                  >
                    {copiedPwd ? (
                      <Check className="h-3.5 w-3.5 text-[var(--run)]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setNewPassword(generateClientPassword(12))}
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('admin.pwdGenerateBtn')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    className="font-mono"
                    onClick={() => setNewPassword(DEFAULT_TEMP_PASSWORD)}
                  >
                    {t('admin.resetPwdRestoreDefault', { pwd: DEFAULT_TEMP_PASSWORD })}
                  </Button>
                </div>
              </div>

              {!isPg ? (
                <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-[var(--text)]">
                  <div className="space-y-1">
                    <label className="flex cursor-pointer items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={mustChange}
                        onChange={(e) => setMustChange(e.target.checked)}
                        className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                      />
                      <span>{t('admin.mustChangeLabel')}</span>
                    </label>
                    <p className="ml-6 flex items-start gap-1.5 text-[11px] text-[var(--warning)]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{t('admin.mustChangeWarning18488')}</span>
                    </p>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={unlock}
                      onChange={(e) => setUnlock(e.target.checked)}
                      className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                    />
                    <span>{t('admin.resetPwdUnlock')}</span>
                  </label>
                </div>
              ) : (
                <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 text-[11px] text-[var(--text-secondary)]">
                  {t('admin.pgNoMustChangeNote')}
                </div>
              )}

              {isPrivilegedTarget && logins.length === 1 && (
                <label className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-subtle)] p-2.5 text-[var(--danger)]">
                  <input
                    type="checkbox"
                    checked={confirmPrivileged}
                    onChange={(e) => setConfirmPrivileged(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--danger)]"
                  />
                  <span>{t('admin.resetPwdConfirmPrivileged')}</span>
                </label>
              )}

              <div>
                <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                  {t('admin.sqlPreview')}
                </label>
                <pre className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] text-[var(--text)]">
                  {maskedSqlPreview}
                </pre>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div
                className={`flex items-center gap-2 rounded-[var(--radius-md)] border p-3 font-semibold text-[var(--text)] ${
                  result.failedCount === 0
                    ? 'border-[var(--run)] bg-[var(--run-subtle)]'
                    : 'border-[var(--warning)] bg-[var(--warning-subtle)]'
                }`}
              >
                {result.failedCount === 0 ? (
                  <CheckCircle2 className="h-4 w-4 text-[var(--run)]" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-[var(--warning)]" />
                )}
                <span className="tabular-nums">
                  {t('admin.bulkResultSummary', {
                    ok: result.succeededCount,
                    fail: result.failedCount,
                  })}
                </span>
              </div>

              {result.note && (
                <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--accent-subtle)] p-2.5 text-[11px] text-[var(--text)]">
                  {result.note}
                </div>
              )}

              <div className="max-h-44 space-y-1 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-2">
                {result.results.map((r) => (
                  <div
                    key={r.login}
                    className={`rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px] ${
                      r.status === 'ok'
                        ? 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text)]'
                        : 'border-[var(--danger)] bg-[var(--danger-subtle)] text-[var(--danger)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono font-semibold">
                      <span>{r.login}</span>
                      <span className={r.status === 'ok' ? 'text-[var(--run)]' : 'text-[var(--danger)]'}>
                        {r.status === 'ok' ? 'OK' : t('admin.statusError')}
                      </span>
                    </div>
                    {r.error && <div className="mt-0.5 text-[10px]">{r.error}</div>}
                  </div>
                ))}
              </div>

              {succeededRows.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  <Button variant="secondary" size="xs" onClick={() => void handleCopyTable()}>
                    {copiedTable ? (
                      <Check className="h-3 w-3 text-[var(--run)]" />
                    ) : (
                      <ClipboardCopy className="h-3 w-3" />
                    )}
                    {copiedTable ? t('common.copied') : t('admin.exportCopyTsv')}
                  </Button>
                  <Button variant="secondary" size="xs" onClick={handleDownloadCsv}>
                    <Download className="h-3 w-3" />
                    {t('admin.exportCsv')}
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    disabled={exportingXlsx}
                    onClick={() => void handleDownloadXlsx()}
                  >
                    {exportingXlsx ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <FileSpreadsheet className="h-3 w-3" />
                    )}
                    {t('admin.exportXlsx')}
                  </Button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-subtle)] p-2.5 text-[var(--danger)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          {!result ? (
            <>
              <Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button
                variant={isPrivilegedTarget && logins.length === 1 ? 'danger' : 'primary'}
                size="sm"
                disabled={
                  submitting ||
                  !newPassword ||
                  (isPrivilegedTarget && logins.length === 1 && !confirmPrivileged)
                }
                onClick={() => void handleReset()}
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('admin.resetPwdSubmitBtn')}
              </Button>
            </>
          ) : (
            <Button variant="primary" size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
