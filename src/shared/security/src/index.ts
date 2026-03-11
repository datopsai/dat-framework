// ============================================================================
// DAT Shared Security Module
// Common security utilities for all services
// ============================================================================

import { Request, Response, NextFunction } from 'express';

// ============================================================================
// Path Traversal Protection
// ============================================================================

/**
 * Block path traversal attacks by detecting malicious path patterns
 */
export function pathTraversalProtection(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const path = req.path;
  const url = req.originalUrl;

  // Patterns that indicate path traversal attempts
  const dangerousPatterns = [
    /\.\./,                          // Basic path traversal
    /\.\.%2f/i,                      // URL-encoded ../
    /\.\.%5c/i,                      // URL-encoded ..\
    /%2e%2e/i,                       // Double URL-encoded ..
    /%252e%252e/i,                   // Triple URL-encoded ..
    /\.\.\\/,                        // Backslash traversal
    /\.\.%00/,                       // Null byte injection
    /%00/,                           // Null byte
    /\x00/,                          // Null character
    /etc\/passwd/i,                  // Common target
    /proc\/self/i,                   // Linux proc
    /windows\/system32/i,            // Windows target
    /boot\.ini/i,                    // Windows boot
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(path) || pattern.test(url) || pattern.test(decodeURIComponent(url))) {
      res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Invalid request path' },
      });
      return;
    }
  }

  next();
}

// ============================================================================
// Security Headers
// ============================================================================

/**
 * Add additional security headers
 */
export function securityHeaders(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Prevent caching of API responses
  if (req.path.startsWith('/api/') || req.path.startsWith('/gateway/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }

  // Additional security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Download-Options', 'noopen');

  next();
}

// ============================================================================
// HTTP Method Validation
// ============================================================================

/**
 * Block dangerous HTTP methods
 */
export function blockDangerousMethods(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const dangerousMethods = ['TRACE', 'TRACK', 'CONNECT'];

  if (dangerousMethods.includes(req.method.toUpperCase())) {
    res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: `HTTP method ${req.method} is not allowed` },
    });
    return;
  }

  next();
}

// ============================================================================
// Request Sanitization
// ============================================================================

/**
 * Sanitize request parameters
 */
export function sanitizeRequest(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Sanitize query parameters (req.query is read-only in Express 5)
  if (req.query && Object.keys(req.query).length > 0) {
    const sanitizedQuery: Record<string, any> = {};
    for (const [key, value] of Object.entries(req.query)) {
      sanitizedQuery[key] = typeof value === 'string' ? sanitizeString(value) : value;
    }
    req.query = sanitizedQuery;
  }

  // Sanitize path parameters
  if (req.params) {
    for (const [key, value] of Object.entries(req.params)) {
      if (typeof value === 'string') {
        req.params[key] = sanitizeString(value);
      }
    }
  }

  next();
}

/**
 * Sanitize a string value
 */
export function sanitizeString(value: string): string {
  let sanitized = value.replace(/\x00/g, '');
  sanitized = sanitized.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  sanitized = sanitized.replace(/on\w+\s*=/gi, '');

  if (sanitized.length > 10000) {
    sanitized = sanitized.substring(0, 10000);
  }

  return sanitized;
}

// ============================================================================
// Secure Cookie Configuration
// ============================================================================

export interface SecureCookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'strict' | 'lax' | 'none';
  maxAge: number;
  path: string;
}

export function getSecureCookieOptions(): SecureCookieOptions {
  const isProduction = process.env.NODE_ENV === 'production';

  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'strict' : 'lax',
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  };
}

export function setSecureSessionCookie(
  res: Response,
  name: string,
  value: string,
  options?: Partial<SecureCookieOptions>
): void {
  const defaultOptions = getSecureCookieOptions();
  const cookieOptions = { ...defaultOptions, ...options };
  res.cookie(name, value, cookieOptions);
}

export function clearSecureSessionCookie(
  res: Response,
  name: string
): void {
  res.clearCookie(name, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: process.env.NODE_ENV === 'production' ? 'strict' : 'lax',
    path: '/',
  });
}

// ============================================================================
// IP Validation
// ============================================================================

