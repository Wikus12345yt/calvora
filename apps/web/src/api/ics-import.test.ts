import { afterEach, describe, expect, it, vi } from 'vitest';
import { calendarsApi } from './client';

const ics = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calvora//Test//EN',
  'BEGIN:VEVENT', 'UID:event@example.org', 'DTSTAMP:20280101T100000Z',
  'DTSTART:20280229T100000Z', 'SUMMARY:Łódź — spotkanie', 'END:VEVENT',
  'END:VCALENDAR', '',
].join('\r\n');
const item = { uid: 'event@example.org', componentType: 'VEVENT', summary: 'Łódź — spotkanie', overrides: 0 };
const previewToken = 'test-preview-token';

function mockResponse(body: unknown, status = 200) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(body, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('iCalendar import client', () => {
  it('previews privately without invoking the confirmation endpoint', async () => {
    const result = { previewToken, items: [{ ...item, status: 'ready' }] };
    const fetchMock = mockResponse(result);
    const controller = new AbortController();
    await expect(calendarsApi.previewImport('work/home?#', ics, controller.signal)).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/calendars\/work%2Fhome%3F%23\/import\/preview$/);
    expect(String(url)).not.toContain('example.org');
    expect(options).toMatchObject({
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
      body: JSON.stringify({ ics }),
    });
    expect(options?.signal).toBe(controller.signal);
    expect(new Headers(options?.headers).get('content-type')).toBe('application/json');
  });

  it('confirms the exact previewed file and token in the request body', async () => {
    const result = { items: [{ ...item, status: 'imported' }] };
    const fetchMock = mockResponse(result);
    await expect(calendarsApi.confirmImport('work/one', { ics, previewToken })).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/calendars\/work%2Fone\/import$/);
    expect(String(url)).not.toContain(previewToken);
    expect(options).toMatchObject({
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
      body: JSON.stringify({ ics, previewToken }),
    });
  });

  it('preserves partial results without automatically repeating the write', async () => {
    const result = { items: [
      { ...item, status: 'imported' },
      { ...item, uid: 'existing', status: 'duplicate' },
      { ...item, uid: 'uncertain', status: 'unconfirmed', message: 'Synchronize before retrying.' },
      { ...item, uid: 'remaining', status: 'skipped' },
    ] };
    const fetchMock = mockResponse(result);
    await expect(calendarsApi.confirmImport('work', { ics, previewToken })).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 403, 404, 409, 413, 502])('preserves structured HTTP %i errors', async status => {
    const error = { code: 'IMPORT_ERROR', message: 'Import was not confirmed.' };
    const fetchMock = mockResponse({ error }, status);
    await expect(calendarsApi.confirmImport('work', { ics, previewToken }))
      .rejects.toMatchObject({ status, ...error });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a create when the connection is interrupted', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('Connection lost'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(calendarsApi.confirmImport('work', { ics, previewToken })).rejects.toThrow('Connection lost');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
