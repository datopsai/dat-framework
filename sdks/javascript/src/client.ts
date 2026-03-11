/**
 * DAT SDK Client
 *
 * Main client for interacting with the DAT Platform.
 * Implements industry-standard security practices.
 */

import { AgentsResource } from './resources/agents';
import { BindingsResource } from './resources/bindings';
import { AuthorizationResource } from './resources/authorization';
import { ReputationResource } from './resources/reputation';
import { AuditResource } from './resources/audit';
import { AnomalyResource } from './resources/anomaly';
import { BridgeResource } from './resources/bridge';
import {
  DATError,
  ConnectionError,
  TimeoutError,
  RateLimitError,
  handleErrorResponse,
} from './errors';
import {
  SecureCredentials,
  RequestSigner,
  URLValidator,
  InputSanitizer,
  RateLimiter,
  AuditLogger,
  getAuditLogger,
  SecurityError,
} from './security';
import {
  NetworkSecurityManager,
  ResponseIntegrityVerifier,
  NetworkSecurityError,
  DEFAULT_TIMEOUT_CONFIG,
} from './network';

/**
 * DAT Client configuration options
 */
export interface DATClientConfig {
  /** API key for authentication (or use DAT_API_KEY env var) */
  apiKey?: string;
  /** API secret for HMAC signing (or use DAT_API_SECRET env var) */
  apiSecret?: string;
  /** Base URL of the DAT Platform API (default: https://www.datops.ai) */
  baseUrl?: string;
  /** Request timeout in milliseconds */
  timeout?: number;
  /** Number of retries for failed requests */
  retryCount?: number;
  /** Delay between retries in milliseconds */
  retryDelay?: number;
  /** Custom headers to include in requests */
  headers?: Record<string, string>;
  /** Allow HTTP and localhost (development only - NEVER in production) */
  allowInsecure?: boolean;
  /** Enable audit logging of API calls */
  enableAuditLog?: boolean;
  /** Requests per second limit */
  rateLimit?: number;
  /** Enable DNS rebinding protection */
  enableDNSProtection?: boolean;
  /** Connection timeout in milliseconds */
  connectTimeout?: number;
  /** Read timeout in milliseconds */
  readTimeout?: number;
  /** Verify response signatures from server */
  verifyResponseSignatures?: boolean;
  /** Enable SDK-side PII scanning on reportAction() (default: true) */
  dlpEnabled?: boolean;
}

/**
 * Internal request options
 */
interface RequestOptions {
  method: string;
  endpoint: string;
  data?: Record<string, unknown>;
  params?: Record<string, unknown>;
}

/**
 * DAT Platform Client
 *
 * Main client for interacting with the DAT Platform API.
 * Implements industry-standard security practices.
 *
 * Security Features:
 * - HMAC request signing (when API secret is provided)
 * - TLS/SSL enforcement (HTTPS only in production)
 * - Input sanitization
 * - Rate limiting
 * - Audit logging
 * - Secure credential handling
 *
 * @example
 * ```typescript
 * import { DATClient } from '@datops/dat-sdk';
 *
 * // Use environment variables for credentials (recommended)
 * // export DAT_API_KEY=your_api_key
 * // export DAT_API_SECRET=your_api_secret
 * const client = new DATClient({
 *   baseUrl: 'https://www.datops.ai'
 * });
 *
 * // Or pass credentials directly (less secure)
 * const client = new DATClient({
 *   apiKey: 'your_api_key',
 *   apiSecret: 'your_api_secret',  // Enables HMAC signing
 *   baseUrl: 'https://www.datops.ai'
 * });
 *
 * // Register an agent
 * const agent = await client.agents.register({
 *   name: 'My Agent',
 *   description: 'An AI assistant'
 * });
 *
 * // Check authorization
 * const result = await client.authorization.check({
 *   agentDid: agent.did,
 *   actionType: 'transaction',
 *   actionName: 'purchase',
 *   amount: 50.00
 * });
 * ```
 */
export class DATClient {
  private readonly config: {
    baseUrl: string;
    timeout: number;
    retryCount: number;
    retryDelay: number;
    headers: Record<string, string>;
    allowInsecure: boolean;
  };

  // Security components
  private readonly credentials: SecureCredentials;
  private readonly requestSigner: RequestSigner;
  private readonly rateLimiter: RateLimiter;
  private readonly auditLogger: AuditLogger | null;
  private readonly urlValidator: URLValidator;
  private readonly networkSecurity: NetworkSecurityManager;
  private readonly responseVerifier: ResponseIntegrityVerifier | null;
  private readonly verifyResponses: boolean;

  /** Whether SDK-side PII scanning is enabled for reportAction() */
  public readonly dlpEnabled: boolean;

  /** Agents API resource */
  public readonly agents: AgentsResource;

