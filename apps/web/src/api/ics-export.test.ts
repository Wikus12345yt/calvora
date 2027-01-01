import { afterEach, describe, expect, it, vi } from 'vitest';
import { calendarsApi } from './client';

const ics = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:test\r\nSUMMARY:Łódź\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';

function mockDownload(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('iCalendar download client', () => {
  it('downloads a calendar with credentials, no-store and the caller’s abort signal', async () => {
    const fetchMock = mockDownload(new Response(ics, {
      headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
    }));
    const controller = new AbortController();
    const file = await calendarsApi.exportIcs('work', undefined, controller.signal);
    expect(await file.text()).toBe(ics);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/calendars\/work\/export\.ics$/);
    expect(options?.credentials).toBe('include');
    expect(options?.cache).toBe('no-store');
    expect(options?.signal).toBe(controller.signal);
    expect(new Headers(options?.headers).get('accept')).toBe('text/calendar');
  });

  it('encodes the calendar and event identifiers separately', async () => {
    const fetchMock = mockDownload(new Response(ics, {
      headers: { 'Content-Type': 'TEXT/CALENDAR' },
    }));
    const file = await calendarsApi.exportIcs('work/one', 'event?#', new AbortController().signal);
    expect(await file.text()).toBe(ics);
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/calendars\/work%2Fone\/events\/event%3F%23\/export\.ics$/);
  });

  it.each([
    [200, 'text/html', '<html>Sign in</html>'],
    [200, 'application/json', '{}'],
    [206, 'text/calendar', ics],
    [204, 'text/calendar', null],
  ] as const)('rejects invalid download responses (%i, %s)', async (status, type, body) => {
    mockDownload(new Response(body, { status, headers: { 'Content-Type': type } }));
    await expect(calendarsApi.exportIcs('work', undefined, new AbortController().signal))
      .rejects.toMatchObject({ code: 'INVALID_EXPORT' });
  });

  it('rejects an empty calendar response rather than downloading a zero-byte file', async () => {
    mockDownload(new Response('', { headers: { 'Content-Type': 'text/calendar' } }));
    await expect(calendarsApi.exportIcs('work', undefined, new AbortController().signal))
      .rejects.toMatchObject({ code: 'EMPTY_EXPORT' });
  });

  it.each([401, 403, 404, 409] as const)('preserves structured API errors for HTTP %i', async status => {
    mockDownload(new Response(JSON.stringify({ error: { code: 'EXPORT_DENIED', message: 'Cannot export.' } }), {
      status, headers: { 'Content-Type': 'application/json' },
    }));
    await expect(calendarsApi.exportIcs('work', undefined, new AbortController().signal))
      .rejects.toMatchObject({ status, code: 'EXPORT_DENIED', message: 'Cannot export.' });
  });
});
