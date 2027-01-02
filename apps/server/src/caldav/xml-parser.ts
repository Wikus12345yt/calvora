import { XMLParser } from 'fast-xml-parser';
import type {
  RemoteCalendar,
  RemoteObjectData,
  RemoteObjectRef,
  SyncCollectionResult,
} from './types.js';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
});

interface DavPropstat {
  statusCode: number;
  prop: Record<string, unknown>;
}

export interface DavResponse {
  href: string;
  statusCode: number | null;
  propstats: DavPropstat[];
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function parseHttpStatus(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/HTTP\/\d(?:\.\d)?\s+(\d{3})/i);
  return match?.[1] ? Number(match[1]) : null;
}

function extractText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'object' && '#text' in (value as Record<string, unknown>)) {
    const text = (value as Record<string, unknown>)['#text'];
    return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
  }
  return null;
}

function extractRawText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && '#text' in (value as Record<string, unknown>)) {
    const text = (value as Record<string, unknown>)['#text'];
    return typeof text === 'string' ? text : null;
  }
  return null;
}

export function normalizeEtag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let etag = raw.trim();
  if (etag.startsWith('W/')) {
    etag = etag.slice(2).trim();
  }
  if (etag.startsWith('"') && etag.endsWith('"') && etag.length >= 2) {
    etag = etag.slice(1, -1);
  }
  return etag.length > 0 ? etag : null;
}

export function normalizeCalendarColor(raw: string | null): string {
  if (!raw) return '#3b82f6';
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) return trimmed.slice(0, 7).toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return '#3b82f6';
}

export function parseMultistatus(xml: string, { strict = false } = {}): {
  responses: DavResponse[];
  syncToken: string | null;
} {
  // Reads tolerate older DAV servers. A write needs well-formed XML and explicit statuses.
  const parsed = xmlParser.parse(xml, strict) as Record<string, unknown>;
  const multistatus = parsed['multistatus'] as Record<string, unknown> | undefined;
  if (!multistatus) {
    return { responses: [], syncToken: null };
  }

  const rawResponses = toArray(
    multistatus['response'] as Record<string, unknown> | Record<string, unknown>[],
  );
  const responses: DavResponse[] = [];

  for (const item of rawResponses) {
    const href = extractText(item['href']);
    if (strict && !href) throw new Error('Missing DAV response href');
    if (!href) continue;

    const statusCode = parseHttpStatus(extractText(item['status']));
    if (strict && item['status'] !== undefined && statusCode === null) {
      throw new Error('Invalid DAV response status');
    }
    const rawPropstats = toArray(
      item['propstat'] as Record<string, unknown> | Record<string, unknown>[],
    );
    const propstats: DavPropstat[] = [];
    for (const ps of rawPropstats) {
      const psStatus = parseHttpStatus(extractText(ps['status']));
      if (strict && psStatus === null) throw new Error('Missing or invalid DAV property status');
      const prop = (ps['prop'] as Record<string, unknown> | undefined) ?? {};
      propstats.push({ statusCode: psStatus ?? 200, prop });
    }
    responses.push({ href, statusCode, propstats });
  }

  const syncToken = extractText(multistatus['sync-token']);
  return { responses, syncToken };
}

function getOkProp(response: DavResponse, key: string): unknown {
  for (const ps of response.propstats) {
    if (ps.statusCode >= 200 && ps.statusCode < 300 && key in ps.prop) {
      return ps.prop[key];
    }
  }
  return undefined;
}

function extractHrefFromProp(propValue: unknown): string | null {
  if (!propValue || typeof propValue !== 'object') return extractText(propValue);
  const rec = propValue as Record<string, unknown>;
  const hrefs = toArray(rec['href']);
  for (const h of hrefs) {
    const t = extractText(h);
    if (t) return t;
  }
  return null;
}

export function parseCurrentUserPrincipal(xml: string): string | null {
  const { responses } = parseMultistatus(xml);
  for (const res of responses) {
    const principal = getOkProp(res, 'current-user-principal');
    const href = extractHrefFromProp(principal);
    if (href) return href;
  }
  return null;
}

export function parseCalendarHomeSet(xml: string): string | null {
  const { responses } = parseMultistatus(xml);
  for (const res of responses) {
    const home = getOkProp(res, 'calendar-home-set');
    const href = extractHrefFromProp(home);
    if (href) return href;
  }
  return null;
}

function hasCalendarResourceType(resourcetype: unknown): boolean {
  if (!resourcetype || typeof resourcetype !== 'object') return false;
  return 'calendar' in (resourcetype as Record<string, unknown>);
}

