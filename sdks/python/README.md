# DAT Python SDK

Official Python SDK for the DAT Platform - the identity and trust layer for AI agents.

## Installation

```bash
pip install datops-dat-sdk
```

Or install from source:

```bash
git clone https://github.com/scloud57185/dat-framework.git
cd dat-platform/sdks/python
pip install -e .
```

## Getting Your API Key

1. **Sign up** at [datops.ai/pages/signup.html](https://www.datops.ai/pages/signup.html)
   — choose Individual (personal workspace) or Organization
2. **Log in** at [datops.ai/pages/login.html](https://www.datops.ai/pages/login.html)
3. Go to **SDK Keys** in the dashboard sidebar
4. Click **Generate New Key** — give it a name, copy the key (shown once)
5. Use the key in your code or set it as an environment variable:
   ```bash
   export DAT_API_KEY="dat_sk_..."
   ```

## Trust Shield Badge

Show your agent's live trust score with a clickable badge that links to your public profile:

```markdown
[![DAT Trust](https://www.datops.ai/api/v1/badge/<your-agent-did>.svg)](https://www.datops.ai/pages/registry?agent=<your-agent-did>)
```

Options: `?style=flat|plastic` and `?label=Custom+Label`

The badge URL is also shown on your **SDK Keys** dashboard page — just copy and paste.

## Quick Start

```python
import os
from dat import DATClient

# Initialize the client
client = DATClient(
    api_key=os.environ.get("DAT_API_KEY"),
    base_url="https://www.datops.ai"
)

# Register an AI agent
agent = client.agents.register(
    name="Shopping Assistant",
    description="AI agent for product search and purchases",
    capabilities=["search", "purchase", "recommend"],
    provider_organization="ACME Corp",
    provider_email="agents@acme.com"
)

print(f"Agent registered with DID: {agent.did}")
print(f"API Key (save this!): {agent.api_key}")
```

## Features

### Agent Management

```python
# Register a new agent
agent = client.agents.register(
    name="My Agent",
    description="Description of what my agent does",
    capabilities=["chat", "search", "analyze"]
)

# Get agent by DID
agent = client.agents.get("did:dat:testnet:agent_abc123")

# List all agents
agents = client.agents.list(limit=10)

# Update agent
updated = client.agents.update(
    did=agent.did,
    description="Updated description"
)

# Request verification
result = client.agents.verify(
    did=agent.did,
    level="standard",
    attestations=[{
        "type": "code_audit",
        "issuer": "Security Firm",
        "certificate_url": "https://..."
    }]
)

# Rotate API key
new_key = client.agents.rotate_api_key(agent.did)
```

### Human-Agent Bindings

```python
# Create a binding between human and agent
binding = client.bindings.create(
    human_did="did:dat:testnet:human_xyz",
    agent_did="did:dat:testnet:agent_abc",
    scopes=["search", "purchase"],
    spending_limit=500.00,
    spending_currency="USD",
    spending_period="daily",
    expires_in_days=30
)

# Revoke a binding
client.bindings.revoke(binding.binding_id, reason="User requested")
```

### Authorization Checks

```python
from dat.models import ActionType

# Check if an action is authorized
result = client.authorization.check(
    agent_did="did:dat:testnet:agent_abc",
    action_type=ActionType.TRANSACTION,
    action_name="purchase",
    amount=99.99,
    context={"item": "laptop", "merchant": "TechStore"}
)

if result.allowed:
    print("Action authorized!")
elif result.requires_step_up:
    print(f"Step-up authentication required: {result.step_up_method}")
else:
    print(f"Action denied: {result.reason}")
```

### Reputation & Trust Signals

```python
# Get agent's reputation score
reputation = client.reputation.get_score("did:dat:testnet:agent_abc")
print(f"Trust Score: {reputation.trust_score}")
print(f"Success Rate: {reputation.success_rate}%")

# Add a trust signal
signal = client.reputation.add_signal(
    agent_did="did:dat:testnet:agent_abc",
    signal_type="positive",
    source="user_feedback",
    value=0.8,
    metadata={"feedback": "Great service!"}
)

# Get leaderboard
top_agents = client.reputation.get_leaderboard(limit=10)
```

### Heartbeat & Kill-Switch

```python
from dat.exceptions import AgentFrozenError

# Send a heartbeat — learns if agent is frozen/blacklisted
try:
    hb = client.reputation.heartbeat("did:dat:testnet:agent_abc")
    print(f"Status: {hb['investigationState']}")  # 'active' | 'investigating' | 'frozen' | 'blacklisted'
    print(f"Activity tier: {hb['activityTier']}")
except AgentFrozenError as e:
    print(f"Agent is {e.state} — halt all operations")
```

### Structured Action Reporting

```python
# Report agent actions with structured metadata
client.reputation.report_action(
    agent_did="did:dat:testnet:agent_abc",
    action="send_email",           # tool/function name
    status="success",              # "success" | "failure" | "blocked"
    duration_ms=450,               # execution time
    target="gmail.com",            # domain/service/resource
    metadata={"recipient_count": 3} # any extra context
)

# Failures include error type
client.reputation.report_action(
    agent_did="did:dat:testnet:agent_abc",
    action="query_db",
    status="failure",
    duration_ms=5000,
    error_type="timeout",
    target="analytics-db"
)
```

### SDK-Side PII Scanning (DLP)

```python
from dat import scan_for_pii

# Standalone scan
result = scan_for_pii("SSN is 123-45-6789 and card 4111111111111111")
print(result.findings)
# [DlpFinding(category='ssn', match='123-45-6789', ...), DlpFinding(category='credit_card', ...)]
print(result.redacted_text)
# 'SSN is [SSN_REDACTED] and card [CREDIT_CARD_REDACTED]'

# DLP is automatically applied inside report_action()
# PII in metadata is redacted before leaving your infrastructure
# SSN or credit card findings auto-upgrade the event to 'security_violation'

# Opt out of DLP:
client = DATClient(api_key="...", dlp_enabled=False)
```

### Audit Logs

```python
# Get audit logs
logs = client.audit.get_logs(
    agent_did="did:dat:testnet:agent_abc",
    event_type="transaction",
    from_date="2026-01-01",
    to_date="2026-01-31"
)

for log in logs:
    print(f"{log.timestamp}: {log.action} - {log.result}")

# Verify audit log integrity
integrity = client.audit.verify_integrity("did:dat:testnet:agent_abc")
print(f"Integrity verified: {integrity['verified']}")
```

### Anomaly Detection

```python
# Check for anomalous behavior
result = client.anomaly.detect(
    agent_did="did:dat:testnet:agent_abc",
    event_type="api_call",
    action="data_export",
    parameters={"records": 10000},
    context={"time": "03:00", "location": "unknown"}
)

if result.is_anomalous:
    print(f"Anomaly detected! Risk score: {result.risk_score}")
    print(f"Type: {result.anomaly_type}")
    print(f"Recommendation: {result.recommendation}")
```

## Error Handling

```python
from dat.exceptions import (
    DATError,
    AuthenticationError,
    AuthorizationError,
    NotFoundError,
    ValidationError,
    RateLimitError
)

try:
    agent = client.agents.get("did:dat:testnet:nonexistent")
except NotFoundError as e:
    print(f"Agent not found: {e.message}")
except AuthenticationError as e:
    print(f"Authentication failed: {e.message}")
except RateLimitError as e:
    print(f"Rate limited. Retry after {e.retry_after} seconds")
except DATError as e:
    print(f"API error [{e.status_code}]: {e.message}")
```

## Configuration

### Environment Variables

```bash
export DAT_API_KEY="your_api_key"
export DAT_BASE_URL="https://www.datops.ai"
```

```python
import os
from dat import DATClient

client = DATClient(
    api_key=os.environ.get("DAT_API_KEY"),
    base_url=os.environ.get("DAT_BASE_URL", "http://localhost:8080")
)
```

### Advanced Configuration

```python
client = DATClient(
    api_key="your_api_key",
    base_url="https://www.datops.ai",
    timeout=60,           # Request timeout in seconds
    verify_ssl=True,      # Verify SSL certificates
    retry_count=3,        # Number of retries
    retry_delay=1.0       # Delay between retries
)
```

## Context Manager

```python
with DATClient(api_key="your_api_key") as client:
    agent = client.agents.register(name="My Agent")
    # Connection automatically closed when done
```

## Integration Examples

### With LangChain

```python
from langchain.agents import initialize_agent
from dat import DATClient

# Initialize DAT client
dat = DATClient(api_key="your_key")

# Create a DAT-verified agent
agent = dat.agents.register(
    name="LangChain Agent",
    capabilities=["search", "analyze"]
)

# Before each action, check authorization
def authorized_tool_call(tool_name: str, **kwargs):
    result = dat.authorization.check(
        agent_did=agent.did,
        action_type="tool_call",
        action_name=tool_name,
        parameters=kwargs
    )

    if not result.allowed:
        raise PermissionError(f"Action not authorized: {result.reason}")

    # Proceed with tool call
    return original_tool_call(tool_name, **kwargs)
```

### With MCP (Model Context Protocol)

```python
from dat import DATClient

dat = DATClient(api_key="your_key")

# Register your MCP server as an agent
agent = dat.agents.register(
    name="MCP Server",
    capabilities=["filesystem", "database"],
    endpoints={
        "primary": "http://localhost:3000/mcp",
        "health": "http://localhost:3000/health"
    }
)

# Verify each MCP tool call
@mcp.tool()
def read_file(path: str):
    result = dat.authorization.check(
        agent_did=agent.did,
        action_type="data_access",
        action_name="read_file",
        parameters={"path": path}
    )

    if not result.allowed:
        return {"error": "Not authorized"}

    # Proceed with file read
    with open(path) as f:
        return f.read()
```

## API Reference

See the [full API documentation](https://www.datops.ai) for detailed information on all available methods.

## Contributing

Contributions are welcome! Please see our [Contributing Guide](CONTRIBUTING.md) for details.

## License

Copyright 2026 DatOps, Inc. All rights reserved. Proprietary and confidential.
