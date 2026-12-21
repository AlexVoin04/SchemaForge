import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  Loader2,
  Printer,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { ApiError, apiClient } from '../../api/client';
import { translate, type Locale, type TranslationKey } from '../../i18n';
import type {
  BulkCreateRolesResponse,
  ConflictPolicy,
  ConnectionSummary,
  PasswordMode,
  RoleInfo,
} from '../../types/api';
import {
  buildCredentialsCsv,
  buildCredentialsFilename,
  buildCredentialsTsv,
  buildCredentialsTxt,
  DEFAULT_TEMP_PASSWORD,
  generateClientPassword,
  generateLoginPreviewList,
  mapGroupNameServerError,
  openPrintableCardsWindow,
  triggerBlobDownload,
  validateGroupName,
  type CredentialRow,
  type CredentialServerMeta,
  type GroupNameValidationError,
} from '../../utils/credentials';

const GROUP_NAME_ERROR_KEYS: Record<GroupNameValidationError, TranslationKey> = {
  empty: 'admin.bulkCreateErrGroupEmpty',
  tooLong: 'admin.bulkCreateErrGroupTooLong',
  nulByte: 'admin.bulkCreateErrGroupNulByte',
  leadingDotOrHyphen: 'admin.bulkCreateErrGroupLeadingChar',
  doubleDot: 'admin.bulkCreateErrGroupDoubleDot',
  invalidChars: 'admin.bulkCreateErrGroupInvalidChars',
};

interface BulkCreateRolesModalProps {
  connection: ConnectionSummary;
  existingRoles: RoleInfo[];
  locale: Locale;
  onClose: () => void;
  onCreated: () => void | Promise<void>;
}