  /** Bindings API resource */
  public readonly bindings: BindingsResource;

  /** Authorization API resource */
  public readonly authorization: AuthorizationResource;

  /** Reputation API resource */
  public readonly reputation: ReputationResource;

  /** Audit API resource */
  public readonly audit: AuditResource;

  /** Anomaly Detection API resource */
  public readonly anomaly: AnomalyResource;

  /** ERC-8004 Bridge API resource */
  public readonly bridge: BridgeResource;

  /**
   * Create a new DAT client instance
   *
   * @param config - Client configuration options
   */
  constructor(config: DATClientConfig = {}) {
    const allowInsecure = config.allowInsecure || false;

    // Validate and set base URL
    const baseUrl = (config.baseUrl || 'https://www.datops.ai').replace(/\/$/, '');
    this.urlValidator = new URLValidator(allowInsecure);
    const urlValidation = this.urlValidator.validate(baseUrl);

    if (!urlValidation.valid) {
      if (!allowInsecure) {
        throw new SecurityError(`Invalid base URL: ${urlValidation.error}`);
      }
      console.warn(`[DAT Security Warning] Insecure base URL: ${urlValidation.error}`);
    }

    this.config = {
      baseUrl,
      timeout: config.timeout || 30000,
      retryCount: config.retryCount || 3,
      retryDelay: config.retryDelay || 1000,
      headers: config.headers || {},
      allowInsecure,
    };

    // Initialize security components
    this.credentials = new SecureCredentials(config.apiKey, config.apiSecret);
    this.requestSigner = new RequestSigner(this.credentials);
    this.rateLimiter = new RateLimiter(config.rateLimit || 10, 20);
    this.auditLogger = config.enableAuditLog !== false ? getAuditLogger() : null;

    // Initialize network security
    this.networkSecurity = new NetworkSecurityManager({
      enableDNSProtection: config.enableDNSProtection !== false,
      allowPrivateIPs: allowInsecure,
      timeoutConfig: {
        connectTimeout: config.connectTimeout || DEFAULT_TIMEOUT_CONFIG.connectTimeout,
        readTimeout: config.readTimeout || DEFAULT_TIMEOUT_CONFIG.readTimeout,
        totalTimeout: config.timeout || DEFAULT_TIMEOUT_CONFIG.totalTimeout,
      },
    });

    // Validate URL with network security
    const networkValidation = this.networkSecurity.validateURL(baseUrl);
    if (!networkValidation.valid) {
      if (!allowInsecure) {
        throw new NetworkSecurityError(`Network security validation failed: ${networkValidation.error}`);
      }
    }

    // DLP (PII scanning) — enabled by default
    this.dlpEnabled = config.dlpEnabled !== false;

    // Response signature verification
    this.verifyResponses = config.verifyResponseSignatures || false;
    this.responseVerifier = this.credentials.hasSigningCapability && this.verifyResponses
      ? new ResponseIntegrityVerifier(this.credentials.apiSecret)
      : null;

    // Initialize resources
    this.agents = new AgentsResource(this);
    this.bindings = new BindingsResource(this);
    this.authorization = new AuthorizationResource(this);
    this.reputation = new ReputationResource(this);
    this.audit = new AuditResource(this);
    this.anomaly = new AnomalyResource(this);
    this.bridge = new BridgeResource(this);
  }

  /**
   * Set or update the API credentials
   */
  setApiKey(apiKey: string, apiSecret?: string): void {
    this.credentials.rotate(apiKey, apiSecret);
  }

  /**
   * Get the current configuration (without sensitive data)
   */
  getConfig(): Readonly<Omit<DATClientConfig, 'apiKey' | 'apiSecret'>> {
    return {
      baseUrl: this.config.baseUrl,
      timeout: this.config.timeout,
      retryCount: this.config.retryCount,
      retryDelay: this.config.retryDelay,
      headers: { ...this.config.headers },
      allowInsecure: this.config.allowInsecure,
    };
  }

  /**
   * Check if the client allows insecure connections (for development)
   */
  get allowsInsecure(): boolean {
    return this.config.allowInsecure;
  }

