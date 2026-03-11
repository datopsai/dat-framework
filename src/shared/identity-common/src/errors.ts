// ============================================================================
// Shared Error Handling for identity-derived services
// ============================================================================

import { Request, Response, NextFunction } from 'express';

// ============================================================================
// Custom Error Class
// ============================================================================

export class DATError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode: number = 500,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'DATError';
  }
}

// ============================================================================
// Error Codes
// ============================================================================

export const ErrorCodes = {
  // Identity Errors
  AGENT_NOT_FOUND: 'AGENT_NOT_FOUND',
  AGENT_ALREADY_EXISTS: 'AGENT_ALREADY_EXISTS',
  ORGANIZATION_NOT_FOUND: 'ORGANIZATION_NOT_FOUND',
  ORGANIZATION_ALREADY_EXISTS: 'ORGANIZATION_ALREADY_EXISTS',
  INVALID_DID: 'INVALID_DID',
  DID_RESOLUTION_FAILED: 'DID_RESOLUTION_FAILED',

  // Authentication Errors
  INVALID_API_KEY: 'INVALID_API_KEY',
  API_KEY_EXPIRED: 'API_KEY_EXPIRED',
  API_KEY_REVOKED: 'API_KEY_REVOKED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  SESSION_REPLACED: 'SESSION_REPLACED',
  TOTP_REQUIRED: 'TOTP_REQUIRED',
  TOTP_INVALID: 'TOTP_INVALID',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',

  // Verification Errors
  VERIFICATION_PENDING: 'VERIFICATION_PENDING',
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  ATTESTATION_INVALID: 'ATTESTATION_INVALID',
  ATTESTATION_EXPIRED: 'ATTESTATION_EXPIRED',

  // Validation Errors
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_REQUEST: 'INVALID_REQUEST',

  // General Errors
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
} as const;

// ============================================================================
// Error Handler Factory
// ============================================================================

export function createErrorHandler(logger: { error: (...args: any[]) => void }) {
  return function errorHandler(
    err: Error,
    req: Request,
    res: Response,
    _next: NextFunction
  ): void {
    logger.error('Error occurred:', {
      error: err.message,
      stack: err.stack,
      path: req.path,
      method: req.method,
    });

    // Handle DAT Errors
    if (err instanceof DATError) {
      res.status(err.statusCode).json({
        success: false,
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
        },
      });
      return;
    }

    // Handle Zod Validation Errors
    if (err.name === 'ZodError') {
      const zodError = err as any;
      res.status(400).json({
        success: false,
        error: {
          code: ErrorCodes.VALIDATION_ERROR,
          message: 'Validation failed',
          details: {
            errors: zodError.errors?.map((e: any) => ({
              path: e.path.join('.'),
              message: e.message,
            })),
          },
        },
      });
      return;
    }

    // Handle Prisma Errors
    if (err.name === 'PrismaClientKnownRequestError') {
      const prismaError = err as { code?: string; meta?: Record<string, unknown> };

      if (prismaError.code === 'P2002') {
        res.status(409).json({
          success: false,
          error: {
            code: 'DUPLICATE_ENTRY',
            message: 'A record with this identifier already exists',
            details: prismaError.meta,
          },
        });
        return;
      }

      if (prismaError.code === 'P2025') {
        res.status(404).json({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Record not found',
          },
        });
        return;
      }
    }

    // Default error response
    res.status(500).json({
      success: false,
      error: {
        code: ErrorCodes.INTERNAL_ERROR,
        message: process.env.NODE_ENV === 'production'
          ? 'An unexpected error occurred'
          : err.message,
      },
    });
  };
}

// ============================================================================
// Not Found Handler
// ============================================================================

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.path} not found`,
    },
  });
}
