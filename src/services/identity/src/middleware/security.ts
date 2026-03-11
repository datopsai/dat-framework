// ============================================================================
// Security Middleware
// Comprehensive security measures for the DAT Platform
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { DATError, ErrorCodes } from './errorHandler.js';

// ============================================================================
// Path Traversal Protection (SECURITY FIX)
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
      throw new DATError(
        ErrorCodes.FORBIDDEN,
        'Invalid request path',
        403
      );
    }
  }

  // Block double slashes (URL normalization bypass)
  if (/\/\//.test(path) && !path.startsWith('//')) {
    throw new DATError(
      ErrorCodes.FORBIDDEN,
      'Invalid request path',
      403
    );
  }

  next();
}

// ============================================================================
// Security Headers Enhancement
// ============================================================================

/**
 * Add additional security headers not covered by Helmet
 */
export function securityHeaders(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Prevent caching of sensitive data
  if (req.path.includes('/api/v1/auth') || req.path.includes('/api/v1/agents')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }

  // Prevent MIME type sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // Prevent clickjacking
  res.setHeader('X-Frame-Options', 'DENY');

  // Enable XSS filter
  res.setHeader('X-XSS-Protection', '1; mode=block');

  // Prevent DNS prefetching
  res.setHeader('X-DNS-Prefetch-Control', 'off');

  // Download options for IE
  res.setHeader('X-Download-Options', 'noopen');

  // Disable client-side caching for API responses
  if (req.path.startsWith('/api/')) {
    res.setHeader('Surrogate-Control', 'no-store');
  }

  next();
}

// ============================================================================
// Request Sanitization
// ============================================================================

/**
 * Sanitize request parameters to prevent injection attacks
 */
export function sanitizeRequest(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Sanitize query parameters in-place (req.query is read-only in Express 5,
  // but we can mutate the object's values without reassigning)
  if (req.query && typeof req.query === 'object') {
    for (const key of Object.keys(req.query)) {
      const value = (req.query as Record<string, any>)[key];
      if (typeof value === 'string') {
        (req.query as Record<string, any>)[key] = sanitizeString(value);
      }
    }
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
function sanitizeString(value: string): string {
  // Remove null bytes
  let sanitized = value.replace(/\x00/g, '');

  // Remove potential script tags (basic XSS protection)
  sanitized = sanitized.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');

  // Remove event handlers
  sanitized = sanitized.replace(/on\w+\s*=/gi, '');

  // Limit length to prevent DoS
  if (sanitized.length > 10000) {
    sanitized = sanitized.substring(0, 10000);
  }

  return sanitized;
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
      error: {
        code: 'METHOD_NOT_ALLOWED',
        message: `HTTP method ${req.method} is not allowed`,
      },
    });
    return;
  }

  next();
}

// ============================================================================
// Session Security (httpOnly cookies)
// ============================================================================

/**
 * Session cookie configuration for secure session management
 */
export interface SecureCookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'strict' | 'lax' | 'none';
  maxAge: number;
  path: string;
  domain?: string;
}

/**
 * Get secure cookie options based on environment
 */
export function getSecureCookieOptions(): SecureCookieOptions {
  const isProduction = process.env.NODE_ENV === 'production';

  return {
    httpOnly: true,                          // Prevent JavaScript access
    secure: isProduction,                    // HTTPS only in production
    sameSite: isProduction ? 'strict' : 'lax',  // CSRF protection
    maxAge: 24 * 60 * 60 * 1000,            // 24 hours
    path: '/',
  };
}

/**
 * Set a secure session cookie
 */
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

/**
 * Clear a secure session cookie
 */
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

/**
 * Validate and extract client IP from request
 * Handles proxied requests securely
 */
export function getClientIP(req: Request): string {
  // Trust X-Forwarded-For only if behind a trusted proxy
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
// Request Size Limiting
// ============================================================================

/**
 * Validate request body size to prevent DoS attacks
 */
export function validateRequestSize(maxSizeBytes: number = 10 * 1024 * 1024) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const contentLength = req.headers['content-length'];

    if (contentLength) {
      const size = parseInt(contentLength, 10);
      if (size > maxSizeBytes) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          `Request body too large. Maximum size is ${maxSizeBytes / 1024 / 1024}MB`,
          413
        );
      }
    }

    next();
  };
}

// ============================================================================
// Export all security middleware
// ============================================================================

export const securityMiddleware = {
  pathTraversalProtection,
  securityHeaders,
  sanitizeRequest,
  blockDangerousMethods,
  validateRequestSize,
  getSecureCookieOptions,
  setSecureSessionCookie,
  clearSecureSessionCookie,
  getClientIP,
};
