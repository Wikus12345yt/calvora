import { useSyncExternalStore } from 'react';

/** Chromium only, so it is missing from the DOM types. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
}

interface InstallState {
  standalone: boolean;
  secure: boolean;
  dismissed: boolean;
  canPrompt: boolean;
  userAgent: string;
  touchPoints: number;
}

/** iPadOS presents itself as a Mac. Other iOS browsers and in-app views have different menus. */
function isIosSafari(userAgent: string, touchPoints: number): boolean {
  return (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) &&
    /Version\/.*Safari\//.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\//.test(userAgent);
}

/** How this browser can install the app, or null when offering it would not help. */
export function installMode(state: InstallState): 'prompt' | 'ios' | null {
  if (state.standalone || !state.secure || state.dismissed) return null;
  if (state.canPrompt) return 'prompt';
  return isIosSafari(state.userAgent, state.touchPoints) ? 'ios' : null;
}

const KEY = 'calvora-install-dismissed';
const listeners = new Set<() => void>();
let promptEvent: InstallPromptEvent | null = null;
let dismissed: boolean | undefined;

function emit() {
  for (const listener of listeners) listener();
}

function setPromptEvent(event: InstallPromptEvent | null) {
  promptEvent = event;
  emit();
}

// The browser sends this once, often before sign-in, so listen as soon as the app loads.
globalThis.window?.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  setPromptEvent(event as InstallPromptEvent);
});
globalThis.window?.addEventListener('appinstalled', () => setPromptEvent(null));

function isDismissed(): boolean {
  if (dismissed === undefined) {
    try {
      dismissed = localStorage.getItem(KEY) !== null;
    } catch {
      dismissed = false;
    }
  }
  return dismissed;
}

export function dismissInstall() {
  dismissed = true;
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    // Stays hidden until this page closes.
  }
  emit();
}

export async function promptInstall() {
  const event = promptEvent;
  // Each event can be used only once; the browser sends another when it can ask again.
  setPromptEvent(null);
  await event?.prompt();
}

const getMode = () => installMode({
  standalone: window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true,
  secure: window.isSecureContext,
  dismissed: isDismissed(),
  canPrompt: promptEvent !== null,
  userAgent: navigator.userAgent,
  touchPoints: navigator.maxTouchPoints,
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useInstallMode = () => useSyncExternalStore(subscribe, getMode);
