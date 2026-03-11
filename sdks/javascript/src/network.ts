/**
 * DAT SDK Network Security Module
 *
 * Industry-standard network security implementations including:
 * - TLS enforcement
 * - DNS rebinding protection
 * - Secure connection management
 * - IPv6 validation
 */

/**
 * Network security error
 */
export class NetworkSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkSecurityError';
  }
}

/**
 * TLS/SSL configuration
 */
export interface TLSConfig {
  /** Minimum TLS version (browser default is usually secure) */
  minVersion?: 'TLSv1.2' | 'TLSv1.3';
  /** Certificate pins (SHA-256 hashes) - Note: Limited browser support */
  certificatePins?: string[];
}

/**
 * Timeout configuration
 */
export interface TimeoutConfig {
  /** TCP connection timeout in ms */
  connectTimeout: number;
  /** Read timeout in ms */
  readTimeout: number;
  /** Total request timeout in ms */
  totalTimeout: number;
}

/**
 * DNS cache entry
 */
interface DNSCacheEntry {
  ip: string;
  timestamp: number;
}

/**
 * DNS rebinding protection
 */
export class DNSRebindingProtection {
  private cache: Map<string, DNSCacheEntry> = new Map();
  private cacheTTL: number;
  private maxCacheSize: number;

  constructor(cacheTTLSeconds = 300, maxCacheSize = 1000) {
    this.cacheTTL = cacheTTLSeconds * 1000;
    this.maxCacheSize = maxCacheSize;
  }

  /**
   * Record a hostname resolution for later validation
   */
  recordResolution(hostname: string, ip: string): void {
    this.cleanupCache();
    this.cache.set(hostname, {
      ip,
      timestamp: Date.now(),
    });
  }

  /**
   * Check if a new resolution matches the cached one
   */
  validateResolution(hostname: string, newIp: string): boolean {
    const cached = this.cache.get(hostname);
    if (!cached) {
      return true; // First resolution
    }

    // Check if cache is still valid
    if (Date.now() - cached.timestamp > this.cacheTTL) {
      this.cache.delete(hostname);
      return true;
    }

    // Check if IP changed (potential rebinding)
    if (cached.ip !== newIp) {
      console.warn(
        `[DAT Security] DNS rebinding detected for ${hostname}: ${cached.ip} -> ${newIp}`
      );
      return false;
    }

    return true;
  }

  private cleanupCache(): void {
    if (this.cache.size > this.maxCacheSize) {
      // Remove oldest half
      const entries = Array.from(this.cache.entries())
        .sort((a, b) => a[1].timestamp - b[1].timestamp);
      const toRemove = entries.slice(0, Math.floor(this.maxCacheSize / 2));
      toRemove.forEach(([key]) => this.cache.delete(key));
    }
  }
}

/**
 * Blocked IPv6 ranges
 */
const BLOCKED_IPV6_PATTERNS = [
  /^::1$/,                          // Loopback
  /^fe80:/i,                        // Link-local
  /^fc00:/i, /^fd00:/i,            // Unique local (private)
  /^2001:db8:/i,                    // Documentation
  /^fec0:/i,                        // Deprecated site-local
  /^::ffff:/i,                      // IPv4-mapped
  /^2001::/,                        // Teredo (first /32)
];

/**
 * Blocked IPv4 ranges
 */
const BLOCKED_IPV4_PATTERNS = [
  /^10\./,                          // Private 10.0.0.0/8
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./,// Private 172.16.0.0/12
  /^192\.168\./,                    // Private 192.168.0.0/16
  /^127\./,                         // Loopback
  /^169\.254\./,                    // Link-local
  /^0\./,                           // 0.0.0.0/8
];

/**
 * IPv6 address validator
 */
export class IPv6Validator {
  /**
   * Validate an IP address (IPv4 or IPv6)
   */
  static validateIP(
    ipString: string,
    allowPrivate = false
  ): { valid: boolean; error?: string } {
    // Basic format check
    if (!ipString) {
      return { valid: false, error: 'Empty IP address' };
    }

    // IPv6 check
    if (ipString.includes(':')) {
      return this.validateIPv6(ipString, allowPrivate);
    }

    // IPv4 check
    return this.validateIPv4(ipString, allowPrivate);
  }

