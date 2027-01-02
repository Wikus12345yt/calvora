import type { TodoDto } from '@calvora/shared';
import { describe, expect, it } from 'vitest';
import { agendaTasks, formatCategories, isOverdue, parseCategories, selectTasks } from './tasks';

const zone = 'America/New_York';
const now = Date.parse('2027-01-14T02:00:00Z'); // Still January 13 in New York.

function task(summary: string, due: string | null = null, patch: Partial<TodoDto> = {}): TodoDto {
  return {
    id: summary, objectId: summary, calendarId: 'c', uid: summary, etag: null, syncStatus: 'synced', summary,
    description: null, status: 'NEEDS-ACTION', priority: 0, percentComplete: 0, due,
    dueAtUtc: due === null ? null : Date.parse(due), dueIsAllDay: due?.length === 10, dtstartUtc: null,
    completedAtUtc: null, estimatedMinutes: 30, categories: [], reminderMinutes: [], otherAlarms: 0, ...patch,
  };
}
const names = (todos: TodoDto[]) => todos.map((todo) => todo.summary);

describe('task deadlines', () => {
  it('compares dates by calendar day and times by instant', () => {
    expect(isOverdue(task('a', '2027-01-13'), zone, now)).toBe(false);
    expect(isOverdue(task('a', '2027-01-13'), 'UTC', now)).toBe(true);
    expect(isOverdue(task('a', '2027-01-12'), zone, now)).toBe(true);
    expect(isOverdue(task('a', '2027-01-14T01:59:00Z'), zone, now)).toBe(true);
    expect(isOverdue(task('a', '2027-01-14T02:01:00Z'), zone, now)).toBe(false);
    expect(isOverdue(task('a', '2027-01-12', { status: 'COMPLETED' }), zone, now)).toBe(false);
    expect(isOverdue(task('a'), zone, now)).toBe(false);
  });

  it('groups agenda tasks by local day and lists each overdue task once', () => {
    const todos = [
      task('date today', '2027-01-13'), task('late today', '2027-01-14T01:00:00Z'), task('old', '2027-01-10'),
      task('old done', '2027-01-10', { status: 'COMPLETED' }), task('cancelled', '2027-01-13', { status: 'CANCELLED' }),
      task('tomorrow', '2027-01-14'), task('undated'),
    ];
    const today = agendaTasks(todos, ['2027-01-13', '2027-01-14'], zone, now);
    expect(names(today.overdue)).toEqual(['old']);
    expect(names(today.byDay.get('2027-01-13')!)).toEqual(['date today', 'late today']);
    expect(names(today.byDay.get('2027-01-14')!)).toEqual(['tomorrow']);
    expect(agendaTasks(todos, ['2027-01-20'], zone, now).overdue).toEqual([]);
    expect(names(agendaTasks(todos, ['2027-01-10'], zone, now).byDay.get('2027-01-10')!)).toEqual(['old', 'old done']);
  });
});

it('filters and sorts tasks, keeping undefined priority and completed tasks last', () => {
  const todos = [
    task('C', '2027-01-20', { priority: 9 }), task('B', '2027-01-10'), task('A', null, { priority: 1 }),
    task('D', '2027-01-01', { priority: 1, status: 'COMPLETED' }),
  ];
  expect(names(selectTasks(todos, 'all', 'due', zone, now))).toEqual(['B', 'C', 'A', 'D']);
  expect(names(selectTasks(todos, 'all', 'priority', zone, now))).toEqual(['A', 'C', 'B', 'D']);
  expect(names(selectTasks(todos, 'open', 'title', zone, now))).toEqual(['A', 'B', 'C']);
  expect(names(selectTasks(todos, 'overdue', 'due', zone, now))).toEqual(['B']);
});

it('round-trips category names, including commas and backslashes', () => {
  const categories = ['work', 'a, b', 'c\\d'];
  expect(parseCategories(formatCategories(categories))).toEqual(categories);
  expect(parseCategories(' x, ,x ,y')).toEqual(['x', 'y']);
  expect(parseCategories(' , ')).toEqual([]);
});
