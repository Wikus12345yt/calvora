import { useSyncExternalStore } from 'react';
import { pl, plurals, type MessageKey, type PluralKey } from './messages';

export type Language = 'en' | 'pl';

const KEY = 'calvora-language';
const listeners = new Set<() => void>();
const pluralRules = { en: new Intl.PluralRules('en'), pl: new Intl.PluralRules('pl') };

/** Use a saved choice, or the browser language when nothing valid is stored. */
export function resolveLanguage(saved: string | null, browser: string | undefined): Language {
  if (saved === 'en' || saved === 'pl') return saved;
  return /^pl\b/i.test(browser ?? '') ? 'pl' : 'en';
}

function read(): Language {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // Storage can be disabled in private browsing.
  }
  return resolveLanguage(saved, globalThis.navigator?.language);
}

let current: Language | undefined;
export const getLanguage = (): Language => (current ??= read());
export const getLocale = () => (getLanguage() === 'pl' ? 'pl-PL' : 'en-US');

function emit() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key !== KEY && event.key !== null) return;
  current = read();
  emit();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

export function setLanguage(language: Language) {
  current = language;
  try {
    localStorage.setItem(KEY, language);
  } catch {
    // The choice still applies until this page closes.
  }
  emit();
}

/** Re-renders the component when the language changes in this or another tab. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, getLanguage);
}

type Params = Record<string, string | number>;

function fill(text: string, params: Params): string {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match));
}

/** The English text is the key, so a missing translation is a type error. */
export function t(key: MessageKey, params: Params = {}): string {
  return fill(getLanguage() === 'pl' ? pl[key] : key, params);
}

export function tn(key: PluralKey, count: number): string {
  const language = getLanguage();
  const forms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string } = plurals[key][language];
  return fill(forms[pluralRules[language].select(count)] ?? forms.other, { count });
}
