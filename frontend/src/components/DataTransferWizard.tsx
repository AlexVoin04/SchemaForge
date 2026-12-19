import React from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { translate } from '../i18n';
import { useAppStore } from '../store/useAppStore';

export const DataTransferWizard: React.FC = () => {
  const { locale } = useAppStore();

  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-lg rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
          <ArrowLeftRight className="h-6 w-6" />
        </div>
        <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
          {translate(locale, 'stub.transfer.stage')}
        </span>
        <h3 className="mt-3 text-base font-semibold">
          {translate(locale, 'stub.transfer.title')}
        </h3>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          {translate(locale, 'stub.transfer.desc')}
        </p>
      </div>
    </div>
  );
};
