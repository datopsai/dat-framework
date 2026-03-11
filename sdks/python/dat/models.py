"""
DAT SDK Data Models

Pydantic models for DAT Platform entities.
"""

from datetime import datetime
from typing import Optional, List, Dict, Any
from enum import Enum
from dataclasses import dataclass, field


class VerificationStatus(str, Enum):
    """Agent verification status."""
    PENDING = "pending"
    VERIFIED = "verified"
    REJECTED = "rejected"
    SUSPENDED = "suspended"


class VerificationLevel(str, Enum):
    """Verification level for agents."""
    BASIC = "basic"
    STANDARD = "standard"
    ENHANCED = "enhanced"
    MAXIMUM = "maximum"


class ActionType(str, Enum):
    """Types of agent actions."""
    TOOL_CALL = "tool_call"
    MESSAGE = "message"
    TRANSACTION = "transaction"
    DATA_ACCESS = "data_access"


class RiskLevel(str, Enum):
    """Risk levels for actions."""
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    CRITICAL = "critical"


@dataclass
class Provider:
    """Agent provider information."""
    organization: str
    organization_did: Optional[str] = None
    contact_email: Optional[str] = None
    website: Optional[str] = None


@dataclass
class Capability:
    """Agent capability declaration."""
    name: str
    description: Optional[str] = None
    input_schema: Optional[Dict[str, Any]] = None
    output_schema: Optional[Dict[str, Any]] = None
    risk_level: RiskLevel = RiskLevel.LOW
    requires_human_approval: bool = False
    spending_limit: Optional[Dict[str, Any]] = None


@dataclass
class AgentCapabilities:
    """Full agent capabilities."""
    protocols: List[str] = field(default_factory=lambda: ["mcp-1.0"])
    actions: List[Capability] = field(default_factory=list)
    data_access: List[str] = field(default_factory=list)
    external_services: List[str] = field(default_factory=list)


@dataclass
class Verification:
    """Agent verification details."""
    status: VerificationStatus = VerificationStatus.PENDING
    level: Optional[VerificationLevel] = None
    verified_at: Optional[datetime] = None
    verified_by: Optional[str] = None
    attestations: List[Dict[str, Any]] = field(default_factory=list)


@dataclass
class AgentCard:
    """
    Agent Card - metadata document describing agent capabilities.

    Based on Google's A2A Agent Card with DAT-specific extensions.
    """
    agent_id: str
    name: str
    description: Optional[str] = None
    version: str = "1.0.0"
    provider: Optional[Provider] = None
    capabilities: Optional[AgentCapabilities] = None
    verification: Optional[Verification] = None
    endpoints: Optional[Dict[str, str]] = None
    compliance: Optional[Dict[str, Any]] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "AgentCard":
        """Create AgentCard from dictionary."""
        provider = None
        if data.get("provider"):
            provider = Provider(
                organization=data["provider"].get("organization", ""),
                organization_did=data["provider"].get("organizationDid"),
                contact_email=data["provider"].get("contactEmail"),
                website=data["provider"].get("website"),
            )

        return cls(
            agent_id=data.get("agentId", ""),
            name=data.get("name", ""),
            description=data.get("description"),
            version=data.get("version", "1.0.0"),
            provider=provider,
            endpoints=data.get("endpoints"),
            compliance=data.get("compliance"),
        )


