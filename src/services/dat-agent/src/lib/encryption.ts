// ============================================================================
// Encryption Utilities — AES-256-GCM with HKDF key derivation
// Copied from identity/src/lib/encryption.ts for service isolation
// ============================================================================

import * as crypto from 'crypto';

const DEFAULT_KEY = 'default-key-change-in-production-32b';
const CONNECTED_APP_INFO = 'dat-connected-app-encryption';

/**
 * Derive a 32-byte AES key from a master key using HKDF-SHA256.
 */
function deriveEncryptionKey(rawKey: string, info: string): Buffer {
  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(rawKey, 'utf8'),
    Buffer.alloc(0),
    info,
    32,
  );
  return Buffer.from(derived);
}

/**
 * Encrypt data using AES-256-GCM.
 * Returns format: `iv:authTag:ciphertext` (all hex-encoded).
 */
export function encryptData(data: string, info?: string, key?: string): string {
  const encryptionKey = key || process.env.CREDENTIAL_ENCRYPTION_KEY || DEFAULT_KEY;
  const iv = crypto.randomBytes(16);
  const derivedKey = deriveEncryptionKey(encryptionKey, info || CONNECTED_APP_INFO);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);

  let encrypted = cipher.update(data, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();

  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

/**
 * Decrypt data encrypted by encryptData().
 * Parses `iv:authTag:ciphertext` format, verifies auth tag.
 */
export function decryptData(encryptedPayload: string, info?: string, key?: string): string {
  const encryptionKey = key || process.env.CREDENTIAL_ENCRYPTION_KEY || DEFAULT_KEY;
  const parts = encryptedPayload.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted payload format (expected iv:authTag:ciphertext)');
  }

  const [ivHex, authTagHex, ciphertext] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const derivedKey = deriveEncryptionKey(encryptionKey, info || CONNECTED_APP_INFO);

  const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}
