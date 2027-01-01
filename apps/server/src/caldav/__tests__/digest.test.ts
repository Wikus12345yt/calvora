import { describe, expect, it, vi } from 'vitest';
import { CaldavClient } from '../client.js';
import { buildDigestAuthorization, parseDigestChallenge } from '../digest.js';
import { CaldavAuthError } from '../errors.js';

const credentials = { serverUrl: 'https://dav.example.org/', username: 'testuser', password: 'unit-test-only' };
const challenge = 'Digest realm="cal, dav", nonce="first", qop="auth,auth-int", opaque="opaque"';
const unauthorized = (header = challenge) => new Response(null, {
  status: 401, headers: { 'WWW-Authenticate': header },
});
const auth = (init?: RequestInit) => new Headers(init?.headers).get('authorization');

describe('HTTP Digest negotiation', () => {
  it('matches the published RFC 2617 section 3.5 example', () => {
    const parsed = parseDigestChallenge('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"');
    const header = buildDigestAuthorization({ username: 'Mufasa', password: 'Circle Of Life',
      method: 'GET', uri: '/dir/index.html', challenge: parsed!, nc: 1, cnonce: '0a4f113b' });
    expect(header).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(header).toContain('opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  });

  it('selects a supported SHA challenge, preserving quoted commas and escapes', () => {
    const parsed = parseDigestChallenge(`Basic realm="example", ${challenge}, Digest realm="cal, \\"work\\"", algorithm=SHA-256, qop="auth", nonce="second"`);
    expect(parsed).toMatchObject({ realm: 'cal, "work"', algorithm: 'SHA-256', nonce: 'second', qop: ['auth'] });
  });

  it.each(['Basic realm="example"', 'Digest realm="missing nonce"', 'Digest realm="a", nonce="unterminated',
    'Digest realm="a", nonce="b", qop="auth-int"', 'Digest realm="a", nonce="b", qop=""',
    'Digest realm="a", nonce="b", algorithm=unknown'])('declines unsupported or malformed challenge %s', (value) => {
    expect(parseDigestChallenge(value)).toBeNull();
  });

  it('does not silently fall back to legacy mode on an unsupported qop', () => {
    const parsed = parseDigestChallenge(`${challenge}, Digest realm="a", nonce="b", algorithm=SHA-256, qop="auth-int"`);
    expect(parsed?.nonce).toBe('first');
  });

  it.each(['MD5', 'MD5-sess', 'SHA-256', 'SHA-256-sess'])('sends cnonce for legacy %s only in session mode', (algorithm) => {
    const parsed = parseDigestChallenge(`Digest realm="a", nonce="b", algorithm=${algorithm}`);
    const header = buildDigestAuthorization({ ...credentials, method: 'PROPFIND', uri: '/', challenge: parsed!, nc: 1, cnonce: 'test' });
    expect(header.includes('cnonce="test"')).toBe(algorithm.endsWith('-sess'));
    expect(header).not.toContain('qop=');
    expect(header).not.toContain('nc=');
  });

  it('replays a conditional write once, preserving its payload and URI; caches the challenge', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { etag: '"v2"' } }))
      .mockResolvedValueOnce(new Response('calendar'));
    const client = new CaldavClient(credentials, { fetchImpl });
    await client.putObject('/work/event%201.ics?x=1', 'calendar', { ifMatch: 'v1' });
    await client.getObject('/work/b.ics');
    const calls = fetchImpl.mock.calls;
    expect(calls).toHaveLength(3);
    expect(auth(calls[0]![1])).toMatch(/^Basic /);
    const retry = calls[1]![1];
    expect(retry).toMatchObject({ method: 'PUT', body: 'calendar', redirect: 'manual' });
    expect(new Headers(retry?.headers).get('If-Match')).toBe('"v1"');
    expect(auth(retry)).toContain('uri="/work/event%201.ics?x=1"');
    expect(auth(retry)).toContain('nc=00000001');
    expect(auth(calls[2]![1])).toContain('nc=00000002');
    expect(auth(calls[2]![1])).not.toContain(credentials.password);
  });

  it('refreshes a stale nonce once and resets the count for the new nonce', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(new Response('first'))
      .mockResolvedValueOnce(unauthorized('Digest realm="cal, dav", nonce="next", stale=true, qop=auth'))
      .mockResolvedValueOnce(new Response('second'));
    const client = new CaldavClient(credentials, { fetchImpl });
    await client.getObject('/a.ics');
    expect((await client.getObject('/b.ics')).rawIcs).toBe('second');
    const refreshed = auth(fetchImpl.mock.calls[3]![1]);
    expect(refreshed).toContain('nonce="next"');
    expect(refreshed).toContain('nc=00000001');
  });

  it('bounds retries on repeated 401s', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => unauthorized(`${challenge}, stale=true`));
    await expect(new CaldavClient(credentials, { fetchImpl }).getObject('/a.ics')).rejects.toBeInstanceOf(CaldavAuthError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
