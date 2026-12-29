import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const HKDF_SALT = Buffer.from('calvora-static-salt-v1', 'utf8');
const HKDF_INFO = Buffer.from('calvora-cred-enc-v1', 'utf8');
const KEY_LENGTH_BYTES = 32; // AES-256
const IV_LENGTH_BYTES = 12; // 96-bit GCM nonce
const AUTH_TAG_BYTES = 16;

export interface EncryptedSecret {
  ciphertext: string; // base64
  iv: string; // base64
  tag: string; // base64
}

export function deriveEncryptionKey(appSecret: string): Buffer {
  if (appSecret.length < 32) {
    throw new Error('APP_SECRET must be at least 32 characters');
  }
  const derived = hkdfSync('sha256', Buffer.from(appSecret, 'utf8'), HKDF_SALT, HKDF_INFO, KEY_LENGTH_BYTES);
  return Buffer.from(derived);
}

export function encryptSecret(plaintext: string, appSecret: string): EncryptedSecret {
  const key = deriveEncryptionKey(appSecret);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  };
}

export function decryptSecret(secret: EncryptedSecret, appSecret: string): string {
  const key = deriveEncryptionKey(appSecret);
  const iv = Buffer.from(secret.iv, 'base64');
  const tag = Buffer.from(secret.tag, 'base64');
  const ciphertext = Buffer.from(secret.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
