import ICAL from 'ical.js';
import { MAX_REMINDER_MINUTES } from '@calvora/shared';

/**
 * Minutes before the start for alarms the editor can represent without losing data.
 * Returns null for audio, email, repeating, absolute, end-relative and after-start alarms.
 */
function simpleReminderMinutes(alarm: ICAL.Component): number | null {
  if (String(alarm.getFirstPropertyValue('action') ?? '').toUpperCase() !== 'DISPLAY') return null;
  if (alarm.getFirstProperty('repeat') || alarm.getFirstProperty('duration')) return null;
  const triggers = alarm.getAllProperties('trigger');
  const trigger = triggers[0];
  if (!trigger || triggers.length !== 1) return null;
  const related = trigger.getParameter('related');
  if (related != null && String(related).toUpperCase() !== 'START') return null;
  const value = trigger.getFirstValue();
  if (!(value instanceof ICAL.Duration)) return null;
  const seconds = value.toSeconds();
  if (!Number.isFinite(seconds) || seconds > 0 || seconds % 60 !== 0) return null;
  const minutes = Math.abs(seconds) / 60;
  return minutes <= MAX_REMINDER_MINUTES ? minutes : null;
}

export interface EventReminders {
  reminderMinutes: number[];
  /** Alarms kept in the resource but not editable in Calvora. */
  otherAlarms: number;
}

export function readReminders(component: ICAL.Component): EventReminders {
  const minutes = new Set<number>();
  let otherAlarms = 0;
  for (const alarm of component.getAllSubcomponents('valarm')) {
    const value = simpleReminderMinutes(alarm);
    if (value === null) otherAlarms += 1;
    else minutes.add(value);
  }
  return { reminderMinutes: [...minutes].sort((a, b) => a - b), otherAlarms };
}

/** Apply the requested reminders. Unchanged and unsupported alarms keep all their properties. */
export function setReminders(component: ICAL.Component, reminderMinutes: readonly number[]): void {
  const missing = new Set(reminderMinutes);
  const requested = new Set(reminderMinutes);
  for (const alarm of component.getAllSubcomponents('valarm')) {
    const value = simpleReminderMinutes(alarm);
    if (value === null) continue;
    if (requested.has(value)) missing.delete(value);
    else component.removeSubcomponent(alarm);
  }
  for (const minutes of [...missing].sort((a, b) => a - b)) {
    const alarm = new ICAL.Component('valarm');
    alarm.updatePropertyWithValue('action', 'DISPLAY');
    // RFC 5545 requires DESCRIPTION for display alarms.
    alarm.updatePropertyWithValue('description', 'Reminder');
    alarm.updatePropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60));
    component.addSubcomponent(alarm);
  }
}
