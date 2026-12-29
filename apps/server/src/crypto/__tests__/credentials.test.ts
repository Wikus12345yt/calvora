import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, generateSessionToken, sha256Hex } from '../credentials.js';

const SECRET_A = 'a'.repeat(40);
const SECRET_B = 'b'.repeat(40);

describe('AES-256-GCM credential encryption', () => {
  it('encrypts and decrypts secrets round-trip with unique IVs', () => {
    const enc1 = encryptSecret('super-secret-caldav-password', SECRET_A);
    const enc2 = encryptSecret('super-secret-caldav-password', SECRET_A);

    expect(enc1.iv).not.toBe(enc2.iv);
    expect(enc1.ciphertext).not.toBe(enc2.ciphertext);
    expect(decryptSecret(enc1, SECRET_A)).toBe('super-secret-caldav-password');
    expect(decryptSecret(enc2, SECRET_A)).toBe('super-secret-caldav-password');
  });

  it('rejects decryption with wrong APP_SECRET or tampered ciphertext', () => {
    const enc = encryptSecret('password123', SECRET_A);
    expect(() => decryptSecret(enc, SECRET_B)).toThrow();

    const tamperedBuf = Buffer.from(enc.ciphertext, 'base64');
    tamperedBuf[0] = (tamperedBuf[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptSecret({ ...enc, ciphertext: tamperedBuf.toString('base64') }, SECRET_A),
    ).toThrow();
  });

  it('rejects APP_SECRET shorter than 32 characters', () => {
    expect(() => encryptSecret('pw', 'too-short')).toThrow(/at least 32/i);
  });

  it('generates high-entropy session tokens and deterministic SHA-256 hashes', () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(40);
    expect(sha256Hex(t1)).toHaveLength(64);
    expect(sha256Hex(t1)).toBe(sha256Hex(t1));
  });
});
