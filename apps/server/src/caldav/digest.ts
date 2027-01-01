import crypto from 'node:crypto';

export interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string[];
  opaque?: string;
  algorithm: string;
  stale: boolean;
}

export interface DigestAuthorizationInput {
  username: string;
  password: string;
  method: string;
  uri: string;
  challenge: DigestChallenge;
  nc: number;
  cnonce?: string;
}

const SUPPORTED_ALGORITHMS = new Set([
  'MD5',
  'MD5-SESS',
  'SHA-256',
  'SHA-256-SESS',
  'SHA-512-256',
  'SHA-512-256-SESS',
]);

const BACKSLASH = String.fromCharCode(92);
const DQUOTE = String.fromCharCode(34);

function hashValue(algorithm: string, input: string): string {
  const normalized = algorithm.toUpperCase();
  if (normalized === 'MD5' || normalized === 'MD5-SESS') {
    return crypto.createHash('md5').update(input, 'utf8').digest('hex');
  }
  if (normalized === 'SHA-256' || normalized === 'SHA-256-SESS') {
    return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
  }
  if (normalized === 'SHA-512-256' || normalized === 'SHA-512-256-SESS') {
    return crypto.createHash('sha512-256').update(input, 'utf8').digest('hex');
  }
  throw new Error(`Unsupported HTTP Digest algorithm: ${algorithm}`);
}

function escapeQuotedString(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === BACKSLASH || ch === DQUOTE) {
      out += BACKSLASH + ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isTokenChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === '_' ||
    ch === '-'
  );
}

function parseChallengeParams(header: string, start: number): Record<string, string> | null {
  const params: Record<string, string> = Object.create(null);
  let pos = start;
  const len = header.length;

  while (pos < len) {
    while (pos < len && (isSpace(header[pos]) || header[pos] === ',')) {
      pos++;
    }
    if (pos >= len) break;

    const keyStart = pos;
    while (pos < len && isTokenChar(header[pos])) {
      pos++;
    }
    const key = header.slice(keyStart, pos);
    if (!key) break;

    let afterKey = pos;
    while (afterKey < len && isSpace(header[afterKey])) {
      afterKey++;
    }
    // Stop if this token starts another auth scheme (e.g., Basic realm="...") instead of key=value.
    if (afterKey >= len || header[afterKey] !== '=') {
      break;
    }
    pos = afterKey + 1;

    while (pos < len && isSpace(header[pos])) {
      pos++;
    }

    let value = '';
    if (pos < len && header[pos] === DQUOTE) {
      pos++;
      let esc = false;
      let closed = false;
      while (pos < len) {
        const ch = header[pos++]!;
        if (esc) {
          value += ch;
          esc = false;
        } else if (ch === BACKSLASH) {
          esc = true;
        } else if (ch === DQUOTE) {
          closed = true;
          break;
        } else {
          value += ch;
        }
      }
      if (!closed) return null;
    } else {
      const valStart = pos;
      while (pos < len && header[pos] !== ',' && !isSpace(header[pos])) {
        pos++;
      }
      value = header.slice(valStart, pos);
    }

    const name = key.toLowerCase();
    if (name in params) return null;
    params[name] = value;
  }

  return params;
}

/**
 * Parses a WWW-Authenticate header (including multi-challenge headers such as
 * Basic + Digest, or SHA-256 + MD5 Digest) and selects the strongest supported Digest challenge.
 */
export function parseDigestChallenge(header: string | null | undefined): DigestChallenge | null {
  if (!header || /[\r\n]/.test(header)) return null;

  const candidates: DigestChallenge[] = [];
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < header.length; i++) {
    const ch = header[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === BACKSLASH && inQuotes) {
      escaped = true;
      continue;
    }
    if (ch === DQUOTE) {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes) {
      const prev = i === 0 ? undefined : header[i - 1];
      const boundary = i === 0 || isSpace(prev) || prev === ',';
      if (
        boundary &&
        header.slice(i, i + 6).toLowerCase() === 'digest' &&
        isSpace(header[i + 6])
      ) {
        let j = i + 6;
        while (j < header.length && isSpace(header[j])) j++;
        const params = parseChallengeParams(header, j);
        if (params?.realm && params.nonce) {
          const algorithm = (params.algorithm ?? 'MD5').toUpperCase();
          if (SUPPORTED_ALGORITHMS.has(algorithm)) {
            const qop = params.qop !== undefined
              ? params.qop
                  .split(',')
                  .map((token) => token.trim().toLowerCase())
                  .filter(Boolean)
              : undefined;
            // Legacy Digest is valid only when the server omits qop entirely.
            if (qop && !qop.includes('auth')) continue;
            candidates.push({
              realm: params.realm,
              nonce: params.nonce,
              qop,
              opaque: params.opaque,
              algorithm,
              stale: params.stale?.toLowerCase() === 'true',
            });
          }
        }
      }
    }
  }

  if (candidates.length === 0) return null;

  const preference = (algo: string): number => {
    if (algo.startsWith('SHA-256')) return 3;
    if (algo.startsWith('SHA-512-256')) return 2;
    return 1;
  };

  candidates.sort((a, b) => preference(b.algorithm) - preference(a.algorithm));
  return candidates[0]!;
}

/**
 * Computes an RFC 7616 / RFC 2617 HTTP Digest Authorization header value.
 */
export function buildDigestAuthorization(input: DigestAuthorizationInput): string {
  const { username, password, method, uri, challenge, nc } = input;
  const algorithm = challenge.algorithm.toUpperCase();
  const cnonce = input.cnonce ?? crypto.randomBytes(16).toString('hex');
  const ncHex = nc.toString(16).padStart(8, '0');

  let ha1 = hashValue(algorithm, `${username}:${challenge.realm}:${password}`);
  if (algorithm.endsWith('-SESS')) {
    ha1 = hashValue(algorithm, `${ha1}:${challenge.nonce}:${cnonce}`);
  }

  const ha2 = hashValue(algorithm, `${method.toUpperCase()}:${uri}`);
  if (challenge.qop && !challenge.qop.includes('auth')) throw new Error('Unsupported Digest qop');
  const useQopAuth = challenge.qop !== undefined;

  const response = useQopAuth
    ? hashValue(algorithm, `${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:auth:${ha2}`)
    : hashValue(algorithm, `${ha1}:${challenge.nonce}:${ha2}`);

  const quote = (v: string) => `${DQUOTE}${escapeQuotedString(v)}${DQUOTE}`;

  const parts: string[] = [
    `username=${quote(username)}`,
    `realm=${quote(challenge.realm)}`,
    `nonce=${quote(challenge.nonce)}`,
    `uri=${quote(uri)}`,
    `algorithm=${algorithm}`,
    `response=${quote(response)}`,
  ];

  if (challenge.opaque !== undefined) {
    parts.push(`opaque=${quote(challenge.opaque)}`);
  }

  if (useQopAuth) {
    parts.push('qop=auth');
    parts.push(`nc=${ncHex}`);
  }
  if (useQopAuth || algorithm.endsWith('-SESS')) {
    parts.push(`cnonce=${quote(cnonce)}`);
  }

  return `Digest ${parts.join(', ')}`;
}
