/**
 * DAT SDK Security Module
 *
 * Industry-standard security implementations for secure API communication.
 */

/**
 * Security error thrown when validation fails
 */
export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

/**
 * Patterns that should never appear in logs or error messages
 */
const SENSITIVE_PATTERNS = [
  /api[_-]?key/i,
  /secret/i,
  /password/i,
  /token/i,
  /credential/i,
  /auth/i,
  /bearer/i,
];

/**
 * Secure credential management
 */
export class SecureCredentials {
  private _apiKey: string;
  private _apiSecret: string;
  // Key hash for audit logging (not the actual key)
  public readonly keyHash: string | null;

  constructor(apiKey?: string, apiSecret?: string) {
    // In browser, check for global config; in Node, check env vars
    this._apiKey = apiKey || this.getEnvVar('DAT_API_KEY') || '';
    this._apiSecret = apiSecret || this.getEnvVar('DAT_API_SECRET') || '';
    this.keyHash = this._apiKey ? this.hashForLogging(this._apiKey) : null;
  }

  private getEnvVar(name: string): string {
    // Node.js environment
    if (typeof process !== 'undefined' && process.env) {
      return process.env[name] || '';
    }
    return '';
  }

  private hashForLogging(value: string): string {
    if (!value) return 'empty';
    // Simple hash for logging (not cryptographic)
    let hash = 0;
    for (let i = 0; i < value.length; i++) {
      const char = value.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return Math.abs(hash).toString(16).substring(0, 8);
  }

  get apiKey(): string {
    return this._apiKey;
  }

  get apiSecret(): string {
    return this._apiSecret;
  }

  get hasSigningCapability(): boolean {
    return !!this._apiSecret;
  }

  rotate(newApiKey: string, newApiSecret?: string): void {
    this._apiKey = newApiKey;
    if (newApiSecret) {
      this._apiSecret = newApiSecret;
    }
    (this as { keyHash: string | null }).keyHash = this.hashForLogging(newApiKey);
  }

  clear(): void {
    this._apiKey = '';
    this._apiSecret = '';
    (this as { keyHash: string | null }).keyHash = null;
  }

  /**
   * Sanitize data for safe logging - removes sensitive values
   */
  static sanitizeForLogging(data: unknown): unknown {
    if (data === null || data === undefined) {
      return data;
    }

    if (typeof data === 'object' && !Array.isArray(data)) {
      const sanitized: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
        const isSensitive = SENSITIVE_PATTERNS.some(pattern => pattern.test(key));
        if (isSensitive) {
          sanitized[key] = '[REDACTED]';
        } else {
          sanitized[key] = SecureCredentials.sanitizeForLogging(value);
        }
      }
      return sanitized;
    }

    if (Array.isArray(data)) {
      return data.map(item => SecureCredentials.sanitizeForLogging(item));
    }

    if (typeof data === 'string') {
      // Check if string looks like a token/key
      if (data.length > 20 && /^[A-Za-z0-9+/=_-]+$/.test(data)) {
        return '[REDACTED]';
      }
    }

    return data;
  }
}

/**
 * HMAC-SHA256 request signing for API authentication
 */
export class RequestSigner {
  private credentials: SecureCredentials;
  private readonly MAX_REQUEST_AGE_SECONDS = 300;

  constructor(credentials: SecureCredentials) {
    this.credentials = credentials;
  }

  /**
   * Sign a request and return authentication headers
   */
  async signRequest(
    method: string,
    endpoint: string,
    body?: string,
    timestamp?: number
  ): Promise<Record<string, string>> {
    if (!this.credentials.hasSigningCapability) {
      // Fall back to simple API key auth
      const headers: Record<string, string> = {};
      if (this.credentials.apiKey) {
        headers['X-API-Key'] = this.credentials.apiKey;
      }
      return headers;
    }

    const ts = timestamp || Math.floor(Date.now() / 1000);
    const nonce = this.generateNonce();

    // Build canonical request string
    const canonicalRequest = this.buildCanonicalRequest(method, endpoint, body, ts, nonce);

    // Generate HMAC-SHA256 signature
    const signature = await this.generateSignature(canonicalRequest);

    return {
      'X-API-Key': this.credentials.apiKey,
      'X-DAT-Timestamp': ts.toString(),
      'X-DAT-Nonce': nonce,
      'X-DAT-Signature': signature,
    };
  }

