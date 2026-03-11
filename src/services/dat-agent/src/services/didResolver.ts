// ============================================================================
// DID Resolver — Cryptographic Identity Layer for DAT Agent
// Key management, DID Document resolution, request signing, verification
// ============================================================================
//
// The agent's private key is generated once and persisted encrypted in Redis.
// All outgoing requests to DAT services are signed with Ed25519, matching
// the header format expected by gateway/src/middleware/identity.ts.
// ============================================================================

import * as crypto from 'crypto';
import { logger } from '../index';
import { redis } from '../lib/redis';

// @dat/crypto — Ed25519 signing, DID parsing, key generation
import {
  generateKeyPair,
  signMessage,
  verifySignature,
  hexToBytes,
  bytesToHex,
} from '@dat/crypto';

const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://localhost:3015';
const ENCRYPTION_KEY = process.env.CREDENTIAL_ENCRYPTION_KEY || 'default-key-change-in-production-32b';
const HKDF_INFO = 'dat-agent-private-key-encryption';
const DID_DOC_CACHE_TTL = 300; // 5 minutes
const TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000; // 5 minutes

// ============================================================================
// AES-256-GCM Encryption (same pattern as email-mcp/src/lib/encryption.ts)
// ============================================================================

function deriveEncryptionKey(rawKey: string, info: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(rawKey, 'utf8'), Buffer.alloc(0), info, 32));
}

