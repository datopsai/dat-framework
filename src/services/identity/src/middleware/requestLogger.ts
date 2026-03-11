// ============================================================================
// Request Logger Middleware
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { logger } from '../index.js';

// ============================================================================
// Sensitive Data Patterns (SECURITY FIX)
// ============================================================================

// List of sensitive field names that should never be logged
const SENSITIVE_FIELDS = [
  'password',
  'passwordHash',
  'apiKey',
  'api_key',
  'apikey',
  'secret',
  'token',
  'authorization',
  'auth',
  'credential',
  'credit_card',
  'creditCard',
  'card_number',
  'cardNumber',
  'cvv',
  'ssn',
  'social_security',
  'socialSecurity',
  'private_key',
  'privateKey',
  'secret_key',
  'secretKey',
];

// List of sensitive query parameter names
const SENSITIVE_QUERY_PARAMS = [
  'apiKey',
  'api_key',
  'token',
  'access_token',
  'refresh_token',
  'password',
  'secret',
];

/**
 * Sanitize an object by redacting sensitive fields
 */
function sanitizeObject(obj: any, depth: number = 0): any {
  // Prevent deep recursion attacks
  if (depth > 5) return '[MAX_DEPTH_EXCEEDED]';

  if (obj === null || obj === undefined) return obj;

  if (typeof obj === 'string') {
    // Check if it looks like an API key
    if (obj.startsWith('dat_') || obj.startsWith('Bearer ')) {
      return '[REDACTED]';
    }
    return obj;
  }

  if (typeof obj !== 'object') return obj;

  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeObject(item, depth + 1));
  }

  const sanitized: any = {};
  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();

    // Check if this is a sensitive field
    if (SENSITIVE_FIELDS.some((field) => lowerKey.includes(field.toLowerCase()))) {
      sanitized[key] = '[REDACTED]';
    } else if (typeof value === 'object' && value !== null) {
      sanitized[key] = sanitizeObject(value, depth + 1);
    } else if (typeof value === 'string' && (value.startsWith('dat_') || value.startsWith('Bearer '))) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

/**
 * Sanitize query parameters
 */
function sanitizeQuery(query: any): any {
  if (!query || typeof query !== 'object') return query;

  const sanitized: any = {};
  for (const [key, value] of Object.entries(query)) {
    if (SENSITIVE_QUERY_PARAMS.some((param) => key.toLowerCase() === param.toLowerCase())) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

/**
 * Sanitize authorization header
 */
function sanitizeAuthHeader(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;

  if (authHeader.startsWith('Bearer ')) {
    // Show only first 8 chars of the token
    const token = authHeader.substring(7);
    if (token.length > 8) {
      return `Bearer ${token.substring(0, 8)}...`;
    }
  }

  return '[REDACTED]';
}

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  const requestId = `req_${Date.now()}_${Math.random().toString(36).substring(7)}`;

  // Add request ID for correlation
  res.setHeader('X-Request-ID', requestId);

  // SECURITY FIX: Sanitize logged data
  logger.info('Incoming request', {
    requestId,
    method: req.method,
    path: req.path,
    query: sanitizeQuery(req.query),
    ip: req.ip,
    userAgent: req.get('user-agent'),
    agentDid: req.get('X-DAT-Agent-DID'),
    // Don't log full auth header, only indicate presence
    hasAuth: !!req.get('Authorization'),
  });

  // Log response
  res.on('finish', () => {
    const duration = Date.now() - start;
    const logLevel = res.statusCode >= 400 ? 'warn' : 'info';

    logger[logLevel]('Request completed', {
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration: `${duration}ms`,
      // Only log content length for non-error responses
      ...(res.statusCode < 400 && { contentLength: res.get('Content-Length') }),
    });
  });

  next();
}

// Export sanitization functions for use elsewhere
export { sanitizeObject, sanitizeQuery };
