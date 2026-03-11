"""
DAT SDK Exceptions

Custom exceptions for the DAT Platform SDK.
"""

from typing import Optional, Dict, Any, List


class DATError(Exception):
    """Base exception for all DAT SDK errors."""

    def __init__(
        self,
        message: str,
        status_code: Optional[int] = None,
        response: Optional[Dict[str, Any]] = None,
    ):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.response = response

    def __str__(self) -> str:
        if self.status_code:
            return f"[{self.status_code}] {self.message}"
        return self.message


class AuthenticationError(DATError):
    """Raised when authentication fails (401)."""

    def __init__(self, message: str = "Authentication failed", **kwargs):
        super().__init__(message, status_code=401, **kwargs)


class AuthorizationError(DATError):
    """Raised when authorization is denied (403)."""

    def __init__(self, message: str = "Authorization denied", **kwargs):
        super().__init__(message, status_code=403, **kwargs)


class NotFoundError(DATError):
    """Raised when a resource is not found (404)."""

    def __init__(self, message: str = "Resource not found", **kwargs):
        super().__init__(message, status_code=404, **kwargs)


class ValidationError(DATError):
    """Raised when request validation fails (400/422)."""

    def __init__(
        self,
        message: str = "Validation failed",
        errors: Optional[list] = None,
        **kwargs,
    ):
        super().__init__(message, status_code=400, **kwargs)
        self.errors = errors or []


class RateLimitError(DATError):
    """Raised when rate limit is exceeded (429)."""

    def __init__(
        self,
        message: str = "Rate limit exceeded",
        retry_after: Optional[int] = None,
        **kwargs,
    ):
        super().__init__(message, status_code=429, **kwargs)
        self.retry_after = retry_after


class ServerError(DATError):
    """Raised when a server error occurs (5xx)."""

    def __init__(self, message: str = "Server error", **kwargs):
        super().__init__(message, status_code=500, **kwargs)


class ConnectionError(DATError):
    """Raised when connection to DAT Platform fails."""

    def __init__(self, message: str = "Connection failed", **kwargs):
        super().__init__(message, **kwargs)


class TimeoutError(DATError):
    """Raised when a request times out."""

    def __init__(self, message: str = "Request timed out", **kwargs):
        super().__init__(message, **kwargs)


class AgentFrozenError(DATError):
    """Raised when agent is frozen or blacklisted by platform admin."""

    def __init__(self, state: str):
        self.state = state
        super().__init__(f"Agent is {state} — all operations halted", status_code=403)
