import type { CalendarDto } from '@calvora/shared';
import { afterEach, expect, it } from 'vitest';
import { calendarLabel } from './calendars';
import { setLanguage } from './i18n';

afterEach(() => setLanguage('en'));

it('names the limits of a calendar only when there are any', () => {
  const label = (readOnly: boolean, supportsVevent: boolean, supportsVtodo: boolean) =>
    calendarLabel({ displayName: 'Work', readOnly, supportsVevent, supportsVtodo } as CalendarDto);
  expect(label(false, true, true)).toBe('Work');
  expect(label(true, true, true)).toBe('Work (Read-only)');
  expect(label(false, true, false)).toBe('Work (Events only)');
  setLanguage('pl');
  expect(label(true, false, true)).toBe('Work (Tylko do odczytu · Tylko zadania)');
});
