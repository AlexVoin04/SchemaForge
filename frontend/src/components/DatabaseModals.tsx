import React, { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { apiClient } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { ConnectionCapabilities, ConnectionSummary } from '../types/api';
import { Button, inputClasses } from './ui';

interface CreateDatabaseModalProps {
  connection: ConnectionSummary;
  capabilities?: ConnectionCapabilities;
  locale: Locale;
  onClose: () => void;
  onSuccess: (dbName: string) => void | Promise<void>;
}

export const CreateDatabaseModal: React.FC<CreateDatabaseModalProps> = ({
  connection,
  capabilities,
  locale,
  onClose,
  onSuccess,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const isPg = connection.engine === 'postgres';
  const isAdmin = capabilities?.isAdmin === true;

  const [name, setName] = useState('');
  const [encoding, setEncoding] = useState(isPg ? 'UTF8' : '');
  const [collation, setCollation] = useState('');
  const [owner, setOwner] = useState('');
  const [restrictPublicConnect, setRestrictPublicConnect] = useState(isPg);
  const [sqlPreview, setSqlPreview] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = name.trim();
    if (!trimmed) {
      setSqlPreview('');
      return;
    }
    let cancelled = false;
    apiClient
      .previewCreateDatabase(connection.id, {
        name: trimmed,
        encoding: isPg ? encoding.trim() || undefined : undefined,
        collation: collation.trim() || undefined,
        owner: isAdmin ? owner.trim() || undefined : undefined,
        restrictPublicConnect: isPg ? restrictPublicConnect : false,
      })
      .then((res) => {
        if (!cancelled) setSqlPreview(res.sql);
      })
      .catch(() => {
        if (!cancelled) setSqlPreview('');
      });
    return () => {
      cancelled = true;
    };
  }, [connection.id, isPg, isAdmin, name, encoding, collation, owner, restrictPublicConnect]);

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createDatabase(connection.id, {
        name: trimmed,
        encoding: isPg ? encoding.trim() || undefined : undefined,
        collation: collation.trim() || undefined,
        owner: isAdmin ? owner.trim() || undefined : undefined,
        restrictPublicConnect: isPg ? restrictPublicConnect : false,
      });
      await onSuccess(trimmed);
      onClose();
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
      <div className="wb-elevated w-full max-w-lg overflow-hidden rounded-[var(--radius-lg)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <h3 className="text-xs font-semibold text-[var(--text)]">{t('admin.createDb')}</h3>
          <Button variant="ghost" size="icon-xs" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="space-y-3 bg-[var(--bg-elevated)] p-4 text-xs">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('admin.dbName')} *
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClasses('w-full h-8 font-mono')}
            />
          </div>

          {isPg && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('admin.dbEncoding')}
              </label>
              <input
                type="text"
                value={encoding}
                onChange={(e) => setEncoding(e.target.value)}
                placeholder="UTF8"
                className={inputClasses('w-full h-8 font-mono')}
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('admin.dbCollation')}
            </label>
            <input
              type="text"
              value={collation}
              onChange={(e) => setCollation(e.target.value)}
              placeholder={isPg ? 'C.UTF-8' : 'Cyrillic_General_CI_AS'}
              className={inputClasses('w-full h-8 font-mono')}
            />
          </div>

          {isAdmin && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('admin.dbOwner')}
              </label>
              <input
                type="text"
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                placeholder={t('admin.dbOptionalPlaceholder')}
                className={inputClasses('w-full h-8 font-mono')}
              />
            </div>
          )}

          {isPg && (
            <label className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 text-[var(--text)]">
              <input
                type="checkbox"
                checked={restrictPublicConnect}
                onChange={(e) => setRestrictPublicConnect(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded-[2px]"
              />
              <span>{t('admin.dbRestrictPublicConnect')}</span>
            </label>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('admin.sqlPreview')}
            </label>
            <pre className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] text-[var(--text)]">
              {sqlPreview || '-- ...'}
            </pre>
          </div>

          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-[var(--danger)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!name.trim() || submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('admin.createDb')}
          </Button>
        </div>
      </div>
    </div>
  );
};

interface DropDatabaseModalProps {
  connection: ConnectionSummary;
  databaseName: string;
  locale: Locale;
  onClose: () => void;
  onSuccess: (dbName: string) => void | Promise<void>;
}

export const DropDatabaseModal: React.FC<DropDatabaseModalProps> = ({
  connection,
  databaseName,
  locale,
  onClose,
  onSuccess,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [confirmName, setConfirmName] = useState('');
  const [forceDisconnect, setForceDisconnect] = useState(false);
  const [sqlPreview, setSqlPreview] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .previewDropDatabase(connection.id, {
        name: databaseName,
        confirmName: databaseName,
        forceDisconnect,
      })
      .then((res) => {
        if (!cancelled) setSqlPreview(res.sql);
      })
      .catch(() => {
        if (!cancelled) setSqlPreview('');
      });
    return () => {
      cancelled = true;
    };
  }, [connection.id, databaseName, forceDisconnect]);

  const handleSubmit = async () => {
    if (confirmName.trim() !== databaseName || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.dropDatabase(connection.id, {
        name: databaseName,
        confirmName: confirmName.trim(),
        forceDisconnect,
      });
      await onSuccess(databaseName);
      onClose();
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
      <div className="wb-elevated w-full max-w-lg overflow-hidden rounded-[var(--radius-lg)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <h3 className="flex items-center gap-2 text-xs font-semibold text-[var(--danger)]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{t('admin.dropDbTitle', { name: databaseName })}</span>
          </h3>
          <Button variant="ghost" size="icon-xs" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="space-y-3 bg-[var(--bg-elevated)] p-4 text-xs">
          <p className="text-[var(--text-secondary)]">{t('admin.dropDbWarning')}</p>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('admin.dropDbConfirmLabel')}{' '}
              <code className="rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] px-1.5 py-0.5 font-mono text-[var(--danger)]">
                {databaseName}
              </code>
            </label>
            <input
              type="text"
              autoFocus
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              placeholder={databaseName}
              className={inputClasses('w-full h-8 font-mono')}
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
            <input
              type="checkbox"
              checked={forceDisconnect}
              onChange={(e) => setForceDisconnect(e.target.checked)}
              className="h-3.5 w-3.5 rounded-[2px]"
            />
            <span>{t('admin.dropDbForce')}</span>
          </label>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('admin.sqlPreview')}
            </label>
            <pre className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] text-[var(--danger)]">
              {sqlPreview || '-- ...'}
            </pre>
          </div>

          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-[var(--danger)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={confirmName.trim() !== databaseName || submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('admin.dropDb')}
          </Button>
        </div>
      </div>
    </div>
  );
};
