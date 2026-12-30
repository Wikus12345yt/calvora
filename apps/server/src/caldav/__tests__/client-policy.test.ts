import { describe, expect, it, vi } from 'vitest';
import { CaldavClient } from '../client.js';

const credentials = {
  serverUrl: 'https://dav.example.org/calendars/',
  username: 'testuser',
  password: 'unit-test-only',
};

describe('CalDAV credential origin policy', () => {
  it('accepts relative and same-origin absolute resource URLs', () => {
    const client = new CaldavClient(credentials);
    expect(client.resolveUrl('work/item.ics')).toBe('https://dav.example.org/calendars/work/item.ics');
    expect(client.resolvePath('https://dav.example.org:443/work/')).toBe('/work/');
  });

  it.each(['ftp://dav.example.org/', 'https://user:pass@dav.example.org/'])(
    'rejects invalid server URL %s before making requests', (serverUrl) => {
      expect(() => new CaldavClient({ ...credentials, serverUrl })).toThrow();
    },
  );

  it.each([
    'https://other.example.org/calendar.ics',
    '//other.example.org/calendar.ics',
    'http://dav.example.org/calendar.ics',
    'https://dav.example.org:8443/calendar.ics',
    'https://user@dav.example.org/calendar.ics',
  ])('does not send credentials to an untrusted resource: %s', async (href) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('unexpected request'));
    const client = new CaldavClient(credentials, { fetchImpl });
    await expect(client.getObject(href)).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(() => client.resolvePath(href)).toThrow();
  });

  it('allows same-origin redirects without letting fetch follow arbitrary locations', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 307, headers: { Location: 'new.ics' } }))
      .mockResolvedValueOnce(new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR'));
    const client = new CaldavClient(credentials, { fetchImpl });
    const resource = await client.getObject('/work/old.ics');
    expect(resource.rawIcs).toContain('BEGIN:VCALENDAR');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('manual');
    expect(String(fetchImpl.mock.calls[1]?.[0])).toBe('https://dav.example.org/work/new.ics');
  });

  it('stops at a cross-origin redirect without contacting its destination', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, {
      status: 302, headers: { Location: 'https://other.example.org/work/' },
    }));
    const client = new CaldavClient(credentials, { fetchImpl });
    await expect(client.getObject('/work/item.ics')).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('manual');
  });

  it('bounds same-origin redirect chains', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, {
      status: 307, headers: { Location: '/work/item.ics' },
    }));
    const client = new CaldavClient(credentials, { fetchImpl });
    await expect(client.getObject('/work/item.ics')).rejects.toThrow();
    expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(6);
  });
});