  private static validateIPv6(
    ip: string,
    allowPrivate: boolean
  ): { valid: boolean; error?: string } {
    // Basic IPv6 format validation
    const ipv6Pattern = /^([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$|^::$|^([0-9a-fA-F]{1,4}:)*:([0-9a-fA-F]{1,4}:)*[0-9a-fA-F]{1,4}$/;
    if (!ipv6Pattern.test(ip) && !ip.includes('::')) {
      return { valid: false, error: `Invalid IPv6 format: ${ip}` };
    }

    if (allowPrivate) {
      return { valid: true };
    }

    // Check blocked patterns
    for (const pattern of BLOCKED_IPV6_PATTERNS) {
      if (pattern.test(ip)) {
        return { valid: false, error: `Blocked IPv6 range: ${ip}` };
      }
    }

    return { valid: true };
  }

  private static validateIPv4(
    ip: string,
    allowPrivate: boolean
  ): { valid: boolean; error?: string } {
    // IPv4 format validation
    const parts = ip.split('.');
    if (parts.length !== 4) {
      return { valid: false, error: `Invalid IPv4 format: ${ip}` };
    }

    for (const part of parts) {
      const num = parseInt(part, 10);
      if (isNaN(num) || num < 0 || num > 255) {
        return { valid: false, error: `Invalid IPv4 octet: ${part}` };
      }
    }

    if (allowPrivate) {
      return { valid: true };
    }

    // Check blocked patterns
    for (const pattern of BLOCKED_IPV4_PATTERNS) {
      if (pattern.test(ip)) {
        return { valid: false, error: `Blocked IPv4 range: ${ip}` };
      }
    }

    return { valid: true };
  }
}

/**
 * Network security manager
 */
export class NetworkSecurityManager {
  private dnsProtection: DNSRebindingProtection | null;
  private tlsConfig: TLSConfig;
  private timeoutConfig: TimeoutConfig;
  private allowPrivateIPs: boolean;

  constructor(options: {
    enableDNSProtection?: boolean;
    tlsConfig?: TLSConfig;
    timeoutConfig?: TimeoutConfig;
    allowPrivateIPs?: boolean;
  } = {}) {
    this.dnsProtection = options.enableDNSProtection !== false
      ? new DNSRebindingProtection()
      : null;

    this.tlsConfig = options.tlsConfig || {};

    this.timeoutConfig = options.timeoutConfig || {
      connectTimeout: 10000,
      readTimeout: 30000,
      totalTimeout: 60000,
    };

    this.allowPrivateIPs = options.allowPrivateIPs || false;
  }

  /**
   * Validate a URL for network security
   */
  validateURL(url: string): { valid: boolean; error?: string } {
    try {
      const parsed = new URL(url);

      // Enforce HTTPS in production
      if (parsed.protocol !== 'https:') {
        if (!this.allowPrivateIPs) {
          return { valid: false, error: `Protocol must be HTTPS, got: ${parsed.protocol}` };
        }
      }

      const hostname = parsed.hostname;

      // Check if it's an IP address
      if (this.isIPAddress(hostname)) {
        return IPv6Validator.validateIP(hostname, this.allowPrivateIPs);
      }

      // Hostname validation
      if (!this.allowPrivateIPs) {
        // Block localhost variants
        const blockedHostnames = [
          'localhost',
          'localhost.localdomain',
          'local',
          'metadata.google.internal',
        ];
        if (blockedHostnames.includes(hostname.toLowerCase())) {
          return { valid: false, error: `Blocked hostname: ${hostname}` };
        }
      }

      return { valid: true };
    } catch (e) {
      return { valid: false, error: `Invalid URL: ${e}` };
    }
  }

  private isIPAddress(hostname: string): boolean {
    // IPv6 check
    if (hostname.includes(':')) {
      return true;
    }
    // IPv4 check
    const parts = hostname.split('.');
    if (parts.length === 4) {
      return parts.every(p => {
        const num = parseInt(p, 10);
        return !isNaN(num) && num >= 0 && num <= 255;
      });
    }
    return false;
  }

  /**
   * Get timeout for fetch operations
   */
  getTimeout(): number {
    return this.timeoutConfig.totalTimeout;
  }

  /**
   * Get TLS configuration (for logging/debugging)
   */
  getTLSConfig(): TLSConfig {
    return this.tlsConfig;
  }

  /**
   * Record DNS resolution for rebinding protection
   */
  recordDNSResolution(hostname: string, ip: string): void {
    this.dnsProtection?.recordResolution(hostname, ip);
  }

  /**
   * Validate DNS resolution hasn't changed
   */
  validateDNSResolution(hostname: string, ip: string): boolean {
    if (!this.dnsProtection) {
      return true;
    }
    return this.dnsProtection.validateResolution(hostname, ip);
  }
}

/**
 * Response integrity verifier
 */
export class ResponseIntegrityVerifier {
  private apiSecret: string;

  constructor(apiSecret: string) {
    this.apiSecret = apiSecret;
  }

  /**
   * Verify response signature
   */
  async verifySignature(
    signature: string,
    responseBody: string,
    timestamp: string
  ): Promise<boolean> {
    if (!this.apiSecret) {
      return true; // Skip if no secret
    }

    // Check timestamp freshness (5 minute window)
    const ts = parseInt(timestamp, 10);
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - ts) > 300) {
      console.warn('[DAT Security] Response timestamp outside valid range');
      return false;
    }

    // Verify signature using Web Crypto API
    try {
      const encoder = new TextEncoder();
      const bodyHash = await this.sha256(responseBody);
      const canonical = `${timestamp}\n${bodyHash}`;

      const keyData = encoder.encode(this.apiSecret);
      const messageData = encoder.encode(canonical);

      if (typeof crypto !== 'undefined' && crypto.subtle) {
        const key = await crypto.subtle.importKey(
          'raw',
          keyData,
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign']
        );

        const expectedSignature = await crypto.subtle.sign('HMAC', key, messageData);
        const expectedBase64 = this.arrayBufferToBase64(expectedSignature);

        return signature === expectedBase64;
      }

      return true; // Skip if crypto not available
    } catch {
      return false;
    }
  }

  private async sha256(message: string): Promise<string> {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const encoder = new TextEncoder();
      const data = encoder.encode(message);
      const hash = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hash))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    }
    // Fallback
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
}

// Default timeout configuration
export const DEFAULT_TIMEOUT_CONFIG: TimeoutConfig = {
  connectTimeout: 10000,
  readTimeout: 30000,
  totalTimeout: 60000,
};