@dataclass
class Agent:
    """
    DAT Agent entity.

    Represents an AI agent registered with the DAT Platform.
    """
    did: str
    name: str
    description: Optional[str] = None
    version: str = "1.0.0"
    provider_org_did: Optional[str] = None
    agent_card: Optional[AgentCard] = None
    verification_status: VerificationStatus = VerificationStatus.PENDING
    verification_level: Optional[VerificationLevel] = None
    trust_score: float = 0.0
    api_key: Optional[str] = None  # Only returned on creation
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Agent":
        """Create Agent from dictionary."""
        agent_card = None
        if data.get("agentCard"):
            agent_card = AgentCard.from_dict(data["agentCard"])

        return cls(
            did=data.get("did", ""),
            name=data.get("name", ""),
            description=data.get("description"),
            version=data.get("version", "1.0.0"),
            provider_org_did=data.get("providerOrgDid"),
            agent_card=agent_card,
            verification_status=VerificationStatus(
                data.get("verificationStatus", "pending")
            ),
            verification_level=VerificationLevel(data["verificationLevel"])
            if data.get("verificationLevel")
            else None,
            trust_score=float(data.get("trustScore", 0)),
            api_key=data.get("apiKey"),
            created_at=datetime.fromisoformat(data["createdAt"].replace("Z", "+00:00"))
            if data.get("createdAt")
            else None,
            updated_at=datetime.fromisoformat(data["updatedAt"].replace("Z", "+00:00"))
            if data.get("updatedAt")
            else None,
        )

    def to_dict(self) -> Dict[str, Any]:
        """Convert to dictionary."""
        return {
            "did": self.did,
            "name": self.name,
            "description": self.description,
            "version": self.version,
            "providerOrgDid": self.provider_org_did,
            "verificationStatus": self.verification_status.value,
            "verificationLevel": self.verification_level.value
            if self.verification_level
            else None,
            "trustScore": self.trust_score,
        }


@dataclass
class Organization:
    """DAT Organization entity."""
    did: str
    name: str
    contact_email: Optional[str] = None
    website: Optional[str] = None
    verification_status: str = "pending"
    api_key: Optional[str] = None
    created_at: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Organization":
        """Create Organization from dictionary."""
        return cls(
            did=data.get("did", ""),
            name=data.get("name", ""),
            contact_email=data.get("contactEmail"),
            website=data.get("website"),
            verification_status=data.get("verificationStatus", "pending"),
            api_key=data.get("apiKey"),
            created_at=datetime.fromisoformat(data["createdAt"].replace("Z", "+00:00"))
            if data.get("createdAt")
            else None,
        )


@dataclass
class SpendingLimits:
    """Spending limits for authorizations."""
    max_amount: float
    currency: str = "USD"
    period: str = "daily"
    current_spend: float = 0.0


@dataclass
class Binding:
    """Human-Agent binding."""
    binding_id: str
    human_did: str
    agent_did: str
    scopes: List[str]
    spending_limits: Optional[SpendingLimits] = None
    verification_method: str = "basic"
    expires_at: Optional[datetime] = None
    revoked_at: Optional[datetime] = None
    created_at: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Binding":
        """Create Binding from dictionary."""
        spending_limits = None
        if data.get("spendingLimits"):
            sl = data["spendingLimits"]
            spending_limits = SpendingLimits(
                max_amount=sl.get("maxAmount", 0),
                currency=sl.get("currency", "USD"),
                period=sl.get("period", "daily"),
                current_spend=sl.get("currentSpend", 0),
            )

        return cls(
            binding_id=data.get("bindingId", ""),
            human_did=data.get("humanDid", ""),
            agent_did=data.get("agentDid", ""),
            scopes=data.get("scopes", []),
            spending_limits=spending_limits,
            verification_method=data.get("verificationMethod", "basic"),
            expires_at=datetime.fromisoformat(data["expiresAt"].replace("Z", "+00:00"))
            if data.get("expiresAt")
            else None,
            revoked_at=datetime.fromisoformat(data["revokedAt"].replace("Z", "+00:00"))
            if data.get("revokedAt")
            else None,
            created_at=datetime.fromisoformat(data["createdAt"].replace("Z", "+00:00"))
            if data.get("createdAt")
            else None,
        )


@dataclass
class Authorization:
    """Authorization request."""
    agent_did: str
    action_type: ActionType
    action_name: str
    amount: Optional[float] = None
    target: Optional[str] = None
    parameters: Optional[Dict[str, Any]] = None
    context: Optional[Dict[str, Any]] = None