export function getClientIP(req: Request): string {
  const trustProxy = process.env.TRUST_PROXY === 'true';

  if (trustProxy) {
    const forwardedFor = req.headers['x-forwarded-for'];
    if (forwardedFor) {
      const ips = Array.isArray(forwardedFor)
        ? forwardedFor[0]
        : forwardedFor.split(',')[0];
      return ips?.trim() || req.ip || 'unknown';
    }

    const realIP = req.headers['x-real-ip'];
    if (realIP && typeof realIP === 'string') {
      return realIP.trim();
    }
  }

  return req.ip || 'unknown';
}

// ============================================================================
// SSRF Protection
// ============================================================================

const BLOCKED_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^localhost$/i,
  /^.*\.local$/i,
  /^.*\.internal$/i,
  /^\[::1\]/,
  /^\[fe80:/i,
  /^\[fc/i,
  /^\[fd/i,
];

const BLOCKED_HOSTNAMES = ['kubernetes', 'docker', 'metadata', 'consul', 'vault'];

export function validateURL(url: string, allowLocalhost = false): { valid: boolean; error?: string } {
  try {
    const parsed = new URL(url);

    // Check scheme
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { valid: false, error: 'Only HTTP/HTTPS URLs are allowed' };
    }

    // Check for blocked hosts
    const hostname = parsed.hostname;

    if (!allowLocalhost) {
      for (const pattern of BLOCKED_IP_PATTERNS) {
        if (pattern.test(hostname)) {
          return { valid: false, error: 'Internal/private addresses are not allowed' };
        }
      }

      if (BLOCKED_HOSTNAMES.some(h => hostname.includes(h))) {
        return { valid: false, error: 'This hostname is not allowed' };
      }
    }

    return { valid: true };
  } catch {
    return { valid: false, error: 'Invalid URL format' };
  }
}

// ============================================================================
// Combined Security Middleware
// ============================================================================

// ============================================================================
// ZK Proof Header Validation
// ============================================================================

/**
 * Validate ZK proof headers in incoming requests.
 * If present, ensures required fields are provided.
 */
export function validateZKProofHeaders(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const zkProof = req.headers['x-dat-zk-proof'];
  if (!zkProof) {
    next();
    return;
  }

  const zkCircuit = req.headers['x-dat-zk-circuit'];
  const zkPublicSignals = req.headers['x-dat-zk-public-signals'];

  if (!zkCircuit) {
    res.status(400).json({
      success: false,
      error: { code: 'INVALID_ZK_HEADERS', message: 'X-DAT-ZK-Circuit header required when X-DAT-ZK-Proof is present' },
    });
    return;
  }

  if (!zkPublicSignals) {
    res.status(400).json({
      success: false,
      error: { code: 'INVALID_ZK_HEADERS', message: 'X-DAT-ZK-Public-Signals header required when X-DAT-ZK-Proof is present' },
    });
    return;
  }

  // Validate proof is valid JSON
  if (typeof zkProof === 'string') {
    try {
      JSON.parse(zkProof);
    } catch {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_ZK_HEADERS', message: 'X-DAT-ZK-Proof must be valid JSON' },
      });
      return;
    }
  }

  next();
}

// ============================================================================
// TEE Attestation Header Validation
// ============================================================================

/**
 * Validate TEE attestation headers in incoming requests.
 * If present, ensures attestation ID format is valid.
 */
export function validateTEEHeaders(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const teeAttestationId = req.headers['x-dat-tee-attestation-id'];
  if (!teeAttestationId) {
    next();
    return;
  }

  if (typeof teeAttestationId !== 'string' || teeAttestationId.length === 0 || teeAttestationId.length > 128) {
    res.status(400).json({
      success: false,
      error: { code: 'INVALID_TEE_HEADERS', message: 'X-DAT-TEE-Attestation-ID must be a non-empty string (max 128 chars)' },
    });
    return;
  }

  next();
}

// ============================================================================
// Combined Security Middleware
// ============================================================================

export const securityMiddleware = {
  pathTraversalProtection,
  securityHeaders,
  sanitizeRequest,
  blockDangerousMethods,
  getSecureCookieOptions,
  setSecureSessionCookie,
  clearSecureSessionCookie,
  getClientIP,
  validateURL,
  sanitizeString,
  validateZKProofHeaders,
  validateTEEHeaders,
};

export default securityMiddleware;
