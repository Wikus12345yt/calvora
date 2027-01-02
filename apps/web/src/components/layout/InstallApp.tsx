import { Download, X } from 'lucide-react';
import { t } from '../../lib/i18n';
import { dismissInstall, promptInstall, useInstallMode } from '../../lib/install';

export function InstallApp() {
  const mode = useInstallMode();
  if (!mode) return null;
  return (
    <section aria-labelledby='install-title' className='space-y-2 border-t border-slate-100 p-3 text-xs text-slate-600'>
      <div className='flex items-center justify-between'>
        <h3 id='install-title' className='text-[11px] font-semibold uppercase tracking-wider text-slate-500'>{t('Install app')}</h3>
        <button type='button' aria-label={t('Hide install suggestion')} title={t('Hide install suggestion')} onClick={dismissInstall}
          className='rounded-lg p-2 text-slate-600 hover:bg-slate-100'>
          <X aria-hidden='true' className='h-3.5 w-3.5' />
        </button>
      </div>
      {mode === 'prompt' ? (
        <button type='button' onClick={() => void promptInstall()}
          className='flex w-full items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1.5 font-medium text-brand-700 hover:bg-brand-50'>
          <Download aria-hidden='true' className='h-3.5 w-3.5' />
          {t('Install Calvora')}
        </button>
      ) : (
        <p>{t('In Safari, tap Share, then Add to Home Screen.')}</p>
      )}
      <p>{t('There is no offline mode: the app needs a connection to your Calvora server.')}</p>
    </section>
  );
}
