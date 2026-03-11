# DAT JavaScript/TypeScript SDK

Official JavaScript/TypeScript SDK for the DAT Platform - the identity and trust layer for AI agents.

## Installation

```bash
npm install @datops/dat-sdk
# or
yarn add @datops/dat-sdk
# or
pnpm add @datops/dat-sdk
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

```typescript
import { DATClient } from '@datops/dat-sdk';

// Initialize the client
const client = new DATClient({
  apiKey: process.env.DAT_API_KEY,
  baseUrl: 'https://www.datops.ai'
});

// Register an AI agent
const agent = await client.agents.register({
  name: 'Shopping Assistant',
  description: 'AI agent for product search and purchases',
  capabilities: ['search', 'purchase', 'recommend'],
  providerOrganization: 'ACME Corp',
  providerEmail: 'agents@acme.com'
});

console.log(`Agent registered with DID: ${agent.did}`);
console.log(`API Key (save this!): ${agent.apiKey}`);
```

## Features

### Agent Management

```typescript
// Register a new agent
const agent = await client.agents.register({
  name: 'My Agent',
  description: 'Description of what my agent does',
  capabilities: ['chat', 'search', 'analyze']
});

// Get agent by DID
const agent = await client.agents.get('did:dat:testnet:agent_abc123');

// List all agents
const agents = await client.agents.list({ limit: 10 });

// Update agent
const updated = await client.agents.update(agent.did, {
  description: 'Updated description'
});

// Request verification
const result = await client.agents.verify(
  agent.did,
  'standard',
  [{ type: 'code_audit', issuer: 'Security Firm' }]
);

// Rotate API key
const newKey = await client.agents.rotateApiKey(agent.did);

// Kill switch - disable agent
await client.agents.disable(agent.did, 'Security concern');
```

### Human-Agent Bindings

```typescript
// Create a binding between human and agent
const binding = await client.bindings.create({
  humanDid: 'did:dat:testnet:human_xyz',
  agentDid: 'did:dat:testnet:agent_abc',
  scopes: ['search', 'purchase'],
  spendingLimit: 500,
  spendingCurrency: 'USD',
  spendingPeriod: 'daily',
  expiresInDays: 30
});

// Revoke a binding
await client.bindings.revoke(binding.bindingId, 'User requested');
```

### Authorization Checks

```typescript
import { ActionType } from '@datops/dat-sdk';

// Check if an action is authorized
const result = await client.authorization.check({
  agentDid: 'did:dat:testnet:agent_abc',
  actionType: ActionType.TRANSACTION,
  actionName: 'purchase',
  amount: 99.99,
  context: { item: 'laptop', merchant: 'TechStore' }
});

if (result.allowed) {
  console.log('Action authorized!');
} else if (result.requiresStepUp) {
  console.log(`Step-up auth required: ${result.stepUpMethod}`);
} else {
  console.log(`Denied: ${result.reason}`);
}
```

### Reputation & Trust Signals

```typescript
// Get agent's reputation score
const reputation = await client.reputation.getScore('did:dat:testnet:agent_abc');
console.log(`Trust Score: ${reputation.trustScore}`);
console.log(`Success Rate: ${reputation.successRate}%`);

// Add a trust signal
const signal = await client.reputation.addSignal({
  agentDid: 'did:dat:testnet:agent_abc',
  signalType: 'positive',
  source: 'user_feedback',
  value: 0.8,
  metadata: { feedback: 'Great service!' }
});

// Get leaderboard
const topAgents = await client.reputation.getLeaderboard(10);
```

### Heartbeat & Kill-Switch

```typescript
import { AgentFrozenError } from '@datops/dat-sdk';

