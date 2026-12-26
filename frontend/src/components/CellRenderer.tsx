import React, { useEffect, useState } from 'react';
import { Braces, Check, Copy, Maximize2, X } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { CellValue } from '../types/api';
import { Button } from './ui';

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

export function isTextLikeDataType(dataType: string): boolean {
  const lower = dataType.trim().toLowerCase();
  const base = lower.split('(')[0].trim();
  return (
    base === 'text' ||
    base === 'ntext' ||
    base === 'varchar' ||
    base === 'nvarchar' ||
    base === 'character varying' ||
    base === 'char' ||
    base === 'nchar' ||
    base === 'character' ||
    base === 'bpchar' ||
    base === 'name' ||
    base === 'citext' ||
    base === 'sysname' ||
    base === 'xml'
  );
}

export function stringToCellValue(raw: string, dataType: string): CellValue {
  const lower = dataType.trim().toLowerCase();
  const base = lower.split('(')[0].trim();
  const trimmed = raw.trim();

  if (base === 'json' || base === 'jsonb') {
    try {
      return { type: 'json', value: JSON.parse(raw) };
    } catch {
      return { type: 'text', value: raw };
    }
  }
  if (base === 'bool' || base === 'boolean' || base === 'bit') {
    const t = trimmed.toLowerCase();
    if (t === 'true' || t === '1' || t === 't') return { type: 'bool', value: true };
    if (t === 'false' || t === '0' || t === 'f') return { type: 'bool', value: false };
  }
  if (
    base === 'int2' ||
    base === 'int4' ||
    base === 'smallint' ||
    base === 'tinyint' ||
    base === 'integer' ||
    base === 'int' ||
    base === 'serial' ||
    base === 'smallserial' ||
    base === 'serial2' ||
    base === 'serial4'
  ) {
    const n = Number(trimmed);
    if (trimmed !== '' && Number.isInteger(n) && Number.isSafeInteger(n)) {
      return { type: 'int', value: n };
    }
  }
  if (base === 'int8' || base === 'bigint' || base === 'bigserial' || base === 'serial8') {
    if (/^-?\d+$/.test(trimmed)) {
      return { type: 'bigInt', value: trimmed };
    }
  }
  if (base === 'float4' || base === 'float8' || base === 'float' || base === 'real' || base === 'double precision') {
    const n = Number(trimmed);
    if (trimmed !== '' && Number.isFinite(n)) {
      return { type: 'float', value: n };
    }
  }
  if (base === 'numeric' || base === 'decimal' || base === 'money' || base === 'smallmoney') {
    if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
      return { type: 'decimal', value: trimmed };
    }
  }
  if (base === 'uuid' || base === 'uniqueidentifier') {
    if (trimmed !== '') {
      return { type: 'uuid', value: trimmed };
    }
  }
  if (base === 'date') {
    if (trimmed !== '') {
      return { type: 'date', value: trimmed };
    }
  }
  if (base === 'time' || base === 'timetz' || lower.startsWith('time ')) {
    if (trimmed !== '') {
      return { type: 'time', value: trimmed };
    }
  }
  if (
    base === 'timestamp' ||
    base === 'timestamptz' ||
    lower.startsWith('timestamp') ||
    base === 'datetime' ||
    base === 'datetime2' ||
    base === 'smalldatetime' ||
    base === 'datetimeoffset'
  ) {
    if (trimmed !== '') {
      return { type: 'timestamp', value: trimmed };
    }
  }
  if (base === 'bytea' || base === 'varbinary' || base === 'binary' || base === 'image') {
    if (trimmed !== '') {
      return { type: 'bytes', value: trimmed };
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
      <span className="inline-flex items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] italic text-[var(--text-muted)]">
        NULL
      </span>
    );
  }

  if (cell.type === 'bool') {
    return (
      <span
        className={`font-mono text-xs ${
          cell.value ? 'text-[var(--run)]' : 'text-[var(--text-secondary)]'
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
        className="inline-flex items-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] text-[var(--text-muted)]"
      >
        &quot;&quot; ({t('grid.emptyStringBadge')})
      </span>
    );
  }

  const rawText = cell.type === 'json' ? JSON.stringify(cell.value) : String(cell.value);
  const truncated = rawText.length > 120 ? `${rawText.slice(0, 120)}…` : rawText;
  const showExpand = onExpand && (isLongOrJsonCell(cell, dataType) || rawText.length > 40);
  const isNumeric =
    cell.type === 'int' ||
    cell.type === 'bigInt' ||
    cell.type === 'float' ||
    cell.type === 'decimal';

  return (
    <div className="group/cell flex min-w-0 items-center justify-between gap-1">
      <span
        className={`truncate font-mono text-xs ${
          isNumeric
            ? 'tabular-nums text-[var(--text)]'
            : cell.type === 'json' || cell.type === 'bytes'
              ? 'text-[var(--text-secondary)]'
              : 'text-[var(--text)]'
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
          className="shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)] group-hover/cell:opacity-100"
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
    >
      <div className="wb-elevated flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-lg)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <div className="min-w-0">
            <h3 className="truncate text-xs font-semibold text-[var(--text)]">
              {t('grid.cellModalTitle', { col: columnName, type: dataType })}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="secondary" size="xs" onClick={handleCopy}>
              {copied ? <Check className="h-3 w-3 text-[var(--run)]" /> : <Copy className="h-3 w-3" />}
              {copied ? t('common.copied') : t('common.copy')}
            </Button>
            <Button variant="ghost" size="icon-xs" onClick={onClose}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-auto bg-[var(--bg-elevated)] p-4">
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-1.5">
              {nullable && (
                <button
                  type="button"
                  onClick={() => {
                    setIsNull(true);
                    setJsonError(null);
                  }}
                  className={`h-7 rounded-[var(--radius-sm)] border px-2.5 text-xs font-medium transition-colors ${
                    isNull
                      ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {t('grid.setNull')}
                </button>
              )}
              {isTextLikeDataType(dataType) && (
                <button
                  type="button"
                  onClick={() => {
                    setIsNull(false);
                    setText('');
                    setJsonError(null);
                  }}
                  className={`h-7 rounded-[var(--radius-sm)] border px-2.5 text-xs font-medium transition-colors ${
                    !isNull && text === ''
                      ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {t('grid.setEmptyString')}
                </button>
              )}
              <Button variant="secondary" size="sm" onClick={handleFormatJson}>
                <Braces className="h-3.5 w-3.5" />
                {t('grid.formatJson')}
              </Button>
            </div>
          )}

          {isNull ? (
            <div className="flex h-48 items-center justify-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]">
              <span className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1 font-mono text-xs italic text-[var(--text-muted)]">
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
              className="h-64 w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-3 font-mono text-xs leading-relaxed text-[var(--text)] outline-none focus:border-[var(--accent)]"
            />
          )}

          {jsonError && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] px-3 py-2 font-mono text-xs text-[var(--danger)]">
              {jsonError}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('common.close')}
          </Button>
          {!readOnly && onSave && (
            <Button variant="primary" size="sm" onClick={handleSave}>
              {t('common.save')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
