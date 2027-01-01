import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from './session.js';

const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 10;
const MAX_PEERS = 4096;

// Keep buckets ordered by their most recent admitted request, so removal is amortized O(1).
export function createConnectLimit(): MiddlewareHandler<AppBindings> {
  const attempts = new Map<string, number[]>();
  return async (c, next) => {
    // Only the direct TCP peer is trusted. Proxied users share the proxy's bucket.
    const peer = c.env?.incoming?.socket.remoteAddress ?? 'unknown';
    const now = Date.now();
    const cutoff = now - WINDOW_MS;
    for (const [key, timestamps] of attempts) {
      if (timestamps[timestamps.length - 1]! > cutoff) break;
      attempts.delete(key);
    }

    const recent = attempts.get(peer)?.filter(time => time > cutoff) ?? [];
    const full = !recent.length && attempts.size >= MAX_PEERS;
    if (recent.length >= MAX_ATTEMPTS || full) {
      const retryMs = full ? WINDOW_MS : recent[0]! + WINDOW_MS - now;
      const seconds = Math.max(1, Math.ceil(retryMs / 1000));
      c.header('Retry-After', String(seconds));
      return c.json({ error: {
        code: 'RATE_LIMITED', message: `Too many connection attempts. Try again in ${seconds} seconds.`,
      } }, 429);
    }
    recent.push(now);
    attempts.delete(peer);
    attempts.set(peer, recent);
    await next();
  };
}
