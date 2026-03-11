// ============================================================================
// DAT Agent SDK - Request Signer
// ============================================================================

import * as ed from '@noble/ed25519';
import { SignatureError } from './errors';
import {
  generateNonce,
  encodeBase64Url,
  decodeBase64Url,
  getCurrentTimestamp,
  createSigningMessage,
} from './utils';
import type { SignedRequest, DATHeaders } from './types';
import { DAT_HEADER_NAMES } from './constants';

// Configure ed25519 to use Web Crypto
ed.etc.sha512Sync = undefined;
ed.etc.sha512Async = async (message: Uint8Array): Promise<Uint8Array> => {
  const hashBuffer = await crypto.subtle.digest('SHA-512', message);
  return new Uint8Array(hashBuffer);
};

/**
 * DAT Request Signer
 * Handles cryptographic signing of requests using Ed25519
 */
export class DATSigner {
  private readonly privateKey: Uint8Array;
  private readonly publicKey: Uint8Array;
  private readonly agentDid: string;

  constructor(agentDid: string, privateKey: Uint8Array) {
    if (!agentDid.startsWith('did:dat:')) {
      throw new SignatureError('Invalid agent DID format');
    }

    if (privateKey.length !== 32) {
      throw new SignatureError('Private key must be 32 bytes');
    }

    this.agentDid = agentDid;
    this.privateKey = privateKey;
    this.publicKey = ed.getPublicKey(privateKey);
  }

  /**
   * Get the public key as Base64URL
   */
  getPublicKey(): string {
    return encodeBase64Url(this.publicKey);
  }

  /**
   * Get the public key as multibase (z prefix for base58btc)
   */
  getPublicKeyMultibase(): string {
    // Simplified multibase encoding - in production use proper multibase library
    return 'z' + encodeBase64Url(this.publicKey);
  }

  /**
   * Sign a request and return signing headers
   */
  async signRequest(
    method: string,
    path: string,
    body?: string,
    options?: {
      humanDid?: string;
      sessionToken?: string;
      bindingId?: string;
    }
  ): Promise<DATHeaders> {
    const timestamp = getCurrentTimestamp();
    const nonce = generateNonce();

    // Create the message to sign
    const message = createSigningMessage(method, path, timestamp, nonce, body);
    const messageBytes = new TextEncoder().encode(message);

    // Sign the message
    const signature = await ed.signAsync(messageBytes, this.privateKey);
    const signatureBase64 = encodeBase64Url(signature);

    const headers: DATHeaders = {
      [DAT_HEADER_NAMES.AGENT_DID]: this.agentDid,
      [DAT_HEADER_NAMES.SIGNATURE]: signatureBase64,
      [DAT_HEADER_NAMES.TIMESTAMP]: timestamp.toString(),
      [DAT_HEADER_NAMES.NONCE]: nonce,
    };

    if (options?.humanDid) {
      headers[DAT_HEADER_NAMES.HUMAN_DID] = options.humanDid;
    }

    if (options?.sessionToken) {
      headers[DAT_HEADER_NAMES.SESSION_TOKEN] = options.sessionToken;
    }

    if (options?.bindingId) {
      headers[DAT_HEADER_NAMES.BINDING_ID] = options.bindingId;
    }

    return headers;
  }

  /**
   * Create a signed request payload
   */
  async createSignedRequest(payload: unknown): Promise<SignedRequest> {
    const timestamp = getCurrentTimestamp();
    const nonce = generateNonce();

    const payloadString = JSON.stringify(payload);
    const payloadBase64 = encodeBase64Url(new TextEncoder().encode(payloadString));

    // Create the message to sign
    const message = `${payloadBase64}.${timestamp}.${nonce}`;
    const messageBytes = new TextEncoder().encode(message);

    // Sign the message
    const signature = await ed.signAsync(messageBytes, this.privateKey);
    const signatureBase64 = encodeBase64Url(signature);

    return {
      payload: payloadBase64,
      signature: signatureBase64,
      agentDid: this.agentDid,
      timestamp,
      nonce,
    };
  }

  /**
   * Verify a signature (for testing/debugging)
   */
  async verifySignature(
    message: string,
    signature: string,
    publicKey?: Uint8Array
  ): Promise<boolean> {
    try {
      const signatureBytes = decodeBase64Url(signature);
      const messageBytes = new TextEncoder().encode(message);
      const pubKey = publicKey ?? this.publicKey;

      return await ed.verifyAsync(signatureBytes, messageBytes, pubKey);
    } catch {
      return false;
    }
  }

  /**
   * Sign arbitrary data
   */
  async sign(data: string | Uint8Array): Promise<string> {
    const dataBytes =
      typeof data === 'string' ? new TextEncoder().encode(data) : data;
    const signature = await ed.signAsync(dataBytes, this.privateKey);
    return encodeBase64Url(signature);
  }

  /**
   * Create a delegation signature
   */
  async signDelegation(delegation: {
    from: string;
    to: string;
    scopes: string[];
    expires?: Date;
    limits?: Record<string, unknown>;
  }): Promise<string> {
    const payload = JSON.stringify({
      ...delegation,
      timestamp: getCurrentTimestamp(),
    });
    return this.sign(payload);
  }
}

/**
 * Generate a new Ed25519 key pair
 */
export async function generateKeyPair(): Promise<{
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}> {
  const privateKey = ed.utils.randomPrivateKey();
  const publicKey = await ed.getPublicKeyAsync(privateKey);
  return { privateKey, publicKey };
}

/**
 * Generate a new agent DID from a public key
 */
export function generateAgentDid(
  publicKey: Uint8Array,
  network: 'mainnet' | 'testnet' | 'local' = 'testnet'
): string {
  const publicKeyBase64 = encodeBase64Url(publicKey);
  // Take first 16 characters of the base64 public key as identifier
  const identifier = `agent_${publicKeyBase64.slice(0, 16)}`;
  return `did:dat:${network}:${identifier}`;
}

/**
 * Import a private key from various formats
 */
export function importPrivateKey(key: string | Uint8Array): Uint8Array {
  if (key instanceof Uint8Array) {
    if (key.length !== 32) {
      throw new SignatureError('Private key must be 32 bytes');
    }
    return key;
  }

  // Try base64url
  try {
    const decoded = decodeBase64Url(key);
    if (decoded.length === 32) {
      return decoded;
    }
  } catch {
    // Not base64url
  }

  // Try hex
  if (/^[0-9a-fA-F]{64}$/.test(key)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(key.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }

  throw new SignatureError('Invalid private key format');
}
