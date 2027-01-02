import ICAL from 'ical.js';
import { MAX_REMINDER_MINUTES } from '@calvora/shared';

const relatedTo = (trigger: ICAL.Property) => String(trigger.getParameter('related') ?? 'START').toUpperCase();

/**
 * Event reminders count from DTSTART, task reminders from DUE, which is the END of a task.
 * Without DTSTART a task's START trigger is invalid, but other apps write it and mean the due date.
 */
function countsFromAnchor(component: ICAL.Component, trigger: ICAL.Property): boolean {
  const related = relatedTo(trigger);
  if (component.name !== 'vtodo') return related === 'START';
  if (!component.getFirstProperty('due')) return false;
  return related === 'END' || (related === 'START' && !component.getFirstProperty('dtstart'));
}

/**
 * Minutes before the event start or task due date for alarms the editor can represent without losing data.
 * Returns null for audio, email, repeating, absolute, late and differently anchored alarms.
 */
function simpleReminderMinutes(component: ICAL.Component, alarm: ICAL.Component): number | null {
  if (String(alarm.getFirstPropertyValue('action') ?? '').toUpperCase() !== 'DISPLAY') return null;
  if (alarm.getFirstProperty('repeat') || alarm.getFirstProperty('duration')) return null;
  const triggers = alarm.getAllProperties('trigger');
  const trigger = triggers[0];
  if (!trigger || triggers.length !== 1) return null;
  if (!countsFromAnchor(component, trigger)) return null;
  const value = trigger.getFirstValue();
  if (!(value instanceof ICAL.Duration)) return null;
  const seconds = value.toSeconds();
  if (!Number.isFinite(seconds) || seconds > 0 || seconds % 60 !== 0) return null;
  const minutes = Math.abs(seconds) / 60;
  return minutes <= MAX_REMINDER_MINUTES ? minutes : null;
}

export interface Reminders {
  reminderMinutes: number[];
  /** Alarms kept in the resource but not editable in Calvora. */
  otherAlarms: number;
}

export function readReminders(component: ICAL.Component): Reminders {
  const minutes = new Set<number>();
  let otherAlarms = 0;
  for (const alarm of component.getAllSubcomponents('valarm')) {
    const value = simpleReminderMinutes(component, alarm);
    if (value === null) otherAlarms += 1;
    else minutes.add(value);
  }
  return { reminderMinutes: [...minutes].sort((a, b) => a - b), otherAlarms };
}

/** Read from the stored resource, like dueIsDate, so cached rows need no migration. */
export function readTodoReminders(rawIcs: string): Reminders {
  const vtodo = /^BEGIN:VALARM/im.test(rawIcs)
    ? new ICAL.Component(ICAL.parse(rawIcs)).getFirstSubcomponent('vtodo') : null;
  return vtodo ? readReminders(vtodo) : { reminderMinutes: [], otherAlarms: 0 };
}

/** RFC 5545 forbids a relative trigger without the date it counts from. Call after clearing DUE. */
export function removeDanglingAlarms(vtodo: ICAL.Component): void {
  const start = vtodo.getFirstProperty('dtstart');
  const end = vtodo.getFirstProperty('due') ?? (start && vtodo.getFirstProperty('duration'));
  for (const alarm of vtodo.getAllSubcomponents('valarm')) {
    const trigger = alarm.getFirstProperty('trigger');
    if (!(trigger?.getFirstValue() instanceof ICAL.Duration)) continue;
    if (!(relatedTo(trigger) === 'END' ? end : start)) vtodo.removeSubcomponent(alarm);
  }
}

/** Apply the requested reminders. Unchanged and unsupported alarms keep all their properties. */
export function setReminders(component: ICAL.Component, reminderMinutes: readonly number[]): void {
  const missing = new Set(reminderMinutes);
  const requested = new Set(reminderMinutes);
  for (const alarm of component.getAllSubcomponents('valarm')) {
    const value = simpleReminderMinutes(component, alarm);
    if (value === null) continue;
    if (requested.has(value)) missing.delete(value);
    else component.removeSubcomponent(alarm);
  }
  for (const minutes of [...missing].sort((a, b) => a - b)) {
    const alarm = new ICAL.Component('valarm');
    alarm.updatePropertyWithValue('action', 'DISPLAY');
    // RFC 5545 requires DESCRIPTION for display alarms.
    alarm.updatePropertyWithValue('description', 'Reminder');
    const trigger = alarm.updatePropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60));
    if (component.name === 'vtodo') trigger.setParameter('related', 'END');
    component.addSubcomponent(alarm);
  }
}