function parseSupportedComponents(compSet: unknown): { vevent: boolean; vtodo: boolean } {
  if (!compSet || typeof compSet !== 'object') {
    return { vevent: true, vtodo: true };
  }
  const comps = toArray((compSet as Record<string, unknown>)['comp']);
  if (comps.length === 0) {
    return { vevent: true, vtodo: true };
  }
  let vevent = false;
  let vtodo = false;
  for (const c of comps) {
    if (c && typeof c === 'object') {
      const name = String((c as Record<string, unknown>)['@_name'] ?? '').toUpperCase();
      if (name === 'VEVENT') vevent = true;
      if (name === 'VTODO') vtodo = true;
    }
  }
  return { vevent, vtodo };
}

function parseReadOnly(privSet: unknown): boolean {
  if (!privSet || typeof privSet !== 'object') return false;
  const privileges = toArray((privSet as Record<string, unknown>)['privilege']);
  if (privileges.length === 0) return false;
  for (const p of privileges) {
    if (p && typeof p === 'object') {
      const keys = Object.keys(p as Record<string, unknown>).map((k) => k.toLowerCase());
      if (keys.includes('all') || keys.includes('write') || keys.includes('write-content')) {
        return false;
      }
    }
  }
  return true;
}

export function parseCalendarList(xml: string): RemoteCalendar[] {
  const { responses } = parseMultistatus(xml);
  const calendars: RemoteCalendar[] = [];

  for (const res of responses) {
    const resourcetype = getOkProp(res, 'resourcetype');
    if (!hasCalendarResourceType(resourcetype)) continue;

    const displayName = extractText(getOkProp(res, 'displayname')) ?? res.href;
    const description = extractText(getOkProp(res, 'calendar-description'));
    const color = normalizeCalendarColor(extractText(getOkProp(res, 'calendar-color')));
    const timezone = extractText(getOkProp(res, 'calendar-timezone'));
    const comps = parseSupportedComponents(getOkProp(res, 'supported-calendar-component-set'));
    const ctag = extractText(getOkProp(res, 'getctag'));
    const syncToken = extractText(getOkProp(res, 'sync-token'));
    const readOnly = parseReadOnly(getOkProp(res, 'current-user-privilege-set'));

    calendars.push({
      href: res.href,
      displayName,
      description,
      color,
      timezone,
      supportsVevent: comps.vevent,
      supportsVtodo: comps.vtodo,
      readOnly,
      ctag,
      syncToken,
    });
  }

  return calendars;
}

export function parseCtagAndSyncToken(xml: string): {
  ctag: string | null;
  syncToken: string | null;
} {
  const { responses } = parseMultistatus(xml);
  const first = responses[0];
  if (!first) return { ctag: null, syncToken: null };
  return {
    ctag: extractText(getOkProp(first, 'getctag')),
    syncToken: extractText(getOkProp(first, 'sync-token')),
  };
}

export function parseEtagList(xml: string, collectionHref: string): RemoteObjectRef[] {
  const { responses } = parseMultistatus(xml);
  const normalizedCol = collectionHref.replace(/\/+$/, '');
  const refs: RemoteObjectRef[] = [];

  for (const res of responses) {
    const normHref = res.href.replace(/\/+$/, '');
    if (normHref === normalizedCol) continue;
    const etag = normalizeEtag(extractText(getOkProp(res, 'getetag')));
    const contentType = extractText(getOkProp(res, 'getcontenttype')) ?? '';
    if (!etag && !res.href.endsWith('.ics') && !contentType.includes('text/calendar')) {
      continue;
    }
    refs.push({ href: res.href, etag });
  }
  return refs;
}

export function parseSyncCollection(xml: string, collectionHref: string): SyncCollectionResult {
  const { responses, syncToken } = parseMultistatus(xml);
  const normalizedCol = collectionHref.replace(/\/+$/, '');
  const changed: RemoteObjectRef[] = [];
  const deletedHrefs: string[] = [];

  for (const res of responses) {
    if (res.href.replace(/\/+$/, '') === normalizedCol) continue;
    if (res.statusCode === 404 || res.statusCode === 410) {
      deletedHrefs.push(res.href);
      continue;
    }
    const has404Propstat = res.propstats.some(
      (ps) => ps.statusCode === 404 || ps.statusCode === 410,
    );
    const etag = normalizeEtag(extractText(getOkProp(res, 'getetag')));
    if (!etag && has404Propstat) {
      deletedHrefs.push(res.href);
      continue;
    }
    changed.push({ href: res.href, etag });
  }

  return { syncToken, changed, deletedHrefs };
}

export function parseCalendarMultiget(xml: string): RemoteObjectData[] {
  const { responses } = parseMultistatus(xml);
  const items: RemoteObjectData[] = [];

  for (const res of responses) {
    const rawIcs = extractRawText(getOkProp(res, 'calendar-data'));
    if (!rawIcs) continue;
    const etag = normalizeEtag(extractText(getOkProp(res, 'getetag')));
    items.push({
      href: res.href,
      etag,
      rawIcs: rawIcs.trimStart(),
    });
  }
  return items;
}
