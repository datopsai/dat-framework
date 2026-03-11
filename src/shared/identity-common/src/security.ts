// ============================================================================
// Shared Security Middleware for identity-derived services
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { DATError, ErrorCodes } from './errors.js';

// ============================================================================
// Path Traversal Protection
// ============================================================================

export function pathTraversalProtection(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const path = req.path;
  const url = req.originalUrl;

  const dangerousPatterns = [
    /\.\./,
    /\.\.%2f/i,
    /\.\.%5c/i,
    /%2e%2e/i,
    /%252e%252e/i,
    /\.\.\\/,
    /\.\.%00/,
    /%00/,
    /\x00/,
    /etc\/passwd/i,
    /proc\/self/i,
    /windows\/system32/i,
    /boot\.ini/i,
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(path) || pattern.test(url) || pattern.test(decodeURIComponent(url))) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Invalid request path', 403);
    }
  }

  if (/\/\//.test(path) && !path.startsWith('//')) {
    throw new DATError(ErrorCodes.FORBIDDEN, 'Invalid request path', 403);
  }

  next();
}

// ============================================================================
// Security Headers
// ============================================================================

export function securityHeaders(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (req.path.includes('/api/v1/auth') || req.path.includes('/api/v1/agents')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Download-Options', 'noopen');

  if (req.path.startsWith('/api/')) {
    res.setHeader('Surrogate-Control', 'no-store');
  }

  next();
}

// ============================================================================
// Request Sanitization
// ============================================================================

function sanitizeString(value: string): string {
  let sanitized = value.replace(/\x00/g, '');
  sanitized = sanitized.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  sanitized = sanitized.replace(/on\w+\s*=/gi, '');
  if (sanitized.length > 10000) {
    sanitized = sanitized.substring(0, 10000);
  }
  return sanitized;
}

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

  if (req.params) {
    for (const [key, value] of Object.entries(req.params)) {
      if (typeof value === 'string') {
        req.params[key] = sanitizeString(value);
      }
    }
  }

  next();
}

// ============================================================================
// HTTP Method Validation
// ============================================================================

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

export interface SecureCookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'strict' | 'lax' | 'none';
  maxAge: number;
  path: string;
  domain?: string;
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

export function clearSecureSessionCookie(res: Response, name: string): void {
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
// Request Size Limiting
// ============================================================================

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
