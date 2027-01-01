import { t } from '../../lib/i18n';
import { useState, type FormEvent } from 'react';
import { Lock, Server, ShieldCheck, Loader2 } from 'lucide-react';
import { ThemeToggle } from '../layout/ThemeToggle';
import { useConnectMutation } from '../../api/queries';
import { ApiClientError } from '../../api/client';
import { detectBrowserTimezone, getTimezoneOptions } from '../../lib/datetime';

export function ConnectScreen() {
  const [serverUrl, setServerUrl] = useState<string>(
    import.meta.env.VITE_DEFAULT_CALDAV_URL ?? (import.meta.env.DEV ? 'http://localhost:5232/' : ''),
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [timezone, setTimezone] = useState(() => detectBrowserTimezone());
  const [clientError, setClientError] = useState<string | null>(null);

  const connectMutation = useConnectMutation();
  const timezoneOptions = getTimezoneOptions(timezone);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setClientError(null);

    const trimmedUrl = serverUrl.trim();
    const trimmedUser = username.trim();
    if (!trimmedUrl.startsWith('http://') && !trimmedUrl.startsWith('https://')) {
      setClientError(t('Server URL must start with http:// or https://'));
      return;
    }
    if (!trimmedUser || !password) {
      setClientError(t('Please enter your CalDAV username and password.'));
      return;
    }

    connectMutation.mutate({
      serverUrl: trimmedUrl,
      username: trimmedUser,
      password,
      timezone,
    });
  };

  const serverError =
    connectMutation.error instanceof ApiClientError
      ? connectMutation.error.message
      : connectMutation.error instanceof Error
        ? connectMutation.error.message
        : null;

  const displayedError = clientError ?? serverError;

  return (
    <div className='min-h-dvh bg-gradient-to-br from-slate-50 via-brand-50/60 to-slate-100 flex items-center justify-center p-4'>
      <div className='relative w-full max-w-md'>
        <div className='absolute top-0 right-0'>
          <ThemeToggle />
        </div>
        <div className='text-center mb-6'>
          <img src='/assets/calvora.svg' alt='' width='52' height='52' className='mx-auto mb-3' />
          <h1 className='text-3xl font-semibold tracking-tight text-slate-900'>Calvora</h1>
          <p className='text-sm text-slate-600 mt-1'>
            {t('Connect your Radicale or Baïkal calendar.')}
          </p>
        </div>

        <div className='bg-white rounded-2xl shadow-sm border border-slate-200/80 p-6'>
          <form onSubmit={handleSubmit} className='space-y-4'>
            <div>
              <label
                htmlFor='caldav-url'
                className='block text-xs font-medium uppercase tracking-wide text-slate-600 mb-1.5'
              >
                {t('CalDAV Server URL')}
              </label>
              <div className='relative'>
                <Server className='w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2' />
                <input
                  id='caldav-url'
                  type='url'
                  required
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder='https://dav.example.com/'
                  className='w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500'
                />
              </div>
              <p className='text-xs text-slate-500 mt-1'>
                {t('Enter your CalDAV server address. Calvora will find your calendars.')}
              </p>
            </div>

            <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
              <div>
                <label
                  htmlFor='caldav-username'
                  className='block text-xs font-medium uppercase tracking-wide text-slate-600 mb-1.5'
                >
                  {t('Username')}
                </label>
                <input
                  id='caldav-username'
                  type='text'
                  autoComplete='username'
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('Username')}
                  className='w-full px-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500'
                />
              </div>

              <div>
                <label
                  htmlFor='caldav-password'
                  className='block text-xs font-medium uppercase tracking-wide text-slate-600 mb-1.5'
                >
                  {t('Password')}
                </label>
                <div className='relative'>
                  <Lock className='w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2' />
                  <input
                    id='caldav-password'
                    type='password'
                    autoComplete='current-password'
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('Password')}
                    className='w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500'
                  />
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor='caldav-timezone'
                className='block text-xs font-medium uppercase tracking-wide text-slate-600 mb-1.5'
              >
                {t('Display Timezone')}
              </label>
              <select
                id='caldav-timezone'
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className='w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500'
              >
                {timezoneOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>

            {displayedError && (
              <div
                role='alert'
                className='rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700'
              >
                {displayedError}
              </div>
            )}

            <button
              type='submit'
              disabled={connectMutation.isPending}
              className='w-full flex items-center justify-center gap-2 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white font-medium text-sm py-2.5 px-4 transition-colors'
            >
              {connectMutation.isPending ? (
                <>
                  <Loader2 className='w-4 h-4 animate-spin' />
                  {t('Discovering calendars and syncing...')}
                </>
              ) : (
                'Connect CalDAV Account'
              )}
            </button>
          </form>

          <div className='mt-5 pt-4 border-t border-slate-100 flex items-start gap-2.5 text-xs text-slate-500'>
            <ShieldCheck className='w-4 h-4 text-emerald-600 shrink-0 mt-0.5' />
            <p>
              {t('Your CalDAV password is encrypted on your Calvora server. No telemetry or external CDNs.')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
