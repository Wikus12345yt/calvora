function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildCurrentUserPrincipalPropfind(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:current-user-principal/>
  </d:prop>
</d:propfind>`;
}

export function buildCalendarHomeSetPropfind(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <c:calendar-home-set/>
  </d:prop>
</d:propfind>`;
}

export function buildMkCalendar(displayName: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:set><d:prop>
    <d:displayname>${escapeXml(displayName)}</d:displayname>
    <c:supported-calendar-component-set>
      <c:comp name="VEVENT"/><c:comp name="VTODO"/>
    </c:supported-calendar-component-set>
  </d:prop></d:set>
</c:mkcalendar>`;
}

export function buildDisplayNamePatch(displayName: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:propertyupdate xmlns:d="DAV:">
  <d:set><d:prop>
    <d:displayname>${escapeXml(displayName)}</d:displayname>
  </d:prop></d:set>
</d:propertyupdate>`;
}

export function buildCalendarListPropfind(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:apple="http://apple.com/ns/ical/">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <c:calendar-description/>
    <apple:calendar-color/>
    <c:calendar-timezone/>
    <c:supported-calendar-component-set/>
    <cs:getctag/>
    <d:sync-token/>
    <d:current-user-privilege-set/>
  </d:prop>
</d:propfind>`;
}

export function buildCtagPropfind(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/">
  <d:prop>
    <cs:getctag/>
    <d:sync-token/>
  </d:prop>
</d:propfind>`;
}

export function buildEtagListPropfind(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <d:getcontenttype/>
  </d:prop>
</d:propfind>`;
}

export function buildSyncCollectionReport(syncToken: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:sync-collection xmlns:d="DAV:">
  <d:sync-token>${escapeXml(syncToken)}</d:sync-token>
  <d:sync-level>1</d:sync-level>
  <d:prop>
    <d:getetag/>
  </d:prop>
</d:sync-collection>`;
}

export function buildCalendarMultigetReport(hrefs: string[]): string {
  const hrefElements = hrefs.map((h) => `  <d:href>${escapeXml(h)}</d:href>`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
${hrefElements}
</c:calendar-multiget>`;
}
