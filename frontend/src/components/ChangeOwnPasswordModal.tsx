import React, { useCallback, useState } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, KeyRound, Loader2, X } from 'lucide-react';
import { apiClient } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { ConnectionSummary } from '../types/api';
import { Button, inputClasses } from './ui';

interface ChangeOwnPasswordModalProps {
  connection: ConnectionSummary;
  locale: Locale;
  onClose: () => void;
}

export const ChangeOwnPasswordModal: React.FC<ChangeOwnPasswordModalProps> = ({
  connection,
  locale,
  onClose,
}) => {
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const mismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSubmit =
    !submitting &&
    oldPassword.length > 0 &&
    newPassword.length > 0 &&
    newPassword === confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.changeOwnPassword(connection.id, {
        oldPassword,
        newPassword,
      });
      setSuccess(true);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        role="dialog"
        aria-modal="true"
        className="wb-elevated w-full max-w-md overflow-hidden rounded-[var(--radius-lg)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
              <KeyRound className="h-4 w-4 text-[var(--text-secondary)]" />
              <span>{t('password.changeTitle')}</span>
            </h3>
            <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
              {connection.username}@{connection.host}:{connection.port}
            </p>
          </div>
          <Button variant="ghost" size="icon-xs" disabled={submitting} onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        {/* Body */}
        <div className="space-y-3 bg-[var(--bg-elevated)] p-4 text-xs">
          {success ? (
            <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] p-3 text-[var(--run)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{t('password.changeSuccess')}</span>
            </div>
          ) : (
            <>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('password.currentLabel')}
                </label>
                <div className="relative">
                  <input
                    type={showPasswords ? 'text' : 'password'}
                    autoFocus
                    value={oldPassword}
                    onChange={(e) => setOldPassword(e.target.value)}
                    className={inputClasses('w-full h-8 pr-8 font-mono')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasswords((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                  >
                    {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('password.newLabel')}
                </label>
                <input
                  type={showPasswords ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className={inputClasses('w-full h-8 font-mono')}
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('password.confirmLabel')}
                </label>
                <input
                  type={showPasswords ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className={inputClasses(
                    `w-full h-8 font-mono ${
                      mismatch ? 'border-[var(--danger)] focus:border-[var(--danger)]' : ''
                    }`,
                  )}
                />
                {mismatch && (
                  <p className="mt-1 text-[11px] text-[var(--danger)]">
                    {t('password.mismatchError')}
                  </p>
                )}
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-[var(--danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          {success ? (
            <Button variant="primary" size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={!canSubmit}>
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('password.submitBtn')}
              </Button>
            </>
          )}
        </div>
      </form>
    </div>
  );
};
