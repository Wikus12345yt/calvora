import {
  CaldavAuthError,
  CaldavError,
  CaldavNetworkError,
  CaldavNotFoundError,
  CaldavPreconditionError,
  CaldavSyncTokenExpiredError,
} from './errors.js';
import {
  buildDigestAuthorization,
  parseDigestChallenge,
  type DigestChallenge,
} from './digest.js';
import { parseDavUrl } from './url.js';
import { version } from '../version.js';
import type {
  CaldavCredentials,
  CaldavDiscoveryResult,
  FetchLike,
  PutObjectResult,
  RemoteCalendar,
  RemoteObjectData,
  RemoteObjectRef,
  SyncCollectionResult,
} from './types.js';
import {
  buildCalendarHomeSetPropfind,
  buildCalendarListPropfind,
  buildCalendarMultigetReport,
  buildCtagPropfind,
  buildCurrentUserPrincipalPropfind,
  buildDisplayNamePatch,
  buildEtagListPropfind,
  buildMkCalendar,
  buildSyncCollectionReport,
} from './xml-builder.js';
import {
  normalizeEtag,
  parseCalendarHomeSet,
  parseCalendarList,
  parseCalendarMultiget,
  parseCtagAndSyncToken,
  parseCurrentUserPrincipal,
  parseEtagList,
  parseMultistatus,
  parseSyncCollection,
} from './xml-parser.js';

export interface CaldavClientOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export function quoteEtag(etag: string): string {
  const clean = normalizeEtag(etag) ?? etag;
  return `"${clean}"`;
}

