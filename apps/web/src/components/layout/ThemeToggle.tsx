import { t } from '../../lib/i18n';
import { useLayoutEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

const THEME_KEY = 'calvora.theme';

function initialDarkMode() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved === 'dark';
  } catch {
    // Storage can be disabled in private browsing.
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function ThemeToggle() {
  const [dark, setDark] = useState(initialDarkMode);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const label = dark ? t('Switch to light mode') : t('Switch to dark mode');
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type='button'
      aria-label={label}
      title={label}
      className='inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-brand-700'
      onClick={() => {
        setDark(!dark);
        try {
          localStorage.setItem(THEME_KEY, dark ? 'light' : 'dark');
        } catch {
          // The toggle still works without persistence.
        }
      }}
    >
      <Icon aria-hidden='true' className='h-[18px] w-[18px]' />
    </button>
  );
}