// Send a heartbeat — learns if agent is frozen/blacklisted
try {
  const hb = await client.reputation.heartbeat('did:dat:testnet:agent_abc');
  console.log(`Status: ${hb.investigationState}`);  // 'active' | 'investigating' | 'frozen' | 'blacklisted'
  console.log(`Activity tier: ${hb.activityTier}`);
} catch (error) {
  if (error instanceof AgentFrozenError) {
    console.log(`Agent is ${error.state} — halt all operations`);
  }
}
```

### Structured Action Reporting

```typescript
// Report agent actions with structured metadata
await client.reputation.reportAction('did:dat:testnet:agent_abc', {
  action: 'send_email',           // tool/function name
  status: 'success',              // 'success' | 'failure' | 'blocked'
  durationMs: 450,                // execution time
  target: 'gmail.com',            // domain/service/resource
  metadata: { recipient_count: 3 } // any extra context
});

// Failures include error type
await client.reputation.reportAction('did:dat:testnet:agent_abc', {
  action: 'query_db',
  status: 'failure',
  durationMs: 5000,
  errorType: 'timeout',
  target: 'analytics-db'
});
```

### SDK-Side PII Scanning (DLP)

```typescript
import { scanForPII } from '@datops/dat-sdk';

// Standalone scan
const result = scanForPII('SSN is 123-45-6789 and card 4111111111111111');
console.log(result.findings);
// [{ category: 'ssn', match: '123-45-6789', ... }, { category: 'creditCard', match: '4111...', ... }]
console.log(result.redactedText);
// 'SSN is [SSN_REDACTED] and card [CREDIT_CARD_REDACTED]'

// DLP is automatically applied inside reportAction()
// PII in metadata is redacted before leaving your infrastructure
// SSN or credit card findings auto-upgrade the event to 'security_violation'

// Opt out of DLP:
const client = new DATClient({ apiKey: '...', dlpEnabled: false });
```

### Audit Logs

```typescript
// Get audit logs
const logs = await client.audit.getLogs('did:dat:testnet:agent_abc', {
  eventType: 'transaction',
  from: '2026-01-01',
  to: '2026-01-31'
});

for (const log of logs) {
  console.log(`${log.timestamp}: ${log.action} - ${log.result}`);
}

// Verify audit log integrity
const integrity = await client.audit.verifyIntegrity('did:dat:testnet:agent_abc');
console.log(`Integrity verified: ${integrity.verified}`);

// Export logs
const exportResult = await client.audit.export('did:dat:testnet:agent_abc', {
  format: 'json',
  from: '2026-01-01',
  to: '2026-01-31'
});
```

### Anomaly Detection

```typescript
// Check for anomalous behavior
const result = await client.anomaly.detect({
  agentDid: 'did:dat:testnet:agent_abc',
  eventType: 'api_call',
  action: 'data_export',
  parameters: { records: 10000 },
  context: { time: '03:00', location: 'unknown' }
});

if (result.isAnomalous) {
  console.log(`Anomaly detected! Risk score: ${result.riskScore}`);
  console.log(`Type: ${result.anomalyType}`);
  console.log(`Recommendation: ${result.recommendation}`);
}

// Get active alerts
const alerts = await client.anomaly.getAlerts({ severity: 'high' });

// Get risk profile
const profile = await client.anomaly.getRiskProfile('did:dat:testnet:agent_abc');
```

## Error Handling

```typescript
import {
  DATError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  RateLimitError
} from '@datops/dat-sdk';

try {
  const agent = await client.agents.get('did:dat:testnet:nonexistent');
} catch (error) {
  if (error instanceof NotFoundError) {
    console.log(`Agent not found: ${error.message}`);
  } else if (error instanceof AuthenticationError) {
    console.log(`Authentication failed: ${error.message}`);
  } else if (error instanceof RateLimitError) {
    console.log(`Rate limited. Retry after ${error.retryAfter} seconds`);
  } else if (error instanceof ValidationError) {
    console.log(`Validation errors: ${error.errors.map(e => e.message).join(', ')}`);
  } else if (error instanceof DATError) {
    console.log(`API error [${error.statusCode}]: ${error.message}`);
  }
}
```

## Configuration

### Environment Variables

```bash
export DAT_API_KEY="your_api_key"
export DAT_BASE_URL="https://www.datops.ai"
```

```typescript
const client = new DATClient({
  apiKey: process.env.DAT_API_KEY,
  baseUrl: process.env.DAT_BASE_URL
});
```

### Advanced Configuration

```typescript
const client = new DATClient({
  apiKey: 'your_api_key',
  baseUrl: 'https://www.datops.ai',
  timeout: 60000,        // Request timeout in ms
  retryCount: 3,         // Number of retries
  retryDelay: 1000,      // Delay between retries in ms
  headers: {             // Custom headers
    'X-Custom-Header': 'value'
  }
});
```

## Integration Examples

### With LangChain

```typescript
import { DATClient, ActionType } from '@datops/dat-sdk';
import { Tool } from 'langchain/tools';