export const BulkCreateRolesModal: React.FC<BulkCreateRolesModalProps> = ({
  connection,
  existingRoles,
  locale,
  onClose,
  onCreated,
}) => {
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const isPg = connection.engine === 'postgres';

  // Step 1: Form config
  const [groupName, setGroupName] = useState('');
  const [count, setCount] = useState(24);
  const [startNumber, setStartNumber] = useState(1);
  const [padMode, setPadMode] = useState<'auto' | '2' | '3'>('auto');
  const [separator, setSeparator] = useState('-');
  const [passwordMode, setPasswordMode] = useState<PasswordMode>('random');
  const [passwordLength, setPasswordLength] = useState(12);
  const [fixedPassword, setFixedPassword] = useState(DEFAULT_TEMP_PASSWORD);
  const [showFixedPwd, setShowFixedPwd] = useState(true);
  const [onConflict, setOnConflict] = useState<ConflictPolicy>('skip');

  // MSSQL options
  const [assignStudentRole, setAssignStudentRole] = useState(true);
  const [grantCreateAnyDb, setGrantCreateAnyDb] = useState(true);
  const [denyViewAnyDb, setDenyViewAnyDb] = useState(false);
  const [checkPolicy, setCheckPolicy] = useState(true);
  const [mustChange, setMustChange] = useState(false);

  // PG options
  const [canCreateDb, setCanCreateDb] = useState(true);
  const [connectionLimit, setConnectionLimit] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 2: Results & export
  const [result, setResult] = useState<BulkCreateRolesResponse | null>(null);
  const [exportServerName, setExportServerName] = useState(connection.name);
  const [exportHost, setExportHost] = useState(connection.host);
  const [exportPort, setExportPort] = useState(String(connection.port));
  const [showResultPasswords, setShowResultPasswords] = useState(true);
  const [exportedOnce, setExportedOnce] = useState(false);
  const [copiedTsv, setCopiedTsv] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  const existingRoleNames = useMemo(
    () => new Set(existingRoles.map((r) => r.name.trim().toLowerCase())),
    [existingRoles],
  );

  const padWidth = padMode === 'auto' ? null : Number(padMode);

  const groupNameError = useMemo(() => validateGroupName(groupName), [groupName]);
  const showGroupNameError = groupName.length > 0 && groupNameError !== null;
  const groupNameErrorText = showGroupNameError ? t(GROUP_NAME_ERROR_KEYS[groupNameError]) : null;

  const previewLogins = useMemo(
    () =>
      groupNameError
        ? []
        : generateLoginPreviewList({
            groupName,
            startNumber,
            count,
            padWidth,
            separator,
          }),
    [groupName, groupNameError, startNumber, count, padWidth, separator],
  );

  const conflictCount = useMemo(
    () =>
      previewLogins.filter((item) => existingRoleNames.has(item.login.toLowerCase())).length,
    [previewLogins, existingRoleNames],
  );

  const maskedSqlPreview = useMemo(() => {
    const first = previewLogins[0]?.login || `${(!groupNameError && groupName.trim()) || 'group'}${separator}01`;
    if (isPg) {
      const qFirst = `"${first.replace(/"/g, '""')}"`;
      const limitNum = Number(connectionLimit);
      const limitClause =
        connectionLimit.trim() !== '' && Number.isFinite(limitNum)
          ? ` CONNECTION LIMIT ${Math.trunc(limitNum)}`
          : '';
      return `CREATE ROLE ${qFirst} WITH LOGIN NOSUPERUSER NOCREATEROLE ${
        canCreateDb ? 'CREATEDB' : 'NOCREATEDB'
      }${limitClause} PASSWORD '********';`;
    }
    const qFirst = `[${first.replace(/]/g, ']]')}]`;
    const lines: string[] = [];
    if (assignStudentRole) {
      lines.push(
        `IF NOT EXISTS (... name = N'student_role') CREATE SERVER ROLE [student_role];`,
        `GRANT CREATE ANY DATABASE TO [student_role];`,
      );
    }
    const pwdOpts = mustChange
      ? `PASSWORD = N'********' MUST_CHANGE, CHECK_POLICY = ON, CHECK_EXPIRATION = ON`
      : `PASSWORD = N'********', CHECK_POLICY = ${checkPolicy ? 'ON' : 'OFF'}, CHECK_EXPIRATION = OFF`;
    lines.push(`CREATE LOGIN ${qFirst} WITH ${pwdOpts};`);
    if (assignStudentRole) {
      lines.push(`ALTER SERVER ROLE [student_role] ADD MEMBER ${qFirst};`);
    } else if (grantCreateAnyDb) {
      lines.push(`GRANT CREATE ANY DATABASE TO ${qFirst};`);
    }
    if (denyViewAnyDb) {
      lines.push(`DENY VIEW ANY DATABASE TO ${qFirst};`);
    }
    if (previewLogins.length > 1) {
      lines.push(`-- ... (${previewLogins.length} accounts total)`);
    }
    return lines.join('\n');
  }, [
    previewLogins,
    groupName,
    groupNameError,
    separator,
    isPg,
    canCreateDb,
    connectionLimit,
    assignStudentRole,
    grantCreateAnyDb,
    denyViewAnyDb,
    checkPolicy,
    mustChange,
  ]);

  const createdEntries: CredentialRow[] = useMemo(() => {
    if (!result) return [];
    return result.results
      .filter((r) => r.status === 'created' && r.password)
      .map((r) => ({
        groupName: result.groupName,
        number: r.number,
        login: r.login,
        password: r.password ?? '',
        note: mustChange
          ? locale === 'ru'
            ? 'Сменить при первом входе (MUST_CHANGE)'
            : 'Change on first login (MUST_CHANGE)'
          : locale === 'ru'
            ? 'Рекомендуется сменить пароль при входе'
            : 'Recommended to change password after login',
      }));
  }, [result, mustChange, locale]);

  const exportMeta: CredentialServerMeta = useMemo(
    () => ({
      serverName: exportServerName.trim() || connection.name,
      host: exportHost.trim() || connection.host,
      port: Number(exportPort) || connection.port,
      engine: connection.engine,
    }),
    [exportServerName, exportHost, exportPort, connection],
  );

  const handleSubmit = async () => {
    const cleanGroup = groupName.trim();
    const validationErr = validateGroupName(groupName);
    if (validationErr) {
      setError(t(GROUP_NAME_ERROR_KEYS[validationErr]));
      return;
    }
    if (count < 1 || count > 200 || submitting) return;
    if (passwordMode === 'fixed' && !fixedPassword) {
      setError(t('admin.bulkCreateErrFixedPwdRequired'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const parsedLimit =
        isPg && connectionLimit.trim() !== '' && Number.isFinite(Number(connectionLimit))
          ? Math.trunc(Number(connectionLimit))
          : undefined;
      const res = await apiClient.bulkCreateRoles(connection.id, {
        groupName: cleanGroup,
        count,
        startNumber,
        padWidth,
        separator,
        passwordMode,
        fixedPassword: passwordMode === 'fixed' ? fixedPassword : undefined,
        passwordLength: passwordMode === 'random' ? passwordLength : undefined,
        onConflict,
        assignStudentRole: !isPg && assignStudentRole,
        grantCreateAnyDb: !isPg && grantCreateAnyDb,
        denyViewAnyDb: !isPg && denyViewAnyDb,
        checkPolicy: !isPg && checkPolicy,
        mustChangeOnFirstLogin: !isPg && mustChange,
        canCreateDb: isPg && canCreateDb,
        connectionLimit: parsedLimit,
      });
      setResult(res);
      setExportServerName(res.server.serverName || connection.name);
      setExportHost(res.server.host || connection.host);
      setExportPort(String(res.server.port || connection.port));
      setExportedOnce(false);
      await onCreated();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_IDENTIFIER') {
        const mapped = mapGroupNameServerError(err.message);
        if (mapped) {
          setError(t(GROUP_NAME_ERROR_KEYS[mapped]));
          return;
        }
      }
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportXlsx = async () => {
    if (createdEntries.length === 0 || exportingXlsx) return;
    setExportingXlsx(true);
    setError(null);
    try {
      const { blob, filename } = await apiClient.exportCredentialsXlsx({
        serverName: exportMeta.serverName,
        host: exportMeta.host,
        port: exportMeta.port,
        engine: exportMeta.engine,
        entries: createdEntries,
      });
      triggerBlobDownload(blob, filename);
      setExportedOnce(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setExportingXlsx(false);
    }
  };

  const handleExportCsv = () => {
    if (createdEntries.length === 0) return;
    const csv = buildCredentialsCsv(exportMeta, createdEntries);
    triggerBlobDownload(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      buildCredentialsFilename(result?.groupName || groupName, 'csv'),
    );
    setExportedOnce(true);
  };

  const handleExportTxt = () => {
    if (createdEntries.length === 0) return;
    const txt = buildCredentialsTxt(exportMeta, createdEntries);
    triggerBlobDownload(
      new Blob([txt], { type: 'text/plain;charset=utf-8' }),
      buildCredentialsFilename(result?.groupName || groupName, 'txt'),
    );
    setExportedOnce(true);
  };

  const handlePrintCards = () => {
    if (createdEntries.length === 0) return;
    setPrintError(null);
    const ok = openPrintableCardsWindow(exportMeta, createdEntries);
    if (!ok) {
      setPrintError(t('admin.credentialsPopupBlocked'));
    } else {
      setExportedOnce(true);
    }
  };

  const handleCopyTsv = async () => {
    if (createdEntries.length === 0) return;
    try {
      await navigator.clipboard.writeText(buildCredentialsTsv(exportMeta, createdEntries));
      setCopiedTsv(true);
      setExportedOnce(true);
      window.setTimeout(() => setCopiedTsv(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSafeClose = () => {
    if (submitting) return;
    if (result && createdEntries.length > 0 && !exportedOnce) {
      if (!window.confirm(t('admin.bulkCreateCloseConfirm'))) {
        return;
      }
    }
    onClose();
  };

  const previewSummary = useMemo(() => {
    if (previewLogins.length === 0) return '';
    if (previewLogins.length <= 6) {
      return previewLogins.map((p) => p.login).join(', ');
    }
    const head = previewLogins.slice(0, 3).map((p) => p.login).join(', ');
    const tail = previewLogins.slice(-2).map((p) => p.login).join(', ');
    return `${head}, ..., ${tail}`;
  }, [previewLogins]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <Users className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {t('admin.bulkCreateTitle')}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {result ? t('admin.bulkCreateStep2Subtitle') : t('admin.bulkCreateStep1Subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 text-xs space-y-4">
          {!result ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="lg:col-span-2">
                  <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.bulkCreateGroupName')} *
                  </label>
                  <input
                    type="text"
                    autoFocus
                    value={groupName}
                    onChange={(e) => {
                      setGroupName(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="24.101"
                    aria-invalid={showGroupNameError}
                    className={`w-full rounded-lg border bg-white px-3 py-1.5 font-mono focus:outline-none focus:ring-2 dark:bg-slate-800 ${
                      showGroupNameError
                        ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/20 dark:border-rose-600'
                        : 'border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 dark:border-slate-700'
                    }`}
                  />
                  {groupNameErrorText ? (
                    <p className="mt-1 flex items-start gap-1 text-[11px] text-rose-600 dark:text-rose-400">
                      <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                      <span>{groupNameErrorText}</span>
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {t('admin.bulkCreateGroupHint')}
                    </p>
                  )}
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.bulkCreateCount')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={count}
                    onChange={(e) => setCount(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.bulkCreateStartNumber')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={9999}
                    value={startNumber}
                    onChange={(e) => setStartNumber(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.bulkCreatePadFormat')}
                  </label>
                  <select
                    value={padMode}
                    onChange={(e) => setPadMode(e.target.value as 'auto' | '2' | '3')}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="auto">{t('admin.bulkCreatePadAuto')}</option>
                    <option value="2">{t('admin.bulkCreatePad2')}</option>
                    <option value="3">{t('admin.bulkCreatePad3')}</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.bulkCreateSeparator')}
                  </label>
                  <select
                    value={separator}
                    onChange={(e) => setSeparator(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="-">-</option>
                    <option value="_">_</option>
                    <option value=".">.</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.bulkCreateConflictPolicy')}
                  </label>
                  <select
                    value={onConflict}
                    onChange={(e) => setOnConflict(e.target.value as ConflictPolicy)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="skip">{t('admin.bulkCreateConflictSkip')}</option>
                    <option value="stop">{t('admin.bulkCreateConflictStop')}</option>
                  </select>
                </div>
              </div>

              {/* Password mode */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex cursor-pointer items-center gap-2 font-medium">
                    <input
                      type="radio"
                      checked={passwordMode === 'random'}
                      onChange={() => setPasswordMode('random')}
                      className="accent-indigo-600"
                    />
                    <span>{t('admin.bulkCreatePwdRandom')}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 font-medium">
                    <input
                      type="radio"
                      checked={passwordMode === 'fixed'}
                      onChange={() => setPasswordMode('fixed')}
                      className="accent-indigo-600"
                    />
                    <span>{t('admin.bulkCreatePwdFixed')}</span>
                  </label>
                </div>

                {passwordMode === 'random' ? (
                  <div className="flex items-center gap-3">
                    <label className="text-slate-600 dark:text-slate-300">
                      {t('admin.bulkCreatePwdLength')}:
                    </label>
                    <input
                      type="number"
                      min={8}
                      max={32}
                      value={passwordLength}
                      onChange={(e) =>
                        setPasswordLength(Math.max(8, Math.min(32, Number(e.target.value) || 12)))
                      }
                      className="w-20 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono dark:border-slate-700 dark:bg-slate-800"
                    />
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t('admin.bulkCreatePwdHint')}
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[200px] max-w-xs">
                      <input
                        type={showFixedPwd ? 'text' : 'password'}
                        value={fixedPassword}
                        onChange={(e) => setFixedPassword(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-3 pr-8 font-mono dark:border-slate-700 dark:bg-slate-800"
                      />
                      <button
                        type="button"
                        onClick={() => setShowFixedPwd((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        {showFixedPwd ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFixedPassword(generateClientPassword(passwordLength))}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {t('admin.pwdGenerateBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setFixedPassword(DEFAULT_TEMP_PASSWORD)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                    >
                      {DEFAULT_TEMP_PASSWORD}
                    </button>
                  </div>
                )}
              </div>

              {/* Engine-specific permissions */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/50">
                <h4 className="font-semibold text-slate-800 dark:text-slate-100">
                  {t('admin.bulkCreatePermsTitle')}
                </h4>
                {!isPg ? (
                  <>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={assignStudentRole}
                        onChange={(e) => setAssignStudentRole(e.target.checked)}
                        className="rounded accent-emerald-600"
                      />
                      <span>{t('admin.bulkCreateAssignStudentRole')}</span>
                    </label>
                    {!assignStudentRole && (
                      <label className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={grantCreateAnyDb}
                          onChange={(e) => setGrantCreateAnyDb(e.target.checked)}
                          className="rounded accent-indigo-600"
                        />
                        <span>{t('admin.roleCreateDbMssql')}</span>
                      </label>
                    )}
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={denyViewAnyDb}
                        onChange={(e) => setDenyViewAnyDb(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      <span>{t('admin.roleDenyViewAnyDb')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checkPolicy}
                        disabled={mustChange}
                        onChange={(e) => setCheckPolicy(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      <span>{t('admin.bulkCreateCheckPolicy')}</span>
                    </label>
                    <div className="space-y-1">
                      <label className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={mustChange}
                          onChange={(e) => {
                            setMustChange(e.target.checked);
                            if (e.target.checked) setCheckPolicy(true);
                          }}
                          className="rounded accent-amber-600"
                        />
                        <span>{t('admin.mustChangeLabel')}</span>
                      </label>
                      <p className="ml-6 flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{t('admin.mustChangeWarning18488')}</span>
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={canCreateDb}
                        onChange={(e) => setCanCreateDb(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      <span>{t('admin.roleCreateDbPg')}</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <label className="text-slate-600 dark:text-slate-300">
                        {t('admin.bulkCreateConnectionLimit')}:
                      </label>
                      <input
                        type="number"
                        min={-1}
                        max={10000}
                        placeholder="—"
                        value={connectionLimit}
                        onChange={(e) => setConnectionLimit(e.target.value)}
                        className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t('admin.pgNoMustChangeNote')}
                    </p>
                  </>
                )}
              </div>

              {/* Live preview */}
              {previewLogins.length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 dark:border-indigo-900/60 dark:bg-indigo-950/30">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-indigo-900 dark:text-indigo-200">
                      {t('admin.bulkCreatePreviewLogins', { count: previewLogins.length })}
                    </span>
                    {conflictCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                        <AlertTriangle className="h-3 w-3" />
                        {t('admin.bulkCreateConflictsBadge', { count: conflictCount })}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-slate-700 dark:text-slate-200">
                    {previewSummary}
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                  {t('admin.sqlPreview')}
                </label>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-300">
                  {maskedSqlPreview}
                </pre>
              </div>
            </>
          ) : (
            /* Step 2: Results & Export */
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{t('admin.credentialsOneTimeWarning')}</span>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {t('admin.bulkCreateStatCreated', { count: result.createdCount })}
                </span>
                {result.skippedCount > 0 && (
                  <span className="rounded-full bg-amber-100 px-2.5 py-1 font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    {t('admin.bulkCreateStatSkipped', { count: result.skippedCount })}
                  </span>
                )}
                {result.errorCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-1 font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                    <AlertCircle className="h-3.5 w-3.5" />
                    {t('admin.bulkCreateStatErrors', { count: result.errorCount })}
                  </span>
                )}
              </div>

              {/* Editable export connection metadata */}
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-950/50">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    {t('admin.exportServerName')}
                  </label>
                  <input
                    type="text"
                    value={exportServerName}
                    onChange={(e) => setExportServerName(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    {t('admin.exportHostForStudents')}
                  </label>
                  <input
                    type="text"
                    value={exportHost}
                    onChange={(e) => setExportHost(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    {t('login.port')}
                  </label>
                  <input
                    type="text"
                    value={exportPort}
                    onChange={(e) => setExportPort(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>

              {/* Export toolbar */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={createdEntries.length === 0 || exportingXlsx}
                  onClick={() => void handleExportXlsx()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                >
                  {exportingXlsx ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                  )}
                  {t('admin.exportXlsx')}
                </button>
                <button
                  type="button"
                  disabled={createdEntries.length === 0}
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t('admin.exportCsv')}
                </button>
                <button
                  type="button"
                  disabled={createdEntries.length === 0}
                  onClick={handleExportTxt}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <FileText className="h-3.5 w-3.5" />
                  {t('admin.exportTxt')}
                </button>
                <button
                  type="button"
                  disabled={createdEntries.length === 0}
                  onClick={handlePrintCards}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Printer className="h-3.5 w-3.5" />
                  {t('admin.exportPrintCards')}
                </button>
                <button
                  type="button"
                  disabled={createdEntries.length === 0}
                  onClick={() => void handleCopyTsv()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  {copiedTsv ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <ClipboardCopy className="h-3.5 w-3.5" />
                  )}
                  {copiedTsv ? t('common.copied') : t('admin.exportCopyTsv')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowResultPasswords((v) => !v)}
                  className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {showResultPasswords ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  {showResultPasswords ? t('admin.hidePasswords') : t('admin.showPasswords')}
                </button>
              </div>

              {printError && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  {printError}
                </div>
              )}

              {/* Results table */}
              <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                    <tr>
                      <th className="w-12 px-3 py-2">#</th>
                      <th className="px-3 py-2">{t('admin.roleName')}</th>
                      <th className="px-3 py-2">{t('admin.rolePassword')}</th>
                      <th className="px-3 py-2">{t('admin.studentSetupStatus')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {result.results.map((item) => (
                      <tr key={`${item.index}-${item.login}`}>
                        <td className="px-3 py-1.5 font-mono text-slate-500">{item.number}</td>
                        <td className="px-3 py-1.5 font-mono font-medium">{item.login}</td>
                        <td className="px-3 py-1.5 font-mono">
                          {item.password
                            ? showResultPasswords
                              ? item.password
                              : '••••••••'
                            : '—'}
                        </td>
                        <td className="px-3 py-1.5">
                          {item.status === 'created' && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              {t('admin.statusCreated')}
                            </span>
                          )}
                          {item.status === 'skipped' && (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              {t('admin.statusSkipped')}
                            </span>
                          )}
                          {item.status === 'error' && (
                            <div className="space-y-0.5">
                              <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                {t('admin.statusError')}
                              </span>
                              {item.error && (
                                <div className="text-[10px] text-rose-600 dark:text-rose-300">
                                  {item.error}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
                onClick={handleSafeClose}
                className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={groupNameError !== null || count < 1 || submitting}
                onClick={() => void handleSubmit()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('admin.bulkCreateSubmitBtn', { count: previewLogins.length })}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleSafeClose}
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
