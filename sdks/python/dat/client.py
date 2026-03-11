"""
DAT SDK Client

Main client for interacting with the DAT Platform.
Implements industry-standard security practices.
"""

import json
import time
from typing import Optional, Dict, Any, List
from urllib.parse import urljoin
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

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
    get_audit_logger,
    SecurityError,
)
from .dlp import scan_for_pii
from .network import (
    NetworkSecurityManager,
    TLSConfig,
    ProxyConfig,
    TimeoutConfig,
    IPv6Validator,
    NetworkSecurityError,
)


class BaseResource:
    """Base class for API resources."""

    def __init__(self, client: "DATClient"):
        self._client = client

    def _request(
        self,
        method: str,
        endpoint: str,
        data: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Make an API request."""
        return self._client._request(method, endpoint, data, params)


class AgentsResource(BaseResource):
    """
    Agents API resource.

    Manage AI agent registration, verification, and lifecycle.
    """

    def register(
        self,
        name: str,
        description: Optional[str] = None,
        capabilities: Optional[List[str]] = None,
        provider_organization: Optional[str] = None,
        provider_email: Optional[str] = None,
        provider_website: Optional[str] = None,
        version: str = "1.0.0",
        endpoints: Optional[Dict[str, str]] = None,
    ) -> Agent:
        """
        Register a new agent with the DAT Platform.

        Args:
            name: Agent name
            description: Agent description
            capabilities: List of capability names
            provider_organization: Organization name
            provider_email: Contact email
            provider_website: Website URL
            version: Agent version
            endpoints: Agent endpoints (primary, health, webhook)

        Returns:
            Agent: The registered agent with DID and API key
        """
        # Sanitize inputs
        name = InputSanitizer.sanitize_string(name, "name")
        if description:
            description = InputSanitizer.sanitize_string(description, "description")

        payload = {
            "name": name,
            "description": description,
            "version": version,
            "capabilities": [
                InputSanitizer.sanitize_string(c, "scope")
                for c in (capabilities or [])
            ],
            "provider": {
                "organization": provider_organization or "Unknown",
                "contactEmail": provider_email,
                "website": provider_website,
            },
        }

        if endpoints:
            # Validate endpoint URLs
            validator = URLValidator(allow_development=self._client._allow_insecure)
            for key, url in endpoints.items():
                validator.enforce(url)
            payload["endpoints"] = endpoints

        response = self._request("POST", "/api/v1/agents", data=payload)
        return Agent.from_dict(response)

    def get(self, did: str) -> Agent:
        """
        Get an agent by DID.

        Args:
            did: Agent's Decentralized Identifier

        Returns:
            Agent: The agent details
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)

        response = self._request("GET", f"/api/v1/agents/{did}")
        return Agent.from_dict(response)

    def list(
        self,
        limit: int = 50,
        offset: int = 0,
        verification_status: Optional[str] = None,
    ) -> List[Agent]:
        """
        List agents.

        Args:
            limit: Maximum number of agents to return (max 100)
            offset: Number of agents to skip
            verification_status: Filter by verification status

        Returns:
            List[Agent]: List of agents
        """
        # Enforce reasonable limits
        limit = min(max(1, limit), 100)
        offset = max(0, offset)

        params = {"limit": limit, "offset": offset}
        if verification_status:
            params["verificationStatus"] = InputSanitizer.sanitize_string(
                verification_status, "action"
            )

        response = self._request("GET", "/api/v1/agents", params=params)
        agents_data = response.get("agents", response) if isinstance(response, dict) else response

        if isinstance(agents_data, list):
            return [Agent.from_dict(a) for a in agents_data]
        return []

    def update(
        self,
        did: str,
        name: Optional[str] = None,
        description: Optional[str] = None,
        capabilities: Optional[List[str]] = None,
        endpoints: Optional[Dict[str, str]] = None,
    ) -> Agent:
        """
        Update an agent.

        Args:
            did: Agent DID
            name: New name
            description: New description
            capabilities: New capabilities
            endpoints: New endpoints

        Returns:
            Agent: Updated agent
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)

        payload = {}
        if name:
            payload["name"] = InputSanitizer.sanitize_string(name, "name")
        if description:
            payload["description"] = InputSanitizer.sanitize_string(description, "description")
        if capabilities:
            payload["capabilities"] = [
                InputSanitizer.sanitize_string(c, "scope")
                for c in capabilities
            ]
        if endpoints:
            validator = URLValidator(allow_development=self._client._allow_insecure)
            for key, url in endpoints.items():
                validator.enforce(url)
            payload["endpoints"] = endpoints

        response = self._request("PUT", f"/api/v1/agents/{did}", data=payload)
        return Agent.from_dict(response)

    def delete(self, did: str) -> bool:
        """
        Delete an agent.

        Args:
            did: Agent DID

        Returns:
            bool: True if deleted
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)

        self._request("DELETE", f"/api/v1/agents/{did}")
        return True

    def verify(
        self,
        did: str,
        level: str = "basic",
        attestations: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """
        Request agent verification.

        Args:
            did: Agent DID
            level: Verification level (basic, standard, enhanced, maximum)
            attestations: Supporting attestations

        Returns:
            dict: Verification result
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)

        payload = {
            "level": InputSanitizer.sanitize_string(level, "action"),
            "attestations": attestations or [],
        }
        return self._request("POST", f"/api/v1/agents/{did}/verify", data=payload)

    def get_card(self, did: str) -> AgentCard:
        """
        Get agent's Agent Card.

        Args:
            did: Agent DID

        Returns:
            AgentCard: The agent's card
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)

        response = self._request("GET", f"/api/v1/agents/{did}/card")
        return AgentCard.from_dict(response)

    def rotate_api_key(self, did: str) -> str:
        """
        Rotate agent's API key.

        Args:
            did: Agent DID

        Returns:
            str: New API key
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)

        response = self._request("POST", f"/api/v1/agents/{did}/rotate-key")
        return response.get("apiKey", "")

    # ----- DID Operations -----

    def resolve_did(self, did: str) -> Dict[str, Any]:
        """
        Resolve a DID to its DID Document.

        Args:
            did: The DID to resolve

        Returns:
            dict: DID Document with resolution metadata
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)
        return self._request("GET", f"/api/v1/did/{did}")

    def update_did(
        self,
        did: str,
        verification_method: Optional[List[Dict[str, Any]]] = None,
        service: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """
        Update a DID Document.

        Args:
            did: The DID to update
            verification_method: Updated verification methods
            service: Updated service endpoints

        Returns:
            dict: Updated DID Document
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)
        payload: Dict[str, Any] = {}
        if verification_method:
            payload["verificationMethod"] = verification_method
        if service:
            payload["service"] = service
        return self._request("PUT", f"/api/v1/did/{did}", data=payload)

    def deactivate_did(self, did: str) -> Dict[str, Any]:
        """
        Deactivate a DID (irreversible).

        Args:
            did: The DID to deactivate

        Returns:
            dict: Deactivation confirmation
        """
        is_valid, error = InputSanitizer.validate_did(did)
        if not is_valid:
            raise ValidationError(error)
        return self._request("DELETE", f"/api/v1/did/{did}")


class BindingsResource(BaseResource):
    """
    Bindings API resource.

    Manage human-agent bindings and delegations.
    """

    def create(
        self,
        human_did: str,
        agent_did: str,
        scopes: List[str],
        spending_limit: Optional[float] = None,
        spending_currency: str = "USD",
        spending_period: str = "daily",
        expires_in_days: int = 30,
        verification_method: str = "basic",
    ) -> Binding:
        """
        Create a human-agent binding.

        Args:
            human_did: Human's DID
            agent_did: Agent's DID
            scopes: Authorized scopes/actions
            spending_limit: Maximum spending amount
            spending_currency: Currency for spending limit
            spending_period: Period for spending limit (daily, weekly, monthly)
            expires_in_days: Days until binding expires (max 365)
            verification_method: Verification method used

        Returns:
            Binding: The created binding
        """
        # Validate DIDs
        for did_name, did_value in [("human_did", human_did), ("agent_did", agent_did)]:
            is_valid, error = InputSanitizer.validate_did(did_value)
            if not is_valid:
                raise ValidationError(f"Invalid {did_name}: {error}")

        # Enforce reasonable limits
        expires_in_days = min(max(1, expires_in_days), 365)
        if spending_limit is not None:
            spending_limit = max(0, spending_limit)

        payload = {
            "humanDid": human_did,
            "agentDid": agent_did,
            "scopes": [InputSanitizer.sanitize_string(s, "scope") for s in scopes],
            "verificationMethod": InputSanitizer.sanitize_string(verification_method, "action"),
            "expiresInDays": expires_in_days,
        }

        if spending_limit is not None:
            payload["spendingLimits"] = {
                "maxAmount": spending_limit,
                "currency": InputSanitizer.sanitize_string(spending_currency, "action"),
                "period": InputSanitizer.sanitize_string(spending_period, "action"),
            }

        response = self._request("POST", "/api/v1/bindings", data=payload)
        return Binding.from_dict(response)

    def get(self, binding_id: str) -> Binding:
        """Get a binding by ID."""
        binding_id = InputSanitizer.sanitize_string(binding_id, "did")
        response = self._request("GET", f"/api/v1/bindings/{binding_id}")
        return Binding.from_dict(response)

    def list(
        self,
        agent_did: Optional[str] = None,
        human_did: Optional[str] = None,
        limit: int = 50,
    ) -> List[Binding]:
        """List bindings."""
        limit = min(max(1, limit), 100)
        params = {"limit": limit}

        if agent_did:
            is_valid, error = InputSanitizer.validate_did(agent_did)
            if not is_valid:
                raise ValidationError(f"Invalid agent_did: {error}")
            params["agentDid"] = agent_did

        if human_did:
            is_valid, error = InputSanitizer.validate_did(human_did)
            if not is_valid:
                raise ValidationError(f"Invalid human_did: {error}")
            params["humanDid"] = human_did

        response = self._request("GET", "/api/v1/bindings", params=params)
        bindings_data = response.get("bindings", response) if isinstance(response, dict) else response

        if isinstance(bindings_data, list):
            return [Binding.from_dict(b) for b in bindings_data]
        return []

    def revoke(self, binding_id: str, reason: Optional[str] = None) -> bool:
        """Revoke a binding."""
        binding_id = InputSanitizer.sanitize_string(binding_id, "did")
        payload = {}
        if reason:
            payload["reason"] = InputSanitizer.sanitize_string(reason, "description")
        self._request("DELETE", f"/api/v1/bindings/{binding_id}", data=payload if payload else None)
        return True

    def verify(self, binding_id: str, challenge: str, response: str) -> Dict[str, Any]:
        """Verify a binding with challenge-response."""
        binding_id = InputSanitizer.sanitize_string(binding_id, "did")
        payload = {
            "challenge": challenge,
            "response": response,
        }
        return self._request("POST", f"/api/v1/bindings/{binding_id}/verify", data=payload)


class AuthorizationResource(BaseResource):
    """
    Authorization API resource.

    Check and manage agent authorizations.
    """

    def check(
        self,
        agent_did: str,
        action_type: ActionType,
        action_name: str,
        amount: Optional[float] = None,
        target: Optional[str] = None,
        parameters: Optional[Dict[str, Any]] = None,
        context: Optional[Dict[str, Any]] = None,
    ) -> AuthorizationResult:
        """
        Check if an action is authorized.

        Args:
            agent_did: Agent's DID
            action_type: Type of action
            action_name: Name of the action
            amount: Amount (for transactions)
            target: Target resource
            parameters: Action parameters
            context: Additional context

        Returns:
            AuthorizationResult: Authorization decision
        """
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        payload = {
            "agentDid": agent_did,
            "action": {
                "type": action_type.value if isinstance(action_type, ActionType) else action_type,
                "name": InputSanitizer.sanitize_string(action_name, "action"),
            },
        }

        if amount is not None:
            payload["action"]["amount"] = max(0, amount)
        if target:
            payload["action"]["target"] = InputSanitizer.sanitize_string(target, "default")
        if parameters:
            payload["action"]["parameters"] = InputSanitizer.sanitize_dict(parameters)
        if context:
            payload["context"] = InputSanitizer.sanitize_dict(context)

        response = self._request("POST", "/api/v1/authorize", data=payload)
        return AuthorizationResult.from_dict(response)

    def create_policy(
        self,
        name: str,
        description: Optional[str] = None,
        policy_rego: str = "",
        applies_to_agents: Optional[List[str]] = None,
        applies_to_actions: Optional[List[str]] = None,
        priority: int = 0,
    ) -> Dict[str, Any]:
        """Create an authorization policy."""
        payload = {
            "name": InputSanitizer.sanitize_string(name, "name"),
            "description": InputSanitizer.sanitize_string(description or "", "description"),
            "policyRego": policy_rego,  # Rego code - validated server-side
            "appliesToAgents": applies_to_agents or ["*"],
            "appliesToActions": applies_to_actions or ["*"],
            "priority": max(0, min(priority, 1000)),
        }
        return self._request("POST", "/api/v1/policies", data=payload)


class ReputationResource(BaseResource):
    """Reputation API resource."""

    def get_score(self, agent_did: str) -> ReputationScore:
        """Get agent's reputation score."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        response = self._request("GET", f"/api/v1/reputation/{agent_did}")
        return ReputationScore.from_dict(response)

    def add_signal(
        self,
        agent_did: str,
        signal_type: str,
        source: str,
        value: float,
        weight: float = 1.0,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> TrustSignal:
        """Add a trust signal for an agent."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        # Clamp values to valid ranges
        value = max(-1.0, min(1.0, value))
        weight = max(0.0, min(10.0, weight))

        payload = {
            "agentDid": agent_did,
            "signalType": InputSanitizer.sanitize_string(signal_type, "action"),
            "source": InputSanitizer.sanitize_string(source, "name"),
            "value": value,
            "weight": weight,
            "metadata": InputSanitizer.sanitize_dict(metadata or {}),
        }
        response = self._request("POST", "/api/v1/signals", data=payload)
        return TrustSignal.from_dict(response)

    def get_signals(
        self, agent_did: str, limit: int = 50, signal_type: Optional[str] = None
    ) -> List[TrustSignal]:
        """Get trust signals for an agent."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        limit = min(max(1, limit), 100)
        params = {"limit": limit}
        if signal_type:
            params["signalType"] = InputSanitizer.sanitize_string(signal_type, "action")

        response = self._request("GET", f"/api/v1/signals/{agent_did}", params=params)
        signals_data = response.get("signals", response) if isinstance(response, dict) else response

        if isinstance(signals_data, list):
            return [TrustSignal.from_dict(s) for s in signals_data]
        return []

    def get_leaderboard(self, limit: int = 10) -> List[ReputationScore]:
        """Get reputation leaderboard."""
        limit = min(max(1, limit), 100)
        response = self._request("GET", "/api/v1/leaderboard", params={"limit": limit})
        leaderboard_data = response.get("leaderboard", response) if isinstance(response, dict) else response

        if isinstance(leaderboard_data, list):
            return [ReputationScore.from_dict(r) for r in leaderboard_data]
        return []

    def get_badges(self, agent_did: str) -> List[Dict[str, Any]]:
        """Get badges earned by an agent."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        response = self._request("GET", f"/api/v1/badges/{agent_did}")
        badges_data = response.get("badges", response) if isinstance(response, dict) else response
        return badges_data if isinstance(badges_data, list) else []

    def file_dispute(
        self,
        agent_did: str,
        reason: str,
        description: str,
        evidence: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        File a dispute against an agent's trust score or signal.

        Args:
            agent_did: Agent DID
            reason: Dispute reason
            description: Detailed description
            evidence: Supporting evidence

        Returns:
            dict: Created dispute with disputeId and status
        """
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        payload = {
            "agentDid": agent_did,
            "reason": InputSanitizer.sanitize_string(reason, "description"),
            "description": InputSanitizer.sanitize_string(description, "description"),
        }
        if evidence:
            payload["evidence"] = InputSanitizer.sanitize_dict(evidence)

        return self._request("POST", "/api/v1/disputes", data=payload)

    def get_disputes(self, agent_did: str) -> List[Dict[str, Any]]:
        """Get disputes for an agent."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        response = self._request("GET", f"/api/v1/disputes/{agent_did}")
        disputes_data = response.get("disputes", response) if isinstance(response, dict) else response
        return disputes_data if isinstance(disputes_data, list) else []

    def report_action(
        self,
        agent_did: str,
        action: str,
        status: str = "success",
        duration_ms: Optional[int] = None,
        target: Optional[str] = None,
        error_type: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Report an agent action with structured telemetry.
        Auto-attaches SDK version and structures metadata for audit trail.

        Args:
            agent_did: Agent DID
            action: Tool or function name (e.g., "send_email", "query_db")
            status: "success", "failure", or "blocked"
            duration_ms: Action execution time in milliseconds
            target: Domain, service, or resource acted upon
            error_type: Error category (e.g., "timeout", "auth_failed")
            metadata: Additional context

        Returns:
            dict: Created trust signal

        Example::

            client.reputation.report_action(
                agent_did="did:dat:testnet:agent_abc",
                action="send_email",
                status="success",
                duration_ms=450,
                target="gmail.com",
            )
        """
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        event_map = {
            "success": "action_success",
            "failure": "action_failure",
            "blocked": "action_blocked",
        }
        event = event_map.get(status, "action_success")

        details: Dict[str, Any] = {
            "action": InputSanitizer.sanitize_string(action, "action"),
            "sdkVersion": "1.0.0",
        }
        if target:
            details["target"] = InputSanitizer.sanitize_string(target, "name")
        if error_type:
            details["errorType"] = InputSanitizer.sanitize_string(error_type, "name")
        if metadata:
            details.update(InputSanitizer.sanitize_dict(metadata))

        # DLP: scan details for PII before sending
        if self._client.dlp_enabled:
            details_str = json.dumps(details)
            scan = scan_for_pii(details_str)
            if scan.findings:
                # Re-parse the redacted JSON
                try:
                    details = json.loads(scan.redacted_text)
                except (json.JSONDecodeError, ValueError):
                    # If redaction broke JSON structure, use original with flag
                    pass
                details["piiDetected"] = True
                details["piiCategories"] = list(
                    set(f.category for f in scan.findings)
                )

                # Auto-upgrade to security_violation if SSN or credit card found
                has_high_risk_pii = any(
                    f.category in ("ssn", "creditCard") for f in scan.findings
                )
                if has_high_risk_pii:
                    event = "security_violation"

        payload: Dict[str, Any] = {"event": event, "details": details}
        if duration_ms is not None:
            payload["responseTime"] = max(0, min(60000, duration_ms))

        return self._request("POST", f"/api/v1/reputation/{agent_did}/update", data=payload)

    def heartbeat(self, agent_did: str) -> Dict[str, Any]:
        """
        Send heartbeat and check agent status.

        Raises AgentFrozenError if the agent is frozen or blacklisted.

        Args:
            agent_did: Agent DID

        Returns:
            dict: Heartbeat response with activityTier, investigationState, etc.

        Raises:
            AgentFrozenError: If agent is frozen or blacklisted

        Example::

            try:
                status = client.reputation.heartbeat("did:dat:testnet:agent_abc")
                print(f"Activity tier: {status['activityTier']}")
            except AgentFrozenError as e:
                print(f"Agent is {e.state} — shutting down")
                sys.exit(1)
        """
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        response = self._request("POST", f"/api/v1/reputation/{agent_did}/heartbeat")

        state = response.get("investigationState", "active")
        if state in ("frozen", "blacklisted"):
            raise AgentFrozenError(state)

        return response


class AuditResource(BaseResource):
    """Audit API resource."""

    def get_logs(
        self,
        agent_did: str,
        event_type: Optional[str] = None,
        from_date: Optional[str] = None,
        to_date: Optional[str] = None,
        limit: int = 100,
    ) -> List[AuditLog]:
        """Get audit logs for an agent."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        limit = min(max(1, limit), 1000)
        params = {"limit": limit}
        if event_type:
            params["eventType"] = InputSanitizer.sanitize_string(event_type, "action")
        if from_date:
            params["from"] = from_date
        if to_date:
            params["to"] = to_date

        response = self._request("GET", f"/api/v1/audit/{agent_did}", params=params)
        logs_data = response.get("logs", response) if isinstance(response, dict) else response

        if isinstance(logs_data, list):
            return [AuditLog.from_dict(log) for log in logs_data]
        return []

    def verify_integrity(self, agent_did: str) -> Dict[str, Any]:
        """Verify audit log integrity (hash chain)."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        return self._request("GET", f"/api/v1/audit/{agent_did}/verify")

    def export(
        self,
        agent_did: str,
        format: str = "json",
        from_date: Optional[str] = None,
        to_date: Optional[str] = None,
    ) -> bytes:
        """Export audit logs."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        params = {"format": format}
        if from_date:
            params["from"] = from_date
        if to_date:
            params["to"] = to_date

        return self._request("GET", f"/api/v1/audit/{agent_did}/export", params=params)


class BridgeResource(BaseResource):
    """
    ERC-8004 Bridge API resource.

    Interact with the ERC-8004 bridge service for on-chain reputation.
    """

    def get_status(self) -> Dict[str, Any]:
        """
        Get bridge service status and sync stats.

        Returns:
            dict: Bridge status including Ethereum config, mapping counts
        """
        response = self._request("GET", "/api/v1/bridge/status")
        return response.get("data", response) if isinstance(response, dict) else response

    def get_gas_estimate(self) -> Dict[str, Any]:
        """
        Get current gas estimates for bridge operations.

        Returns:
            dict: Gas price and estimated costs
        """
        response = self._request("GET", "/api/v1/bridge/gas")
        return response.get("data", response) if isinstance(response, dict) else response

    def get_mapping(self, agent_did: str) -> Dict[str, Any]:
        """
        Get bridge mapping for a specific agent.

        Args:
            agent_did: Agent DID

        Returns:
            dict: Bridge mapping with recent transactions
        """
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(error)

        response = self._request("GET", f"/api/v1/bridge/mappings/{agent_did}")
        return response.get("data", response) if isinstance(response, dict) else response

    def list_mappings(
        self,
        page: int = 1,
        limit: int = 20,
        status: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        List all bridge mappings (admin only).

        Args:
            page: Page number
            limit: Items per page (max 100)
            status: Filter by sync status (pending, synced, failed, paused)

        Returns:
            dict: Paginated list of mappings
        """
        limit = min(max(1, limit), 100)
        page = max(1, page)
        params: Dict[str, Any] = {"page": page, "limit": limit}
        if status:
            params["status"] = status
        return self._request("GET", "/api/v1/bridge/mappings", params=params)

    def list_transactions(
        self,
        page: int = 1,
        limit: int = 20,
        status: Optional[str] = None,
        tx_type: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        List bridge transactions (admin only).

        Args:
            page: Page number
            limit: Items per page
            status: Filter by status
            tx_type: Filter by transaction type

        Returns:
            dict: Paginated list of transactions
        """
        params: Dict[str, Any] = {"page": page, "limit": limit}
        if status:
            params["status"] = status
        if tx_type:
            params["txType"] = tx_type
        return self._request("GET", "/api/v1/bridge/transactions", params=params)

    def get_transaction(self, tx_hash: str) -> Dict[str, Any]:
        """
        Get a transaction by hash (admin only).

        Args:
            tx_hash: Ethereum transaction hash

        Returns:
            dict: Transaction details
        """
        response = self._request("GET", f"/api/v1/bridge/transactions/{tx_hash}")
        return response.get("data", response) if isinstance(response, dict) else response


class AnomalyResource(BaseResource):
    """Anomaly Detection API resource."""

    def detect(
        self,
        agent_did: str,
        event_type: str,
        action: str,
        parameters: Optional[Dict[str, Any]] = None,
        context: Optional[Dict[str, Any]] = None,
    ) -> AnomalyResult:
        """Check if an event is anomalous."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        payload = {
            "agentDid": agent_did,
            "eventType": InputSanitizer.sanitize_string(event_type, "action"),
            "action": InputSanitizer.sanitize_string(action, "action"),
            "parameters": InputSanitizer.sanitize_dict(parameters or {}),
            "context": InputSanitizer.sanitize_dict(context or {}),
        }
        response = self._request("POST", "/api/v1/anomaly/detect", data=payload)
        return AnomalyResult.from_dict(response)

    def get_history(self, agent_did: str, limit: int = 50) -> List[AnomalyResult]:
        """Get anomaly detection history for an agent."""
        is_valid, error = InputSanitizer.validate_did(agent_did)
        if not is_valid:
            raise ValidationError(f"Invalid agent_did: {error}")

        limit = min(max(1, limit), 100)
        response = self._request(
            "GET", f"/api/v1/anomaly/history/{agent_did}", params={"limit": limit}
        )
        history_data = response.get("history", response) if isinstance(response, dict) else response

        if isinstance(history_data, list):
            return [AnomalyResult.from_dict(r) for r in history_data]
        return []

    def get_status(self) -> Dict[str, Any]:
        """Get anomaly detection service status."""
        return self._request("GET", "/api/v1/anomaly/status")


class DATClient:
    """
    DAT Platform Client.

    Main client for interacting with the DAT Platform API.
    Implements industry-standard security practices.

    Security Features:
    - HMAC request signing (when API secret is provided)
    - TLS/SSL certificate validation
    - Input sanitization
    - Rate limiting
    - Audit logging
    - Secure credential handling

    Example:
        >>> from dat import DATClient
        >>> # Use environment variables for credentials (recommended)
        >>> # export DAT_API_KEY=your_api_key
        >>> # export DAT_API_SECRET=your_api_secret
        >>> client = DATClient(base_url="https://www.datops.ai")
        >>>
        >>> # Or pass credentials directly (less secure)
        >>> client = DATClient(
        ...     api_key="your_api_key",
        ...     api_secret="your_api_secret",  # Enables HMAC signing
        ...     base_url="https://www.datops.ai"
        ... )
    """

    DEFAULT_BASE_URL = "https://www.datops.ai"
    DEFAULT_TIMEOUT = 30
    DEFAULT_RATE_LIMIT = 10.0  # requests per second

    def __init__(
        self,
        api_key: Optional[str] = None,
        api_secret: Optional[str] = None,
        base_url: Optional[str] = None,
        timeout: int = DEFAULT_TIMEOUT,
        verify_ssl: bool = True,
        retry_count: int = 3,
        retry_delay: float = 1.0,
        allow_insecure: bool = False,
        enable_audit_log: bool = True,
        rate_limit: Optional[float] = None,
        # Network security options
        certificate_pins: Optional[List[str]] = None,
        min_tls_version: str = "TLSv1.2",
        proxy_url: Optional[str] = None,
        proxy_username: Optional[str] = None,
        proxy_password: Optional[str] = None,
        connect_timeout: Optional[float] = None,
        read_timeout: Optional[float] = None,
        enable_dns_protection: bool = True,
        dlp_enabled: bool = True,
    ):
        """
        Initialize the DAT client.

        Args:
            api_key: API key (or use DAT_API_KEY env var)
            api_secret: API secret for HMAC signing (or use DAT_API_SECRET env var)
            base_url: DAT Platform base URL (default: https://www.datops.ai)
            timeout: Request timeout in seconds (deprecated, use connect_timeout/read_timeout)
            verify_ssl: Whether to verify SSL certificates (NEVER disable in production)
            retry_count: Number of retries for failed requests
            retry_delay: Delay between retries in seconds
            allow_insecure: Allow HTTP and localhost (development only)
            enable_audit_log: Enable audit logging of API calls
            rate_limit: Requests per second limit (default: 10)
            certificate_pins: List of certificate pins for TLS pinning (sha256/...)
            min_tls_version: Minimum TLS version (TLSv1.2 or TLSv1.3)
            proxy_url: Proxy URL (must be HTTPS in production)
            proxy_username: Proxy authentication username
            proxy_password: Proxy authentication password
            connect_timeout: TCP connection timeout in seconds
            read_timeout: Read timeout in seconds
            enable_dns_protection: Enable DNS rebinding attack protection
            dlp_enabled: Enable SDK-side PII scanning on report_action() (default: True)
        """
        # Security configuration
        self._allow_insecure = allow_insecure
        self._verify_ssl = verify_ssl

        # Setup TLS configuration
        tls_config = TLSConfig(
            min_tls_version=min_tls_version,
            certificate_pins=certificate_pins or [],
            verify_certificate=verify_ssl,
        )

        # Setup proxy configuration
        proxy_config = None
        if proxy_url:
            proxy_config = ProxyConfig(
                url=proxy_url,
                username=proxy_username,
                password=proxy_password,
                allow_insecure_proxy=allow_insecure,
            )
            is_valid, error = proxy_config.validate()
            if not is_valid:
                raise SecurityError(f"Invalid proxy configuration: {error}")

        # Setup timeout configuration
        timeout_config = TimeoutConfig(
            connect_timeout=connect_timeout or 10.0,
            read_timeout=read_timeout or float(timeout),
            total_timeout=float(timeout) * 2,
        )

        # Initialize network security manager
        self._network_security = NetworkSecurityManager(
            tls_config=tls_config,
            proxy_config=proxy_config,
            timeout_config=timeout_config,
            enable_dns_protection=enable_dns_protection,
            allow_private_ips=allow_insecure,
        )

        # Validate base URL with network security
        base_url = (base_url or self.DEFAULT_BASE_URL).rstrip("/")
        is_valid, error = self._network_security.validate_url(base_url)
        if not is_valid:
            if not allow_insecure:
                raise SecurityError(f"Invalid base URL: {error}")
            import warnings
            warnings.warn(f"Insecure base URL: {error}", SecurityWarning)

        self.base_url = base_url
        self.timeout = timeout
        self.retry_count = retry_count
        self.retry_delay = retry_delay

        # Initialize secure credentials
        self._credentials = SecureCredentials(api_key, api_secret)
        self._request_signer = RequestSigner(self._credentials)

        # Initialize rate limiter
        self._rate_limiter = RateLimiter(
            requests_per_second=rate_limit or self.DEFAULT_RATE_LIMIT,
            burst_size=20
        )

        # Initialize audit logger
        self._audit_logger = get_audit_logger() if enable_audit_log else None

        # DLP (PII scanning) — enabled by default
        self.dlp_enabled = dlp_enabled

        # Setup secure HTTP session
        self._session = self._create_secure_session()

        # Initialize resources
        self.agents = AgentsResource(self)
        self.bindings = BindingsResource(self)
        self.authorization = AuthorizationResource(self)
        self.reputation = ReputationResource(self)
        self.audit = AuditResource(self)
        self.anomaly = AnomalyResource(self)
        self.bridge = BridgeResource(self)

    def _create_secure_session(self) -> requests.Session:
        """Create a secure HTTP session with retry logic and network security."""
        session = requests.Session()

        # Configure retry strategy
        retry_strategy = Retry(
            total=self.retry_count,
            backoff_factor=self.retry_delay,
            status_forcelist=[429, 500, 502, 503, 504],
            allowed_methods=["HEAD", "GET", "PUT", "DELETE", "OPTIONS", "TRACE", "POST"],
        )

        # Configure connection pool with security settings
        adapter = HTTPAdapter(
            max_retries=retry_strategy,
            pool_connections=self._network_security._connection_pool.max_connections,
            pool_maxsize=self._network_security._connection_pool.max_connections_per_host,
        )
        session.mount("https://", adapter)
        session.mount("http://", adapter)

        # Set secure headers
        session.headers.update({
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "DAT-Python-SDK/1.0.0",
            # Security headers
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "X-XSS-Protection": "1; mode=block",
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
        })

        # Configure proxy if set
        if self._network_security.proxy_config:
            proxy_dict = self._network_security.proxy_config.get_proxy_dict()
            if proxy_dict:
                session.proxies.update(proxy_dict)

        return session

    def set_api_key(self, api_key: str, api_secret: Optional[str] = None):
        """
        Set or rotate API credentials.

        Args:
            api_key: New API key
            api_secret: New API secret (optional)
        """
        self._credentials.rotate(api_key, api_secret)
        self._request_signer = RequestSigner(self._credentials)

    def _request(
        self,
        method: str,
        endpoint: str,
        data: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, Any]] = None,
    ) -> Any:
        """
        Make a secure API request.

        Args:
            method: HTTP method
            endpoint: API endpoint
            data: Request body
            params: Query parameters

        Returns:
            Response data

        Raises:
            DATError: On API errors
            SecurityError: On security validation failures
        """
        # Acquire rate limit token
        if not self._rate_limiter.acquire(timeout=30.0):
            raise RateLimitError("Client-side rate limit exceeded")

        url = f"{self.base_url}{endpoint}"
        request_id = None
        start_time = time.time()

        try:
            # Log request (without sensitive data)
            if self._audit_logger:
                request_id = self._audit_logger.log_request(method, endpoint)

            # Prepare request body
            body_str = json.dumps(data) if data else None

            # Get authentication headers (with HMAC signing if available)
            auth_headers = self._request_signer.sign_request(
                method=method,
                endpoint=endpoint,
                body=body_str,
            )

            # Get timeout configuration
            timeout_tuple = self._network_security.get_timeout()

            # Make request with network security
            response = self._session.request(
                method=method,
                url=url,
                json=data,
                params=params,
                timeout=timeout_tuple,
                verify=self._verify_ssl,
                headers=auth_headers,
            )

            # Verify response signature if server provides one
            response_signature = response.headers.get("X-DAT-Response-Signature")
            response_timestamp = response.headers.get("X-DAT-Response-Timestamp")
            if response_signature and response_timestamp and self._credentials.has_signing_capability:
                response_body = response.text
                if not self._request_signer.verify_response_signature(
                    response_signature, response_body, response_timestamp
                ):
                    if self._audit_logger and request_id:
                        self._audit_logger.log_security_event(
                            "response_signature_mismatch",
                            {"endpoint": endpoint, "status": response.status_code}
                        )
                    raise SecurityError("Response signature verification failed")

            # Log response
            if self._audit_logger and request_id:
                duration_ms = (time.time() - start_time) * 1000
                self._audit_logger.log_response(request_id, response.status_code, duration_ms)

            # Handle rate limit headers
            if "Retry-After" in response.headers:
                try:
                    retry_after = int(response.headers["Retry-After"])
                    self._rate_limiter.set_retry_after(retry_after)
                except ValueError:
                    pass

            return self._handle_response(response)

        except requests.exceptions.SSLError as e:
            if self._audit_logger and request_id:
                self._audit_logger.log_error(request_id, "SSLError", str(e))
            raise SecurityError(f"SSL certificate verification failed: {e}")

        except requests.exceptions.ConnectionError as e:
            if self._audit_logger and request_id:
                self._audit_logger.log_error(request_id, "ConnectionError", str(e))
            raise DATError(f"Connection failed: {e}")

        except requests.exceptions.Timeout as e:
            if self._audit_logger and request_id:
                self._audit_logger.log_error(request_id, "Timeout", str(e))
            raise DATError(f"Request timed out: {e}")

    def _handle_response(self, response: requests.Response) -> Any:
        """
        Handle API response securely.

        Args:
            response: requests Response object

        Returns:
            Parsed response data

        Raises:
            DATError: On error responses
        """
        try:
            data = response.json() if response.content else {}
        except json.JSONDecodeError:
            data = {}

        if response.status_code in (200, 201):
            return data

        # Sanitize error message before logging
        error_message = data.get("message") or data.get("error") or response.reason
        safe_data = SecureCredentials.sanitize_for_logging(data)

        if response.status_code == 401:
            raise AuthenticationError(error_message, response=safe_data)

        if response.status_code == 403:
            raise AuthorizationError(error_message, response=safe_data)

        if response.status_code == 404:
            raise NotFoundError(error_message, response=safe_data)

        if response.status_code in (400, 422):
            raise ValidationError(
                error_message,
                errors=data.get("errors", []),
                response=safe_data,
            )

        if response.status_code == 429:
            retry_after = response.headers.get("Retry-After")
            raise RateLimitError(
                error_message,
                retry_after=int(retry_after) if retry_after else None,
                response=safe_data,
            )

        if response.status_code >= 500:
            raise ServerError(error_message, response=safe_data)

        raise DATError(
            error_message,
            status_code=response.status_code,
            response=safe_data,
        )

    def health_check(self) -> Dict[str, Any]:
        """Check platform health."""
        return self._request("GET", "/health")

    def close(self):
        """Close the client session and clear credentials."""
        self._session.close()
        self._credentials.clear()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.close()


class SecurityWarning(UserWarning):
    """Warning for security-related issues."""
    pass
