import { t } from '../../lib/i18n';
import type { ConflictDto } from '@calvora/shared';
import { AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';

interface ConflictModalProps {
  isOpen: boolean;
  conflicts: ConflictDto[];
  resolvingObjectId: string | null;
  errorMessage: string | null;
  onClose: () => void;
  onResolve: (objectId: string, resolution: 'keep_local' | 'keep_remote') => void;
}

export function ConflictModal({
  isOpen,
  conflicts,
  resolvingObjectId,
  errorMessage,
  onClose,
  onResolve,
}: ConflictModalProps) {
  if (!isOpen) return null;

  return (
    <div
      className='fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4'
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className='w-full max-w-2xl bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[85vh]'>
        <div className='px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-amber-50/70'>
          <div className='flex items-center gap-2 text-amber-900'>
            <AlertTriangle className='w-4 h-4 text-amber-600' />
            <h2 className='text-sm font-semibold'>{t('Sync Conflicts ({count})', { count: conflicts.length })}</h2>
          </div>
          <button
            type='button'
            onClick={onClose}
            aria-label={t('Close conflicts modal')}
            className='p-1 rounded-lg text-slate-500 hover:text-slate-700 hover:bg-white/80'
          >
            <X className='w-4 h-4' />
          </button>
        </div>

        <div className='p-5 overflow-y-auto space-y-4'>
          <p className='text-xs text-slate-600'>
            {t('An item was modified on the CalDAV server (HTTP 412 ETag mismatch) before your local change could be saved. Choose which version to keep for each item.')}
          </p>

          {errorMessage && (
            <div className='rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700'>
              {errorMessage}
            </div>
          )}

          {conflicts.length === 0 ? (
            <div className='py-10 flex flex-col items-center justify-center text-slate-500 gap-2'>
              <CheckCircle2 className='w-8 h-8 text-emerald-500' />
              <p className='text-sm font-medium text-slate-700'>{t('All conflicts resolved')}</p>
            </div>
          ) : (
            conflicts.map((conflict) => {
              const isBusy = resolvingObjectId === conflict.objectId;
              return (
                <div
                  key={conflict.objectId}
                  className='rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3'
                >
                  <div className='min-w-0'>
                    <div className='flex items-center gap-2'>
                      <span className='px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700'>
                        {conflict.componentType}
                      </span>
                      <span className='text-sm font-semibold text-slate-900 truncate'>
                        {conflict.localSummary || conflict.remoteSummary || conflict.uid}
                      </span>
                    </div>
                    <p className='text-[11px] text-slate-500 truncate mt-0.5'>
                      UID: {conflict.uid}
                    </p>
                  </div>

                  <div className='grid grid-cols-1 md:grid-cols-2 gap-3 text-xs'>
                    <div className='rounded-lg border border-blue-200 bg-white p-3 space-y-1.5'>
                      <div className='flex items-center justify-between gap-2'>
                        <span className='font-semibold text-blue-900'>{t('Your Local Version')}</span>
                        <span className='text-[10px] font-mono text-slate-400 truncate max-w-[120px]'>
                          {conflict.localEtag ?? t('no etag')}
                        </span>
                      </div>
                      <p className='text-slate-700 font-medium'>
                        {conflict.localSummary || t('(No title)')}
                      </p>
                      <details className='text-[11px] text-slate-500'>
                        <summary className='cursor-pointer hover:text-slate-700'>
                          {t('Inspect raw .ics')}
                        </summary>
                        <pre className='mt-1.5 p-2 rounded bg-gray-950 text-gray-100 text-[10px] overflow-x-auto max-h-40'>
                          {conflict.localIcs}
                        </pre>
                      </details>
                    </div>

                    <div className='rounded-lg border border-amber-200 bg-white p-3 space-y-1.5'>
                      <div className='flex items-center justify-between gap-2'>
                        <span className='font-semibold text-amber-900'>{t('Remote Server Version')}</span>
                        <span className='text-[10px] font-mono text-slate-400 truncate max-w-[120px]'>
                          {conflict.remoteEtag ?? t('deleted/missing')}
                        </span>
                      </div>
                      <p className='text-slate-700 font-medium'>
                        {conflict.remoteSummary || t('(No title)')}
                      </p>
                      {conflict.remoteIcs ? (
                        <details className='text-[11px] text-slate-500'>
                          <summary className='cursor-pointer hover:text-slate-700'>
                            {t('Inspect raw .ics')}
                          </summary>
                          <pre className='mt-1.5 p-2 rounded bg-gray-950 text-gray-100 text-[10px] overflow-x-auto max-h-40'>
                            {conflict.remoteIcs}
                          </pre>
                        </details>
                      ) : (
                        <p className='text-[11px] text-slate-400 italic'>
                          {t('No remote payload captured.')}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className='flex flex-wrap items-center justify-end gap-2 pt-1'>
                    <button
                      type='button'
                      disabled={isBusy}
                      onClick={() => onResolve(conflict.objectId, 'keep_remote')}
                      className='inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-medium text-slate-700'
                    >
                      {isBusy && <Loader2 className='w-3.5 h-3.5 animate-spin' />}
                      {t('Keep Remote (Discard Local)')}
                    </button>
                    <button
                      type='button'
                      disabled={isBusy}
                      onClick={() => onResolve(conflict.objectId, 'keep_local')}
                      className='inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-xs font-medium text-white'
                    >
                      {isBusy && <Loader2 className='w-3.5 h-3.5 animate-spin' />}
                      {t('Keep Local (Overwrite Server)')}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
