// ============================================================================
// DAT Agent SDK - Error Classes
// ============================================================================

/**
 * Base error class for all DAT SDK errors
 */
export class DATError extends Error {
  public readonly code: string;
  public readonly statusCode?: number;
  public readonly details?: Record<string, unknown>;
  public readonly requestId?: string;

  constructor(
    message: string,
    code: string,
    options?: {
      statusCode?: number;
      details?: Record<string, unknown>;
      requestId?: string;
      cause?: Error;
    }
  ) {
    super(message, { cause: options?.cause });
    this.name = 'DATError';
    this.code = code;
    this.statusCode = options?.statusCode;
    this.details = options?.details;
    this.requestId = options?.requestId;

    // Maintain proper stack trace in V8 environments
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      message: this.message,
      code: this.code,
      statusCode: this.statusCode,
      details: this.details,
      requestId: this.requestId,
    };
  }
}

/**
 * Authentication error - thrown when agent identity verification fails
 */
export class AuthenticationError extends DATError {
  constructor(
    message: string,
    options?: {
      details?: Record<string, unknown>;
      requestId?: string;
      cause?: Error;
    }
  ) {
    super(message, 'AUTHENTICATION_FAILED', {
      statusCode: 401,
      ...options,
    });
    this.name = 'AuthenticationError';
  }
}

/**
 * Authorization error - thrown when agent lacks permission for an action
 */
export class AuthorizationError extends DATError {
  public readonly requiredScopes?: string[];
  public readonly riskScore?: number;

  constructor(
    message: string,
    options?: {
      details?: Record<string, unknown>;
      requestId?: string;
      requiredScopes?: string[];
      riskScore?: number;
      cause?: Error;
    }
  ) {
    super(message, 'AUTHORIZATION_DENIED', {
      statusCode: 403,
      details: options?.details,
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.name = 'AuthorizationError';
    this.requiredScopes = options?.requiredScopes;
    this.riskScore = options?.riskScore;
  }
}

/**
 * Network error - thrown when communication with DAT API fails
 */
export class NetworkError extends DATError {
  public readonly retryable: boolean;

  constructor(
    message: string,
    options?: {
      statusCode?: number;
      details?: Record<string, unknown>;
      requestId?: string;
      retryable?: boolean;
      cause?: Error;
    }
  ) {
    super(message, 'NETWORK_ERROR', {
      statusCode: options?.statusCode ?? 0,
      details: options?.details,
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.name = 'NetworkError';
    this.retryable = options?.retryable ?? true;
  }
}

/**
 * Validation error - thrown when request data is invalid
 */
export class ValidationError extends DATError {
  public readonly fieldErrors?: Record<string, string[]>;

  constructor(
    message: string,
    options?: {
      fieldErrors?: Record<string, string[]>;
      details?: Record<string, unknown>;
      requestId?: string;
      cause?: Error;
    }
  ) {
    super(message, 'VALIDATION_ERROR', {
      statusCode: 400,
      details: options?.details,
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.name = 'ValidationError';
    this.fieldErrors = options?.fieldErrors;
  }
}

/**
 * Rate limit error - thrown when too many requests are made
 */
export class RateLimitError extends DATError {
  public readonly retryAfter?: number;

  constructor(
    message: string,
    options?: {
      retryAfter?: number;
      details?: Record<string, unknown>;
      requestId?: string;
      cause?: Error;
    }
  ) {
    super(message, 'RATE_LIMITED', {
      statusCode: 429,
      details: options?.details,
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.name = 'RateLimitError';
    this.retryAfter = options?.retryAfter;
  }
}

/**
 * Binding error - thrown when there's an issue with human-agent binding
 */
export class BindingError extends DATError {
  public readonly bindingId?: string;

  constructor(
    message: string,
    options?: {
      bindingId?: string;
      details?: Record<string, unknown>;
      requestId?: string;
      cause?: Error;
    }
  ) {
    super(message, 'BINDING_ERROR', {
      statusCode: 400,
      details: options?.details,
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.name = 'BindingError';
    this.bindingId = options?.bindingId;
  }
}

/**
 * Kill switch error - thrown when agent has been terminated
 */
export class KillSwitchError extends DATError {
  public readonly killedAt?: Date;
  public readonly reason?: string;

  constructor(
    message: string,
    options?: {
      killedAt?: Date;
      reason?: string;
      details?: Record<string, unknown>;
      requestId?: string;
      cause?: Error;
    }
  ) {
    super(message, 'KILL_SWITCH_ACTIVE', {
      statusCode: 403,
      details: options?.details,
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.name = 'KillSwitchError';
    this.killedAt = options?.killedAt;
    this.reason = options?.reason;
  }
}

/**
 * Signature error - thrown when cryptographic operations fail
 */
export class SignatureError extends DATError {
  constructor(
    message: string,
    options?: {
      details?: Record<string, unknown>;
      requestId?: string;
      cause?: Error;
    }
  ) {
    super(message, 'SIGNATURE_ERROR', {
      statusCode: 400,
      details: options?.details,
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.name = 'SignatureError';
  }
}

/**
 * Create appropriate error from HTTP response
 */
export function createErrorFromResponse(
  statusCode: number,
  body: { code?: string; message?: string; details?: Record<string, unknown> },
  requestId?: string
): DATError {
  const message = body.message ?? 'Unknown error';

  switch (statusCode) {
    case 400:
      return new ValidationError(message, { details: body.details, requestId });
    case 401:
      return new AuthenticationError(message, { details: body.details, requestId });
    case 403:
      if (body.code === 'KILL_SWITCH_ACTIVE') {
        return new KillSwitchError(message, { details: body.details, requestId });
      }
      return new AuthorizationError(message, { details: body.details, requestId });
    case 429:
      return new RateLimitError(message, { details: body.details, requestId });
    default:
      return new DATError(message, body.code ?? 'UNKNOWN_ERROR', {
        statusCode,
        details: body.details,
        requestId,
      });
  }
}
