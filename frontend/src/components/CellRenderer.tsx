import React, { useEffect, useState } from 'react';
import { Braces, Check, Copy, Maximize2, X } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { CellValue } from '../types/api';

export function cellToEditableString(cell: CellValue): string {
  switch (cell.type) {
    case 'null':
      return '';
    case 'bool':
      return cell.value ? 'true' : 'false';
    case 'json':
      return JSON.stringify(cell.value, null, 2);
    default:
      return String(cell.value);
  }
}

export function stringToCellValue(raw: string, dataType: string): CellValue {
  const lower = dataType.toLowerCase();
  if (lower.includes('json')) {
    try {
      return { type: 'json', value: JSON.parse(raw) };
    } catch {
      return { type: 'text', value: raw };
    }
  }
  if (lower === 'bool' || lower === 'boolean' || lower === 'bit') {
    const t = raw.trim().toLowerCase();
    if (t === 'true' || t === '1' || t === 't') return { type: 'bool', value: true };
    if (t === 'false' || t === '0' || t === 'f') return { type: 'bool', value: false };
  }
  if (
    lower === 'int2' ||
    lower === 'int4' ||
    lower === 'smallint' ||
    lower === 'tinyint' ||
    lower === 'integer' ||
    lower === 'int' ||
    lower === 'serial'
  ) {
    const n = Number(raw.trim());
    if (raw.trim() !== '' && Number.isInteger(n) && Number.isSafeInteger(n)) {
      return { type: 'int', value: n };
    }
  }
  if (lower === 'int8' || lower === 'bigint' || lower === 'bigserial') {
    if (/^-?\d+$/.test(raw.trim())) {
      return { type: 'bigInt', value: raw.trim() };
    }
  }
  if (lower.includes('float') || lower.includes('double') || lower === 'real') {
    const n = Number(raw.trim());
    if (raw.trim() !== '' && Number.isFinite(n)) {
      return { type: 'float', value: n };
    }
  }
  if (lower.includes('numeric') || lower.includes('decimal') || lower.includes('money')) {
    if (/^[+-]?\d+(\.\d+)?$/.test(raw.trim())) {
      return { type: 'decimal', value: raw.trim() };
    }
  }
  return { type: 'text', value: raw };
}

export function isLongOrJsonCell(cell: CellValue, dataType?: string): boolean {
  if (cell.type === 'json') return true;
  if (dataType && dataType.toLowerCase().includes('json')) return true;
  if (cell.type === 'text' && (cell.value.length > 60 || cell.value.includes('\n'))) {
    return true;
  }
  return false;
}