export class CaldavClient {
  private readonly basicAuthHeader: string;
  private digestChallenge: DigestChallenge | null = null;
  private digestNc = 0;
  private readonly baseUrl: URL;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(
    private readonly credentials: CaldavCredentials,
    options: CaldavClientOptions = {},
  ) {
    const base = parseDavUrl(credentials.serverUrl);
    if (!base) throw new CaldavError('Invalid CalDAV server URL');
    this.baseUrl = base;
    const token = Buffer.from(`${credentials.username}:${credentials.password}`, 'utf8').toString(
      'base64',
    );
    this.basicAuthHeader = `Basic ${token}`;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private getAuthorizationHeader(method: string, url: URL): { header: string; isDigest: boolean } {
    if (this.digestChallenge) {
      this.digestNc += 1;
      return {
        header: buildDigestAuthorization({
          username: this.credentials.username,
          password: this.credentials.password,
          method,
          uri: `${url.pathname}${url.search}`,
          challenge: this.digestChallenge,
          nc: this.digestNc,
        }),
        isDigest: true,
      };
    }
    return { header: this.basicAuthHeader, isDigest: false };
  }

  private resolveResource(href: string, base = this.baseUrl): URL {
    const url = parseDavUrl(href, base);
    if (!url || url.origin !== this.baseUrl.origin) {
      throw new CaldavError('CalDAV resource must use the configured server origin');
    }
    return url;
  }

  resolveUrl(hrefOrUrl: string): string {
    return this.resolveResource(hrefOrUrl).href;
  }

  resolvePath(hrefOrUrl: string): string {
    return this.resolveResource(hrefOrUrl).pathname;
  }

  private async request(
    method: string,
    hrefOrUrl: string,
    options: {
      headers?: Record<string, string>;
      body?: string;
      allowStatuses?: number[];
    } = {},
  ): Promise<Response> {
    let url = this.resolveResource(hrefOrUrl);
    const signal = AbortSignal.timeout(this.timeoutMs);

    try {
      // A redirect must never forward credentials or calendar data to another origin.
      let redirects = 0;
      let digestRetries = 0;
      for (;;) {
        const auth = this.getAuthorizationHeader(method, url);
        const response = await this.fetchImpl(url.href, {
          method,
          headers: {
            Authorization: auth.header,
            'User-Agent': `Calvora/${version} (CalDAV)`,
            ...options.headers,
          },
          body: options.body,
          signal,
          redirect: 'manual',
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          await response.body?.cancel();
          if (method === 'MKCALENDAR' || method === 'PROPPATCH') {
            throw new CaldavError('Refusing to redirect a calendar write to a different resource');
          }
          if (!location || redirects >= 5 || (response.status === 303 && method !== 'GET')) {
            throw new CaldavError('Invalid or excessive CalDAV redirects');
          }
          redirects += 1;
          url = this.resolveResource(location, url);
          continue;
        }
        if (response.status === 401 && !options.allowStatuses?.includes(401)) {
          const wwwAuth = response.headers.get('www-authenticate');
          const challenge = parseDigestChallenge(wwwAuth);
          const canRetryDigest =
            challenge !== null &&
            digestRetries === 0 &&
            (!auth.isDigest ||
              challenge.stale ||
              challenge.nonce !== this.digestChallenge?.nonce);
          if (canRetryDigest) {
            await response.body?.cancel();
            this.digestChallenge = challenge;
            this.digestNc = 0;
            digestRetries += 1;
            continue;
          }
          await response.body?.cancel();
          throw new CaldavAuthError();
        }
        if (response.status === 403 && !options.allowStatuses?.includes(403)) {
          await response.body?.cancel();
          throw new CaldavAuthError();
        }
        return response;
      }
    } catch (err) {
      if (err instanceof CaldavError) throw err;
      throw new CaldavNetworkError('Failed to reach CalDAV server', err);
    }
  }

  async discover(): Promise<CaldavDiscoveryResult> {
    let principalHref = await this.tryFindPrincipal(this.credentials.serverUrl);
    if (!principalHref) {
      const wellKnownUrl = new URL('/.well-known/caldav', this.baseUrl).toString();
      principalHref = await this.tryFindPrincipal(wellKnownUrl);
    }
    if (!principalHref) {
      const fallbackPath = `/${encodeURIComponent(this.credentials.username)}/`;
      principalHref = await this.tryFindPrincipal(fallbackPath);
    }
    if (!principalHref) {
      throw new CaldavError(
        'Unable to discover CalDAV current-user-principal from server URL',
        502,
        'CALDAV_DISCOVERY_FAILED',
      );
    }

    const homeRes = await this.request('PROPFIND', principalHref, {
      headers: {
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: buildCalendarHomeSetPropfind(),
    });

    if (homeRes.status !== 207 && homeRes.status !== 200) {
      throw new CaldavError(
        `CalDAV calendar-home-set discovery failed with HTTP ${homeRes.status}`,
        502,
        'CALDAV_DISCOVERY_FAILED',
      );
    }

    const homeXml = await homeRes.text();
    const calendarHomeHref = parseCalendarHomeSet(homeXml) ?? principalHref;

    return {
      principalUrl: this.resolvePath(principalHref),
      calendarHomeUrl: this.resolvePath(calendarHomeHref),
    };
  }

  private async tryFindPrincipal(target: string): Promise<string | null> {
    const res = await this.request('PROPFIND', target, {
      headers: {
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: buildCurrentUserPrincipalPropfind(),
    });
    if (res.status === 404 || res.status === 405) {
      return null;
    }
    if (res.status !== 207 && res.status !== 200) {
      return null;
    }
    const xml = await res.text();
    return parseCurrentUserPrincipal(xml);
  }

  async listCalendars(calendarHomeUrl: string): Promise<RemoteCalendar[]> {
    const res = await this.request('PROPFIND', calendarHomeUrl, {
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: buildCalendarListPropfind(),
    });

    if (res.status !== 207 && res.status !== 200) {
      throw new CaldavError(`PROPFIND calendars failed with HTTP ${res.status}`, 502);
    }

    const xml = await res.text();
    return parseCalendarList(xml).map((cal) => ({
      ...cal,
      href: this.resolvePath(cal.href),
    }));
  }

  async createCalendar(href: string, displayName: string): Promise<void> {
    const response = await this.request('MKCALENDAR', href, {
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'If-None-Match': '*' },
      body: buildMkCalendar(displayName),
      allowStatuses: [403],
    });
    await response.body?.cancel();
    if (response.status !== 201) {
      throw new CaldavError(`Calendar creation was not confirmed (HTTP ${response.status})`, response.status);
    }
  }

  async renameCalendar(href: string, displayName: string): Promise<void> {
    const response = await this.request('PROPPATCH', href, {
      headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      body: buildDisplayNamePatch(displayName),
      allowStatuses: [403],
    });
    if (response.status !== 207) {
      await response.body?.cancel();
      throw new CaldavError(`Calendar rename was not confirmed (HTTP ${response.status})`, response.status);
    }

    let report: ReturnType<typeof parseMultistatus>;
    try {
      report = parseMultistatus(await response.text(), { strict: true });
    } catch {
      throw new CaldavError('Invalid CalDAV response to calendar rename');
    }

    // Baïkal omits the trailing slash in its PROPPATCH response; Radicale keeps it.
    const path = (value: string) => this.resolvePath(value).replace(/\/$/, '');
    const [target] = report.responses;
    if (!target || report.responses.length !== 1 || path(target.href) !== path(href)) {
      throw new CaldavError('CalDAV did not confirm the requested calendar');
    }
    const failed = target.propstats.find(ps => ps.statusCode !== 200);
    const status = failed?.statusCode ?? target.statusCode ?? 200;
    if (status !== 200) {
      throw new CaldavError(`Calendar rename was rejected (DAV ${status})`, status);
    }
    if (!target.propstats.some(ps => Object.hasOwn(ps.prop, 'displayname'))) {
      throw new CaldavError('CalDAV did not confirm the display name change');
    }
  }

  async getCollectionSyncMeta(
    calendarHref: string,
  ): Promise<{ ctag: string | null; syncToken: string | null }> {
    return this.getCalendarCtag(calendarHref);
  }

  async getCalendarCtag(
    calendarHref: string,
  ): Promise<{ ctag: string | null; syncToken: string | null }> {
    const res = await this.request('PROPFIND', calendarHref, {
      headers: {
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: buildCtagPropfind(),
    });
    if (res.status !== 207 && res.status !== 200) {
      throw new CaldavError(`PROPFIND ctag failed with HTTP ${res.status}`, 502);
    }
    return parseCtagAndSyncToken(await res.text());
  }

  async listObjectEtags(calendarHref: string): Promise<RemoteObjectRef[]> {
    const res = await this.request('PROPFIND', calendarHref, {
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: buildEtagListPropfind(),
    });
    if (res.status !== 207 && res.status !== 200) {
      throw new CaldavError(`PROPFIND object etags failed with HTTP ${res.status}`, 502);
    }
    const xml = await res.text();
    return parseEtagList(xml, this.resolvePath(calendarHref)).map((ref) => ({
      href: this.resolvePath(ref.href),
      etag: ref.etag,
    }));
  }

  async syncCollection(calendarHref: string, syncToken: string): Promise<SyncCollectionResult> {
    const res = await this.request('REPORT', calendarHref, {
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: buildSyncCollectionReport(syncToken),
      allowStatuses: [403],
    });

    if (res.status === 403 || res.status === 412 || res.status === 501 || res.status === 405) {
      throw new CaldavSyncTokenExpiredError();
    }
    if (res.status !== 207 && res.status !== 200) {
      throw new CaldavError(`REPORT sync-collection failed with HTTP ${res.status}`, 502);
    }

    const parsed = parseSyncCollection(await res.text(), this.resolvePath(calendarHref));
    return {
      syncToken: parsed.syncToken,
      changed: parsed.changed.map((r) => ({ href: this.resolvePath(r.href), etag: r.etag })),
      deletedHrefs: parsed.deletedHrefs.map((h) => this.resolvePath(h)),
    };
  }

  async multigetObjects(calendarHref: string, hrefs: string[]): Promise<RemoteObjectData[]> {
    if (hrefs.length === 0) return [];
    const results: RemoteObjectData[] = [];
    const batchSize = 50;

    for (let i = 0; i < hrefs.length; i += batchSize) {
      const batch = hrefs.slice(i, i + batchSize);
      const res = await this.request('REPORT', calendarHref, {
        headers: {
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: buildCalendarMultigetReport(batch),
      });
      if (res.status !== 207 && res.status !== 200) {
        throw new CaldavError(`REPORT calendar-multiget failed with HTTP ${res.status}`, 502);
      }
      const items = parseCalendarMultiget(await res.text());
      for (const item of items) {
        results.push({
          href: this.resolvePath(item.href),
          etag: item.etag,
          rawIcs: item.rawIcs,
        });
      }
    }
    return results;
  }

  async getObject(href: string): Promise<RemoteObjectData> {
    const res = await this.request('GET', href, {
      headers: { Accept: 'text/calendar' },
    });
    if (res.status === 404) {
      throw new CaldavNotFoundError(href);
    }
    if (!res.ok) {
      throw new CaldavError(`GET ${href} failed with HTTP ${res.status}`, 502);
    }
    return {
      href: this.resolvePath(href),
      etag: normalizeEtag(res.headers.get('etag')),
      rawIcs: await res.text(),
    };
  }

  async putObject(
    href: string,
    rawIcs: string,
    options: { ifNoneMatch?: boolean; ifMatch?: string | null; ifMatchEtag?: string | null } = {},
  ): Promise<PutObjectResult> {
    const expectedEtag = options.ifMatch ?? options.ifMatchEtag ?? null;
    const headers: Record<string, string> = {
      'Content-Type': 'text/calendar; charset=utf-8',
    };
    if (options.ifNoneMatch) {
      headers['If-None-Match'] = '*';
    } else if (expectedEtag) {
      headers['If-Match'] = quoteEtag(expectedEtag);
    }

    const res = await this.request('PUT', href, {
      headers,
      body: rawIcs,
    });

    if (res.status === 412) {
      throw new CaldavPreconditionError(this.resolvePath(href), expectedEtag);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new CaldavError(`PUT ${href} failed with HTTP ${res.status}`, 502);
    }

    let etag = normalizeEtag(res.headers.get('etag'));
    let etagUncertain = false;
    if (!etag) {
      try {
        const fetched = await this.getObject(href);
        etag = fetched.etag;
        etagUncertain = fetched.rawIcs !== rawIcs;
      } catch {
        etag = null;
      }
    }

    return {
      href: this.resolvePath(href),
      etag,
      ...(etagUncertain && { etagUncertain }),
    };
  }

  async deleteObject(
    href: string,
    ifMatchOrOptions?: string | null | { ifMatch?: string | null },
  ): Promise<void> {
    const ifMatchEtag =
      typeof ifMatchOrOptions === 'object' && ifMatchOrOptions !== null
        ? (ifMatchOrOptions.ifMatch ?? null)
        : (ifMatchOrOptions ?? null);
    const headers: Record<string, string> = {};
    if (ifMatchEtag) {
      headers['If-Match'] = quoteEtag(ifMatchEtag);
    }

    const res = await this.request('DELETE', href, { headers });
    if (res.status === 412) {
      throw new CaldavPreconditionError(this.resolvePath(href), ifMatchEtag);
    }
    if (res.status === 404 || res.status === 410) {
      return;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new CaldavError(`DELETE ${href} failed with HTTP ${res.status}`, 502);
    }
  }
}
