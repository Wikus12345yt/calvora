import type { CalendarDto } from '@calvora/shared';
import { t } from './i18n';

/** What the server does not allow in this calendar; empty for a writable one with events and tasks. */
export function calendarLimits(calendar: Pick<CalendarDto, 'readOnly' | 'supportsVevent' | 'supportsVtodo'>): string {
  return [
    calendar.readOnly && t('Read-only'),
    calendar.supportsVevent !== calendar.supportsVtodo && (calendar.supportsVevent ? t('Events only') : t('Tasks only')),
  ].filter(Boolean).join(' · ');
}

/** Calendar name for lists of choices, where icons are not possible. */
export function calendarLabel(calendar: CalendarDto): string {
  const limits = calendarLimits(calendar);
  return limits ? `${calendar.displayName} (${limits})` : calendar.displayName;
}
