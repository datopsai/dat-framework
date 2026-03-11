// ============================================================================
// Audit Signer — Ed25519 signing for TrustSignal records
// Follows ZK issuerKeyManager pattern (HKDF + AES-256-GCM + Redis + @dat/crypto)
// ============================================================================

import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from 'crypto';
import { logger } from '../index.js';

import {
  generateKeyPair,
  signMessage,
  verifySignature,
  type KeyPair,
  type SignedMessage,
} from '@dat/crypto';

// ============================================================================
// Constants
// ============================================================================

const REDIS_PRIVATE_KEY = 'dat:reputation:audit:privateKey';
const REDIS_PUBLIC_KEY = 'dat:reputation:audit:publicKey';
const HKDF_INFO = 'dat-reputation-audit-key-encryption';
const SIGNER_DID = 'did:dat:service:reputation';

// ============================================================================
// Module State
// ============================================================================

let keyPair: KeyPair | null = null;
let redisClient: any = null;
let initialized = false;

// ============================================================================
// AES-256-GCM Encryption (same pattern as issuerKeyManager.ts)
// ============================================================================

function deriveEncryptionKey(): Buffer {
  const rawKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!rawKey) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY env var required for audit key encryption');
  }
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(rawKey, 'utf8'), Buffer.alloc(0), HKDF_INFO, 32)
  );
}

function encrypt(plaintext: string): string {
  const key = deriveEncryptionKey();
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decrypt(ciphertext: string): string {
  const [ivHex, authTagHex, encryptedHex] = ciphertext.split(':');
  const key = deriveEncryptionKey();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Initialize the audit signer. Loads existing key pair from Redis or generates new.
 * Must be called after Redis is connected.
 */
export async function initAuditSigner(redis: any): Promise<void> {
  redisClient = redis;

  if (!process.env.CREDENTIAL_ENCRYPTION_KEY) {
    logger.warn('Audit signer: CREDENTIAL_ENCRYPTION_KEY not set, signing disabled');
    return;
  }

  try {
    // Try to load existing keys from Redis
    const [encPrivate, pubHex] = await Promise.all([
      redis.get(REDIS_PRIVATE_KEY),
      redis.get(REDIS_PUBLIC_KEY),
    ]);

    if (encPrivate && pubHex) {
      const privateKeyHex = decrypt(encPrivate);
      keyPair = {
        publicKey: Buffer.from(pubHex, 'hex'),
        privateKey: Buffer.from(privateKeyHex, 'hex'),
        publicKeyHex: pubHex,
        privateKeyHex: privateKeyHex,
        publicKeyMultibase: '',
      };
      initialized = true;
      logger.info('Audit signer: loaded existing Ed25519 key pair from Redis', {
        publicKey: pubHex.slice(0, 16) + '...',
      });
      return;
    }
  } catch (err: any) {
    logger.warn(`Audit signer: failed to load keys from Redis: ${err.message}`);
  }

  // Generate new key pair
  try {
    keyPair = await generateKeyPair();

    // Persist encrypted
    const encPrivate = encrypt(keyPair.privateKeyHex);
    await Promise.all([
      redis.set(REDIS_PRIVATE_KEY, encPrivate),
      redis.set(REDIS_PUBLIC_KEY, keyPair.publicKeyHex),
    ]);

    initialized = true;
    logger.info('Audit signer: generated and persisted new Ed25519 key pair', {
      publicKey: keyPair.publicKeyHex.slice(0, 16) + '...',
    });
  } catch (err: any) {
    logger.error(`Audit signer: key generation failed: ${err.message}`);
    // Degraded mode — records will be created unsigned
  }
}

/**
 * Sign a canonical audit payload.
 * Returns null if signing is unavailable (graceful degradation).
 */
export async function signAuditRecord(canonicalPayload: string): Promise<{
  signature: string;
  signedPayload: string;
  signerDid: string;
} | null> {
  if (!initialized || !keyPair) {
    return null;
  }

  try {
    const signed = await signMessage(canonicalPayload, keyPair.privateKeyHex, SIGNER_DID);
    // Composite format: hex_signature:timestamp_ms:hex_nonce
    const signature = `${signed.signature}:${signed.timestamp}:${signed.nonce}`;
    return {
      signature,
      signedPayload: signed.payload, // base64-encoded canonical JSON
      signerDid: SIGNER_DID,
    };
  } catch (err: any) {
    logger.warn(`Audit signer: signing failed: ${err.message}`);
    return null;
  }
}

/**
 * Get the audit signer's public key hex.
 */
export function getAuditSignerPublicKey(): string | null {
  return keyPair?.publicKeyHex || null;
}

/**
 * Get the signer DID.
 */
export function getAuditSignerDid(): string {
  return SIGNER_DID;
}

/**
 * Verify an audit signature.
 * Decomposes the composite signature and verifies against the signer's public key.
 */
export async function verifyAuditSignature(
  signature: string,
  signedPayload: string,
  publicKeyHex?: string,
): Promise<boolean> {
  const pubKey = publicKeyHex || keyPair?.publicKeyHex;
  if (!pubKey) return false;

  try {
    // Decompose composite signature: hex_sig:timestamp:nonce
    const parts = signature.split(':');
    if (parts.length !== 3) return false;
    const [sig, timestampStr, nonce] = parts;

    const signedMessage: SignedMessage = {
      payload: signedPayload,
      signature: sig,
      signerDid: SIGNER_DID,
      timestamp: parseInt(timestampStr, 10),
      nonce,
    };

    return await verifySignature(signedMessage, pubKey);
  } catch (err: any) {
    logger.warn(`Audit signer: verification failed: ${err.message}`);
    return false;
  }
}