  /**
   * Make a secure API request
   *
   * @internal
   */
  async request<T = unknown>(options: RequestOptions): Promise<T> {
    const { method, endpoint, data, params } = options;

    // Acquire rate limit token
    const acquired = await this.rateLimiter.acquire(30000);
    if (!acquired) {
      throw new RateLimitError('Client-side rate limit exceeded');
    }

    let url = `${this.config.baseUrl}${endpoint}`;
    let requestId: string | null = null;
    const startTime = Date.now();

    // Add query parameters
    if (params && Object.keys(params).length > 0) {
      const searchParams = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
          // Sanitize parameter values
          const sanitizedValue = InputSanitizer.sanitizeString(String(value));
          searchParams.append(key, sanitizedValue);
        }
      }
      url += `?${searchParams.toString()}`;
    }

    // Log request (without sensitive data)
    if (this.auditLogger) {
      requestId = this.auditLogger.logRequest(method, endpoint);
    }

    // Build secure headers
    const bodyStr = data ? JSON.stringify(data) : undefined;
    const authHeaders = await this.requestSigner.signRequest(method, endpoint, bodyStr);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'DAT-JS-SDK/1.0.0',
      // Security headers
      'X-Content-Type-Options': 'nosniff',
      ...this.config.headers,
      ...authHeaders,
    };

    // Retry logic with exponential backoff
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.config.retryCount; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(
          () => controller.abort(),
          this.config.timeout
        );

        const fetchOptions: RequestInit = {
          method,
          headers,
          signal: controller.signal,
        };

        if (data) {
          // Sanitize request data
          const sanitizedData = InputSanitizer.sanitizeObject(data);
          fetchOptions.body = JSON.stringify(sanitizedData);
        }

        const response = await fetch(url, fetchOptions);

        clearTimeout(timeoutId);

        // Log response
        if (this.auditLogger && requestId) {
          const durationMs = Date.now() - startTime;
          this.auditLogger.logResponse(requestId, response.status, durationMs);
        }

        // Handle rate limit headers from server
        const retryAfter = response.headers.get('Retry-After');
        if (retryAfter) {
          try {
            const seconds = parseInt(retryAfter, 10);
            this.rateLimiter.setRetryAfter(seconds);
          } catch {
            // Ignore invalid retry-after
          }
        }

        // Parse response
        let responseData: Record<string, unknown> = {};
        let responseText = '';
        const contentType = response.headers.get('content-type');

        if (contentType?.includes('application/json')) {
          try {
            responseText = await response.text();
            responseData = JSON.parse(responseText);
          } catch {
            responseData = {};
          }
        }

        // Verify response signature if enabled
        if (this.responseVerifier && this.verifyResponses) {
          const signature = response.headers.get('X-DAT-Response-Signature');
          const timestamp = response.headers.get('X-DAT-Response-Timestamp');
          if (signature && timestamp) {
            const isValid = await this.responseVerifier.verifySignature(
              signature,
              responseText,
              timestamp
            );
            if (!isValid) {
              if (this.auditLogger && requestId) {
                this.auditLogger.logSecurityEvent('response_signature_mismatch', {
                  endpoint,
                  status: response.status,
                });
              }
              throw new NetworkSecurityError('Response signature verification failed');
            }
          }
        }

        // Handle errors
        if (!response.ok) {
          handleErrorResponse(response.status, responseData);
        }

        return responseData as T;
      } catch (error) {
        lastError = error as Error;

        // Log error
        if (this.auditLogger && requestId) {
          this.auditLogger.logError(
            requestId,
            (error as Error).name || 'UnknownError',
            (error as Error).message || 'Unknown error'
          );
        }

        // Don't retry on certain errors
        if (
          error instanceof DATError &&
          error.statusCode &&
          error.statusCode < 500 &&
          error.statusCode !== 429
        ) {
          throw error;
        }

        // Don't retry on security errors
        if (error instanceof SecurityError) {
          throw error;
        }

        // Check if it's an abort error (timeout)
        if ((error as Error).name === 'AbortError') {
          lastError = new TimeoutError('Request timed out');
        }

        // Check if it's a network error
        if ((error as Error).message?.includes('fetch')) {
          lastError = new ConnectionError('Connection failed');
        }

        // Wait before retry (exponential backoff)
        if (attempt < this.config.retryCount - 1) {
          await this.sleep(this.config.retryDelay * Math.pow(2, attempt));
        }
      }
    }

    throw lastError || new DATError('Request failed after retries');
  }

  /**
   * Sleep for a specified duration
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Check platform health
   */
  async healthCheck(): Promise<{
    status: string;
    services: Record<string, { status: string }>;
  }> {
    return this.request({
      method: 'GET',
      endpoint: '/health',
    });
  }

  /**
   * Close the client and clear credentials
   */
  close(): void {
    this.credentials.clear();
  }
}

/**
 * Create a new DAT client instance
 *
 * @param config - Client configuration options
 * @returns DAT client instance
 *
 * @example
 * ```typescript
 * import { createClient } from '@datops/dat-sdk';
 *
 * const client = createClient({
 *   apiKey: 'your_api_key'
 * });
 * ```
 */
export function createClient(config?: DATClientConfig): DATClient {
  return new DATClient(config);
}

// Re-export security utilities for advanced use
export { SecureCredentials, InputSanitizer, URLValidator, SecurityError };
export {
  NetworkSecurityManager,
  IPv6Validator,
  NetworkSecurityError,
  DNSRebindingProtection,
} from './network';
