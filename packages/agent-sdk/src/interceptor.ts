// ============================================================================
// DAT Agent SDK - Request Interceptor
// ============================================================================

import * as ed from '@noble/ed25519';
import { DATSigner } from './signer';
import { DAT_HEADER_NAMES } from './constants';
import { decodeBase64Url, createSigningMessage } from './utils';
import type { DATHeaders } from './types';

/**
 * Configuration for the DAT Interceptor
 */
export interface DATInterceptorConfig {
  /** Agent's DID */
  agentDid: string;

  /** Agent's private key (Ed25519) */
  privateKey: Uint8Array;

  /** Human DID to include in requests */
  humanDid?: string;

  /** Session token to include in requests */
  sessionToken?: string;

  /** Binding ID to include in requests */
  bindingId?: string;

  /** Enable debug logging */
  debug?: boolean;
}

/**
 * DAT Request Interceptor
 * Automatically signs outgoing HTTP requests with DAT headers
 */
export class DATInterceptor {
  private readonly signer: DATSigner;
  private readonly config: DATInterceptorConfig;

  constructor(config: DATInterceptorConfig) {
    this.config = config;
    this.signer = new DATSigner(config.agentDid, config.privateKey);
  }

  /**
   * Create a fetch wrapper that automatically signs requests
   */
  createFetch(baseFetch: typeof fetch = fetch): typeof fetch {
    return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      // Get the body as string if present
      let bodyString: string | undefined;
      if (request.body) {
        bodyString = await request.clone().text();
      }

      // Sign the request
      const datHeaders = await this.signer.signRequest(
        request.method,
        url.pathname + url.search,
        bodyString,
        {
          humanDid: this.config.humanDid,
          sessionToken: this.config.sessionToken,
          bindingId: this.config.bindingId,
        }
      );

      // Create new headers with DAT headers merged
      const headers = new Headers(request.headers);
      for (const [key, value] of Object.entries(datHeaders)) {
        if (value) {
          headers.set(key, value);
        }
      }

      if (this.config.debug) {
        console.log(`[DAT Interceptor] ${request.method} ${request.url}`);
        console.log('[DAT Interceptor] Headers added:', Object.keys(datHeaders));
      }

      // Execute the request with signed headers
      return baseFetch(new Request(request, { headers }));
    };
  }

  /**
   * Create an Axios request interceptor
   */
  createAxiosInterceptor(): {
    request: (config: AxiosRequestConfig) => Promise<AxiosRequestConfig>;
  } {
    return {
      request: async (config: AxiosRequestConfig): Promise<AxiosRequestConfig> => {
        const method = config.method?.toUpperCase() || 'GET';
        const url = new URL(config.url || '', config.baseURL);
        const path = url.pathname + url.search;

        // Get body as string
        let bodyString: string | undefined;
        if (config.data) {
          bodyString =
            typeof config.data === 'string'
              ? config.data
              : JSON.stringify(config.data);
        }

        // Sign the request
        const datHeaders = await this.signer.signRequest(method, path, bodyString, {
          humanDid: this.config.humanDid,
          sessionToken: this.config.sessionToken,
          bindingId: this.config.bindingId,
        });

        // Merge headers
        config.headers = {
          ...config.headers,
          ...datHeaders,
        };

        if (this.config.debug) {
          console.log(`[DAT Interceptor] ${method} ${url.toString()}`);
        }

        return config;
      },
    };
  }

  /**
   * Sign headers for manual use
   */
  async signHeaders(
    method: string,
    path: string,
    body?: string
  ): Promise<DATHeaders> {
    return this.signer.signRequest(method, path, body, {
      humanDid: this.config.humanDid,
      sessionToken: this.config.sessionToken,
      bindingId: this.config.bindingId,
    });
  }

  /**
   * Update context (humanDid, sessionToken, bindingId)
   */
  updateContext(context: {
    humanDid?: string;
    sessionToken?: string;
    bindingId?: string;
  }): void {
    if (context.humanDid !== undefined) {
      this.config.humanDid = context.humanDid;
    }
    if (context.sessionToken !== undefined) {
      this.config.sessionToken = context.sessionToken;
    }
    if (context.bindingId !== undefined) {
      this.config.bindingId = context.bindingId;
    }
  }

  /**
   * Get the underlying signer
   */
  getSigner(): DATSigner {
    return this.signer;
  }
}

