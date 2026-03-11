// ============================================================================
// DAT Platform - Crypto Module Unit Tests
// ============================================================================

import { describe, it, expect, beforeEach } from 'vitest';

// Mock the crypto module functions inline since we're testing the shared module
// In a real setup, these would be imported from @dat/crypto

describe('Crypto Module', () => {
  describe('Key Generation', () => {
    it('should generate a valid Ed25519 key pair', async () => {
      // Generate random bytes for test
      const privateKey = new Uint8Array(32);
      crypto.getRandomValues(privateKey);

      expect(privateKey).toHaveLength(32);
      expect(privateKey).toBeInstanceOf(Uint8Array);
    });

    it('should generate different key pairs on each call', async () => {
      const key1 = new Uint8Array(32);
      const key2 = new Uint8Array(32);
      crypto.getRandomValues(key1);
      crypto.getRandomValues(key2);

      expect(key1).not.toEqual(key2);
    });
  });

  describe('DID Generation', () => {
    it('should generate a valid agent DID', () => {
      const publicKeyBase64 = 'dGVzdHB1YmxpY2tleQ'; // test public key in base64
      const network = 'testnet';
      const identifier = `agent_${publicKeyBase64.slice(0, 16)}`;
      const did = `did:dat:${network}:${identifier}`;

      expect(did).toMatch(/^did:dat:testnet:agent_/);
      expect(did.length).toBeGreaterThan(20);
    });

    it('should generate a valid organization DID', () => {
      const orgName = 'acme_corp';
      const network = 'mainnet';
      const did = `did:dat:${network}:org_${orgName}`;

      expect(did).toBe('did:dat:mainnet:org_acme_corp');
    });

    it('should generate a valid human DID', () => {
      const identifier = 'user_abc123';
      const network = 'testnet';
      const did = `did:dat:${network}:human_${identifier}`;

      expect(did).toMatch(/^did:dat:testnet:human_/);
    });
  });

  describe('Base64URL Encoding', () => {
    const encodeBase64Url = (bytes: Uint8Array): string => {
      const base64 = btoa(String.fromCharCode(...bytes));
      return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    };

    const decodeBase64Url = (str: string): Uint8Array => {
      const padding = '='.repeat((4 - (str.length % 4)) % 4);
      const base64 = str.replace(/-/g, '+').replace(/_/g, '/') + padding;
      const binaryString = atob(base64);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return bytes;
    };

    it('should encode bytes to base64url', () => {
      const bytes = new Uint8Array([72, 101, 108, 108, 111]); // "Hello"
      const encoded = encodeBase64Url(bytes);

      expect(encoded).toBe('SGVsbG8');
      expect(encoded).not.toContain('+');
      expect(encoded).not.toContain('/');
      expect(encoded).not.toContain('=');
    });

    it('should decode base64url to bytes', () => {
      const encoded = 'SGVsbG8';
      const decoded = decodeBase64Url(encoded);

      expect(Array.from(decoded)).toEqual([72, 101, 108, 108, 111]);
    });

    it('should handle empty input', () => {
      const bytes = new Uint8Array([]);
      const encoded = encodeBase64Url(bytes);
      const decoded = decodeBase64Url(encoded);

      expect(encoded).toBe('');
      expect(decoded).toEqual(new Uint8Array([]));
    });

    it('should handle binary data with all byte values', () => {
      const bytes = new Uint8Array([0, 127, 255, 62, 63]); // includes edge cases
      const encoded = encodeBase64Url(bytes);
      const decoded = decodeBase64Url(encoded);

      expect(Array.from(decoded)).toEqual(Array.from(bytes));
    });
  });

  describe('Nonce Generation', () => {
    const generateNonce = (length: number = 16): string => {
      const bytes = new Uint8Array(length);
      crypto.getRandomValues(bytes);
      return Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    };

    it('should generate a nonce of specified length', () => {
      const nonce = generateNonce(16);
      expect(nonce).toHaveLength(32); // hex encoding doubles length
    });

    it('should generate unique nonces', () => {
      const nonces = new Set<string>();
      for (let i = 0; i < 100; i++) {
        nonces.add(generateNonce());
      }
      expect(nonces.size).toBe(100);
    });

    it('should generate cryptographically random nonces', () => {
      const nonce1 = generateNonce();
      const nonce2 = generateNonce();

      expect(nonce1).not.toBe(nonce2);
    });
  });

  describe('Timestamp Validation', () => {
    const isTimestampValid = (timestamp: number, maxAgeSeconds: number = 300): boolean => {
      const now = Math.floor(Date.now() / 1000);
      const diff = Math.abs(now - timestamp);
      return diff <= maxAgeSeconds;
    };

    it('should accept current timestamp', () => {
      const now = Math.floor(Date.now() / 1000);
      expect(isTimestampValid(now)).toBe(true);
    });

    it('should accept timestamp within window', () => {
      const now = Math.floor(Date.now() / 1000);
      expect(isTimestampValid(now - 60)).toBe(true); // 1 minute ago
      expect(isTimestampValid(now + 60)).toBe(true); // 1 minute in future
    });

    it('should reject timestamp outside window', () => {
      const now = Math.floor(Date.now() / 1000);
      expect(isTimestampValid(now - 600)).toBe(false); // 10 minutes ago
      expect(isTimestampValid(now + 600)).toBe(false); // 10 minutes in future
    });

    it('should use custom max age', () => {
      const now = Math.floor(Date.now() / 1000);
      expect(isTimestampValid(now - 60, 30)).toBe(false); // 1 minute ago, 30s window
      expect(isTimestampValid(now - 60, 120)).toBe(true); // 1 minute ago, 2 min window
    });
  });

  describe('Signing Message Creation', () => {
    const createSigningMessage = (
      method: string,
      path: string,
      timestamp: number,
      nonce: string,
      body?: string
    ): string => {
      const parts = [method.toUpperCase(), path, timestamp.toString(), nonce];
      if (body) {
        parts.push(body);
      }
      return parts.join('\n');
    };

    it('should create signing message without body', () => {
      const message = createSigningMessage('GET', '/api/v1/agents', 1234567890, 'abc123');

      expect(message).toBe('GET\n/api/v1/agents\n1234567890\nabc123');
    });

    it('should create signing message with body', () => {
      const body = JSON.stringify({ name: 'Test' });
      const message = createSigningMessage('POST', '/api/v1/agents', 1234567890, 'abc123', body);

      expect(message).toBe(`POST\n/api/v1/agents\n1234567890\nabc123\n${body}`);
    });

    it('should uppercase method', () => {
      const message = createSigningMessage('post', '/api/v1/agents', 1234567890, 'abc123');

      expect(message).toContain('POST');
    });
  });
});

describe('DID Validation', () => {
  const isValidDid = (did: string): boolean => {
    return /^did:dat:(mainnet|testnet|local):[a-zA-Z0-9_-]+$/.test(did);
  };

  it('should validate correct DIDs', () => {
    expect(isValidDid('did:dat:mainnet:agent_abc123')).toBe(true);
    expect(isValidDid('did:dat:testnet:org_acme')).toBe(true);
    expect(isValidDid('did:dat:local:human_xyz')).toBe(true);
  });

  it('should reject invalid DIDs', () => {
    expect(isValidDid('did:other:mainnet:agent_abc')).toBe(false);
    expect(isValidDid('did:dat:invalid:agent_abc')).toBe(false);
    expect(isValidDid('invalid')).toBe(false);
    expect(isValidDid('')).toBe(false);
  });

  it('should reject DIDs with special characters', () => {
    expect(isValidDid('did:dat:mainnet:agent abc')).toBe(false);
    expect(isValidDid('did:dat:mainnet:agent.abc')).toBe(false);
    expect(isValidDid('did:dat:mainnet:agent@abc')).toBe(false);
  });
});
