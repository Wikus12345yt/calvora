import { expect, it } from 'vitest';
import { installMode } from './install';

const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const state = { standalone: false, secure: true, dismissed: false, canPrompt: false, userAgent: 'Firefox', touchPoints: 5 };

it('offers installation only where it can work', () => {
  expect(installMode(state)).toBeNull();
  expect(installMode({ ...state, canPrompt: true })).toBe('prompt');
  expect(installMode({ ...state, userAgent: iphone })).toBe('ios');
  expect(installMode({ ...state, userAgent: mac })).toBe('ios');
  expect(installMode({ ...state, userAgent: mac, touchPoints: 0 })).toBeNull();
  expect(installMode({ ...state, userAgent: iphone.replace('Version/18.5', 'CriOS/137.0') })).toBeNull();
  // An in-app view has no Safari version.
  expect(installMode({ ...state, userAgent: iphone.replace('Version/18.5 ', '').replace(' Safari/604.1', '') })).toBeNull();
});

it('hides when installed, insecure or dismissed', () => {
  for (const hidden of [{ standalone: true }, { secure: false }, { dismissed: true }]) {
    expect(installMode({ ...state, canPrompt: true, ...hidden })).toBeNull();
    expect(installMode({ ...state, userAgent: iphone, ...hidden })).toBeNull();
  }
});