/**
 * Minimal type for Axios config (to avoid dependency)
 */
interface AxiosRequestConfig {
  method?: string;
  url?: string;
  baseURL?: string;
  headers?: Record<string, string>;
  data?: unknown;
}

/**
 * Simple in-memory nonce cache for replay protection
 * In production, use Redis or a distributed cache
 */
class NonceCache {
  private cache: Map<string, number> = new Map();
  private maxSize: number;
  private ttlMs: number;

  constructor(maxSize = 10000, ttlSeconds = 300) {
    this.maxSize = maxSize;
    this.ttlMs = ttlSeconds * 1000;

    // Periodic cleanup
    setInterval(() => this.cleanup(), 60000);
  }

  /**
   * Check if nonce exists and add it if not
   * Returns true if nonce is valid (not seen before)
   */
  checkAndAdd(nonce: string): boolean {
    const now = Date.now();

    // Check if nonce already exists
    if (this.cache.has(nonce)) {
      return false; // Replay attack detected
    }

    // Clean up if cache is full
    if (this.cache.size >= this.maxSize) {
      this.cleanup();
    }

    // Add nonce with timestamp
    this.cache.set(nonce, now);
    return true;
  }

  private cleanup(): void {
    const now = Date.now();
    const expireTime = now - this.ttlMs;

    for (const [nonce, timestamp] of this.cache.entries()) {
      if (timestamp < expireTime) {
        this.cache.delete(nonce);
      }
    }
  }
}

// Default nonce cache instance
const defaultNonceCache = new NonceCache();

/**
 * Create a middleware for Express/Koa style frameworks
 * Validates incoming DAT-signed requests with actual signature verification
 */
