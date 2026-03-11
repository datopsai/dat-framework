"""
DAT SDK Security Module

Industry-standard security implementations for secure API communication.
"""

import base64
import hashlib
import hmac
import os
import re
import secrets
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse
import logging

# Configure security logger - NO sensitive data in logs
security_logger = logging.getLogger("dat.security")


class SecurityError(Exception):
    """Raised when a security validation fails."""
    pass


class SecureCredentials:
    """
    Secure credential management.

    - Credentials stored with minimal exposure
    - Memory cleared when no longer needed
    - No logging of sensitive values
    """

    # Patterns that should never appear in logs or error messages
    SENSITIVE_PATTERNS = [
        r'api[_-]?key',
        r'secret',
        r'password',
        r'token',
        r'credential',
        r'auth',
        r'bearer',
    ]

    def __init__(self, api_key: Optional[str] = None, api_secret: Optional[str] = None):
        """
        Initialize secure credentials.

        Args:
            api_key: API key (can also use DAT_API_KEY env var)
            api_secret: API secret for HMAC signing (can also use DAT_API_SECRET env var)
        """
        # Prefer environment variables over direct passing
        self._api_key = api_key or os.environ.get("DAT_API_KEY", "")
        self._api_secret = api_secret or os.environ.get("DAT_API_SECRET", "")
        self._key_hash = self._hash_for_logging(self._api_key) if self._api_key else None

    def _hash_for_logging(self, value: str) -> str:
        """Create a safe hash for logging (not the actual value)."""
        if not value:
            return "empty"
        return hashlib.sha256(value.encode()).hexdigest()[:8]

    @property
    def api_key(self) -> str:
        """Get API key."""
        return self._api_key

    @property
    def api_secret(self) -> str:
        """Get API secret."""
        return self._api_secret

    @property
    def has_signing_capability(self) -> bool:
        """Check if HMAC signing is available."""
        return bool(self._api_secret)

    def rotate(self, new_api_key: str, new_api_secret: Optional[str] = None):
        """
        Rotate credentials securely.

        Args:
            new_api_key: New API key
            new_api_secret: New API secret (optional)
        """
        old_hash = self._key_hash
        self._api_key = new_api_key
        if new_api_secret:
            self._api_secret = new_api_secret
        self._key_hash = self._hash_for_logging(new_api_key)
        security_logger.info(f"Credentials rotated: {old_hash} -> {self._key_hash}")

    def clear(self):
        """Clear credentials from memory."""
        self._api_key = ""
        self._api_secret = ""
        self._key_hash = None
        security_logger.info("Credentials cleared from memory")

    @classmethod
    def sanitize_for_logging(cls, data: Any) -> Any:
        """
        Sanitize data for safe logging - removes sensitive values.

        Args:
            data: Data to sanitize

        Returns:
            Sanitized data safe for logging
        """
        if isinstance(data, dict):
            sanitized = {}
            for key, value in data.items():
                key_lower = key.lower()
                is_sensitive = any(
                    re.search(pattern, key_lower)
                    for pattern in cls.SENSITIVE_PATTERNS
                )
                if is_sensitive:
                    sanitized[key] = "[REDACTED]"
                else:
                    sanitized[key] = cls.sanitize_for_logging(value)
            return sanitized
        elif isinstance(data, list):
            return [cls.sanitize_for_logging(item) for item in data]
        elif isinstance(data, str):
            # Check if string looks like a token/key
            if len(data) > 20 and re.match(r'^[A-Za-z0-9+/=_-]+$', data):
                return "[REDACTED]"
            return data
        return data