function encryptString(data: string): string {
  const iv = crypto.randomBytes(16);
  const derivedKey = deriveEncryptionKey(ENCRYPTION_KEY, HKDF_INFO);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
  let encrypted = cipher.update(data, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

function decryptString(encryptedPayload: string): string {
  const parts = encryptedPayload.split(':');
  if (parts.length !== 3) throw new Error('Invalid encrypted payload format');
  const [ivHex, authTagHex, ciphertext] = parts;
  const derivedKey = deriveEncryptionKey(ENCRYPTION_KEY, HKDF_INFO);
  const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

// ============================================================================
// Resolved DID Document result
// ============================================================================

export interface ResolvedDID {
  didDocument: Record<string, unknown>;
  publicKeyHex: string;
}

export interface SignedHeaders {
  signature: string;
  timestamp: number;
  nonce: string;
}

// ============================================================================
// DIDResolver — singleton
// ============================================================================

export class DIDResolver {
  private static instance: DIDResolver;
  private privateKeyHex: string | null = null;
  private publicKeyHex: string | null = null;
  private agentDid: string | null = null;
  private ready = false;

  static getInstance(): DIDResolver {
    if (!DIDResolver.instance) {
      DIDResolver.instance = new DIDResolver();
    }
    return DIDResolver.instance;
  }

  isReady(): boolean {
    return this.ready;
  }

  getPublicKeyHex(): string | null {
    return this.publicKeyHex;
  }

  // ==========================================================================
  // Initialization — generate or load key pair
  // ==========================================================================

  /**
   * Initialize the identity layer.
   * Loads existing key pair from Redis or generates a new one.
   * Must be called after the agent DID is known (after registration).
   */
  async initialize(agentDid: string): Promise<void> {
    this.agentDid = agentDid;

    const REDIS_PRIVKEY = 'dat:agent:framework:privateKey';
    const REDIS_PUBKEY = 'dat:agent:framework:publicKey';

    try {
      // Try to load existing keys from Redis
      const encryptedPrivKey = await redis.get(REDIS_PRIVKEY);
      const storedPubKey = await redis.get(REDIS_PUBKEY);

      if (encryptedPrivKey && storedPubKey) {
        this.privateKeyHex = decryptString(encryptedPrivKey);
        this.publicKeyHex = storedPubKey;
        this.ready = true;
        logger.info('DID Resolver: loaded existing key pair from Redis', {
          publicKey: storedPubKey.slice(0, 16) + '...',
        });
        return;
      }
    } catch (error: any) {
      logger.warn('DID Resolver: failed to load keys from Redis, generating new pair', {
        error: error.message,
      });
    }

    // Generate new key pair
    try {
      const keyPair = await generateKeyPair();
      const privKey = keyPair.privateKeyHex;
      const pubKey = keyPair.publicKeyHex;
      this.privateKeyHex = privKey;
      this.publicKeyHex = pubKey;

      // Persist encrypted private key and plain public key in Redis
      const encrypted = encryptString(privKey);
      await redis.set(REDIS_PRIVKEY, encrypted);
      await redis.set(REDIS_PUBKEY, pubKey);

      this.ready = true;
      logger.info('DID Resolver: generated and persisted new Ed25519 key pair', {
        publicKey: pubKey.slice(0, 16) + '...',
      });
    } catch (error: any) {
      logger.error('DID Resolver: key generation failed', { error: error.message });
      // Degraded mode — signing will be skipped
      this.ready = false;
    }
  }

  // ==========================================================================
  // Public Key Registration
  // ==========================================================================

  /**
   * Register the agent's public key with the agent-registry service.
   * Updates the Agent record's publicKey field and DID Document.
   */
  async registerPublicKey(apiKey: string): Promise<void> {
    if (!this.publicKeyHex || !this.agentDid) return;

    try {
      const res = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents/${this.agentDid}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          publicKey: this.publicKeyHex,
        }),
        signal: AbortSignal.timeout(5000),
      });

      if (res.ok) {
        logger.info('DID Resolver: public key registered with agent-registry');
      } else {
        const text = await res.text().catch(() => '');
        logger.warn('DID Resolver: public key registration failed', {
          status: res.status,
          body: text.slice(0, 200),
        });
      }
    } catch (error: any) {
      logger.warn('DID Resolver: public key registration error (best effort)', {
        error: error.message,
      });
    }
  }

  // ==========================================================================
  // DID Document Resolution
  // ==========================================================================

  /**
   * Resolve a DID to its DID Document and public key.
   * Uses Redis cache with 5-minute TTL.
   */
  async resolveDID(did: string): Promise<ResolvedDID | null> {
    // Check cache
    const cacheKey = `dat:agent:did-doc:${did}`;
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached) as ResolvedDID;
      }
    } catch { /* cache miss */ }

    // Fetch from agent-registry
    try {
      const res = await fetch(`${AGENT_REGISTRY_URL}/api/v1/did/${encodeURIComponent(did)}/resolve`, {
        signal: AbortSignal.timeout(5000),
      });

      if (!res.ok) return null;

      const data = await res.json() as any;
      const didDocument = data.didDocument || data.data?.didDocument;
      if (!didDocument) return null;

      // Extract public key from verification method
      let publicKeyHex = '';
      const verificationMethods = didDocument.verificationMethod || [];
      for (const vm of verificationMethods) {
        if (vm.publicKeyMultibase) {
          // publicKeyMultibase is z-prefixed base58btc — we need to look up the hex key
          // For DAT agents, the agent-registry also stores publicKey directly
          publicKeyHex = data.data?.agent?.publicKey || '';
          break;
        }
        if (vm.publicKeyHex) {
          publicKeyHex = vm.publicKeyHex;
          break;
        }
      }

      // Fallback: try to get publicKey from agent record
      if (!publicKeyHex) {
        try {
          const agentRes = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents/${encodeURIComponent(did)}`, {
            signal: AbortSignal.timeout(3000),
          });
          if (agentRes.ok) {
            const agentData = await agentRes.json() as any;
            publicKeyHex = agentData.data?.agent?.publicKey || '';
          }
        } catch { /* best effort */ }
      }

      if (!publicKeyHex) return null;

      const result: ResolvedDID = { didDocument, publicKeyHex };

      // Cache
      try {
        await redis.set(cacheKey, JSON.stringify(result), 'EX', DID_DOC_CACHE_TTL);
      } catch { /* non-critical */ }

      return result;
    } catch (error: any) {
      logger.warn('DID Resolver: resolution failed', { did, error: error.message });
      return null;
    }
  }

  // ==========================================================================
  // Request Signing
  // ==========================================================================

  /**
   * Sign a request payload for outgoing API calls.
   * Returns headers matching gateway/src/middleware/identity.ts expectations.
   * Returns null if signing is not available (degraded mode).
   */
  async signRequest(payload: string | object): Promise<SignedHeaders | null> {
    if (!this.ready || !this.privateKeyHex || !this.agentDid) {
      return null;
    }

    try {
      const signed = await signMessage(payload, this.privateKeyHex, this.agentDid);
      return {
        signature: signed.signature,
        timestamp: signed.timestamp,
        nonce: signed.nonce,
      };
    } catch (error: any) {
      logger.warn('DID Resolver: signing failed', { error: error.message });
      return null;
    }
  }

  // ==========================================================================
  // Audit Record Signing
  // ==========================================================================

  /**
   * Get the agent's DID.
   */
  getAgentDid(): string | null {
    return this.agentDid;
  }

  /**
   * Sign a canonical audit payload for TaskStep records.
   * Returns composite signature format for DB storage.
   * Returns null if signing is not available (graceful degradation).
   */
  async signAuditRecord(canonicalPayload: string): Promise<{
    signature: string;
    signedPayload: string;
    signerDid: string;
  } | null> {
    if (!this.ready || !this.privateKeyHex || !this.agentDid) {
      return null;
    }

    try {
      const signed = await signMessage(canonicalPayload, this.privateKeyHex, this.agentDid);
      // Composite format: hex_signature:timestamp_ms:hex_nonce
      const signature = `${signed.signature}:${signed.timestamp}:${signed.nonce}`;
      return {
        signature,
        signedPayload: signed.payload, // base64-encoded canonical JSON
        signerDid: this.agentDid,
      };
    } catch (error: any) {
      logger.warn('DID Resolver: audit record signing failed', { error: error.message });
      return null;
    }
  }

  /**
   * Verify an audit record signature.
   * Decomposes the composite signature and verifies against this agent's public key.
   */
  async verifyAuditSignature(
    signature: string,
    signedPayload: string,
  ): Promise<boolean> {
    if (!this.publicKeyHex || !this.agentDid) return false;

    try {
      const parts = signature.split(':');
      if (parts.length !== 3) return false;
      const [sig, timestampStr, nonce] = parts;

      const signedMessage = {
        payload: signedPayload,
        signature: sig,
        signerDid: this.agentDid,
        timestamp: parseInt(timestampStr, 10),
        nonce,
      };

      return await verifySignature(signedMessage, this.publicKeyHex);
    } catch (error: any) {
      logger.warn('DID Resolver: audit verification failed', { error: error.message });
      return false;
    }
  }

  // ==========================================================================
  // Signature Verification
  // ==========================================================================

  /**
   * Verify a signed request from another agent.
   * Resolves the signer's public key via DID resolution, then verifies.
   */
  async verifyRequestSignature(
    signerDid: string,
    payload: string | object,
    signature: string,
    timestamp: number,
    nonce: string,
  ): Promise<boolean> {
    // Validate timestamp freshness
    const now = Date.now();
    if (Math.abs(now - timestamp) > TIMESTAMP_TOLERANCE_MS) {
      logger.warn('DID Resolver: signature timestamp expired', {
        signerDid,
        age: Math.abs(now - timestamp),
      });
      return false;
    }

    // Resolve signer's public key
    const resolved = await this.resolveDID(signerDid);
    if (!resolved || !resolved.publicKeyHex) {
      logger.warn('DID Resolver: cannot verify — signer DID unresolvable', { signerDid });
      return false;
    }

    // Build signed message structure matching @dat/crypto format
    const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const signedMessage = {
      payload: Buffer.from(payloadStr).toString('base64'),
      signature,
      signerDid,
      timestamp,
      nonce,
    };

    try {
      return await verifySignature(signedMessage, resolved.publicKeyHex);
    } catch (error: any) {
      logger.warn('DID Resolver: verification failed', { signerDid, error: error.message });
      return false;
    }
  }
}

// ============================================================================
// Singleton export
// ============================================================================

export const didResolver = DIDResolver.getInstance();