export function renderCellDisplay(
  cell: CellValue,
  locale: Locale,
  onExpand?: () => void,
  dataType?: string,
): React.ReactNode {
  const t = (key: TranslationKey) => translate(locale, key);

  if (cell.type === 'null') {
    return (
      <span className="inline-flex items-center rounded border border-slate-300/70 bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold italic text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
        NULL
      </span>
    );
  }

  if (cell.type === 'bool') {
    return (
      <span
        className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[11px] font-medium ${
          cell.value
            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
            : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
        }`}
      >
        {cell.value ? 'true' : 'false'}
      </span>
    );
  }

  if (cell.type === 'text' && cell.value === '') {
    return (
      <span
        title='""'
        className="inline-flex items-center rounded border border-dashed border-amber-400/70 bg-amber-50/70 px-1.5 py-0.5 font-mono text-[10px] text-amber-700 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-300"
      >
        &quot;&quot; ({t('grid.emptyStringBadge')})
      </span>
    );
  }

  const rawText = cell.type === 'json' ? JSON.stringify(cell.value) : String(cell.value);
  const truncated = rawText.length > 120 ? `${rawText.slice(0, 120)}…` : rawText;
  const showExpand = onExpand && (isLongOrJsonCell(cell, dataType) || rawText.length > 40);

  return (
    <div className="group/cell flex items-center justify-between gap-1.5 min-w-0">
      <span
        className={`truncate font-mono text-xs ${
          cell.type === 'json'
            ? 'text-indigo-700 dark:text-indigo-300'
            : cell.type === 'int' ||
                cell.type === 'bigInt' ||
                cell.type === 'float' ||
                cell.type === 'decimal'
              ? 'text-sky-700 dark:text-sky-300'
              : cell.type === 'bytes'
                ? 'text-purple-700 dark:text-purple-300'
                : 'text-slate-800 dark:text-slate-200'
        }`}
        title={rawText.length <= 500 ? rawText : `${rawText.slice(0, 500)}…`}
      >
        {truncated}
      </span>
      {showExpand && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onExpand();
          }}
          title={t('grid.editLongValue')}
          className="shrink-0 rounded p-0.5 text-slate-400 opacity-0 transition hover:bg-slate-200 hover:text-slate-700 group-hover/cell:opacity-100 dark:hover:bg-slate-700 dark:hover:text-slate-200"
        >
          <Maximize2 className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

interface CellValueModalProps {
  open: boolean;
  columnName: string;
  dataType: string;
  value: CellValue;
  readOnly?: boolean;
  nullable?: boolean;
  locale: Locale;
  onClose: () => void;
  onSave?: (next: CellValue) => void;
}

export const CellValueModal: React.FC<CellValueModalProps> = ({
  open,
  columnName,
  dataType,
  value,
  readOnly = false,
  nullable = true,
  locale,
  onClose,
  onSave,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [isNull, setIsNull] = useState(value.type === 'null');
  const [text, setText] = useState(cellToEditableString(value));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setIsNull(value.type === 'null');
    setText(cellToEditableString(value));
    setJsonError(null);
  }, [value, open]);

  if (!open) return null;

  const isJsonCol = value.type === 'json' || dataType.toLowerCase().includes('json');

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(text);
      setText(JSON.stringify(parsed, null, 2));
      setJsonError(null);
      setIsNull(false);
    } catch (e) {
      setJsonError(e instanceof Error ? e.message : t('grid.invalidJson'));
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(isNull ? 'NULL' : text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleSave = () => {
    if (!onSave) return;
    if (isNull) {
      onSave({ type: 'null' });
      onClose();
      return;
    }
    if (isJsonCol) {
      try {
        const parsed = JSON.parse(text);
        onSave({ type: 'json', value: parsed });
        onClose();
        return;
      } catch (e) {
        setJsonError(e instanceof Error ? e.message : t('grid.invalidJson'));
        return;
      }
    }
    onSave(stringToCellValue(text, dataType));
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold">
              {t('grid.cellModalTitle', { col: columnName, type: dataType })}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? t('common.copied') : t('common.copy')}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-auto p-4">
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              {nullable && (
                <button
                  type="button"
                  onClick={() => {
                    setIsNull(true);
                    setJsonError(null);
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                    isNull
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  {t('grid.setNull')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setIsNull(false);
                  setText('');
                  setJsonError(null);
                }}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                  !isNull && text === ''
                    ? 'border-amber-500 bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {t('grid.setEmptyString')}
              </button>
              <button
                type="button"
                onClick={handleFormatJson}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Braces className="h-3.5 w-3.5" />
                {t('grid.formatJson')}
              </button>
            </div>
          )}

          {isNull ? (
            <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
              <span className="rounded-md bg-slate-200 px-3 py-1 font-mono text-sm italic text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                NULL
              </span>
            </div>
          ) : (
            <textarea
              value={text}
              readOnly={readOnly}
              onChange={(e) => {
                setIsNull(false);
                setText(e.target.value);
                setJsonError(null);
              }}
              spellCheck={false}
              className="h-64 w-full resize-y rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
            />
          )}

          {jsonError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-mono text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              {jsonError}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {t('common.close')}
          </button>
          {!readOnly && onSave && (
            <button
              type="button"
              onClick={handleSave}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              {t('common.save')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
