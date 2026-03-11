// ============================================================================
// DAT Org Webhook Service - SIEM Forwarder
// ============================================================================

import crypto from 'crypto';
import {
  SiemEnvelope,
  SiemEventCategory,
  mapSeverity,
  SIEM_MAX_CONSECUTIVE_FAILURES,
  SIEM_DELIVERY_TIMEOUT_MS,
  SIEM_REDIS_CACHE_PREFIX,
  SIEM_REDIS_CACHE_TTL,
} from '../types/siem.js';
import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Redis Client (ESM shim matching service pattern)
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

redis.connect().catch((err: Error) => {
  logger.warn('SIEM forwarder Redis connection failed, will use DB fallback', { error: err.message });
});

// ============================================================================
// Encryption helpers (AES-256-GCM, matches email-mcp / dat-agent pattern)
// ============================================================================

const ENCRYPTION_KEY = process.env.CREDENTIAL_ENCRYPTION_KEY || '';

function deriveKey(): Buffer {
  if (!ENCRYPTION_KEY) throw new Error('CREDENTIAL_ENCRYPTION_KEY not set');
  return crypto.createHash('sha256').update(ENCRYPTION_KEY).digest();
}

function encrypt(plaintext: string): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted.toString('hex');
}

function decrypt(ciphertext: string): string {
  const key = deriveKey();
  const parts = ciphertext.split(':');
  if (parts.length !== 3) throw new Error('Invalid ciphertext format');
  const iv = Buffer.from(parts[0], 'hex');
  const authTag = Buffer.from(parts[1], 'hex');
  const encrypted = Buffer.from(parts[2], 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return decipher.update(encrypted) + decipher.final('utf8');
}

// ============================================================================
// Ed25519 Signing Key Management
// Per-org-webhook service key pair for tamper-proof SIEM envelopes.
// Private key encrypted at rest in Redis (AES-256-GCM).
// Public key exposed via GET /api/v1/siem/signing-key for SIEM verification.
// ============================================================================

const SIEM_SIGNING_PRIVATE_KEY = 'dat:siem:signing:privateKey';
const SIEM_SIGNING_PUBLIC_KEY = 'dat:siem:signing:publicKey';

let signingKeyCache: { privateKey: crypto.KeyObject; publicKeyHex: string } | null = null;

async function getSigningKeyPair(): Promise<{ privateKey: crypto.KeyObject; publicKeyHex: string } | null> {
  if (signingKeyCache) return signingKeyCache;

  // Try to load from Redis
  try {
    const encryptedPrivate = await redis.get(SIEM_SIGNING_PRIVATE_KEY);
    const publicKeyHex = await redis.get(SIEM_SIGNING_PUBLIC_KEY);

    if (encryptedPrivate && publicKeyHex) {
      const privateKeyDer = Buffer.from(decrypt(encryptedPrivate), 'hex');
      const privateKey = crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
      signingKeyCache = { privateKey, publicKeyHex };
      return signingKeyCache;
    }
  } catch (err: any) {
    logger.warn('SIEM signing key load from Redis failed', { error: err.message });
  }

  // Generate new Ed25519 key pair
  try {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyDer = publicKey.export({ format: 'der', type: 'spki' });
    const privateKeyDer = privateKey.export({ format: 'der', type: 'pkcs8' });
    const pubHex = (publicKeyDer as Buffer).toString('hex');

    // Persist encrypted private key + raw public key in Redis (no TTL — permanent)
    try {
      await redis.set(SIEM_SIGNING_PRIVATE_KEY, encrypt((privateKeyDer as Buffer).toString('hex')));
      await redis.set(SIEM_SIGNING_PUBLIC_KEY, pubHex);
    } catch (err: any) {
      logger.warn('SIEM signing key persist to Redis failed', { error: err.message });
    }

    signingKeyCache = { privateKey, publicKeyHex: pubHex };
    logger.info('SIEM Ed25519 signing key pair generated');
    return signingKeyCache;
  } catch (err: any) {
    logger.error('SIEM Ed25519 key generation failed', { error: err.message });
    return null;
  }
}

function signEnvelopePayload(payload: string, privateKey: crypto.KeyObject): string {
  const signature = crypto.sign(null, Buffer.from(payload), privateKey);
  return signature.toString('hex');
}

/**
 * Get the SIEM signing public key (hex-encoded DER/SPKI) for external verification.
 * Called by the GET /api/v1/siem/signing-key route.
 */
export async function getSiemSigningPublicKey(): Promise<string | null> {
  const keyPair = await getSigningKeyPair();
  return keyPair?.publicKeyHex || null;
}

// ============================================================================
// SIEM Forwarder
// ============================================================================

interface SiemConfig {
  id: string;
  organizationDid: string;
  endpointUrl: string;
  authType: string;
  authToken: string | null;
  authHeaderName: string | null;
  enabled: boolean;
  eventTypes: string[];
  consecutiveFailures: number;
}

class SiemForwarder {
  /**
   * Forward a SIEM event for an organization
   */
  async forwardEvent(
    orgDid: string,
    eventCategory: SiemEventCategory,
    eventType: string,
    agentDid?: string,
    data: Record<string, any> = {}
  ): Promise<void> {
    try {
      // Look up config (Redis-cached)
      const config = await this.getConfig(orgDid);
      if (!config) return; // No SIEM configured
      if (!config.enabled) return; // Disabled

      // Check if org subscribes to this event category
      if (!config.eventTypes.includes(eventCategory)) return;

      // Check consecutive failure auto-disable
      if (config.consecutiveFailures >= SIEM_MAX_CONSECUTIVE_FAILURES) {
        logger.warn('SIEM auto-disabled due to consecutive failures', {
          orgDid,
          failures: config.consecutiveFailures,
        });
        return;
      }

      // Build envelope (unsigned first)
      const envelope: SiemEnvelope = {
        version: '1.0',
        id: `siem_${crypto.randomBytes(16).toString('hex')}`,
        timestamp: new Date().toISOString(),
        source: 'dat-platform',
        orgDid,
        eventCategory,
        eventType,
        severity: mapSeverity(eventCategory, eventType),
        agentDid,
        data,
      };

      // Sign envelope with Ed25519 (graceful — unsigned if signing unavailable)
      try {
        const keyPair = await getSigningKeyPair();
        if (keyPair) {
          const payload = JSON.stringify(envelope);
          envelope.signature = signEnvelopePayload(payload, keyPair.privateKey);
          envelope.signedAt = new Date().toISOString();
          envelope.signerPublicKey = keyPair.publicKeyHex;
        }
      } catch (err: any) {
        logger.warn('SIEM envelope signing failed, delivering unsigned', { error: err.message });
      }

      // Deliver
      await this.deliver(config, envelope);
    } catch (err: any) {
      logger.error('SIEM forwardEvent error', { orgDid, eventCategory, eventType, error: err.message });
    }
  }

  /**
   * Get SIEM config with Redis cache
   */
  async getConfig(orgDid: string): Promise<SiemConfig | null> {
    const cacheKey = `${SIEM_REDIS_CACHE_PREFIX}${orgDid}`;

    // Try Redis cache first
    try {
      const cached = await redis.get(cacheKey);
      if (cached === '__none__') return null; // Cached negative result
      if (cached) return JSON.parse(cached);
    } catch {
      // Redis unavailable, fall through to DB
    }

    // DB lookup
    try {
      const config = await prisma.siemConfig.findUnique({
        where: { organizationDid: orgDid },
      });

      if (!config) {
        // Cache negative result
        try { await redis.set(cacheKey, '__none__', 'EX', SIEM_REDIS_CACHE_TTL); } catch {}
        return null;
      }

      const result: SiemConfig = {
        id: config.id,
        organizationDid: config.organizationDid,
        endpointUrl: config.endpointUrl,
        authType: config.authType,
        authToken: config.authToken,
        authHeaderName: config.authHeaderName,
        enabled: config.enabled,
        eventTypes: config.eventTypes,
        consecutiveFailures: config.consecutiveFailures,
      };

      // Cache in Redis
      try { await redis.set(cacheKey, JSON.stringify(result), 'EX', SIEM_REDIS_CACHE_TTL); } catch {}

      return result;
    } catch (err: any) {
      logger.error('SIEM config DB lookup failed', { orgDid, error: err.message });
      return null;
    }
  }

  /**
   * Clear Redis cache for an org's SIEM config
   */
  async clearCache(orgDid: string): Promise<void> {
    try {
      await redis.del(`${SIEM_REDIS_CACHE_PREFIX}${orgDid}`);
    } catch {}
  }

  /**
   * Deliver envelope to SIEM endpoint
   */
  private async deliver(config: SiemConfig, envelope: SiemEnvelope): Promise<void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-DAT-SIEM-Event-ID': envelope.id,
      'X-DAT-SIEM-Event-Category': envelope.eventCategory,
      'X-DAT-SIEM-Timestamp': envelope.timestamp,
    };

    // Add Ed25519 signature header for HTTP-level verification
    if (envelope.signature) {
      headers['X-DAT-SIEM-Signature'] = envelope.signature;
    }

    // Auth headers
    if (config.authType === 'bearer' && config.authToken) {
      try {
        headers['Authorization'] = `Bearer ${decrypt(config.authToken)}`;
      } catch (err: any) {
        logger.error('SIEM auth token decryption failed', { orgDid: config.organizationDid });
        return;
      }
    } else if (config.authType === 'header' && config.authHeaderName && config.authToken) {
      try {
        headers[config.authHeaderName] = decrypt(config.authToken);
      } catch (err: any) {
        logger.error('SIEM auth token decryption failed', { orgDid: config.organizationDid });
        return;
      }
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), SIEM_DELIVERY_TIMEOUT_MS);

      const response = await fetch(config.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(envelope),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      const success = response.status >= 200 && response.status < 300;

      // Update delivery status
      await prisma.siemConfig.update({
        where: { id: config.id },
        data: {
          lastDeliveryAt: new Date(),
          lastDeliveryStatus: success ? 'success' : 'failed',
          consecutiveFailures: success ? 0 : { increment: 1 },
        },
      });

      // Clear cache so next lookup picks up updated failure count
      await this.clearCache(config.organizationDid);

      if (success) {
        logger.debug('SIEM event delivered', {
          orgDid: config.organizationDid,
          eventId: envelope.id,
          status: response.status,
        });
      } else {
        logger.warn('SIEM delivery failed', {
          orgDid: config.organizationDid,
          eventId: envelope.id,
          status: response.status,
        });
      }
    } catch (err: any) {
      // Network error or timeout
      logger.warn('SIEM delivery error', {
        orgDid: config.organizationDid,
        eventId: envelope.id,
        error: err.message,
      });

      try {
        await prisma.siemConfig.update({
          where: { id: config.id },
          data: {
            lastDeliveryAt: new Date(),
            lastDeliveryStatus: 'failed',
            consecutiveFailures: { increment: 1 },
          },
        });
        await this.clearCache(config.organizationDid);
      } catch {}
    }
  }
}

// Singleton export
export const siemForwarder = new SiemForwarder();

// Export encrypt/decrypt for routes (config CRUD)
export { encrypt as encryptToken, decrypt as decryptToken };