@dataclass
class AuthorizationResult:
    """Authorization decision result."""
    allowed: bool
    reason: Optional[str] = None
    requires_step_up: bool = False
    step_up_method: Optional[str] = None
    decision_id: Optional[str] = None
    risk_score: Optional[float] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "AuthorizationResult":
        """Create AuthorizationResult from dictionary."""
        return cls(
            allowed=data.get("allowed", False),
            reason=data.get("reason"),
            requires_step_up=data.get("requiresStepUp", False),
            step_up_method=data.get("stepUpMethod"),
            decision_id=data.get("decisionId"),
            risk_score=data.get("riskScore"),
        )


@dataclass
class ReputationScore:
    """Agent reputation score."""
    agent_did: str
    trust_score: float
    total_interactions: int = 0
    success_rate: float = 100.0
    avg_response_time_ms: Optional[int] = None
    fraud_incidents: int = 0
    positive_signals: List[str] = field(default_factory=list)
    negative_signals: List[str] = field(default_factory=list)
    updated_at: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ReputationScore":
        """Create ReputationScore from dictionary."""
        return cls(
            agent_did=data.get("agentDid", ""),
            trust_score=float(data.get("trustScore", 0)),
            total_interactions=int(data.get("totalInteractions", 0)),
            success_rate=float(data.get("successRate", 100)),
            avg_response_time_ms=data.get("avgResponseTimeMs"),
            fraud_incidents=int(data.get("fraudIncidents", 0)),
            positive_signals=data.get("positiveSignals", []),
            negative_signals=data.get("negativeSignals", []),
            updated_at=datetime.fromisoformat(data["updatedAt"].replace("Z", "+00:00"))
            if data.get("updatedAt")
            else None,
        )


@dataclass
class TrustSignal:
    """Trust signal for reputation."""
    signal_id: str
    agent_did: str
    signal_type: str
    source: str
    value: float
    weight: float = 1.0
    metadata: Optional[Dict[str, Any]] = None
    created_at: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "TrustSignal":
        """Create TrustSignal from dictionary."""
        return cls(
            signal_id=data.get("signalId", ""),
            agent_did=data.get("agentDid", ""),
            signal_type=data.get("signalType", ""),
            source=data.get("source", ""),
            value=float(data.get("value", 0)),
            weight=float(data.get("weight", 1.0)),
            metadata=data.get("metadata"),
            created_at=datetime.fromisoformat(data["createdAt"].replace("Z", "+00:00"))
            if data.get("createdAt")
            else None,
        )


@dataclass
class AuditLog:
    """Audit log entry."""
    log_id: str
    agent_did: str
    event_type: str
    action: str
    timestamp: datetime
    result: str
    metadata: Optional[Dict[str, Any]] = None
    hash: Optional[str] = None
    previous_hash: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "AuditLog":
        """Create AuditLog from dictionary."""
        return cls(
            log_id=data.get("logId", ""),
            agent_did=data.get("agentDid", ""),
            event_type=data.get("eventType", ""),
            action=data.get("action", ""),
            timestamp=datetime.fromisoformat(
                data["timestamp"].replace("Z", "+00:00")
            )
            if data.get("timestamp")
            else datetime.now(),
            result=data.get("result", ""),
            metadata=data.get("metadata"),
            hash=data.get("hash"),
            previous_hash=data.get("previousHash"),
        )


@dataclass
class AnomalyResult:
    """Anomaly detection result."""
    agent_did: str
    risk_score: float
    is_anomalous: bool
    anomaly_type: Optional[str] = None
    confidence: float = 0.0
    factors: List[Dict[str, Any]] = field(default_factory=list)
    recommendation: str = "allow"
    timestamp: Optional[datetime] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "AnomalyResult":
        """Create AnomalyResult from dictionary."""
        return cls(
            agent_did=data.get("agentDid", ""),
            risk_score=float(data.get("riskScore", 0)),
            is_anomalous=data.get("isAnomalous", False),
            anomaly_type=data.get("anomalyType"),
            confidence=float(data.get("confidence", 0)),
            factors=data.get("factors", []),
            recommendation=data.get("recommendation", "allow"),
            timestamp=datetime.fromisoformat(data["timestamp"].replace("Z", "+00:00"))
            if data.get("timestamp")
            else None,
        )
