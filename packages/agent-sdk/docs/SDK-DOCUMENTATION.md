# DAT Agent SDK - Complete Documentation

**A DatOps Product**

## Table of Contents

1. [Overview](#overview)
2. [Installation](#installation)
3. [Quick Start](#quick-start)
4. [Configuration](#configuration)
5. [Authentication & Security](#authentication--security)
6. [API Reference](#api-reference)
   - [Identity Operations](#identity-operations)
   - [Binding Operations](#binding-operations)
   - [Authorization](#authorization)
   - [Monitoring & Events](#monitoring--events)
   - [Credential Management](#credential-management)
   - [Webhook Management](#webhook-management)
   - [Gateway Operations](#gateway-operations)
7. [Request Interceptor](#request-interceptor)
8. [Validation Middleware](#validation-middleware)
9. [Error Handling](#error-handling)
10. [Security Best Practices](#security-best-practices)
11. [Type Reference](#type-reference)
12. [Examples](#examples)

---

## Overview

DAT (Decentralized Agent Trust) is the identity and trust infrastructure for AI agents, built by **DatOps**. This SDK provides:

- **Cryptographic Identity**: Ed25519-based DIDs (Decentralized Identifiers)
- **Request Signing**: Automatic signing of all API requests
- **Authorization**: Permission checking before agent actions
- **Human-Agent Binding**: Manage delegation chains and consent
- **Event Logging**: Comprehensive audit trail
- **Credential Management**: API keys, OAuth tokens, certificates
- **Webhook Integration**: Real-time event notifications
- **Gateway Proxy**: MCP and A2A protocol support

---

## Installation

```bash
npm install @dat/agent-sdk
# or
yarn add @dat/agent-sdk
# or
pnpm add @dat/agent-sdk
```

### Peer Dependencies

The SDK requires the following peer dependencies:

```bash
npm install @noble/ed25519
```

---

## Quick Start

```typescript
import { createDATClient, generateKeyPair, generateAgentDid } from '@dat/agent-sdk';

// 1. Generate a new key pair (or use existing keys)
const { privateKey, publicKey } = await generateKeyPair();

// 2. Generate DID from public key
const agentDid = generateAgentDid(publicKey, 'testnet');

// 3. Create the DAT client
const dat = createDATClient({
  agentDid,
  privateKey,
  network: 'testnet',
});

// 4. Check authorization before performing actions
const authResult = await dat.authorize({
  type: 'tool_call',
  name: 'send_email',
  parameters: { to: 'user@example.com' },
});

if (authResult.allowed) {
  // 5. Proceed with action
  await performAction();

  // 6. Log the event
  await dat.logEvent({
    action: { type: 'tool_call', name: 'send_email' },
    result: { status: 'success', responseTime: 150 },
  });
}
```

---

## Configuration

### DATClientConfig

| Property | Type | Required | Default | Description |
|----------|------|----------|---------|-------------|
| `agentDid` | `string` | Yes | - | Agent's DID (e.g., `did:dat:testnet:agent_xxx`) |
| `privateKey` | `Uint8Array` | Yes | - | Ed25519 private key (32 bytes) |
| `baseUrl` | `string` | No | Network default | Custom API endpoint |
| `network` | `'mainnet' \| 'testnet' \| 'local'` | No | `'testnet'` | Network environment |
| `apiKey` | `string` | No | - | Additional API key authentication |
| `timeout` | `number` | No | `30000` | Request timeout in milliseconds |
| `debug` | `boolean` | No | `false` | Enable debug logging |
| `fetch` | `typeof fetch` | No | Global fetch | Custom fetch implementation |
| `retry` | `RetryConfig` | No | See below | Retry configuration |

### Retry Configuration

```typescript
interface RetryConfig {
  maxRetries: number;    // Default: 3
  baseDelay: number;     // Default: 1000 (ms)
  maxDelay: number;      // Default: 10000 (ms)
}
```

### Network Endpoints

| Network | Default Endpoint |
|---------|-----------------|
| `mainnet` | `https://api.dat.io` |
| `testnet` | `https://api.testnet.dat.io` |
| `local` | `http://localhost:3001` |

### Example Configuration

```typescript
const dat = createDATClient({
  agentDid: 'did:dat:testnet:agent_abc123',
  privateKey: myPrivateKey,
  network: 'testnet',
  timeout: 60000,
  debug: true,
  retry: {
    maxRetries: 5,
    baseDelay: 2000,
    maxDelay: 30000,
  },
});
```

---

## Authentication & Security

### DID Format

DIDs follow the format: `did:dat:<network>:<type>_<id>`

- **Network**: `mainnet`, `testnet`, or `local`
- **Type**: `agent`, `human`, or `org`
- **ID**: Alphanumeric identifier

Examples:
- `did:dat:mainnet:agent_abc123xyz`
- `did:dat:testnet:human_user456`
- `did:dat:local:org_company789`

### Request Signing

All requests are automatically signed with Ed25519. The SDK adds these headers:

| Header | Description |
|--------|-------------|
| `X-DAT-Agent-DID` | Agent's DID |
| `X-DAT-Signature` | Ed25519 signature (base64url) |
| `X-DAT-Timestamp` | Unix timestamp (seconds) |
| `X-DAT-Nonce` | Random 32-character nonce |
| `X-DAT-Human-DID` | Human DID (optional) |
| `X-DAT-Session-Token` | Session token (optional) |
| `X-DAT-Binding-ID` | Binding ID (optional) |

### Signature Format

The signature is computed over:
```
METHOD|PATH|TIMESTAMP|NONCE|BODY_HASH
```

Where `BODY_HASH` is SHA-256 of the request body (or empty string if no body).

### Security Features

1. **HTTPS Enforcement**: API keys are only sent over HTTPS (localhost allowed for development)
2. **DID Validation**: All DIDs are validated against a strict regex pattern
3. **Log Sanitization**: Sensitive headers are redacted in debug logs
4. **Nonce Replay Protection**: Server-side nonce cache prevents replay attacks

---

## API Reference

### Identity Operations

#### Get Agent Information

```typescript
// Get current agent's card
const myCard = await dat.getAgent();

// Get another agent's card
const otherCard = await dat.getAgent('did:dat:mainnet:agent_xyz');
```

**Response: `AgentCard`**
```typescript
interface AgentCard {
  agentId: string;
  name: string;
  description: string;
  version: string;
  provider: ProviderInfo;
  capabilities: AgentCapabilities;
  verification: VerificationInfo;
  reputation: ReputationScore;
  endpoints: AgentEndpoints;
  compliance?: ComplianceInfo;
}
```

#### Update Agent Card

```typescript
await dat.updateAgentCard({
  description: 'Updated description',
  endpoints: { primary: 'https://new-endpoint.com' },
});
```

#### Request Verification

```typescript
await dat.requestVerification('enhanced', [
  { type: 'code_audit', issuer: 'SecureAI Audits' },
  { type: 'penetration_test', issuer: 'CyberSec Inc' },
]);
```

#### Resolve DID

```typescript
const didDocument = await dat.resolveDid('did:dat:mainnet:agent_xyz');
```

---

### Binding Operations

#### Create Binding

```typescript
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

console.log('Binding ID:', binding.bindingId);
```

**Parameters:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `humanDid` | `string` | Yes | Human's DID |
| `scopes` | `string[]` | Yes | Permission scopes |
| `expiresAt` | `Date` | No | Expiration time |
| `spendingLimits` | `SpendingLimit` | No | Spending constraints |

#### Create Session

```typescript
const session = await dat.createSession(binding.bindingId);
console.log('Session Token:', session.token);
```

**Response: `Session`**
```typescript
interface Session {
  sessionId: string;
  bindingId: string;
  agentDid: string;
  humanDid: string;
  token: string;
  scopes: string[];
  createdAt: Date;
  expiresAt: Date;
  lastActivityAt: Date;
}
```

#### Record Consent

```typescript
await dat.recordConsent({
  bindingId: binding.bindingId,
  consentType: 'data_processing',
  description: 'Process user data for recommendations',
  dataCategories: ['preferences', 'history'],
  purposes: ['personalization'],
});
```

#### Create Delegation

```typescript
await dat.createDelegation({
  toAgentDid: 'did:dat:testnet:agent_helper',
  scopes: ['read'],
  expiresAt: new Date(Date.now() + 3600000), // 1 hour
});
```

---

### Authorization

#### Check Authorization

```typescript
const result = await dat.authorize({
  type: 'transaction',
  name: 'purchase',
  amount: 50,
  currency: 'USD',
}, {
  humanDid: 'did:dat:mainnet:human_abc',
  bindingId: binding.bindingId,
});

if (result.allowed) {
  // Proceed with action
} else if (result.requiresStepUp) {
  // Handle step-up authentication
  console.log(`Step-up required: ${result.stepUpMethod}`);
} else {
  console.log('Denied:', result.reason);
}
```

**Action Types:**

| Type | Description |
|------|-------------|
| `tool_call` | Calling an external tool or function |
| `message` | Sending a message |
| `transaction` | Financial transaction |
| `data_access` | Accessing user data |

**Response: `AuthorizationResponse`**
```typescript
interface AuthorizationResponse {
  allowed: boolean;
  reason?: string;
  requiresStepUp: boolean;
  stepUpMethod?: 'biometric' | 'sms' | 'totp' | 'email';
  riskScore?: number;
  expiresAt?: Date;
  auditId?: string;
}
```

#### Batch Authorization

```typescript
const results = await dat.authorizeBatch([
  { type: 'data_access', name: 'read_profile' },
  { type: 'message', name: 'send_notification' },
  { type: 'tool_call', name: 'calendar_access' },
], { humanDid: 'did:dat:mainnet:human_abc' });

results.forEach((result, index) => {
  console.log(`Action ${index}: ${result.allowed ? 'Allowed' : 'Denied'}`);
});
```

---

### Monitoring & Events

#### Log Event

```typescript
await dat.logEvent({
  action: {
    type: 'tool_call',
    name: 'search',
    parameters: { query: 'weather' }
  },
  result: {
    status: 'success',
    responseTime: 100
  },
  humanDid: 'did:dat:mainnet:human_abc',
});
```

#### Get Events

```typescript
const events = await dat.getEvents({
  from: new Date(Date.now() - 86400000), // Last 24 hours
  to: new Date(),
  limit: 100,
  offset: 0,
});

events.forEach(event => {
  console.log(`${event.timestamp}: ${event.action.name} - ${event.result.status}`);
});
```

#### Get Risk Assessment

```typescript
const risk = await dat.getRiskAssessment();

console.log(`Risk Score: ${risk.riskScore}`);
console.log(`Recommendation: ${risk.recommendation}`);
```

#### Get Reputation

```typescript
const reputation = await dat.getReputation();

console.log(`Trust Score: ${reputation.trustScore}`);
console.log(`Success Rate: ${reputation.successRate}%`);
console.log(`Total Interactions: ${reputation.totalInteractions}`);
```

**Response: `ReputationScore`**
```typescript
interface ReputationScore {
  trustScore: number;          // 0-100
  totalInteractions: number;
  successRate: number;         // Percentage
  avgResponseTime: number;     // Milliseconds
  fraudIncidents: number;
  lastUpdated: Date;
}
```

---

### Credential Management

Credentials allow agents to authenticate with external services and APIs.

#### Credential Types

| Type | Constant | Description |
|------|----------|-------------|
| API Key | `CredentialType.API_KEY` | API authentication key |
| OAuth Client | `CredentialType.OAUTH_CLIENT` | OAuth 2.0 client credentials |
| OAuth Token | `CredentialType.OAUTH_TOKEN` | OAuth 2.0 access token |
| Webhook Secret | `CredentialType.WEBHOOK_SECRET` | Webhook signature secret |
| Certificate | `CredentialType.CERTIFICATE` | X.509 certificate |
| JWT Signing Key | `CredentialType.JWT_SIGNING_KEY` | JWT signing key |

#### Credential Status

| Status | Constant | Description |
|--------|----------|-------------|
| Active | `CredentialStatus.ACTIVE` | Currently valid and usable |
| Rotated | `CredentialStatus.ROTATED` | Replaced by a new credential |
| Revoked | `CredentialStatus.REVOKED` | Manually invalidated |
| Expired | `CredentialStatus.EXPIRED` | Past expiration date |

#### Create Credential

```typescript
import { CredentialType } from '@dat/agent-sdk';

const credential = await dat.createCredential({
  type: CredentialType.API_KEY,
  name: 'Production API Key',
  description: 'API key for production environment',
  scopes: ['read', 'write'],
  allowedIPs: ['203.0.113.0/24', '198.51.100.0/24'],
  allowedOrigins: ['https://myapp.com'],
  expiresAt: new Date(Date.now() + 365 * 86400000).toISOString(), // 1 year
  metadata: {
    environment: 'production',
    team: 'backend',
  },
});

// IMPORTANT: Save the credential value - it's only returned on creation!
console.log('API Key:', credential.credential);
console.log('Credential ID:', credential.id);
```

**Parameters: `CreateCredentialInput`**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `CredentialType` | Yes | Type of credential |
| `name` | `string` | Yes | Human-readable name |
| `description` | `string` | No | Description of the credential |
| `scopes` | `string[]` | No | Permission scopes |
| `allowedIPs` | `string[]` | No | IP addresses/CIDR ranges allowed |
| `allowedOrigins` | `string[]` | No | Allowed CORS origins |
| `expiresAt` | `string` | No | ISO 8601 expiration date |
| `metadata` | `Record<string, unknown>` | No | Custom metadata |

**Response: `CredentialResponse`**

```typescript
interface CredentialResponse {
  id: string;
  type: CredentialType;
  name: string;
  description?: string;
  scopes: string[];
  allowedIPs: string[];
  allowedOrigins: string[];
  status: CredentialStatus;
  expiresAt?: string;
  lastUsedAt?: string;
  createdAt: string;
  credential?: string;  // Only on creation
}
```

#### List Credentials

```typescript
const { credentials, total, page, limit } = await dat.listCredentials({
  type: 'api_key',      // Filter by type
  status: 'active',     // Filter by status
  page: 1,
  limit: 20,
});

credentials.forEach(cred => {
  console.log(`${cred.name} (${cred.type}): ${cred.status}`);
  if (cred.lastUsedAt) {
    console.log(`  Last used: ${cred.lastUsedAt}`);
  }
});
```

#### Get Credential

```typescript
const cred = await dat.getCredential('cred_abc123');
console.log(`Name: ${cred.name}`);
console.log(`Status: ${cred.status}`);
console.log(`Scopes: ${cred.scopes.join(', ')}`);
```

#### Update Credential

```typescript
await dat.updateCredential('cred_abc123', {
  name: 'Updated API Key Name',
  description: 'Updated description',
  scopes: ['read', 'write', 'admin'],
  allowedIPs: ['10.0.0.0/8'],
  metadata: {
    environment: 'production',
    updated: true,
  },
});
```

**Parameters: `UpdateCredentialInput`**

| Field | Type | Description |
|-------|------|-------------|
| `name` | `string` | New name |
| `description` | `string` | New description |
| `scopes` | `string[]` | Updated scopes |
| `allowedIPs` | `string[]` | Updated IP allowlist |
| `allowedOrigins` | `string[]` | Updated origins |
| `metadata` | `Record<string, unknown>` | Updated metadata |

#### Rotate Credential

Rotation creates a new credential and marks the old one as rotated.

```typescript
const newCredential = await dat.rotateCredential('cred_abc123', {
  reason: 'Scheduled 90-day rotation',
  expiresAt: new Date(Date.now() + 90 * 86400000).toISOString(),
});

// IMPORTANT: Update your systems with the new credential
console.log('New API Key:', newCredential.credential);
console.log('Old credential is now rotated (status: rotated)');
```

#### Revoke Credential

```typescript
const result = await dat.revokeCredential('cred_abc123', 'No longer needed');

if (result.revoked) {
  console.log('Credential successfully revoked');
}
```

#### Best Practices for Credentials

1. **Store securely**: Never log or expose credential values
2. **Rotate regularly**: Rotate credentials every 90 days
3. **Limit scope**: Use minimum required scopes
4. **Use IP restrictions**: Limit to known IP ranges when possible
5. **Monitor usage**: Check `lastUsedAt` for unused credentials
6. **Set expiration**: Always set an expiration date

---

### Webhook Management

Webhooks allow you to receive real-time notifications when events occur.

#### Webhook Event Types

**Agent Events:**
| Event | Constant | Description |
|-------|----------|-------------|
| `agent.registered` | `WebhookEventType.AGENT_REGISTERED` | Agent was registered |
| `agent.updated` | `WebhookEventType.AGENT_UPDATED` | Agent card was updated |
| `agent.verified` | `WebhookEventType.AGENT_VERIFIED` | Agent verification succeeded |
| `agent.verification_failed` | `WebhookEventType.AGENT_VERIFICATION_FAILED` | Agent verification failed |
| `agent.enabled` | `WebhookEventType.AGENT_ENABLED` | Agent was enabled |
| `agent.disabled` | `WebhookEventType.AGENT_DISABLED` | Agent was disabled |
| `agent.deleted` | `WebhookEventType.AGENT_DELETED` | Agent was deleted |

**Credential Events:**
| Event | Constant | Description |
|-------|----------|-------------|
| `credential.created` | `WebhookEventType.CREDENTIAL_CREATED` | New credential created |
| `credential.rotated` | `WebhookEventType.CREDENTIAL_ROTATED` | Credential was rotated |
| `credential.revoked` | `WebhookEventType.CREDENTIAL_REVOKED` | Credential was revoked |
| `credential.expired` | `WebhookEventType.CREDENTIAL_EXPIRED` | Credential expired |

**Binding Events:**
| Event | Constant | Description |
|-------|----------|-------------|
| `binding.created` | `WebhookEventType.BINDING_CREATED` | New binding created |
| `binding.updated` | `WebhookEventType.BINDING_UPDATED` | Binding was updated |
| `binding.revoked` | `WebhookEventType.BINDING_REVOKED` | Binding was revoked |
| `binding.expired` | `WebhookEventType.BINDING_EXPIRED` | Binding expired |

**Reputation Events:**
| Event | Constant | Description |
|-------|----------|-------------|
| `reputation.updated` | `WebhookEventType.REPUTATION_UPDATED` | Reputation score changed |
| `reputation.threshold_crossed` | `WebhookEventType.REPUTATION_THRESHOLD_CROSSED` | Crossed a threshold |
| `badge.awarded` | `WebhookEventType.BADGE_AWARDED` | Badge was awarded |
| `badge.revoked` | `WebhookEventType.BADGE_REVOKED` | Badge was revoked |

**Security Events:**
| Event | Constant | Description |
|-------|----------|-------------|
| `security.anomaly_detected` | `WebhookEventType.SECURITY_ANOMALY_DETECTED` | Anomaly detected |
| `security.rate_limit_exceeded` | `WebhookEventType.SECURITY_RATE_LIMIT_EXCEEDED` | Rate limit hit |
| `security.suspicious_activity` | `WebhookEventType.SECURITY_SUSPICIOUS_ACTIVITY` | Suspicious activity |

#### Delivery Status

| Status | Constant | Description |
|--------|----------|-------------|
| Pending | `DeliveryStatus.PENDING` | Not yet attempted |
| Success | `DeliveryStatus.SUCCESS` | Successfully delivered |
| Failed | `DeliveryStatus.FAILED` | Delivery failed |
| Retrying | `DeliveryStatus.RETRYING` | Scheduled for retry |

#### Get Available Event Types

```typescript
const { events } = await dat.getWebhookEventTypes();

events.forEach(event => {
  console.log(`${event.type} (${event.category}): ${event.description}`);
});
```

#### Create Webhook

```typescript
import { WebhookEventType } from '@dat/agent-sdk';

const webhook = await dat.createWebhook({
  url: 'https://your-server.com/webhooks/dat',
  events: [
    WebhookEventType.AGENT_UPDATED,
    WebhookEventType.CREDENTIAL_CREATED,
    WebhookEventType.CREDENTIAL_ROTATED,
    WebhookEventType.CREDENTIAL_REVOKED,
    WebhookEventType.BINDING_CREATED,
    WebhookEventType.SECURITY_ANOMALY_DETECTED,
  ],
  description: 'Production webhook for all critical events',
  customHeaders: {
    'X-Custom-Header': 'my-value',
    'X-Environment': 'production',
  },
  metadata: {
    team: 'security',
    priority: 'high',
  },
});

// IMPORTANT: Save the webhook secret for signature verification!
console.log('Webhook ID:', webhook.id);
console.log('Webhook Secret:', webhook.secret);
```

**Parameters: `CreateWebhookInput`**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `url` | `string` | Yes | HTTPS endpoint URL |
| `events` | `string[]` | Yes | Events to subscribe to |
| `description` | `string` | No | Description |
| `customHeaders` | `Record<string, string>` | No | Custom headers to include |
| `metadata` | `Record<string, unknown>` | No | Custom metadata |

**Response: `WebhookResponse`**

```typescript
interface WebhookResponse {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  description?: string;
  customHeaders?: Record<string, string>;
  lastTriggeredAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  consecutiveFailures: number;
  createdAt: string;
  secret?: string;  // Only on creation
}
```

#### List Webhooks

```typescript
const { webhooks, total } = await dat.listWebhooks({
  active: true,  // Only active webhooks
  page: 1,
  limit: 20,
});

webhooks.forEach(hook => {
  console.log(`${hook.url}`);
  console.log(`  Events: ${hook.events.join(', ')}`);
  console.log(`  Failures: ${hook.consecutiveFailures}`);
});
```

#### Get Webhook

```typescript
const webhook = await dat.getWebhook('wh_abc123');
console.log(`URL: ${webhook.url}`);
console.log(`Active: ${webhook.active}`);
console.log(`Last Success: ${webhook.lastSuccessAt || 'Never'}`);
```

#### Update Webhook

```typescript
await dat.updateWebhook('wh_abc123', {
  url: 'https://new-endpoint.com/webhooks',
  events: [
    WebhookEventType.AGENT_UPDATED,
    WebhookEventType.REPUTATION_UPDATED,
  ],
  active: true,
  description: 'Updated webhook configuration',
  customHeaders: {
    'X-New-Header': 'new-value',
  },
});
```

**Parameters: `UpdateWebhookInput`**

| Field | Type | Description |
|-------|------|-------------|
| `url` | `string` | New endpoint URL |
| `events` | `string[]` | Updated event list |
| `description` | `string` | Updated description |
| `customHeaders` | `Record<string, string>` | Updated headers |
| `active` | `boolean` | Enable/disable webhook |
| `metadata` | `Record<string, unknown>` | Updated metadata |

#### Test Webhook

```typescript
const testResult = await dat.testWebhook('wh_abc123');

if (testResult.success) {
  console.log(`Test delivered in ${testResult.responseTimeMs}ms`);
  console.log(`HTTP Status: ${testResult.responseStatus}`);
} else {
  console.log('Test failed:', testResult.error);
}
```

#### Get Delivery History

```typescript
const { deliveries, total } = await dat.getWebhookDeliveries('wh_abc123', {
  status: 'failed',  // Filter by status
  page: 1,
  limit: 50,
});

deliveries.forEach(delivery => {
  console.log(`${delivery.eventType} at ${delivery.createdAt}`);
  console.log(`  Status: ${delivery.status}`);
  console.log(`  Attempts: ${delivery.attemptCount}`);
  if (delivery.error) {
    console.log(`  Error: ${delivery.error}`);
  }
});
```

**Response: `WebhookDeliveryResponse`**

```typescript
interface WebhookDeliveryResponse {
  id: string;
  eventType: string;
  eventId: string;
  status: DeliveryStatus;
  attemptCount: number;
  responseStatus?: number;
  responseTimeMs?: number;
  error?: string;
  createdAt: string;
  attemptedAt?: string;
  completedAt?: string;
}
```

#### Retry Failed Delivery

```typescript
const retryResult = await dat.retryWebhookDelivery('wh_abc123', 'del_xyz789');
console.log(`Retry status: ${retryResult.status}`);
```

#### Delete Webhook

```typescript
const result = await dat.deleteWebhook('wh_abc123');
if (result.deleted) {
  console.log('Webhook successfully deleted');
}
```

#### Webhook Signature Verification

When receiving webhooks, **always verify the signature** to ensure authenticity.

**Webhook Headers:**

| Header | Description |
|--------|-------------|
| `X-DAT-Webhook-ID` | Webhook ID |
| `X-DAT-Webhook-Timestamp` | Unix timestamp |
| `X-DAT-Webhook-Signature` | HMAC-SHA256 signature |
| `X-DAT-Event-Type` | Event type |
| `X-DAT-Delivery-ID` | Delivery ID |

**Verification Implementation:**

```typescript
import crypto from 'crypto';
import express from 'express';

const WEBHOOK_SECRET = 'your-webhook-secret';

function verifyWebhookSignature(
  payload: string,
  signature: string,
  timestamp: string,
  secret: string
): boolean {
  // Check timestamp is recent (within 5 minutes)
  const timestampMs = parseInt(timestamp, 10) * 1000;
  const now = Date.now();
  if (Math.abs(now - timestampMs) > 5 * 60 * 1000) {
    return false; // Timestamp too old or too far in future
  }

  // Compute expected signature
  const signedPayload = `${timestamp}.${payload}`;
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');

  // Constant-time comparison to prevent timing attacks
  const expected = Buffer.from(`sha256=${expectedSignature}`);
  const actual = Buffer.from(signature);

  if (expected.length !== actual.length) {
    return false;
  }

  return crypto.timingSafeEqual(expected, actual);
}

// Express webhook handler
const app = express();

app.post('/webhooks/dat', express.raw({ type: 'application/json' }), (req, res) => {
  const signature = req.headers['x-dat-webhook-signature'] as string;
  const timestamp = req.headers['x-dat-webhook-timestamp'] as string;
  const payload = req.body.toString();

  // Verify signature
  if (!verifyWebhookSignature(payload, signature, timestamp, WEBHOOK_SECRET)) {
    console.error('Invalid webhook signature');
    return res.status(401).send('Invalid signature');
  }

  // Parse and handle event
  const event = JSON.parse(payload);
  console.log('Received event:', event.type);

  switch (event.type) {
    case 'agent.updated':
      handleAgentUpdate(event.data);
      break;
    case 'credential.rotated':
      handleCredentialRotation(event.data);
      break;
    case 'credential.revoked':
      handleCredentialRevoked(event.data);
      break;
    case 'security.anomaly_detected':
      handleSecurityAnomaly(event.data);
      break;
    default:
      console.log('Unhandled event type:', event.type);
  }

  // Respond quickly (within 30 seconds)
  res.status(200).send('OK');
});

// Event handlers
function handleAgentUpdate(data: any) {
  console.log('Agent updated:', data.agentDid);
}

function handleCredentialRotation(data: any) {
  console.log('Credential rotated:', data.credentialId);
  // Update your systems with the new credential
}

function handleCredentialRevoked(data: any) {
  console.log('Credential revoked:', data.credentialId);
  // Remove credential from your systems
}

function handleSecurityAnomaly(data: any) {
  console.log('Security anomaly:', data.anomalyType);
  // Alert security team
}
```

#### Webhook Best Practices

1. **Always verify signatures**: Never trust unverified webhooks
2. **Respond quickly**: Return 2xx within 30 seconds
3. **Use HTTPS**: Always use HTTPS endpoints
4. **Handle duplicates**: Webhooks may be delivered multiple times
5. **Process asynchronously**: Queue heavy processing for later
6. **Monitor failures**: Check `consecutiveFailures` regularly
7. **Implement retry logic**: Use the retry endpoint for failed deliveries

---

### Gateway Operations

#### MCP Tool Call

Execute MCP (Model Context Protocol) tool calls through the DAT gateway:

```typescript
const result = await dat.mcpToolCall('weather', {
  location: 'San Francisco',
  units: 'celsius',
}, { humanDid: 'did:dat:mainnet:human_abc' });

console.log('Weather result:', result);
```

#### A2A Message

Send agent-to-agent messages:

```typescript
await dat.a2aMessage('did:dat:mainnet:agent_other', {
  type: 'request',
  content: 'Please process this data',
  priority: 'high',
});
```

#### A2A Task

Create agent-to-agent tasks:

```typescript
const task = await dat.a2aTask('did:dat:mainnet:agent_worker', {
  type: 'data_processing',
  input: { data: [1, 2, 3, 4, 5] },
  deadline: new Date(Date.now() + 3600000),
});

console.log('Task ID:', task.taskId);
console.log('Status:', task.status);
```

---

## Request Interceptor

For automatic request signing with existing HTTP clients:

### With Fetch

```typescript
import { DATInterceptor } from '@dat/agent-sdk';

const interceptor = new DATInterceptor({
  agentDid: 'did:dat:testnet:agent_xxx',
  privateKey,
  humanDid: 'did:dat:testnet:human_abc',
  sessionToken: 'session_xyz',
  debug: true,
});

// Create signed fetch
const signedFetch = interceptor.createFetch();

// Use like regular fetch - headers are automatically added
const response = await signedFetch('https://api.example.com/data', {
  method: 'POST',
  body: JSON.stringify({ query: 'test' }),
});
```

### With Axios

```typescript
import axios from 'axios';
import { DATInterceptor } from '@dat/agent-sdk';

const interceptor = new DATInterceptor({
  agentDid: 'did:dat:testnet:agent_xxx',
  privateKey,
});

const axiosInstance = axios.create({
  baseURL: 'https://api.example.com',
});

// Add interceptor
axiosInstance.interceptors.request.use(
  interceptor.createAxiosInterceptor().request
);

// Use normally
const response = await axiosInstance.post('/data', { query: 'test' });
```

### Manual Header Signing

```typescript
const headers = await interceptor.signHeaders(
  'POST',
  '/api/v1/data',
  JSON.stringify({ query: 'test' })
);

// Use headers with any HTTP client
console.log(headers);
// {
//   'X-DAT-Agent-DID': 'did:dat:testnet:agent_xxx',
//   'X-DAT-Signature': '...',
//   'X-DAT-Timestamp': '1699999999',
//   'X-DAT-Nonce': '...',
//   'X-DAT-Human-DID': 'did:dat:testnet:human_abc',
// }
```

### Update Context

```typescript
// Update human DID or session token dynamically
interceptor.updateContext({
  humanDid: 'did:dat:testnet:human_new',
  sessionToken: 'new_session_token',
  bindingId: 'binding_123',
});
```

---

## Validation Middleware

For validating incoming DAT-signed requests on your server:

### Basic Usage

```typescript
import express from 'express';
import { createValidationMiddleware, createNonceCache } from '@dat/agent-sdk';

const app = express();

// Create custom nonce cache (optional)
const nonceCache = createNonceCache(
  10000,  // maxSize
  300     // ttlSeconds
);

// Add validation middleware
app.use(createValidationMiddleware({
  publicKeyResolver: async (agentDid) => {
    // Fetch public key from your identity service
    const response = await fetch(`https://api.dat.io/api/v1/did/${agentDid}`);
    if (!response.ok) return null;

    const doc = await response.json();
    // Convert base64url to Uint8Array
    return decodeBase64Url(doc.publicKey);
  },
  maxTimestampAge: 300,      // 5 minutes
  maxFutureTimestamp: 30,    // 30 seconds (clock skew)
  nonceCache,
  skipNonceCheck: false,
  onValidationError: (error, req) => {
    console.error('Validation failed:', error.message);
  },
}));

// Protected route
app.post('/api/action', (req, res) => {
  // Access validated DAT context
  const { agentDid, humanDid, timestamp, verified } = req.dat!;

  console.log(`Request from agent: ${agentDid}`);
  console.log(`On behalf of human: ${humanDid || 'N/A'}`);
  console.log(`Verified: ${verified}`);

  res.json({ success: true });
});
```

### Middleware Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `publicKeyResolver` | `(did: string) => Promise<Uint8Array \| null>` | Required | Function to resolve public keys |
| `maxTimestampAge` | `number` | `300` | Max age of timestamp (seconds) |
| `maxFutureTimestamp` | `number` | `30` | Max future timestamp (seconds) |
| `nonceCache` | `NonceCache` | Default instance | Custom nonce cache |
| `skipNonceCheck` | `boolean` | `false` | Skip nonce validation |
| `onValidationError` | `(error, req) => void` | - | Error callback |

### Request Context

After validation, `req.dat` contains:

```typescript
interface DATRequestContext {
  agentDid: string;
  humanDid?: string;
  sessionToken?: string;
  bindingId?: string;
  timestamp: number;
  nonce: string;
  verified: boolean;
}
```

### Error Responses

The middleware returns these error codes:

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `MISSING_AUTH_HEADERS` | 401 | Required headers missing |
| `INVALID_TIMESTAMP` | 401 | Timestamp not a valid number |
| `TIMESTAMP_EXPIRED` | 401 | Timestamp too old |
| `TIMESTAMP_FUTURE` | 401 | Timestamp in future |
| `NONCE_REUSED` | 401 | Nonce already used |
| `INVALID_AGENT_DID` | 401 | DID format invalid |
| `UNKNOWN_AGENT` | 401 | Public key not found |
| `INVALID_SIGNATURE` | 401 | Signature doesn't match |
| `SIGNATURE_VERIFICATION_FAILED` | 401 | Verification error |
| `AUTH_FAILED` | 401 | Generic auth failure |

---

## Error Handling

### Error Classes

```typescript
import {
  DATError,
  AuthenticationError,
  AuthorizationError,
  NetworkError,
  ValidationError,
  RateLimitError,
  BindingError,
  KillSwitchError,
  SignatureError,
} from '@dat/agent-sdk';
```

### Error Hierarchy

```
DATError (base)
├── AuthenticationError  (401)
├── AuthorizationError   (403)
├── ValidationError      (400)
├── NetworkError         (varies)
├── RateLimitError       (429)
├── BindingError         (400)
├── KillSwitchError      (403)
└── SignatureError       (400)
```

### Error Properties

| Property | Type | Description |
|----------|------|-------------|
| `message` | `string` | Error message |
| `code` | `string` | Error code |
| `statusCode` | `number` | HTTP status code |
| `details` | `Record<string, unknown>` | Additional details |
| `requestId` | `string` | Request ID for debugging |
| `cause` | `Error` | Original error |

### Example Error Handling

```typescript
try {
  await dat.authorize(action);
} catch (error) {
  if (error instanceof AuthenticationError) {
    console.log('Authentication failed:', error.message);
    // Re-authenticate or refresh credentials

  } else if (error instanceof AuthorizationError) {
    console.log('Not authorized:', error.message);
    console.log('Required scopes:', error.requiredScopes);
    console.log('Risk score:', error.riskScore);
    // Request additional permissions

  } else if (error instanceof KillSwitchError) {
    console.log('Agent terminated:', error.reason);
    console.log('Killed at:', error.killedAt);
    // Stop all operations immediately

  } else if (error instanceof RateLimitError) {
    console.log('Rate limited, retry after:', error.retryAfter, 'seconds');
    await sleep(error.retryAfter * 1000);
    // Retry request

  } else if (error instanceof NetworkError) {
    console.log('Network error:', error.message);
    if (error.retryable) {
      // Retry with exponential backoff
    }

  } else if (error instanceof ValidationError) {
    console.log('Validation error:', error.message);
    console.log('Field errors:', error.fieldErrors);
    // Fix input and retry

  } else if (error instanceof DATError) {
    console.log('DAT error:', error.code, error.message);
    console.log('Request ID:', error.requestId);
  }
}
```

---

## Security Best Practices

### 1. Key Management

```typescript
// DO: Store private keys securely
const privateKey = await loadFromSecureVault('agent-private-key');

// DON'T: Hardcode or log private keys
// const privateKey = 'abc123...'; // NEVER DO THIS
// console.log(privateKey); // NEVER DO THIS
```

### 2. Use HTTPS in Production

```typescript
// The SDK enforces HTTPS for API keys automatically
const dat = createDATClient({
  agentDid,
  privateKey,
  baseUrl: 'https://api.dat.io', // HTTPS required
  apiKey: 'your-api-key',
});
```

### 3. Validate All DIDs

```typescript
// The SDK validates DIDs automatically
// Format: did:dat:(mainnet|testnet|local):(agent|human|org)_[a-zA-Z0-9]+

// These will throw ValidationError:
// createDATClient({ agentDid: 'invalid-did', ... });
// createDATClient({ agentDid: '../../../etc/passwd', ... });
```

### 4. Handle Sensitive Data

```typescript
// DO: Use debug mode only in development
const dat = createDATClient({
  // ...
  debug: process.env.NODE_ENV === 'development',
});

// The SDK automatically sanitizes sensitive headers in logs
// [REDACTED] is shown for: authorization, signatures, session tokens
```

### 5. Implement Proper Error Handling

```typescript
// DO: Handle kill switch errors immediately
try {
  await dat.authorize(action);
} catch (error) {
  if (error instanceof KillSwitchError) {
    // STOP ALL OPERATIONS
    await shutdown();
    process.exit(1);
  }
}
```

### 6. Rotate Credentials Regularly

```typescript
// Rotate credentials every 90 days
const credential = await dat.rotateCredential(oldCredentialId, {
  reason: 'Scheduled 90-day rotation',
});

// Update all systems with new credential
await updateSystems(credential.credential);
```

### 7. Verify Webhook Signatures

```typescript
// ALWAYS verify webhook signatures
if (!verifyWebhookSignature(payload, signature, timestamp, secret)) {
  return res.status(401).send('Invalid signature');
}
```

---

## Type Reference

### Core Types

```typescript
// See src/types.ts for complete type definitions
export type {
  DATClientConfig,
  AgentIdentity,
  AgentCard,
  Binding,
  Session,
  AuthorizationRequest,
  AuthorizationResponse,
  SignedRequest,
  DATHeaders,
  // Credentials
  Credential,
  CreateCredentialInput,
  UpdateCredentialInput,
  CredentialResponse,
  CredentialListResponse,
  // Webhooks
  Webhook,
  WebhookDelivery,
  CreateWebhookInput,
  UpdateWebhookInput,
  WebhookResponse,
  WebhookListResponse,
  WebhookDeliveryResponse,
  WebhookDeliveryListResponse,
  WebhookPayload,
  WebhookHeaders,
} from '@dat/agent-sdk';
```

### Enums and Constants

```typescript
export {
  CredentialType,
  CredentialStatus,
  WebhookEventType,
  DeliveryStatus,
  DAT_HEADER_NAMES,
  DEFAULT_ENDPOINTS,
} from '@dat/agent-sdk';
```

### Utility Functions

```typescript
export {
  generateNonce,
  hashPayload,
  encodeBase64Url,
  decodeBase64Url,
  generateKeyPair,
  generateAgentDid,
  importPrivateKey,
} from '@dat/agent-sdk';
```

---

## Examples

### Complete Integration Example

```typescript
import {
  createDATClient,
  generateKeyPair,
  generateAgentDid,
  CredentialType,
  WebhookEventType,
  AuthorizationError,
  KillSwitchError,
} from '@dat/agent-sdk';

async function main() {
  // 1. Setup
  const { privateKey, publicKey } = await generateKeyPair();
  const agentDid = generateAgentDid(publicKey, 'testnet');

  const dat = createDATClient({
    agentDid,
    privateKey,
    network: 'testnet',
    debug: true,
  });

  // 2. Create credentials
  const apiCredential = await dat.createCredential({
    type: CredentialType.API_KEY,
    name: 'Main API Key',
    scopes: ['read', 'write'],
  });
  console.log('Created credential:', apiCredential.id);

  // 3. Setup webhooks
  const webhook = await dat.createWebhook({
    url: 'https://myserver.com/webhooks',
    events: [
      WebhookEventType.AGENT_UPDATED,
      WebhookEventType.CREDENTIAL_ROTATED,
    ],
  });
  console.log('Created webhook:', webhook.id);

  // 4. Main operation loop
  while (true) {
    try {
      // Check authorization
      const auth = await dat.authorize({
        type: 'tool_call',
        name: 'process_data',
      });

      if (!auth.allowed) {
        console.log('Not authorized:', auth.reason);
        continue;
      }

      // Perform action
      const result = await processData();

      // Log event
      await dat.logEvent({
        action: { type: 'tool_call', name: 'process_data' },
        result: { status: 'success', responseTime: result.time },
      });

    } catch (error) {
      if (error instanceof KillSwitchError) {
        console.log('Kill switch activated, shutting down');
        break;
      }
      if (error instanceof AuthorizationError) {
        console.log('Authorization denied:', error.message);
      }
      // Handle other errors...
    }

    await sleep(5000);
  }

  // Cleanup
  await dat.deleteWebhook(webhook.id);
  await dat.revokeCredential(apiCredential.id, 'Shutdown');
}

main().catch(console.error);
```

---

## About DatOps

DatOps provides trust infrastructure for the AI agent economy. The DAT (Decentralized Agent Trust) protocol enables secure, verifiable interactions between AI agents and humans.

**Company:** DatOps, Inc.
**Website:** [datops.ai](https://datops.ai)

## Support

- **Documentation**: https://docs.datops.ai
- **GitHub Issues**: https://github.com/datops/dat-agent-sdk/issues
- **Email**: support@datops.ai

## License

Copyright 2025 DatOps, Inc. All rights reserved.