class RequestSigner:
    """
    HMAC-SHA256 request signing for API authentication.

    Implements industry-standard request signing:
    - Timestamp to prevent replay attacks
    - Nonce for request uniqueness
    - HMAC-SHA256 signature
    """

    # Maximum age of a signed request (5 minutes)
    MAX_REQUEST_AGE_SECONDS = 300

    # Nonce length
    NONCE_LENGTH = 32

    def __init__(self, credentials: SecureCredentials):
        """
        Initialize request signer.

        Args:
            credentials: Secure credentials instance
        """
        self._credentials = credentials
        self._used_nonces: Dict[str, float] = {}
        self._nonce_cleanup_threshold = 1000

    def sign_request(
        self,
        method: str,
        endpoint: str,
        body: Optional[str] = None,
        timestamp: Optional[int] = None,
    ) -> Dict[str, str]:
        """
        Sign a request and return authentication headers.

        Args:
            method: HTTP method
            endpoint: API endpoint
            body: Request body (JSON string)
            timestamp: Unix timestamp (defaults to now)

        Returns:
            Dict of headers to include in request
        """
        if not self._credentials.has_signing_capability:
            # Fall back to simple API key auth
            return {"X-API-Key": self._credentials.api_key}

        timestamp = timestamp or int(time.time())
        nonce = secrets.token_hex(self.NONCE_LENGTH // 2)

        # Build canonical request string
        canonical_request = self._build_canonical_request(
            method, endpoint, body, timestamp, nonce
        )

        # Generate HMAC-SHA256 signature
        signature = self._generate_signature(canonical_request)

        return {
            "X-API-Key": self._credentials.api_key,
            "X-DAT-Timestamp": str(timestamp),
            "X-DAT-Nonce": nonce,
            "X-DAT-Signature": signature,
        }

    def _build_canonical_request(
        self,
        method: str,
        endpoint: str,
        body: Optional[str],
        timestamp: int,
        nonce: str,
    ) -> str:
        """Build canonical request string for signing."""
        body_hash = hashlib.sha256((body or "").encode()).hexdigest()

        return "\n".join([
            method.upper(),
            endpoint,
            str(timestamp),
            nonce,
            body_hash,
        ])

    def _generate_signature(self, canonical_request: str) -> str:
        """Generate HMAC-SHA256 signature."""
        signature = hmac.new(
            self._credentials.api_secret.encode(),
            canonical_request.encode(),
            hashlib.sha256
        ).digest()
        return base64.b64encode(signature).decode()

    def verify_response_signature(
        self,
        signature: str,
        response_body: str,
        timestamp: str,
    ) -> bool:
        """
        Verify a response signature from the server.

        Args:
            signature: Response signature header
            response_body: Response body
            timestamp: Response timestamp header

        Returns:
            True if signature is valid
        """
        if not self._credentials.has_signing_capability:
            return True  # Skip verification if no secret

        # Check timestamp freshness
        try:
            ts = int(timestamp)
            if abs(time.time() - ts) > self.MAX_REQUEST_AGE_SECONDS:
                security_logger.warning("Response timestamp outside valid range")
                return False
        except ValueError:
            return False

        # Verify signature
        canonical = f"{timestamp}\n{hashlib.sha256(response_body.encode()).hexdigest()}"
        expected = base64.b64encode(
            hmac.new(
                self._credentials.api_secret.encode(),
                canonical.encode(),
                hashlib.sha256
            ).digest()
        ).decode()

        return hmac.compare_digest(signature, expected)

    def _cleanup_old_nonces(self):
        """Remove expired nonces to prevent memory growth."""
        if len(self._used_nonces) < self._nonce_cleanup_threshold:
            return

        current_time = time.time()
        cutoff = current_time - self.MAX_REQUEST_AGE_SECONDS
        self._used_nonces = {
            nonce: ts
            for nonce, ts in self._used_nonces.items()
            if ts > cutoff
        }


class URLValidator:
    """
    URL validation for security.

    Prevents SSRF and ensures HTTPS in production.
    """

    # Allowed schemes
    ALLOWED_SCHEMES = {"https"}
    DEVELOPMENT_SCHEMES = {"http", "https"}

    # Blocked hosts (internal networks)
    BLOCKED_HOSTS = {
        "localhost",
        "127.0.0.1",
        "0.0.0.0",
        "::1",
        "metadata.google.internal",
        "169.254.169.254",  # AWS metadata
    }

    # Blocked IP ranges (private networks)
    BLOCKED_IP_PREFIXES = [
        "10.",
        "172.16.", "172.17.", "172.18.", "172.19.",
        "172.20.", "172.21.", "172.22.", "172.23.",
        "172.24.", "172.25.", "172.26.", "172.27.",
        "172.28.", "172.29.", "172.30.", "172.31.",
        "192.168.",
        "fc00:",
        "fd00:",
    ]

    def __init__(self, allow_development: bool = False):
        """
        Initialize URL validator.

        Args:
            allow_development: Allow HTTP and localhost (for development only)
        """
        self._allow_development = allow_development

    def validate(self, url: str) -> Tuple[bool, Optional[str]]:
        """
        Validate a URL for security.

        Args:
            url: URL to validate

        Returns:
            Tuple of (is_valid, error_message)
        """
        try:
            parsed = urlparse(url)
        except Exception as e:
            return False, f"Invalid URL format: {e}"

        # Check scheme
        allowed = self.DEVELOPMENT_SCHEMES if self._allow_development else self.ALLOWED_SCHEMES
        if parsed.scheme not in allowed:
            return False, f"Invalid scheme: {parsed.scheme}. Must be one of: {allowed}"

        # Check host
        host = parsed.hostname or ""

        if not self._allow_development:
            # Block internal hosts
            if host.lower() in self.BLOCKED_HOSTS:
                return False, f"Blocked host: {host}"

            # Block private IP ranges
            for prefix in self.BLOCKED_IP_PREFIXES:
                if host.startswith(prefix):
                    return False, f"Blocked IP range: {host}"

        return True, None

    def enforce(self, url: str):
        """
        Validate URL and raise SecurityError if invalid.

        Args:
            url: URL to validate

        Raises:
            SecurityError: If URL is invalid
        """
        is_valid, error = self.validate(url)
        if not is_valid:
            raise SecurityError(f"URL validation failed: {error}")


class InputSanitizer:
    """
    Input sanitization to prevent injection attacks.
    """

    # Maximum lengths for various input types
    MAX_LENGTHS = {
        "did": 256,
        "name": 128,
        "description": 4096,
        "scope": 64,
        "action": 64,
        "default": 1024,
    }

    # Characters allowed in DIDs
    DID_PATTERN = re.compile(r'^did:[a-z]+:[a-z0-9]+:[a-zA-Z0-9_-]+$')

    # Characters that could indicate injection attempts
    INJECTION_PATTERNS = [
        r'<script',
        r'javascript:',
        r'data:text/html',
        r'on\w+\s*=',
        r'\$\{',
        r'\{\{',
        r'<%',
        r'%>',
    ]

    @classmethod
    def sanitize_string(
        cls,
        value: str,
        field_type: str = "default",
        allow_html: bool = False,
    ) -> str:
        """
        Sanitize a string input.

        Args:
            value: String to sanitize
            field_type: Type of field for length limits
            allow_html: Whether to allow HTML (default: False)

        Returns:
            Sanitized string
        """
        if not isinstance(value, str):
            value = str(value)

        # Trim whitespace
        value = value.strip()

        # Enforce length limits
        max_len = cls.MAX_LENGTHS.get(field_type, cls.MAX_LENGTHS["default"])
        if len(value) > max_len:
            value = value[:max_len]
            security_logger.warning(f"Input truncated: {field_type} exceeded {max_len} chars")

        # Check for injection patterns
        if not allow_html:
            for pattern in cls.INJECTION_PATTERNS:
                if re.search(pattern, value, re.IGNORECASE):
                    security_logger.warning(f"Potential injection attempt detected in {field_type}")
                    # Remove the suspicious content
                    value = re.sub(pattern, '', value, flags=re.IGNORECASE)

        return value

    @classmethod
    def validate_did(cls, did: str) -> Tuple[bool, Optional[str]]:
        """
        Validate a DID format.

        Args:
            did: DID to validate

        Returns:
            Tuple of (is_valid, error_message)
        """
        if not did:
            return False, "DID cannot be empty"

        if len(did) > cls.MAX_LENGTHS["did"]:
            return False, f"DID too long (max {cls.MAX_LENGTHS['did']} chars)"

        if not cls.DID_PATTERN.match(did):
            return False, "Invalid DID format"

        return True, None

    @classmethod
    def sanitize_dict(cls, data: Dict[str, Any]) -> Dict[str, Any]:
        """
        Recursively sanitize a dictionary.

        Args:
            data: Dictionary to sanitize

        Returns:
            Sanitized dictionary
        """
        sanitized = {}
        for key, value in data.items():
            # Sanitize key
            safe_key = cls.sanitize_string(key, "default")

            # Sanitize value based on type
            if isinstance(value, str):
                sanitized[safe_key] = cls.sanitize_string(value)
            elif isinstance(value, dict):
                sanitized[safe_key] = cls.sanitize_dict(value)
            elif isinstance(value, list):
                sanitized[safe_key] = [
                    cls.sanitize_dict(v) if isinstance(v, dict)
                    else cls.sanitize_string(v) if isinstance(v, str)
                    else v
                    for v in value
                ]
            else:
                sanitized[safe_key] = value

        return sanitized


class RateLimiter:
    """
    Client-side rate limiting to prevent API abuse.
    """

    def __init__(
        self,
        requests_per_second: float = 10.0,
        burst_size: int = 20,
    ):
        """
        Initialize rate limiter.

        Args:
            requests_per_second: Sustained rate limit
            burst_size: Maximum burst size
        """
        self._rate = requests_per_second
        self._burst = burst_size
        self._tokens = float(burst_size)
        self._last_update = time.time()
        self._retry_after: Optional[float] = None

    def acquire(self, timeout: float = 30.0) -> bool:
        """
        Acquire a rate limit token.

        Args:
            timeout: Maximum time to wait for a token

        Returns:
            True if token acquired, False if timeout
        """
        start = time.time()

        while True:
            # Check if we're in a server-imposed rate limit
            if self._retry_after and time.time() < self._retry_after:
                wait_time = self._retry_after - time.time()
                if wait_time > timeout - (time.time() - start):
                    return False
                time.sleep(min(wait_time, 1.0))
                continue

            # Refill tokens
            now = time.time()
            elapsed = now - self._last_update
            self._tokens = min(
                self._burst,
                self._tokens + elapsed * self._rate
            )
            self._last_update = now

            # Try to consume a token
            if self._tokens >= 1.0:
                self._tokens -= 1.0
                return True

            # Check timeout
            if time.time() - start >= timeout:
                return False

            # Wait a bit before retrying
            time.sleep(0.1)

    def set_retry_after(self, seconds: float):
        """Set server-imposed retry-after delay."""
        self._retry_after = time.time() + seconds
        security_logger.info(f"Rate limit: retry after {seconds}s")

    def clear_retry_after(self):
        """Clear retry-after delay."""
        self._retry_after = None


class AuditLogger:
    """
    Security audit logging for SDK operations.

    Logs all API operations without sensitive data.
    """

    def __init__(self, logger_name: str = "dat.audit"):
        """Initialize audit logger."""
        self._logger = logging.getLogger(logger_name)
        self._request_count = 0

    def log_request(
        self,
        method: str,
        endpoint: str,
        request_id: Optional[str] = None,
    ):
        """Log an outgoing request."""
        self._request_count += 1
        request_id = request_id or secrets.token_hex(8)
        self._logger.info(
            f"REQUEST [{request_id}] {method} {endpoint}",
            extra={
                "event_type": "api_request",
                "method": method,
                "endpoint": endpoint,
                "request_id": request_id,
                "request_number": self._request_count,
            }
        )
        return request_id

    def log_response(
        self,
        request_id: str,
        status_code: int,
        duration_ms: float,
    ):
        """Log a response."""
        self._logger.info(
            f"RESPONSE [{request_id}] {status_code} ({duration_ms:.1f}ms)",
            extra={
                "event_type": "api_response",
                "request_id": request_id,
                "status_code": status_code,
                "duration_ms": duration_ms,
            }
        )

    def log_error(
        self,
        request_id: str,
        error_type: str,
        message: str,
    ):
        """Log an error (sanitized)."""
        # Sanitize message
        safe_message = SecureCredentials.sanitize_for_logging(message)
        self._logger.error(
            f"ERROR [{request_id}] {error_type}: {safe_message}",
            extra={
                "event_type": "api_error",
                "request_id": request_id,
                "error_type": error_type,
            }
        )

    def log_security_event(
        self,
        event_type: str,
        details: Dict[str, Any],
    ):
        """Log a security-related event."""
        safe_details = SecureCredentials.sanitize_for_logging(details)
        self._logger.warning(
            f"SECURITY [{event_type}] {safe_details}",
            extra={
                "event_type": "security_event",
                "security_event_type": event_type,
                **safe_details,
            }
        )


# Singleton instances for common use
_default_audit_logger: Optional[AuditLogger] = None


def get_audit_logger() -> AuditLogger:
    """Get the default audit logger instance."""
    global _default_audit_logger
    if _default_audit_logger is None:
        _default_audit_logger = AuditLogger()
    return _default_audit_logger