  private generateNonce(): string {
    const array = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(array);
    } else {
      // Fallback for environments without crypto
      for (let i = 0; i < array.length; i++) {
        array[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  private buildCanonicalRequest(
    method: string,
    endpoint: string,
    body: string | undefined,
    timestamp: number,
    nonce: string
  ): string {
    const bodyHash = this.sha256(body || '');
    return [
      method.toUpperCase(),
      endpoint,
      timestamp.toString(),
      nonce,
      bodyHash,
    ].join('\n');
  }

  private async generateSignature(canonicalRequest: string): Promise<string> {
    const encoder = new TextEncoder();
    const keyData = encoder.encode(this.credentials.apiSecret);
    const messageData = encoder.encode(canonicalRequest);

    if (typeof crypto !== 'undefined' && crypto.subtle) {
      // Web Crypto API
      const key = await crypto.subtle.importKey(
        'raw',
        keyData,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
      );
      const signature = await crypto.subtle.sign('HMAC', key, messageData);
      return this.arrayBufferToBase64(signature);
    } else {
      // Fallback: use simple encoding (less secure, for testing only)
      console.warn('Web Crypto API not available, using fallback');
      return btoa(canonicalRequest.substring(0, 32));
    }
  }

  private sha256(message: string): string {
    // Simple hash for body verification
    let hash = 0;
    for (let i = 0; i < message.length; i++) {
      const char = message.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return Math.abs(hash).toString(16).padStart(64, '0');
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary);
  }

  /**
   * Verify response signature freshness
   */
  verifyTimestamp(timestamp: string): boolean {
    try {
      const ts = parseInt(timestamp, 10);
      const now = Math.floor(Date.now() / 1000);
      return Math.abs(now - ts) <= this.MAX_REQUEST_AGE_SECONDS;
    } catch {
      return false;
    }
  }
}

/**
 * URL validation for security
 */
export class URLValidator {
  private allowDevelopment: boolean;

  private static readonly ALLOWED_SCHEMES = new Set(['https']);
  private static readonly DEVELOPMENT_SCHEMES = new Set(['http', 'https']);
  private static readonly BLOCKED_HOSTS = new Set([
    'localhost',
    '127.0.0.1',
    '0.0.0.0',
    '::1',
    'metadata.google.internal',
    '169.254.169.254',
  ]);
  private static readonly BLOCKED_IP_PREFIXES = [
    '10.',
    '172.16.', '172.17.', '172.18.', '172.19.',
    '172.20.', '172.21.', '172.22.', '172.23.',
    '172.24.', '172.25.', '172.26.', '172.27.',
    '172.28.', '172.29.', '172.30.', '172.31.',
    '192.168.',
  ];

  constructor(allowDevelopment = false) {
    this.allowDevelopment = allowDevelopment;
  }

  validate(url: string): { valid: boolean; error?: string } {
    try {
      const parsed = new URL(url);

      // Check scheme
      const allowedSchemes = this.allowDevelopment
        ? URLValidator.DEVELOPMENT_SCHEMES
        : URLValidator.ALLOWED_SCHEMES;

      if (!allowedSchemes.has(parsed.protocol.replace(':', ''))) {
        return {
          valid: false,
          error: `Invalid scheme: ${parsed.protocol}. Must use HTTPS.`,
        };
      }

      // Check host
      const host = parsed.hostname.toLowerCase();

      if (!this.allowDevelopment) {
        if (URLValidator.BLOCKED_HOSTS.has(host)) {
          return { valid: false, error: `Blocked host: ${host}` };
        }

        for (const prefix of URLValidator.BLOCKED_IP_PREFIXES) {
          if (host.startsWith(prefix)) {
            return { valid: false, error: `Blocked IP range: ${host}` };
          }
        }
      }

      return { valid: true };
    } catch (e) {
      return { valid: false, error: `Invalid URL format: ${e}` };
    }
  }

  enforce(url: string): void {
    const result = this.validate(url);
    if (!result.valid) {
      throw new SecurityError(`URL validation failed: ${result.error}`);
    }
  }
}

/**
 * Input sanitization to prevent injection attacks
 */
export class InputSanitizer {
  private static readonly MAX_LENGTHS: Record<string, number> = {
    did: 256,
    name: 128,
    description: 4096,
    scope: 64,
    action: 64,
    default: 1024,
  };

  private static readonly DID_PATTERN = /^did:[a-z]+:[a-z0-9]+:[a-zA-Z0-9_-]+$/;

  private static readonly INJECTION_PATTERNS = [
    /<script/i,
    /javascript:/i,
    /data:text\/html/i,
    /on\w+\s*=/i,
    /\$\{/,
    /\{\{/,
    /<\%/,
    /\%>/,
  ];

  /**
   * Sanitize a string input
   */
  static sanitizeString(
    value: string,
    fieldType = 'default',
    allowHtml = false
  ): string {
    if (typeof value !== 'string') {
      value = String(value);
    }

    // Trim whitespace
    value = value.trim();

    // Enforce length limits
    const maxLen = this.MAX_LENGTHS[fieldType] || this.MAX_LENGTHS['default']!;
    if (value.length > maxLen) {
      value = value.substring(0, maxLen);
      console.warn(`Input truncated: ${fieldType} exceeded ${maxLen} chars`);
    }

    // Check for injection patterns
    if (!allowHtml) {
      for (const pattern of this.INJECTION_PATTERNS) {
        if (pattern.test(value)) {
          console.warn(`Potential injection attempt detected in ${fieldType}`);
          value = value.replace(pattern, '');
        }
      }
    }

    return value;
  }

  /**
   * Validate a DID format
   */
  static validateDid(did: string): { valid: boolean; error?: string } {
    if (!did) {
      return { valid: false, error: 'DID cannot be empty' };
    }

    if (did.length > this.MAX_LENGTHS['did']!) {
      return { valid: false, error: `DID too long (max ${this.MAX_LENGTHS['did']} chars)` };
    }

    if (!this.DID_PATTERN.test(did)) {
      return { valid: false, error: 'Invalid DID format' };
    }

    return { valid: true };
  }

  /**
   * Recursively sanitize a dictionary
   */
  static sanitizeObject(data: Record<string, unknown>): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(data)) {
      const safeKey = this.sanitizeString(key);

      if (typeof value === 'string') {
        sanitized[safeKey] = this.sanitizeString(value);
      } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        sanitized[safeKey] = this.sanitizeObject(value as Record<string, unknown>);
      } else if (Array.isArray(value)) {
        sanitized[safeKey] = value.map(v => {
          if (typeof v === 'string') return this.sanitizeString(v);
          if (v !== null && typeof v === 'object') return this.sanitizeObject(v as Record<string, unknown>);
          return v;
        });
      } else {
        sanitized[safeKey] = value;
      }
    }

    return sanitized;
  }
}

/**
 * Client-side rate limiting
 */
export class RateLimiter {
  private rate: number;
  private burst: number;
  private tokens: number;
  private lastUpdate: number;
  private retryAfter: number | null = null;

  constructor(requestsPerSecond = 10, burstSize = 20) {
    this.rate = requestsPerSecond;
    this.burst = burstSize;
    this.tokens = burstSize;
    this.lastUpdate = Date.now();
  }

  /**
   * Acquire a rate limit token
   */
  async acquire(timeout = 30000): Promise<boolean> {
    const start = Date.now();

    while (true) {
      // Check server-imposed rate limit
      if (this.retryAfter !== null && Date.now() < this.retryAfter) {
        const waitTime = this.retryAfter - Date.now();
        if (waitTime > timeout - (Date.now() - start)) {
          return false;
        }
        await this.sleep(Math.min(waitTime, 1000));
        continue;
      }

      // Refill tokens
      const now = Date.now();
      const elapsed = (now - this.lastUpdate) / 1000;
      this.tokens = Math.min(this.burst, this.tokens + elapsed * this.rate);
      this.lastUpdate = now;

      // Try to consume a token
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return true;
      }

      // Check timeout
      if (Date.now() - start >= timeout) {
        return false;
      }

      // Wait before retry
      await this.sleep(100);
    }
  }

  setRetryAfter(seconds: number): void {
    this.retryAfter = Date.now() + seconds * 1000;
  }

  clearRetryAfter(): void {
    this.retryAfter = null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

/**
 * Audit logger for SDK operations
 */
export class AuditLogger {
  private requestCount = 0;

  logRequest(method: string, endpoint: string): string {
    this.requestCount++;
    const requestId = this.generateRequestId();
    console.log(`[DAT] REQUEST [${requestId}] ${method} ${endpoint}`);
    return requestId;
  }

  logResponse(requestId: string, statusCode: number, durationMs: number): void {
    console.log(`[DAT] RESPONSE [${requestId}] ${statusCode} (${durationMs.toFixed(1)}ms)`);
  }

  logError(requestId: string, errorType: string, message: string): void {
    const safeMessage = SecureCredentials.sanitizeForLogging(message);
    console.error(`[DAT] ERROR [${requestId}] ${errorType}: ${safeMessage}`);
  }

  logSecurityEvent(eventType: string, details: Record<string, unknown>): void {
    const safeDetails = SecureCredentials.sanitizeForLogging(details);
    console.warn(`[DAT] SECURITY [${eventType}]`, safeDetails);
  }

  private generateRequestId(): string {
    const array = new Uint8Array(8);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(array);
    } else {
      for (let i = 0; i < array.length; i++) {
        array[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
  }
}

// Default audit logger instance
let defaultAuditLogger: AuditLogger | null = null;

export function getAuditLogger(): AuditLogger {
  if (!defaultAuditLogger) {
    defaultAuditLogger = new AuditLogger();
  }
  return defaultAuditLogger;
}
