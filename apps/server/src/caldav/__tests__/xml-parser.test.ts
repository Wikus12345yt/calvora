import { describe, expect, it } from 'vitest';
import {
  normalizeCalendarColor,
  normalizeEtag,
  parseCalendarHomeSet,
  parseCalendarList,
  parseCalendarMultiget,
  parseCurrentUserPrincipal,
  parseEtagList,
  parseSyncCollection,
} from '../xml-parser.js';

describe('CalDAV XML parser', () => {
  it('extracts current-user-principal and calendar-home-set from PROPFIND responses', () => {
    const principalXml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/</D:href>
          <D:propstat>
            <D:prop>
              <D:current-user-principal><D:href>/testuser/</D:href></D:current-user-principal>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`;
    expect(parseCurrentUserPrincipal(principalXml)).toBe('/testuser/');

    const homeXml = `<?xml version="1.0" encoding="utf-8"?>
      <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <response>
          <href>/testuser/</href>
          <propstat>
            <prop>
              <C:calendar-home-set><href>/testuser/</href></C:calendar-home-set>
            </prop>
            <status>HTTP/1.1 200 OK</status>
          </propstat>
        </response>
      </multistatus>`;
    expect(parseCalendarHomeSet(homeXml)).toBe('/testuser/');
  });

  it('parses calendar collections, colors, capabilities, and ignores non-calendar collections', () => {
    const listXml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:IC="http://apple.com/ns/ical/">
        <D:response>
          <D:href>/testuser/</D:href>
          <D:propstat>
            <D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
        <D:response>
          <D:href>/testuser/work/</D:href>
          <D:propstat>
            <D:prop>
              <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
              <D:displayname>Work</D:displayname>
              <IC:calendar-color>#10B981FF</IC:calendar-color>
              <CS:getctag>ctag-101</CS:getctag>
              <D:sync-token>http://radicale/sync/101</D:sync-token>
              <C:supported-calendar-component-set>
                <C:comp name="VEVENT"/>
                <C:comp name="VTODO"/>
              </C:supported-calendar-component-set>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`;

    const calendars = parseCalendarList(listXml);
    expect(calendars).toHaveLength(1);
    expect(calendars[0]).toMatchObject({
      href: '/testuser/work/',
      displayName: 'Work',
      color: '#10b981',
      ctag: 'ctag-101',
      syncToken: 'http://radicale/sync/101',
      supportsVevent: true,
      supportsVtodo: true,
      readOnly: false,
    });
  });

  it('parses sync-collection changed items, 404 deletions, and next sync-token', () => {
    const syncXml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/testuser/work/ev1.ics</D:href>
          <D:propstat>
            <D:prop><D:getetag>"etag-abc"</D:getetag></D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
        <D:response>
          <D:href>/testuser/work/deleted.ics</D:href>
          <D:status>HTTP/1.1 404 Not Found</D:status>
        </D:response>
        <D:sync-token>http://radicale/sync/102</D:sync-token>
      </D:multistatus>`;

    const result = parseSyncCollection(syncXml, '/testuser/work/');
    expect(result.syncToken).toBe('http://radicale/sync/102');
    expect(result.changed).toEqual([{ href: '/testuser/work/ev1.ics', etag: 'etag-abc' }]);
    expect(result.deletedHrefs).toEqual(['/testuser/work/deleted.ics']);
  });

  it('parses ETag lists and multiget calendar-data responses', () => {
    const etagXml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/testuser/work/</D:href>
          <D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
        </D:response>
        <D:response>
          <D:href>/testuser/work/a.ics</D:href>
          <D:propstat>
            <D:prop><D:getetag>W/"weak-1"</D:getetag></D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`;
    expect(parseEtagList(etagXml, '/testuser/work/')).toEqual([
      { href: '/testuser/work/a.ics', etag: 'weak-1' },
    ]);

    const multigetXml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:response>
          <D:href>/testuser/work/a.ics</D:href>
          <D:propstat>
            <D:prop>
              <D:getetag>"etag-1"</D:getetag>
              <C:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
END:VCALENDAR</C:calendar-data>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`;
    const items = parseCalendarMultiget(multigetXml);
    expect(items).toHaveLength(1);
    expect(items[0]?.etag).toBe('etag-1');
    expect(items[0]?.rawIcs).toContain('BEGIN:VCALENDAR');
  });

  it('normalizes ETags and calendar colors safely', () => {
    expect(normalizeEtag('"abc123"')).toBe('abc123');
    expect(normalizeEtag('W/"abc123"')).toBe('abc123');
    expect(normalizeEtag(null)).toBeNull();
    expect(normalizeCalendarColor('#F0A')).toBe('#ff00aa');
    expect(normalizeCalendarColor('#11223344')).toBe('#112233');
    expect(normalizeCalendarColor('invalid')).toBe('#3b82f6');
  });
});
