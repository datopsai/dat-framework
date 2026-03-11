# DAT Platform - Credentials & Webhooks Backend Integration

## Status: ✅ IMPLEMENTED

**Implementation Date:** February 4, 2026
**Version:** 1.0.0

---

## Table of Contents

1. [Overview](#1-overview)
2. [Credentials System](#2-credentials-system)
3. [Webhooks System](#3-webhooks-system)
4. [Database Schema](#4-database-schema)
5. [API Reference](#5-api-reference)
6. [Event Types](#6-event-types)
7. [Security](#7-security)
8. [Files Modified](#8-files-modified)
9. [Testing](#9-testing)
10. [Future Enhancements](#10-future-enhancements)

---

## 1. Overview

The DAT Platform now includes a comprehensive **Credentials Management** and **Webhooks System** integrated into the Identity Service. This enables:

- **Credentials**: Secure management of API keys, OAuth tokens, certificates, and other secrets
- **Webhooks**: Real-time event notifications to external systems when platform events occur

### Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    DAT Platform Events                          │
│  (Agent registration, credential changes, bindings, etc.)       │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                 Webhook Delivery Service                        │
│  - Event queue processing                                       │
│  - HMAC signature generation                                    │
│  - Retry with exponential backoff                               │
│  - Health tracking & auto-disable                               │
└─────────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
┌───────────────┐    ┌───────────────┐    ┌───────────────┐
│  Webhook 1    │    │  Webhook 2    │    │  Webhook N    │
│  (Agent A)    │    │  (Agent B)    │    │  (Agent X)    │
└───────────────┘    └───────────────┘    └───────────────┘
```

---

## 2. Credentials System

### 2.1 Supported Credential Types

| Type | Prefix | Description |
|------|--------|-------------|
| `api_key` | `dat_` | Platform API access keys |
| `oauth_client` | `dat_client_` | OAuth 2.0 client credentials |
| `oauth_token` | `dat_token_` | OAuth 2.0 access/refresh tokens |
| `webhook_secret` | `whsec_` | HMAC signing secrets for webhooks |
| `certificate` | `dat_cert_` | mTLS client certificates |
| `jwt_signing_key` | `dat_jwt_` | JWT signing keys |

### 2.2 Credential Lifecycle

```
┌──────────┐     ┌──────────┐     ┌──────────┐     ┌──────────┐
│  Create  │────▶│  Active  │────▶│  Rotate  │────▶│  Revoke  │
└──────────┘     └──────────┘     └──────────┘     └──────────┘
                      │                                  │
                      │           ┌──────────┐          │
                      └──────────▶│ Expired  │◀─────────┘
                                  └──────────┘
```

### 2.3 Features

- **Secure Storage**: Credentials are hashed (SHA-256) for lookup, optionally encrypted (AES-256-GCM) for backup
- **One-Time Display**: Credential values are only shown once at creation/rotation
- **Scope-Based Access**: Define allowed scopes per credential
- **IP/Origin Restrictions**: Whitelist allowed IPs and CORS origins
- **Rotation Chain**: Track credential history through rotation
- **Expiration**: Optional expiration dates with auto-expiry status

---

## 3. Webhooks System

### 3.1 Features

- **Event Subscriptions**: Subscribe to specific event types per webhook
- **HMAC Signatures**: All payloads signed with SHA-256 HMAC
- **Retry Logic**: Exponential backoff with 6 retry attempts
- **Health Tracking**: Monitor success/failure rates
- **Auto-Disable**: Webhooks disabled after 10 consecutive failures
- **Delivery History**: Full audit trail of all delivery attempts

### 3.2 Webhook Headers

Every webhook delivery includes these headers:

```
X-DAT-Webhook-ID: whk_abc123
X-DAT-Webhook-Timestamp: 1706889600
X-DAT-Webhook-Signature: sha256=abc123...
X-DAT-Event-Type: agent.verified
X-DAT-Delivery-ID: del_xyz789
Content-Type: application/json
```

### 3.3 Retry Schedule

| Attempt | Delay | Cumulative Time |
|---------|-------|-----------------|
| 1 | Immediate | 0s |
| 2 | 30 seconds | 30s |
| 3 | 2 minutes | 2.5 min |
| 4 | 10 minutes | 12.5 min |
| 5 | 1 hour | 1h 12.5m |
| 6 (final) | 4 hours | 5h 12.5m |

### 3.4 Payload Format

```json
{
  "id": "evt_abc123xyz",
  "type": "agent.verified",
  "timestamp": "2026-02-04T12:00:00.000Z",
  "data": {
    "agentDid": "did:dat:testnet:agent_xyz",
    "verificationLevel": "standard"
  }
}
```

---

## 4. Database Schema

### 4.1 Credentials Table

```sql
CREATE TABLE credentials (
  id              UUID PRIMARY KEY,
  agent_did       VARCHAR NOT NULL,
  organization_did VARCHAR NOT NULL,
  type            VARCHAR NOT NULL,  -- api_key, oauth_client, etc.
  name            VARCHAR NOT NULL,
  description     TEXT,
  credential_hash VARCHAR UNIQUE NOT NULL,  -- SHA-256 hash
  encrypted_data  TEXT,  -- AES-256-GCM encrypted
  scopes          VARCHAR[] DEFAULT '{}',
  allowed_ips     VARCHAR[] DEFAULT '{}',
  allowed_origins VARCHAR[] DEFAULT '{}',
  status          VARCHAR DEFAULT 'active',  -- active, rotated, revoked, expired
  expires_at      TIMESTAMP,
  last_used_at    TIMESTAMP,
  rotated_at      TIMESTAMP,
  revoked_at      TIMESTAMP,
  revoked_by      VARCHAR,
  revoke_reason   TEXT,
  previous_id     UUID UNIQUE,  -- For rotation chain
  metadata        JSONB,
  created_at      TIMESTAMP DEFAULT NOW(),
  updated_at      TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_credentials_agent ON credentials(agent_did);
CREATE INDEX idx_credentials_org ON credentials(organization_did);
CREATE INDEX idx_credentials_type ON credentials(type);
CREATE INDEX idx_credentials_status ON credentials(status);
CREATE INDEX idx_credentials_expires ON credentials(expires_at);
```

### 4.2 Webhooks Table

```sql
CREATE TABLE webhooks (
  id                  UUID PRIMARY KEY,
  agent_did           VARCHAR NOT NULL,
  organization_did    VARCHAR NOT NULL,
  url                 VARCHAR NOT NULL,
  events              VARCHAR[] NOT NULL,
  secret_hash         VARCHAR NOT NULL,
  active              BOOLEAN DEFAULT TRUE,
  description         TEXT,
  custom_headers      JSONB,
  last_triggered_at   TIMESTAMP,
  last_success_at     TIMESTAMP,
  last_failure_at     TIMESTAMP,
  consecutive_failures INT DEFAULT 0,
  auto_disabled       BOOLEAN DEFAULT FALSE,
  disabled_at         TIMESTAMP,
  disabled_reason     TEXT,
  metadata            JSONB,
  created_at          TIMESTAMP DEFAULT NOW(),
  updated_at          TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_webhooks_agent ON webhooks(agent_did);
CREATE INDEX idx_webhooks_org ON webhooks(organization_did);
CREATE INDEX idx_webhooks_active ON webhooks(active);
```

### 4.3 Webhook Deliveries Table

```sql
CREATE TABLE webhook_deliveries (
  id              UUID PRIMARY KEY,
  webhook_id      UUID NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event_type      VARCHAR NOT NULL,
  event_id        VARCHAR NOT NULL,
  payload         JSONB NOT NULL,
  status          VARCHAR DEFAULT 'pending',  -- pending, success, failed, retrying
  attempt_count   INT DEFAULT 0,
  response_status INT,
  response_body   TEXT,
  response_time_ms INT,
  error           TEXT,
  next_retry_at   TIMESTAMP,
  created_at      TIMESTAMP DEFAULT NOW(),
  attempted_at    TIMESTAMP,
  completed_at    TIMESTAMP
);

CREATE INDEX idx_deliveries_webhook ON webhook_deliveries(webhook_id);
CREATE INDEX idx_deliveries_status ON webhook_deliveries(status);
CREATE INDEX idx_deliveries_event ON webhook_deliveries(event_type);
CREATE INDEX idx_deliveries_created ON webhook_deliveries(created_at);
CREATE INDEX idx_deliveries_retry ON webhook_deliveries(next_retry_at);
```

### 4.4 Webhook Events Table (Audit Log)

```sql
CREATE TABLE webhook_events (
  id              UUID PRIMARY KEY,
  event_type      VARCHAR NOT NULL,
  source_service  VARCHAR NOT NULL,
  resource_type   VARCHAR NOT NULL,
  resource_id     VARCHAR NOT NULL,
  payload         JSONB NOT NULL,
  processed_at    TIMESTAMP,
  delivery_count  INT DEFAULT 0,
  created_at      TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_events_type ON webhook_events(event_type);
CREATE INDEX idx_events_source ON webhook_events(source_service);
CREATE INDEX idx_events_resource ON webhook_events(resource_id);
CREATE INDEX idx_events_created ON webhook_events(created_at);
```

---

## 5. API Reference

### 5.1 Credentials API

#### Create Credential
```http
POST /api/v1/agents/{agentDid}/credentials
Authorization: Bearer {api_key}
Content-Type: application/json

{
  "type": "api_key",
  "name": "Production API Key",
  "description": "Main production access",
  "scopes": ["read:agents", "write:bindings"],
  "allowedIPs": ["192.168.1.0/24"],
  "allowedOrigins": ["https://app.example.com"],
  "expiresAt": "2026-12-31T23:59:59Z",
  "metadata": { "environment": "production" }
}
```

**Response (201 Created):**
```json
{
  "success": true,
  "data": {
    "id": "59e57928-092f-4998-a79f-9c672630eb8e",
    "type": "api_key",
    "name": "Production API Key",
    "description": "Main production access",
    "scopes": ["read:agents", "write:bindings"],
    "allowedIPs": ["192.168.1.0/24"],
    "allowedOrigins": ["https://app.example.com"],
    "status": "active",
    "expiresAt": "2026-12-31T23:59:59Z",
    "createdAt": "2026-02-04T15:23:23.011Z",
    "credential": "dat_8ab98ce5e314ac307ad4cea62969507d..."
  },
  "message": "Credential created successfully. Save the credential value - it will not be shown again."
}
```

#### List Credentials
```http
GET /api/v1/agents/{agentDid}/credentials?page=1&limit=20&type=api_key&status=active
Authorization: Bearer {api_key}
```

#### Get Credential
```http
GET /api/v1/agents/{agentDid}/credentials/{credentialId}
Authorization: Bearer {api_key}
```

#### Update Credential
```http
PUT /api/v1/agents/{agentDid}/credentials/{credentialId}
Authorization: Bearer {api_key}
Content-Type: application/json

{
  "name": "Updated Name",
  "scopes": ["read:agents"]
}
```

#### Rotate Credential
```http
POST /api/v1/agents/{agentDid}/credentials/{credentialId}/rotate
Authorization: Bearer {api_key}
Content-Type: application/json

{
  "reason": "Scheduled rotation",
  "expiresAt": "2027-12-31T23:59:59Z"
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "newCredential": {
      "id": "c503a179-6ecb-4683-b4c5-84107145b937",
      "credential": "dat_c1f8d322b8f6e415770bf62de5fb41f3..."
    },
    "oldCredentialId": "59e57928-092f-4998-a79f-9c672630eb8e"
  },
  "message": "Credential rotated successfully."
}
```

#### Revoke Credential
```http
DELETE /api/v1/agents/{agentDid}/credentials/{credentialId}
Authorization: Bearer {api_key}
Content-Type: application/json

{
  "reason": "Security incident"
}
```

### 5.2 Webhooks API

#### Get Available Event Types
```http
GET /api/v1/webhooks/events
```

**Response:**
```json
{
  "success": true,
  "data": {
    "events": [
      "agent.registered", "agent.updated", "agent.verified",
      "credential.created", "credential.rotated", "credential.revoked",
      "binding.created", "binding.revoked",
      "reputation.updated", "security.anomaly_detected"
    ],
    "categories": {
      "agent": ["agent.registered", "agent.updated", ...],
      "credential": ["credential.created", ...],
      "binding": ["binding.created", ...],
      "reputation": ["reputation.updated", ...],
      "security": ["security.anomaly_detected", ...]
    }
  }
}
```

#### Register Webhook
```http
POST /api/v1/agents/{agentDid}/webhooks
Authorization: Bearer {api_key}
Content-Type: application/json

{
  "url": "https://myapp.com/webhooks/dat",
  "events": ["agent.verified", "credential.created"],
  "description": "Production webhook",
  "customHeaders": { "X-Custom": "value" }
}
```

**Response (201 Created):**
```json
{
  "success": true,
  "data": {
    "id": "75e97cb3-e133-4349-87d8-ee64f23e17c1",
    "url": "https://myapp.com/webhooks/dat",
    "events": ["agent.verified", "credential.created"],
    "active": true,
    "secret": "whsec_9d2c10ff9d8fdfa1547de40d75f396b2..."
  },
  "message": "Webhook registered successfully. Save the secret - it will not be shown again."
}
```

#### List Webhooks
```http
GET /api/v1/agents/{agentDid}/webhooks?active=true
Authorization: Bearer {api_key}
```

#### Get Webhook
```http
GET /api/v1/agents/{agentDid}/webhooks/{webhookId}
Authorization: Bearer {api_key}
```

#### Update Webhook
```http
PUT /api/v1/agents/{agentDid}/webhooks/{webhookId}
Authorization: Bearer {api_key}
Content-Type: application/json

{
  "events": ["agent.verified"],
  "active": true
}
```

#### Delete Webhook
```http
DELETE /api/v1/agents/{agentDid}/webhooks/{webhookId}
Authorization: Bearer {api_key}
```

#### Rotate Webhook Secret
```http
POST /api/v1/agents/{agentDid}/webhooks/{webhookId}/rotate-secret
Authorization: Bearer {api_key}
```

#### Send Test Event
```http
POST /api/v1/agents/{agentDid}/webhooks/{webhookId}/test
Authorization: Bearer {api_key}
```

#### Get Delivery History
```http
GET /api/v1/agents/{agentDid}/webhooks/{webhookId}/deliveries?status=failed
Authorization: Bearer {api_key}
```

#### Retry Failed Delivery
```http
POST /api/v1/agents/{agentDid}/webhooks/{webhookId}/deliveries/{deliveryId}/retry
Authorization: Bearer {api_key}
```

---

## 6. Event Types

### 6.1 Agent Events

| Event | Trigger | Data |
|-------|---------|------|
| `agent.registered` | New agent created | agentDid, name, providerOrgDid |
| `agent.updated` | Agent info updated | agentDid, updatedFields |
| `agent.verified` | Verification approved | agentDid, verificationLevel |
| `agent.verification_failed` | Verification rejected | agentDid, reason |
| `agent.enabled` | Agent activated | agentDid |
| `agent.disabled` | Agent deactivated | agentDid, reason |
| `agent.deleted` | Agent removed | agentDid |

### 6.2 Credential Events

| Event | Trigger | Data |
|-------|---------|------|
| `credential.created` | New credential | credentialId, type, name |
| `credential.rotated` | Credential rotated | newCredentialId, oldCredentialId, type |
| `credential.revoked` | Credential revoked | credentialId, type, reason |
| `credential.expired` | Credential expired | credentialId, type |

### 6.3 Binding Events

| Event | Trigger | Data |
|-------|---------|------|
| `binding.created` | New human-agent binding | bindingId, agentDid, humanDid |
| `binding.updated` | Binding modified | bindingId, updatedScopes |
| `binding.revoked` | Binding terminated | bindingId, reason |
| `binding.expired` | Binding expired | bindingId |

### 6.4 Reputation Events

| Event | Trigger | Data |
|-------|---------|------|
| `reputation.updated` | Score changed (>5 points) | agentDid, newScore, change |
| `reputation.threshold_crossed` | Crossed trust threshold | agentDid, direction, threshold |
| `badge.awarded` | Badge earned | agentDid, badgeType |
| `badge.revoked` | Badge removed | agentDid, badgeType, reason |

### 6.5 Security Events

| Event | Trigger | Data |
|-------|---------|------|
| `security.anomaly_detected` | Anomaly found | agentDid, riskLevel, details |
| `security.rate_limit_exceeded` | Rate limit hit | endpoint, count |
| `security.suspicious_activity` | Suspicious pattern | agentDid, activityType |

### 6.6 Test Event

| Event | Trigger | Data |
|-------|---------|------|
| `test` | Manual test trigger | message, agentDid, webhookId |

---

## 7. Security

### 7.1 Credential Security

| Measure | Implementation |
|---------|----------------|
| Hashing | SHA-256 for credential lookup |
| Encryption | AES-256-GCM for backup storage |
| One-time display | Values only shown on creation/rotation |
| Scope validation | Credentials can only access allowed scopes |
| IP restriction | Optional IP whitelist per credential |
| Origin restriction | Optional CORS origins per credential |

### 7.2 Webhook Security

| Measure | Implementation |
|---------|----------------|
| HTTPS only | Webhook URLs must use HTTPS |
| SSRF protection | Block localhost, private IPs, internal hosts |
| HMAC signatures | SHA-256 HMAC on all payloads |
| Timestamp validation | Include timestamp to prevent replay attacks |
| Secret hashing | Secrets stored as SHA-256 hashes |
| Auto-disable | Webhooks disabled after 10 consecutive failures |

### 7.3 Verifying Webhook Signatures

```javascript
const crypto = require('crypto');

function verifyWebhookSignature(payload, signature, secret, timestamp) {
  // Check timestamp is recent (within 5 minutes)
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - parseInt(timestamp)) > 300) {
    return false;
  }

  // Verify signature
  const signaturePayload = `${timestamp}.${JSON.stringify(payload)}`;
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(signaturePayload)
    .digest('hex');

  return signature === `sha256=${expectedSignature}`;
}

// Express middleware example
app.post('/webhooks/dat', (req, res) => {
  const signature = req.headers['x-dat-webhook-signature'];
  const timestamp = req.headers['x-dat-webhook-timestamp'];

  if (!verifyWebhookSignature(req.body, signature, WEBHOOK_SECRET, timestamp)) {
    return res.status(401).json({ error: 'Invalid signature' });
  }

  // Process webhook...
  res.status(200).json({ received: true });
});
```

---

## 8. Files Modified

### 8.1 New Files Created

| File | Description |
|------|-------------|
| `src/services/identity/src/types/credentials.ts` | Credential types, enums, Zod schemas |
| `src/services/identity/src/types/webhooks.ts` | Webhook types, event types, Zod schemas |
| `src/services/identity/src/routes/credentials.ts` | Credentials REST API routes |
| `src/services/identity/src/routes/webhooks.ts` | Webhooks REST API routes |
| `src/services/identity/src/services/webhookDeliveryService.ts` | Background delivery worker |

### 8.2 Modified Files

| File | Changes |
|------|---------|
| `src/services/identity/prisma/schema.prisma` | Added Credential, Webhook, WebhookDelivery, WebhookEvent models |
| `src/services/identity/src/index.ts` | Registered credential and webhook routes, started delivery service |
| `src/services/identity/src/services/agentService.ts` | Added webhook event emissions |
| `infrastructure/nginx/nginx.conf` | Added `/api/v1/webhooks` route |

---

## 9. Testing

### 9.1 Test Commands

```bash
# Create organization and get API key
curl -X POST "http://localhost:8080/api/v1/organizations" \
  -H "Content-Type: application/json" \
  -d '{"name": "Test Org", "contactEmail": "test@example.com"}'

# Create agent
curl -X POST "http://localhost:8080/api/v1/agents" \
  -H "Authorization: Bearer {ORG_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Test Agent",
    "version": "1.0.0",
    "providerOrgDid": "{ORG_DID}",
    "capabilities": {"protocols": ["mcp"], "actions": [], "dataAccess": [], "externalServices": []},
    "endpoints": {"primary": "https://example.com/agent"}
  }'

# Create credential
curl -X POST "http://localhost:8080/api/v1/agents/{AGENT_DID}/credentials" \
  -H "Authorization: Bearer {ORG_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{"type": "api_key", "name": "Test Key"}'

# Create webhook
curl -X POST "http://localhost:8080/api/v1/agents/{AGENT_DID}/webhooks" \
  -H "Authorization: Bearer {ORG_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://webhook.site/test", "events": ["credential.created"]}'

# Send test event
curl -X POST "http://localhost:8080/api/v1/agents/{AGENT_DID}/webhooks/{WEBHOOK_ID}/test" \
  -H "Authorization: Bearer {ORG_API_KEY}"
```

### 9.2 Verified Functionality

- ✅ Create credential with all types
- ✅ List credentials with filtering
- ✅ Get credential details
- ✅ Update credential metadata
- ✅ Rotate credential (creates new, marks old as rotated)
- ✅ Revoke credential
- ✅ Get available webhook event types
- ✅ Register webhook with event subscriptions
- ✅ List webhooks
- ✅ Update webhook configuration
- ✅ Delete webhook
- ✅ Rotate webhook secret
- ✅ Send test event
- ✅ View delivery history
- ✅ Retry failed deliveries
- ✅ Webhook events emitted on agent changes
- ✅ Webhook events emitted on credential changes

---

## 10. Future Enhancements

### 10.1 Planned Features

| Feature | Priority | Description |
|---------|----------|-------------|
| OAuth 2.0 flows | High | Full OAuth client/token lifecycle |
| Certificate management | High | mTLS certificate generation and validation |
| Webhook batching | Medium | Batch multiple events into single delivery |
| Event filtering | Medium | Filter events by resource attributes |
| Webhook analytics | Low | Detailed delivery metrics and charts |
| Rate limiting per credential | Low | Per-credential rate limits |

### 10.2 Dashboard Integration

The following dashboard pages should be created:

1. **Credentials Page** (`/pages/dashboard-credentials.html`)
   - List all credentials
   - Create new credentials
   - Rotate/revoke credentials
   - View credential usage

2. **Webhooks Page** (`/pages/dashboard-webhooks.html`)
   - List all webhooks
   - Register new webhooks
   - View delivery history
   - Retry failed deliveries
   - Test webhooks

---

## Support

For issues or questions about the credentials and webhooks system:

1. Check the service logs: `docker compose logs identity-service`
2. Verify webhook deliveries in the database
3. Test webhook endpoints with the test event feature

---

*Document Version: 1.0.0*
*Last Updated: February 4, 2026*
*Author: DAT Platform Team*
