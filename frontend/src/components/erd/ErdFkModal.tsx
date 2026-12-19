import React, { useEffect, useState } from 'react';
import { Link2, X } from 'lucide-react';
import { translate, type TranslationKey } from '../../i18n';
import { useAppStore } from '../../store/useAppStore';
import type { DbEngine, ForeignKeyAction, ForeignKeySpec, TableSpec } from '../../types/api';
import { FK_ACTIONS, generateFkName } from '../../utils/tableSpec';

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">{t('erd.fkModalTitle')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4 text-xs">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950">
            <div className="text-slate-500">{t('erd.fkSourceLabel')}</div>
            <div className="font-semibold text-slate-800 dark:text-slate-100">
              {pending.sourceTable.schema}.{pending.sourceTable.name}.{sourceCol}
            </div>
            <div className="mt-1.5 text-slate-500">{t('erd.fkTargetLabel')}</div>
            <div className="font-semibold text-indigo-600 dark:text-indigo-400">
              {pending.targetTable.schema}.{pending.targetTable.name}.{targetCol}
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
              {t('designer.fkName')}
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                {t('designer.fkSourceCol')}
              </span>
              <select
                value={sourceCol}
                onChange={(e) => setSourceCol(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {pending.sourceTable.columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                {t('designer.fkTargetCol')}
              </span>
              <select
                value={targetCol}
                onChange={(e) => setTargetCol(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {pending.targetTable.columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                ON DELETE
              </span>
              <select
                value={onDelete}
                onChange={(e) => setOnDelete(e.target.value as ForeignKeyAction)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {FK_ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                ON UPDATE
              </span>
              <select
                value={onUpdate}
                onChange={(e) => setOnUpdate(e.target.value as ForeignKeyAction)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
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
            <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
              {t('designer.mssqlRestrictHint')}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
          >
            {t('erd.fkCreateBtn')}
          </button>
        </div>
      </form>
    </div>
  );
};
