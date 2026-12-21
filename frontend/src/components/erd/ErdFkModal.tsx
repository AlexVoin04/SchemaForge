import React, { useEffect, useState } from 'react';
import { Link2, X } from 'lucide-react';
import { translate, type TranslationKey } from '../../i18n';
import { useAppStore } from '../../store/useAppStore';
import type { DbEngine, ForeignKeyAction, ForeignKeySpec, TableSpec } from '../../types/api';
import { FK_ACTIONS, generateFkName } from '../../utils/tableSpec';
import { Button, inputClasses, selectClasses } from '../ui';

export interface PendingFkConnection {
  sourceTable: TableSpec;
  sourceColumn: string;
  targetTable: TableSpec;
  targetColumn: string;
}

interface ErdFkModalProps {
  open: boolean;
  engine: DbEngine;
  pending: PendingFkConnection | null;
  onClose: () => void;
  onConfirm: (sourceTableKey: string, fk: ForeignKeySpec) => void;
}

export const ErdFkModal: React.FC<ErdFkModalProps> = ({
  open,
  engine,
  pending,
  onClose,
  onConfirm,
}) => {
  const { locale } = useAppStore();
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [name, setName] = useState('');
  const [sourceCol, setSourceCol] = useState('');
  const [targetCol, setTargetCol] = useState('');
  const [onDelete, setOnDelete] = useState<ForeignKeyAction>('NO ACTION');
  const [onUpdate, setOnUpdate] = useState<ForeignKeyAction>('NO ACTION');

  useEffect(() => {
    if (!open || !pending) return;
    setSourceCol(pending.sourceColumn);
    setTargetCol(pending.targetColumn);
    setName(
      generateFkName(
        pending.sourceTable.name,
        pending.sourceColumn,
        pending.targetTable.name,
      ),
    );
    setOnDelete('NO ACTION');
    setOnUpdate('NO ACTION');
  }, [open, pending]);

  if (!open || !pending) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName =
      name.trim() ||
      generateFkName(pending.sourceTable.name, sourceCol, pending.targetTable.name);
    onConfirm(`${pending.sourceTable.schema}.${pending.sourceTable.name}`, {
      name: trimmedName,
      sourceColumns: [sourceCol],
      targetSchema: pending.targetTable.schema,
      targetTable: pending.targetTable.name,
      targetColumns: [targetCol],
      onDelete,
      onUpdate,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
    >
      <form
        onSubmit={handleSubmit}
        className="wb-elevated w-full max-w-md overflow-hidden rounded-[var(--radius-lg)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-[var(--text-secondary)]" />
            <h3 className="text-xs font-semibold text-[var(--text)]">{t('erd.fkModalTitle')}</h3>
          </div>
          <Button variant="ghost" size="icon-xs" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="space-y-3 bg-[var(--bg-elevated)] p-4 text-xs">
          <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px]">
            <div className="text-[var(--text-muted)]">{t('erd.fkSourceLabel')}</div>
            <div className="font-semibold text-[var(--text)]">
              {pending.sourceTable.schema}.{pending.sourceTable.name}.{sourceCol}
            </div>
            <div className="mt-1.5 text-[var(--text-muted)]">{t('erd.fkTargetLabel')}</div>
            <div className="font-semibold text-[var(--accent)]">
              {pending.targetTable.schema}.{pending.targetTable.name}.{targetCol}
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              {t('designer.fkName')}
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClasses('w-full font-mono')}
            />
          </label>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                {t('designer.fkSourceCol')}
              </span>
              <select
                value={sourceCol}
                onChange={(e) => setSourceCol(e.target.value)}
                className={selectClasses('w-full font-mono')}
              >
                {pending.sourceTable.columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                {t('designer.fkTargetCol')}
              </span>
              <select
                value={targetCol}
                onChange={(e) => setTargetCol(e.target.value)}
                className={selectClasses('w-full font-mono')}
              >
                {pending.targetTable.columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                ON DELETE
              </span>
              <select
                value={onDelete}
                onChange={(e) => setOnDelete(e.target.value as ForeignKeyAction)}
                className={selectClasses('w-full')}
              >
                {FK_ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                ON UPDATE
              </span>
              <select
                value={onUpdate}
                onChange={(e) => setOnUpdate(e.target.value as ForeignKeyAction)}
                className={selectClasses('w-full')}
              >
                {FK_ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {engine === 'mssql' && (onDelete === 'RESTRICT' || onUpdate === 'RESTRICT') && (
            <p className="rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--warning)]">
              {t('designer.mssqlRestrictHint')}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" size="sm">
            {t('erd.fkCreateBtn')}
          </Button>
        </div>
      </form>
    </div>
  );
};
