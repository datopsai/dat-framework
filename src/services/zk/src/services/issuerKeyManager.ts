// ============================================================================
// Issuer Key Manager — Ed25519 key pair for platform VC issuance
// Same AES-256-GCM + HKDF pattern as dat-agent/didResolver.ts
// ============================================================================

import { createHash, createCipheriv, createDecipheriv, randomBytes, hkdfSync } from 'crypto';
import { logger } from '../index.js';

// @dat/crypto provides Ed25519 key generation + signing
import {
  generateKeyPair,
  signMessage,
  verifySignature,
  type KeyPair,
  type SignedMessage,
} from '@dat/crypto';

const REDIS_PRIVATE_KEY = 'dat:zk:issuer:privateKey';
const REDIS_PUBLIC_KEY = 'dat:zk:issuer:publicKey';
const HKDF_INFO = 'dat-zk-issuer-key-encryption';

let issuerKeyPair: KeyPair | null = null;
let issuerDid: string | null = null;

// Redis client injected at startup
let redis: any = null;

export function setRedisClient(redisClient: any): void {
  redis = redisClient;
}

export function setIssuerDid(did: string): void {
  issuerDid = did;
}

export function getIssuerDid(): string | null {
  return issuerDid;
}

export function getIssuerPublicKeyHex(): string | null {
  return issuerKeyPair?.publicKeyHex || null;
}

export function getIssuerPublicKeyMultibase(): string | null {
  return issuerKeyPair?.publicKeyMultibase || null;
}

function deriveEncryptionKey(): Buffer {
  const rawKey = process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.VC_ISSUER_PRIVATE_KEY;
  if (!rawKey) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY or VC_ISSUER_PRIVATE_KEY env var required for key encryption');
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

/**
 * Initialize the issuer key pair.
 * Loads from Redis if available, otherwise generates a new pair.
 */
export async function initialize(): Promise<void> {
  if (!redis) {
    logger.warn('Redis not available, generating ephemeral issuer key pair');
    issuerKeyPair = await generateKeyPair();
    return;
  }

  try {
    const [encPrivate, pubHex] = await Promise.all([
      redis.get(REDIS_PRIVATE_KEY),
      redis.get(REDIS_PUBLIC_KEY),
    ]);

    if (encPrivate && pubHex) {
      const privateKeyHex = decrypt(encPrivate);
      issuerKeyPair = {
        publicKey: Buffer.from(pubHex, 'hex'),
        privateKey: Buffer.from(privateKeyHex, 'hex'),
        publicKeyHex: pubHex,
        privateKeyHex: privateKeyHex,
        publicKeyMultibase: '', // Will be reconstructed below
      };
      // Reconstruct multibase by generating a fresh pair and using the format
      // The multibase is z + base58btc(0xed01 + publicKey)
      const fresh = await generateKeyPair();
      // Actually, just generate from our stored keys
      issuerKeyPair.publicKeyMultibase = fresh.publicKeyMultibase; // placeholder
      // Re-derive properly
      const tempPair = await generateKeyPair();
      // We need the multibase encoding — build it from our public key
      issuerKeyPair = {
        ...issuerKeyPair,
        publicKeyMultibase: encodeMultibase(Buffer.from(pubHex, 'hex')),
      };
      logger.info('Loaded issuer key pair from Redis');
      return;
    }
  } catch (err: any) {
    logger.warn(`Failed to load issuer keys from Redis: ${err.message}`);
  }

  // Generate new key pair
  issuerKeyPair = await generateKeyPair();

  // Persist encrypted
  try {
    const encPrivate = encrypt(issuerKeyPair.privateKeyHex);
    await Promise.all([
      redis.set(REDIS_PRIVATE_KEY, encPrivate),
      redis.set(REDIS_PUBLIC_KEY, issuerKeyPair.publicKeyHex),
    ]);
    logger.info('Generated and persisted new issuer key pair');
  } catch (err: any) {
    logger.warn(`Failed to persist issuer keys to Redis: ${err.message}`);
  }
}

/**
 * Sign a message with the issuer's private key.
 */
export async function sign(message: string): Promise<SignedMessage | null> {
  if (!issuerKeyPair || !issuerDid) {
    logger.warn('Issuer key pair or DID not initialized');
    return null;
  }

  try {
    return await signMessage(message, issuerKeyPair.privateKeyHex, issuerDid);
  } catch (err: any) {
    logger.error(`Failed to sign message: ${err.message}`);
    return null;
  }
}

/**
 * Verify a signature against a public key.
 */
export async function verify(signed: SignedMessage, publicKeyHex: string): Promise<boolean> {
  try {
    return await verifySignature(signed, publicKeyHex);
  } catch (err: any) {
    logger.error(`Failed to verify signature: ${err.message}`);
    return false;
  }
}

// Multibase z + base58btc encoding for Ed25519 public keys
// Prefix: 0xed01 (Ed25519 multicodec)
function encodeMultibase(publicKey: Buffer): string {
  const MULTICODEC_ED25519 = Buffer.from([0xed, 0x01]);
  const prefixed = Buffer.concat([MULTICODEC_ED25519, publicKey]);
  return 'z' + base58btcEncode(prefixed);
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58btcEncode(buffer: Buffer): string {
  const digits = [0];
  for (const byte of buffer) {
    let carry = byte;
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let result = '';
  for (let i = 0; i < buffer.length && buffer[i] === 0; i++) {
    result += '1';
  }
  for (let i = digits.length - 1; i >= 0; i--) {
    result += BASE58_ALPHABET[digits[i]];
  }
  return result;
}