const dat = new DATClient({ apiKey: 'your_key' });

// Create a DAT-verified tool wrapper
class DATVerifiedTool extends Tool {
  constructor(
    private readonly agentDid: string,
    private readonly wrappedTool: Tool
  ) {
    super();
  }

  async _call(input: string): Promise<string> {
    // Check authorization before calling tool
    const result = await dat.authorization.check({
      agentDid: this.agentDid,
      actionType: ActionType.TOOL_CALL,
      actionName: this.wrappedTool.name,
      parameters: { input }
    });

    if (!result.allowed) {
      throw new Error(`Not authorized: ${result.reason}`);
    }

    return this.wrappedTool._call(input);
  }
}
```

### With MCP (Model Context Protocol)

```typescript
import { DATClient } from '@datops/dat-sdk';
import { Server } from '@modelcontextprotocol/sdk/server';

const dat = new DATClient({ apiKey: 'your_key' });

// Register MCP server as a DAT agent
const agent = await dat.agents.register({
  name: 'MCP File Server',
  capabilities: ['read_file', 'write_file', 'list_directory'],
  endpoints: {
    primary: 'http://localhost:3000/mcp',
    healthCheck: 'http://localhost:3000/health'
  }
});

// Wrap MCP tools with DAT authorization
server.setRequestHandler('tools/call', async (request) => {
  const result = await dat.authorization.check({
    agentDid: agent.did,
    actionType: 'tool_call',
    actionName: request.params.name,
    parameters: request.params.arguments
  });

  if (!result.allowed) {
    return { error: `Not authorized: ${result.reason}` };
  }

  // Proceed with tool execution
  return originalHandler(request);
});
```

### With Express Middleware

```typescript
import express from 'express';
import { DATClient } from '@datops/dat-sdk';

const app = express();
const dat = new DATClient({ apiKey: 'your_key' });

// DAT authentication middleware
const datAuth = async (req, res, next) => {
  const agentDid = req.headers['x-agent-did'];

  if (!agentDid) {
    return res.status(401).json({ error: 'Agent DID required' });
  }

  try {
    const agent = await dat.agents.get(agentDid);

    if (agent.verificationStatus !== 'verified') {
      return res.status(403).json({ error: 'Agent not verified' });
    }

    req.agent = agent;
    next();
  } catch (error) {
    return res.status(403).json({ error: 'Invalid agent' });
  }
};

app.use('/api', datAuth);
```

## TypeScript Support

This SDK is written in TypeScript and includes full type definitions. All types are exported for your convenience:

```typescript
import type {
  Agent,
  AgentCard,
  Binding,
  AuthorizationResult,
  ReputationScore,
  TrustSignal,
  AuditLog,
  AnomalyResult,
  VerificationStatus,
  ActionType
} from '@datops/dat-sdk';
```

## Browser Support

This SDK can be used in browsers that support the Fetch API. For older browsers, you may need a polyfill.

```html
<script type="module">
  import { DATClient } from 'https://cdn.jsdelivr.net/npm/@datops/dat-sdk/dist/index.mjs';

  const client = new DATClient({
    apiKey: 'your_api_key'
  });
</script>
```

## API Reference

See the [full API documentation](https://www.datops.ai) for detailed information on all available methods.

## Contributing

Contributions are welcome! Please see our [Contributing Guide](CONTRIBUTING.md) for details.

## License

Copyright 2026 DatOps, Inc. All rights reserved. Proprietary and confidential.
