// ============================================================================
// DAT Agent SDK - Utility Functions
// ============================================================================

import { NONCE_LENGTH } from './constants';

/**
 * Generate a cryptographically secure nonce
 */
export function generateNonce(length: number = NONCE_LENGTH): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

/**
 * Hash payload using SHA-256
 */
export async function hashPayload(payload: string): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const data = encoder.encode(payload);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return new Uint8Array(hashBuffer);
}

/**
 * Encode bytes to Base64URL (URL-safe Base64 without padding)
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  const base64 = btoa(String.fromCharCode(...bytes));
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/**
 * Decode Base64URL to bytes
 */
export function decodeBase64Url(str: string): Uint8Array {
  // Add padding if necessary
  const padding = '='.repeat((4 - (str.length % 4)) % 4);
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/') + padding;
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encode bytes to hex string
 */
export function encodeHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Decode hex string to bytes
 */
export function decodeHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

/**
 * Get current timestamp in seconds
 */
export function getCurrentTimestamp(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Check if a timestamp is within acceptable range
 */
export function isTimestampValid(
  timestamp: number,
  maxAgeSeconds: number = 300
): boolean {
  const now = getCurrentTimestamp();
  const diff = Math.abs(now - timestamp);
  return diff <= maxAgeSeconds;
}

/**
 * Create a signing message from request components
 */
export function createSigningMessage(
  method: string,
  path: string,
  timestamp: number,
  nonce: string,
  body?: string
): string {
  const parts = [method.toUpperCase(), path, timestamp.toString(), nonce];
  if (body) {
    parts.push(body);
  }
  return parts.join('\n');
}

/**
 * Parse a DID string
 */
export function parseDid(did: string): {
  method: string;
  network: string;
  identifier: string;
} | null {
  const match = did.match(/^did:(\w+):(\w+):(.+)$/);
  if (!match) return null;
  return {
    method: match[1],
    network: match[2],
    identifier: match[3],
  };
}

/**
 * Validate a DID format
 */
export function isValidDid(did: string): boolean {
  return /^did:dat:(mainnet|testnet|local):[a-zA-Z0-9_-]+$/.test(did);
}

/**
 * Sleep for a specified duration
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry a function with exponential backoff
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: {
    maxRetries: number;
    baseDelay: number;
    maxDelay: number;
    shouldRetry?: (error: unknown) => boolean;
  }
): Promise<T> {
  let lastError: unknown;
  const { maxRetries, baseDelay, maxDelay, shouldRetry = () => true } = options;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      if (attempt === maxRetries || !shouldRetry(error)) {
        throw error;
      }

      const delay = Math.min(baseDelay * Math.pow(2, attempt), maxDelay);
      const jitter = Math.random() * 0.1 * delay;
      await sleep(delay + jitter);
    }
  }

  throw lastError;
}

/**
 * Deep clone an object
 */
export function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Merge headers objects
 */
export function mergeHeaders(
  base: Record<string, string>,
  override: Record<string, string | undefined>
): Record<string, string> {
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Extract error message from unknown error
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'Unknown error';
}

/**
 * Truncate a string to a maximum length
 */
export function truncate(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str;
  return str.slice(0, maxLength - 3) + '...';
}

/**
 * Format bytes as human-readable size
 */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let unitIndex = 0;
  let size = bytes;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }

  return `${size.toFixed(1)} ${units[unitIndex]}`;
}
