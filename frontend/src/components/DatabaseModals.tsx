import React, { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { apiClient } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { ConnectionCapabilities, ConnectionSummary } from '../types/api';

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {t('admin.createDb')}
          </h3>
          <button type="button" onClick={onClose}>
            <X className="h-4 w-4 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
              {t('admin.dbName')} *
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          {isPg && (
            <div>
              <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                {t('admin.dbEncoding')}
              </label>
              <input
                type="text"
                value={encoding}
                onChange={(e) => setEncoding(e.target.value)}
                placeholder="UTF8"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
              {t('admin.dbCollation')}
            </label>
            <input
              type="text"
              value={collation}
              onChange={(e) => setCollation(e.target.value)}
              placeholder={isPg ? 'C.UTF-8' : 'Cyrillic_General_CI_AS'}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          {isAdmin && (
            <div>
              <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                {t('admin.dbOwner')}
              </label>
              <input
                type="text"
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                placeholder={t('admin.dbOptionalPlaceholder')}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          )}

          {isPg && (
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-200">
              <input
                type="checkbox"
                checked={restrictPublicConnect}
                onChange={(e) => setRestrictPublicConnect(e.target.checked)}
                className="mt-0.5 rounded accent-indigo-600"
              />
              <span>{t('admin.dbRestrictPublicConnect')}</span>
            </label>
          )}

          <div>
            <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
              {t('admin.sqlPreview')}
            </label>
            <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-300">
              {sqlPreview || '-- ...'}
            </pre>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              {error}
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={!name.trim() || submitting}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('admin.createDb')}
          </button>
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-5 shadow-xl dark:border-rose-900/60 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-300">
            <AlertTriangle className="h-4 w-4" />
            {t('admin.dropDbTitle', { name: databaseName })}
          </h3>
          <button type="button" onClick={onClose}>
            <X className="h-4 w-4 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200" />
          </button>
        </div>

        <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">
          {t('admin.dropDbWarning')}
        </p>

        <div className="mt-4 space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
              {t('admin.dropDbConfirmLabel')}{' '}
              <code className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                {databaseName}
              </code>
            </label>
            <input
              type="text"
              autoFocus
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              placeholder={databaseName}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={forceDisconnect}
              onChange={(e) => setForceDisconnect(e.target.checked)}
              className="rounded accent-rose-600"
            />
            <span>{t('admin.dropDbForce')}</span>
          </label>

          <div>
            <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
              {t('admin.sqlPreview')}
            </label>
            <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-rose-300">
              {sqlPreview || '-- ...'}
            </pre>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              {error}
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={confirmName.trim() !== databaseName || submitting}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-40"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('admin.dropDb')}
          </button>
        </div>
      </div>
    </div>
  );
};
