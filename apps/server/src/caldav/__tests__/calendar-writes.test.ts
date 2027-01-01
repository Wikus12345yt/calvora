import { describe, expect, it, vi } from 'vitest';
import { CaldavClient } from '../client.js';

const credentials = { serverUrl: 'https://dav.example.org/', username: 'testuser', password: 'unit-test-only' };
const href = '/dav.php/calendars/testuser/team/';
const name = `Łódź & <Work> "Alice's"`;
const escaped = '<d:displayname>Łódź &amp; &lt;Work&gt; &quot;Alice&apos;s&quot;</d:displayname>';
const propstat = '<d:propstat><d:prop><d:displayname/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>';
function report(props: string, path = href) {
  return `<d:multistatus xmlns:d="DAV:"><d:response><d:href>${path}</d:href>${props}</d:response></d:multistatus>`;
}

function setup(status: number, body = '') {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(body, { status }));
  return { client: new CaldavClient(credentials, { fetchImpl }), fetchImpl };
}

describe('CalDAV calendar writes', () => {
  it('creates a new collection without overwriting an existing resource and escapes XML', async () => {
    const { client, fetchImpl } = setup(201);
    await client.createCalendar(href, name);
    const [url, options] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`https://dav.example.org${href}`);
    expect(options?.method).toBe('MKCALENDAR');
    const headers = new Headers(options?.headers);
    expect(headers.get('if-none-match')).toBe('*');
    expect(headers.get('content-type')).toContain('application/xml');
    expect(options?.body).toContain(escaped);
    expect(options?.body).toContain('<c:comp name="VEVENT"');
    expect(options?.body).toContain('<c:comp name="VTODO"');
  });

  it.each([403, 405, 412, 500, 207, 200])('does not treat HTTP %i as confirmed creation', async status => {
    const { client, fetchImpl } = setup(status);
    await expect(client.createCalendar(href, name)).rejects.toMatchObject({ statusCode: status });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([href, href.slice(0, -1), `https://dav.example.org${href}`])(
    'accepts a successful displayname propstat for the same collection: %s', async path => {
      const { client, fetchImpl } = setup(207, report(propstat, path));
      await client.renameCalendar(href, name);
      const [url, options] = fetchImpl.mock.calls[0]!;
      expect(url).toBe(`https://dav.example.org${href}`);
      expect(options?.method).toBe('PROPPATCH');
      expect(options?.body).toContain(escaped);
      expect(options?.body).not.toContain('calendar-color');
    },
  );

  it.each([
    ['permission denied', report(propstat.replace('200 OK', '403 Forbidden'))],
    ['partial failure', report(propstat + propstat.replace('200 OK', '424 Failed Dependency'))],
    ['top-level failure', report('<d:status>HTTP/1.1 409 Conflict</d:status>' + propstat)],
    ['missing status', report(propstat.replace(/<d:status>.*<\/d:status>/, ''))],
    ['unrelated property', report(propstat.replace('displayname', 'getetag'))],
    ['wrong target', report(propstat, '/another/')],
    ['different origin', report(propstat, `https://elsewhere.example.org${href}`)],
    ['empty response', ''],
    ['truncated XML', report(propstat).replace('</d:multistatus>', '')],
  ])('does not assume 207 means success: %s', async (_label, xml) => {
    const { client } = setup(207, xml);
    await expect(client.renameCalendar(href, name)).rejects.toMatchObject({ name: 'CaldavError' });
  });

  it('never sends a collection write to a different origin', async () => {
    const { client, fetchImpl } = setup(201);
    await expect(client.createCalendar('//elsewhere.example.org/other/', name)).rejects.toThrow();
    await expect(client.renameCalendar('http://dav.example.org/team/', name)).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
