# @dat/agent-sdk

**A DatOps Product**

TypeScript SDK for integrating AI agents with DAT (Decentralized Agent Trust) - the identity and trust infrastructure for AI agents.

## Installation

```bash
npm install @dat/agent-sdk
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

Show your agent's live trust score with a clickable badge that links to your public profile on the [DAT Trust Registry](https://www.datops.ai/pages/registry.html):

```markdown
[![DAT Trust](https://www.datops.ai/api/v1/badge/<your-agent-did>.svg)](https://www.datops.ai/pages/registry?agent=<your-agent-did>)
```

Options: `?style=flat|plastic` and `?label=Custom+Label`

Your agent DID and ready-to-paste badge markdown are shown on the **SDK Keys** dashboard page after generating a key.

## Quick Start

```typescript
import { createDATClient, generateKeyPair, generateAgentDid } from '@dat/agent-sdk';

// Generate a new key pair (or use existing keys)
const { privateKey, publicKey } = await generateKeyPair();
const agentDid = generateAgentDid(publicKey, 'testnet');

// Create the DAT client
const dat = createDATClient({
  agentDid,
  privateKey,
  network: 'testnet',
});

// Check authorization before performing actions
const authResult = await dat.authorize({
  type: 'tool_call',
  name: 'send_email',
  parameters: { to: 'user@example.com' },
});

if (authResult.allowed) {
  // Proceed with action
  await performAction();

  // Log the event
  await dat.logEvent({
    action: { type: 'tool_call', name: 'send_email' },
    result: { status: 'success', responseTime: 150 },
  });
}
```

## Features

- **Agent Identity**: Cryptographic identity using DIDs (Decentralized Identifiers)
- **Request Signing**: Ed25519 signatures for all API requests
- **Authorization**: Check permissions before performing actions
- **Human-Agent Binding**: Manage delegation chains and consent
- **Event Logging**: Audit trail for all agent actions
- **Gateway Proxy**: MCP and A2A protocol support through DAT gateway

## Configuration

```typescript
interface DATClientConfig {
  // Required
  agentDid: string;        // Agent's DID (e.g., did:dat:testnet:agent_xxx)
  privateKey: Uint8Array;  // Ed25519 private key (32 bytes)

  // Optional
  baseUrl?: string;        // Custom API endpoint
  network?: 'mainnet' | 'testnet' | 'local';
  apiKey?: string;         // Additional API key authentication
  timeout?: number;        // Request timeout in ms (default: 30000)
  debug?: boolean;         // Enable debug logging
  retry?: {
    maxRetries: number;
    baseDelay: number;
    maxDelay: number;
  };
}
```

## API Reference

### Identity Operations

```typescript
// Get agent information
const agentCard = await dat.getAgent();

// Update agent card
await dat.updateAgentCard({
  description: 'Updated description',
  endpoints: { primary: 'https://new-endpoint.com' },
});

// Request verification
await dat.requestVerification('enhanced', [
  { type: 'code_audit', issuer: 'SecureAI Audits' },
]);

// Resolve a DID
const didDocument = await dat.resolveDid('did:dat:mainnet:agent_xyz');
```

### Binding Operations

```typescript
// Create a binding with a human
const binding = await dat.createBinding({
  humanDid: 'did:dat:mainnet:human_abc',
  scopes: ['read', 'write', 'purchase'],
  expiresAt: new Date(Date.now() + 86400000), // 24 hours
  spendingLimits: {
    maxAmount: 100,
    currency: 'USD',
    period: 'daily',
  },
});

// Create a session
const session = await dat.createSession(binding.bindingId);

// Record consent
await dat.recordConsent({
  bindingId: binding.bindingId,
  consentType: 'data_processing',
  description: 'Process user data for recommendations',
  dataCategories: ['preferences', 'history'],
  purposes: ['personalization'],
});

// Create a delegation to another agent
await dat.createDelegation({
  toAgentDid: 'did:dat:testnet:agent_helper',
  scopes: ['read'],
  expiresAt: new Date(Date.now() + 3600000), // 1 hour
});
```

### Authorization

```typescript
// Check if action is allowed
const result = await dat.authorize({
  type: 'transaction',
  name: 'purchase',
  amount: 50,
  currency: 'USD',
}, {
  humanDid: 'did:dat:mainnet:human_abc',
  bindingId: binding.bindingId,
});

if (result.requiresStepUp) {
  // Handle step-up authentication
  console.log(`Step-up required: ${result.stepUpMethod}`);
}

// Batch authorization
const results = await dat.authorizeBatch([
  { type: 'data_access', name: 'read_profile' },
  { type: 'message', name: 'send_notification' },
], { humanDid: 'did:dat:mainnet:human_abc' });
```

### Monitoring

```typescript
// Log an event
await dat.logEvent({
  action: { type: 'tool_call', name: 'search', parameters: { query: 'test' } },
  result: { status: 'success', responseTime: 100 },
  humanDid: 'did:dat:mainnet:human_abc',
});

// Get events
const events = await dat.getEvents({
  from: new Date(Date.now() - 86400000),
  limit: 100,
});

// Get risk assessment
const risk = await dat.getRiskAssessment();
console.log(`Risk score: ${risk.riskScore}`);

// Get reputation
const reputation = await dat.getReputation();
console.log(`Trust score: ${reputation.trustScore}`);
```

### Credential Management

```typescript
import { CredentialType } from '@dat/agent-sdk';

// Create a new API key credential
const credential = await dat.createCredential({
  type: CredentialType.API_KEY,
  name: 'Production API Key',
  description: 'API key for production environment',
  scopes: ['read', 'write'],
  allowedIPs: ['203.0.113.0/24'],
  expiresAt: new Date(Date.now() + 365 * 86400000).toISOString(), // 1 year
});

// Save the credential value - it's only returned on creation
console.log('API Key:', credential.credential);

// List all credentials
const { credentials } = await dat.listCredentials({
  type: 'api_key',
  status: 'active',
});

// Get a specific credential
const cred = await dat.getCredential(credential.id);

// Update credential
await dat.updateCredential(credential.id, {
  name: 'Updated API Key Name',
  scopes: ['read', 'write', 'admin'],
});

// Rotate a credential (creates new, marks old as rotated)
const newCredential = await dat.rotateCredential(credential.id, {
  reason: 'Scheduled rotation',
});

// Revoke a credential
await dat.revokeCredential(credential.id, 'No longer needed');
```

### Webhook Management

```typescript
import { WebhookEventType } from '@dat/agent-sdk';

// Get available event types
const { events } = await dat.getWebhookEventTypes();
console.log('Available events:', events.map(e => e.type));

// Register a webhook
const webhook = await dat.createWebhook({
  url: 'https://your-server.com/webhooks/dat',
  events: [
    WebhookEventType.AGENT_UPDATED,
    WebhookEventType.CREDENTIAL_CREATED,
    WebhookEventType.CREDENTIAL_ROTATED,
    WebhookEventType.BINDING_CREATED,
  ],
  description: 'Production webhook',
  customHeaders: {
    'X-Custom-Header': 'my-value',
  },
});

// Save the webhook secret for signature verification
console.log('Webhook Secret:', webhook.secret);

// List all webhooks
const { webhooks } = await dat.listWebhooks({ active: true });

// Update webhook
await dat.updateWebhook(webhook.id, {
  events: [...webhook.events, WebhookEventType.REPUTATION_UPDATED],
});

// Test a webhook
const testResult = await dat.testWebhook(webhook.id);
if (testResult.success) {
  console.log(`Test delivered in ${testResult.responseTimeMs}ms`);
} else {
  console.log('Test failed:', testResult.error);
}

// Get delivery history
const { deliveries } = await dat.getWebhookDeliveries(webhook.id, {
  status: 'failed',
  limit: 10,
});

// Retry a failed delivery
await dat.retryWebhookDelivery(webhook.id, deliveries[0].id);

// Delete webhook
await dat.deleteWebhook(webhook.id);
```

### Webhook Signature Verification

When receiving webhooks, verify the signature:

```typescript
import crypto from 'crypto';

function verifyWebhookSignature(
  payload: string,
  signature: string,
  timestamp: string,
  secret: string
): boolean {
  const signedPayload = `${timestamp}.${payload}`;
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(`sha256=${expectedSignature}`)
  );
}

// Express webhook handler
app.post('/webhooks/dat', express.raw({ type: 'application/json' }), (req, res) => {
  const signature = req.headers['x-dat-webhook-signature'] as string;
  const timestamp = req.headers['x-dat-webhook-timestamp'] as string;
  const payload = req.body.toString();

  if (!verifyWebhookSignature(payload, signature, timestamp, WEBHOOK_SECRET)) {
    return res.status(401).send('Invalid signature');
  }

  const event = JSON.parse(payload);
  console.log('Received event:', event.type);

  // Process the webhook
  switch (event.type) {
    case 'agent.updated':
      handleAgentUpdate(event.data);
      break;
    case 'credential.rotated':
      handleCredentialRotation(event.data);
      break;
    // ... handle other events
  }

  res.status(200).send('OK');
});
```

### Gateway (MCP/A2A)

```typescript
// Execute MCP tool call through DAT gateway
const result = await dat.mcpToolCall('weather', {
  location: 'San Francisco',
}, { humanDid: 'did:dat:mainnet:human_abc' });

// Send A2A message
await dat.a2aMessage('did:dat:mainnet:agent_other', {
  type: 'request',
  content: 'Please process this task',
});

// Create A2A task
const task = await dat.a2aTask('did:dat:mainnet:agent_worker', {
  type: 'data_processing',
  input: { data: [1, 2, 3] },
});
```

## Request Interceptor

For automatic request signing with existing HTTP clients:

```typescript
import { DATInterceptor } from '@dat/agent-sdk';

const interceptor = new DATInterceptor({
  agentDid: 'did:dat:testnet:agent_xxx',
  privateKey,
  humanDid: 'did:dat:testnet:human_abc',
});

// With fetch
const signedFetch = interceptor.createFetch();
const response = await signedFetch('https://api.example.com/data');

// With Axios
import axios from 'axios';
const axiosInstance = axios.create();
axiosInstance.interceptors.request.use(
  interceptor.createAxiosInterceptor().request
);
```

## Validation Middleware

For validating incoming DAT-signed requests:

```typescript
import express from 'express';
import { createValidationMiddleware } from '@dat/agent-sdk';

const app = express();

app.use(createValidationMiddleware({
  publicKeyResolver: async (agentDid) => {
    // Resolve public key from your identity service
    const response = await fetch(`/api/v1/did/${agentDid}`);
    const doc = await response.json();
    return doc.publicKey;
  },
}));

app.post('/api/action', (req, res) => {
  // Access DAT context
  console.log('Agent:', req.dat?.agentDid);
  console.log('Human:', req.dat?.humanDid);
});
```

## Error Handling

```typescript
import {
  DATError,
  AuthenticationError,
  AuthorizationError,
  NetworkError,
  ValidationError,
  KillSwitchError,
} from '@dat/agent-sdk';

try {
  await dat.authorize(action);
} catch (error) {
  if (error instanceof AuthorizationError) {
    console.log('Not authorized:', error.message);
    console.log('Required scopes:', error.requiredScopes);
  } else if (error instanceof KillSwitchError) {
    console.log('Agent has been terminated:', error.reason);
  } else if (error instanceof NetworkError) {
    if (error.retryable) {
      // Retry the request
    }
  }
}
```

## Key Generation

```typescript
import { generateKeyPair, generateAgentDid, importPrivateKey } from '@dat/agent-sdk';

// Generate new key pair
const { privateKey, publicKey } = await generateKeyPair();

// Generate DID from public key
const agentDid = generateAgentDid(publicKey, 'mainnet');

// Import existing private key
const imported = importPrivateKey('base64url-encoded-key');
// or
const fromHex = importPrivateKey('64-character-hex-string');
```

## About DatOps

DatOps provides trust infrastructure for the AI agent economy. The DAT (Decentralized Agent Trust) protocol enables secure, verifiable interactions between AI agents and humans.

**Learn more:** [datops.ai](https://datops.ai)

## License

MIT © DatOps, Inc.