export function createValidationMiddleware(options: {
  publicKeyResolver: (agentDid: string) => Promise<Uint8Array | null>;
  maxTimestampAge?: number;
  maxFutureTimestamp?: number;
  onValidationError?: (error: Error, req: unknown) => void;
  nonceCache?: NonceCache;
  skipNonceCheck?: boolean;
}): (req: MiddlewareRequest, res: MiddlewareResponse, next: () => void) => Promise<void> {
  const {
    publicKeyResolver,
    maxTimestampAge = 300, // 5 minutes in the past
    maxFutureTimestamp = 30, // 30 seconds in the future (for clock skew)
    onValidationError,
    nonceCache = defaultNonceCache,
    skipNonceCheck = false,
  } = options;

  return async (
    req: MiddlewareRequest,
    res: MiddlewareResponse,
    next: () => void
  ): Promise<void> => {
    try {
      // Extract DAT headers
      const agentDid = req.headers[DAT_HEADER_NAMES.AGENT_DID.toLowerCase()];
      const signature = req.headers[DAT_HEADER_NAMES.SIGNATURE.toLowerCase()];
      const timestamp = req.headers[DAT_HEADER_NAMES.TIMESTAMP.toLowerCase()];
      const nonce = req.headers[DAT_HEADER_NAMES.NONCE.toLowerCase()];

      // Check required headers
      if (!agentDid || !signature || !timestamp || !nonce) {
        res.status(401).json({
          error: 'Missing DAT authentication headers',
          code: 'MISSING_AUTH_HEADERS',
        });
        return;
      }

      // Validate timestamp
      const ts = parseInt(timestamp as string, 10);
      if (isNaN(ts)) {
        res.status(401).json({
          error: 'Invalid timestamp format',
          code: 'INVALID_TIMESTAMP',
        });
        return;
      }

      const now = Math.floor(Date.now() / 1000);
      const timeDiff = now - ts;

      // Check if timestamp is too old
      if (timeDiff > maxTimestampAge) {
        res.status(401).json({
          error: 'Request timestamp expired',
          code: 'TIMESTAMP_EXPIRED',
        });
        return;
      }

      // Check if timestamp is too far in the future (allows small clock skew)
      if (timeDiff < -maxFutureTimestamp) {
        res.status(401).json({
          error: 'Request timestamp is in the future',
          code: 'TIMESTAMP_FUTURE',
        });
        return;
      }

      // Check nonce for replay protection
      if (!skipNonceCheck) {
        const nonceKey = `${agentDid}:${nonce}`;
        if (!nonceCache.checkAndAdd(nonceKey)) {
          res.status(401).json({
            error: 'Nonce already used (possible replay attack)',
            code: 'NONCE_REUSED',
          });
          return;
        }
      }

      // Validate agent DID format
      if (typeof agentDid !== 'string' || !agentDid.startsWith('did:dat:')) {
        res.status(401).json({
          error: 'Invalid agent DID format',
          code: 'INVALID_AGENT_DID',
        });
        return;
      }

      // Get public key
      const publicKey = await publicKeyResolver(agentDid as string);
      if (!publicKey) {
        res.status(401).json({
          error: 'Unknown agent',
          code: 'UNKNOWN_AGENT',
        });
        return;
      }

      // Build and verify signature
      const method = req.method;
      const path = req.originalUrl || req.url;
      const body = req.body ? JSON.stringify(req.body) : undefined;

      // Create the signing message (same format as DATSigner)
      const messageString = createSigningMessage(
        method,
        path,
        parseInt(timestamp as string, 10),
        nonce as string,
        body
      );

      // Verify the signature
      try {
        const signatureBytes = decodeBase64Url(signature as string);
        const messageBytes = new TextEncoder().encode(messageString);

        const isValid = await ed.verifyAsync(signatureBytes, messageBytes, publicKey);

        if (!isValid) {
          res.status(401).json({
            error: 'Invalid signature',
            code: 'INVALID_SIGNATURE',
          });
          return;
        }
      } catch (signatureError) {
        res.status(401).json({
          error: 'Signature verification failed',
          code: 'SIGNATURE_VERIFICATION_FAILED',
        });
        return;
      }

      // Attach DAT context to request
      (req as MiddlewareRequest & { dat: DATRequestContext }).dat = {
        agentDid: agentDid as string,
        humanDid: req.headers[DAT_HEADER_NAMES.HUMAN_DID.toLowerCase()] as string | undefined,
        sessionToken: req.headers[DAT_HEADER_NAMES.SESSION_TOKEN.toLowerCase()] as string | undefined,
        bindingId: req.headers[DAT_HEADER_NAMES.BINDING_ID.toLowerCase()] as string | undefined,
        timestamp: ts,
        nonce: nonce as string,
        verified: true,
      };

      next();
    } catch (error) {
      if (onValidationError && error instanceof Error) {
        onValidationError(error, req);
      }
      res.status(401).json({
        error: 'Authentication failed',
        code: 'AUTH_FAILED',
      });
    }
  };
}

/**
 * Create a custom NonceCache instance
 * Use this for custom cache sizes or when you need multiple middleware instances
 */
export function createNonceCache(maxSize = 10000, ttlSeconds = 300): NonceCache {
  return new NonceCache(maxSize, ttlSeconds);
}

/**
 * Minimal types for middleware
 */
interface MiddlewareRequest {
  method: string;
  url: string;
  originalUrl?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface MiddlewareResponse {
  status(code: number): MiddlewareResponse;
  json(data: unknown): void;
}

interface DATRequestContext {
  agentDid: string;
  humanDid?: string;
  sessionToken?: string;
  bindingId?: string;
  timestamp: number;
  nonce: string;
  verified: boolean;
}

/**
 * Type augmentation for Express Request
 */
declare global {
  namespace Express {
    interface Request {
      dat?: DATRequestContext;
    }
  }
}
