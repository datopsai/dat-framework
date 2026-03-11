"""
DAT Platform Python SDK

A Python SDK for interacting with the DAT Platform - the identity and trust
layer for AI agents.

Example:
    >>> from dat import DATClient
    >>> client = DATClient(api_key="your_api_key")
    >>> agent = client.agents.register(
    ...     name="My Agent",
    ...     description="An AI assistant",
    ...     capabilities=["chat", "search"]
    ... )
    >>> print(agent.did)
"""

from .client import DATClient
from .models import (
    Agent,
    AgentCard,
    Organization,
    Binding,
    Authorization,
    AuthorizationResult,
    ReputationScore,
    TrustSignal,
    AuditLog,
    AnomalyResult,
    ActionType,
    VerificationStatus,
    VerificationLevel,
    RiskLevel,
)
from .exceptions import (
    DATError,
    AuthenticationError,
    AuthorizationError,
    NotFoundError,
    ValidationError,
    RateLimitError,
    ServerError,
    AgentFrozenError,
)
from .security import (
    SecureCredentials,
    RequestSigner,
    URLValidator,
    InputSanitizer,
    RateLimiter,
    AuditLogger,
    SecurityError,
)
from .network import (
    NetworkSecurityManager,
    TLSConfig,
    ProxyConfig,
    TimeoutConfig,
    IPv6Validator,
    NetworkSecurityError,
)
from .dlp import scan_for_pii, DlpScanResult, DlpFinding

__version__ = "1.0.0"
__author__ = "DatOps, Inc."
__all__ = [
    "DATClient",
    "Agent",
    "AgentCard",
    "Organization",
    "Binding",
    "Authorization",
    "AuthorizationResult",
    "ReputationScore",
    "TrustSignal",
    "AuditLog",
    "AnomalyResult",
    "ActionType",
    "VerificationStatus",
    "VerificationLevel",
    "RiskLevel",
    "DATError",
    "AuthenticationError",
    "AuthorizationError",
    "NotFoundError",
    "ValidationError",
    "RateLimitError",
    "ServerError",
    "AgentFrozenError",
    # Security exports
    "SecureCredentials",
    "RequestSigner",
    "URLValidator",
    "InputSanitizer",
    "RateLimiter",
    "AuditLogger",
    "SecurityError",
    # Network security exports
    "NetworkSecurityManager",
    "TLSConfig",
    "ProxyConfig",
    "TimeoutConfig",
    "IPv6Validator",
    "NetworkSecurityError",
    # DLP exports
    "scan_for_pii",
    "DlpScanResult",
    "DlpFinding",
]
