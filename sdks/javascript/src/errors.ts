/**
 * DAT SDK Error Classes
 */

/**
 * Base error class for all DAT SDK errors
 */
export class DATError extends Error {
  public readonly statusCode: number | undefined;
  public readonly response: Record<string, unknown> | undefined;

  constructor(
    message: string,
    statusCode?: number,
    response?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'DATError';
    this.statusCode = statusCode;
    this.response = response;

    // Maintains proper stack trace for where error was thrown
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, DATError);
    }
  }

  override toString(): string {
    if (this.statusCode) {
      return `[${this.statusCode}] ${this.message}`;
    }
    return this.message;
  }
}

/**
 * Raised when authentication fails (401)
 */
export class AuthenticationError extends DATError {
  constructor(
    message: string = 'Authentication failed',
    response?: Record<string, unknown>
  ) {
    super(message, 401, response);
    this.name = 'AuthenticationError';
  }
}

/**
 * Raised when authorization is denied (403)
 */
export class AuthorizationError extends DATError {
  constructor(
    message: string = 'Authorization denied',
    response?: Record<string, unknown>
  ) {
    super(message, 403, response);
    this.name = 'AuthorizationError';
  }
}

/**
 * Raised when a resource is not found (404)
 */
export class NotFoundError extends DATError {
  constructor(
    message: string = 'Resource not found',
    response?: Record<string, unknown>
  ) {
    super(message, 404, response);
    this.name = 'NotFoundError';
  }
}

/**
 * Raised when request validation fails (400/422)
 */
export class ValidationError extends DATError {
  public readonly errors: Array<{
    field?: string;
    message: string;
    code?: string;
  }>;

  constructor(
    message: string = 'Validation failed',
    errors: Array<{ field?: string; message: string; code?: string }> = [],
    response?: Record<string, unknown>
  ) {
    super(message, 400, response);
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

/**
 * Raised when rate limit is exceeded (429)
 */
export class RateLimitError extends DATError {
  public readonly retryAfter: number | undefined;

  constructor(
    message: string = 'Rate limit exceeded',
    retryAfter?: number,
    response?: Record<string, unknown>
  ) {
    super(message, 429, response);
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

/**
 * Raised when a server error occurs (5xx)
 */
export class ServerError extends DATError {
  constructor(
    message: string = 'Server error',
    statusCode: number = 500,
    response?: Record<string, unknown>
  ) {
    super(message, statusCode, response);
    this.name = 'ServerError';
  }
}

/**
 * Raised when connection to DAT Platform fails
 */
export class ConnectionError extends DATError {
  constructor(
    message: string = 'Connection failed',
    response?: Record<string, unknown>
  ) {
    super(message, undefined, response);
    this.name = 'ConnectionError';
  }
}

/**
 * Raised when a request times out
 */
export class TimeoutError extends DATError {
  constructor(
    message: string = 'Request timed out',
    response?: Record<string, unknown>
  ) {
    super(message, undefined, response);
    this.name = 'TimeoutError';
  }
}

/**
 * Raised when agent is frozen or blacklisted by platform admin.
 * Thrown by heartbeat() when investigationState is 'frozen' or 'blacklisted'.
 */
export class AgentFrozenError extends DATError {
  public readonly state: string;

  constructor(state: string) {
    super(`Agent is ${state} — all operations halted`, 403);
    this.name = 'AgentFrozenError';
    this.state = state;
  }
}

/**
 * Parse an error response and throw the appropriate error
 */
export function handleErrorResponse(
  statusCode: number,
  response: Record<string, unknown>
): never {
  const message =
    (response['message'] as string) ||
    (response['error'] as string) ||
    'Unknown error';

  switch (statusCode) {
    case 401:
      throw new AuthenticationError(message, response);
    case 403:
      throw new AuthorizationError(message, response);
    case 404:
      throw new NotFoundError(message, response);
    case 400:
    case 422:
      throw new ValidationError(
        message,
        (response['errors'] as Array<{ field?: string; message: string }>) || [],
        response
      );
    case 429:
      throw new RateLimitError(
        message,
        response['retryAfter'] as number | undefined,
        response
      );
    default:
      if (statusCode >= 500) {
        throw new ServerError(message, statusCode, response);
      }
      throw new DATError(message, statusCode, response);
  }
}
