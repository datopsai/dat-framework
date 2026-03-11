# SIEM Webhook Export — Architecture & Operations Guide

**Version**: 1.1.0 (Phase 2 — Ed25519 Signing + Extended Event Sources)
**Date**: February 2026
**Service**: org-webhook-service (port 3016)

---

## Table of Contents

1. [Why SIEM in DAT](#1-why-siem-in-dat)
2. [Architecture Overview](#2-architecture-overview)
3. [Event Categories & Sources](#3-event-categories--sources)
4. [Envelope Format](#4-envelope-format)
5. [Ed25519 Envelope Signing](#5-ed25519-envelope-signing)
6. [Configuration & Setup](#6-configuration--setup)
7. [Delivery Pipeline](#7-delivery-pipeline)
8. [Dashboard UI](#8-dashboard-ui)
9. [API Reference](#9-api-reference)
10. [Greybeard Review — Point-by-Point Comparison](#10-greybeard-review--point-by-point-comparison)
11. [Enterprise Justification](#11-enterprise-justification)
12. [Deployment & Operations](#12-deployment--operations)
13. [Troubleshooting](#13-troubleshooting)

---

## 1. Why SIEM in DAT

### Non-Technical Explanation

DAT is a trust platform for AI agents. Enterprise customers (banks, healthcare orgs, SaaS companies) need to monitor everything their AI agents do — not just inside DAT's dashboard, but in their existing security monitoring tools (Splunk, Microsoft Sentinel, Elastic SIEM, Datadog).

SIEM (Security Information and Event Management) export is how DAT speaks their language. When an agent's trust score changes, when a tool call is denied, when a dynamic skill is created, or when an agent-to-agent negotiation happens — those events flow in real-time to the customer's SOC (Security Operations Center) where human analysts can correlate them with other security data.

Without SIEM export, an enterprise security team would need to log into DAT's dashboard separately to understand what their agents are doing. With SIEM export, agent behavior appears alongside their existing alerts, firewall logs, and incident management — one pane of glass.

### Technical Justification

1. **SOC2 Type II compliance**: Requires continuous monitoring of all system events with tamper-evident audit trails. Ed25519-signed SIEM envelopes provide cryptographic proof of event authenticity.

2. **Zero-trust agent governance**: Every tool call authorization decision, every trust gate denial, every dynamic skill compilation, and every financial negotiation between agents produces a SIEM event — giving enterprises full visibility into autonomous agent behavior.

3. **Incident correlation**: When a SIEM detects anomalous agent behavior (e.g., rapid trust score drops), the security team can correlate with network events, login patterns, and other signals already in their SIEM — something impossible with a siloed dashboard.

4. **Regulatory audit trail**: EU AI Act, HIPAA, and financial regulations require demonstrable oversight of AI systems. Signed, timestamped SIEM events with full provenance serve as legally defensible audit records.

---

## 2. Architecture Overview

### Data Flow

```
Source Services                    SIEM Pipeline                     Customer SIEM
┌────────────────┐                 ┌─────────────────┐              ┌──────────────┐
│ reputation:3006│──┐              │ org-webhook:3016 │              │   Splunk      │
│ (trust signals)│  │  fire-and-   │                  │  Ed25519     │   Sentinel    │
├────────────────┤  │  forget POST │  ┌────────────┐  │  signed      │   Elastic     │
│ identity:3001  │──┤─────────────→│  │ SIEM Routes│  │  envelope    │   Datadog     │
│ (security evts)│  │  2s timeout  │  │ /events    │  │─────────────→│   QRadar      │
├────────────────┤  │  .catch(()=>{│  └─────┬──────┘  │  HTTPS POST  │   Custom      │
│ dat-agent:3018 │──┘  })          │        │         │  5s timeout   └──────────────┘
│ (approvals,    │                 │  ┌─────▼──────┐  │
│  trust gate,   │                 │  │SiemForwarder│  │
│  skill builds, │                 │  │ - Redis cfg │  │
│  negotiations) │                 │  │ - Ed25519   │  │
└────────────────┘                 │  │ - retry     │  │
                                   │  └─────────────┘  │
                                   └─────────────────┘
```

### Design Principles

1. **Fire-and-forget**: Source services never block on SIEM delivery. Each forwards to org-webhook with a 2-second `AbortSignal.timeout()` and `.catch(() => {})`. The org-webhook service responds immediately with `{ success: true }`, then asynchronously delivers to the customer's endpoint.

2. **No new microservice**: SIEM routes live in the existing org-webhook service (port 3016), which already handles organization management, webhooks, and security events. This avoids infrastructure overhead.

3. **Per-org configuration**: Each organization configures its own SIEM endpoint, auth method, and event category filters. One org might want only security events; another wants everything.

4. **Self-healing**: After 10 consecutive delivery failures, SIEM forwarding auto-disables for that org. Re-saving the configuration resets the failure counter.

5. **Cryptographic integrity**: Every envelope is signed with Ed25519 before delivery. The SIEM consumer can verify the signature using the platform's public key to ensure the event wasn't tampered with in transit.

---

## 3. Event Categories & Sources

### Category Matrix

| Category | Source Service | Event Types | Severity Range |
|----------|--------------|-------------|----------------|
| `trust_signal` | reputation:3006 | `action_success`, `action_failure`, `violation`, `fraud`, `action_blocked` | 2-10 |
| `security_event` | identity:3001, dat-agent:3018 | `login_failed`, `login_success`, `logout`, `account_locked`, `2fa_failed`, `tool_denied`, `auth_service_unavailable`, `violation`, `action_blocked`, `skill_created`, `skill_disabled`, `pii_redacted`, `pii_blocked` | 1-10 |
| `investigation` | reputation:3006 | `state_change` (frozen, blacklisted, exonerated), `silence_warning`, `silence_penalty` | 1-8 |
| `approval` | dat-agent:3018 | `vote`, `approved`, `rejected` | 2-3 |
| `user_action` | identity:3001 | `get_auth`, `post_auth`, `put_team`, `delete_team`, `put_settings`, `post_2fa`, `post_saml`, `post_scim`, etc. | 2-4 |

### Phase 2 Event Sources (New)

#### Trust Gate Denials (`security_event`)
- **`tool_denied`** (severity 4): Authorization service explicitly denied a tool call. Data includes tool name, denial reason, trust score, sandbox level.
- **`auth_service_unavailable`** (severity 4): Network tool denied because authorization:3003 was unreachable. Security-critical — means the agent tried to use a network tool during an outage.
- **`violation`** (severity 8): Agent attempted an unauthorized action that was caught by the trust gate. Forwarded from both reputation and SIEM.
- **`action_blocked`** (severity 7): Policy violation (e.g., re-delegation attempt blocked). Forwarded with metadata about the blocked action.

#### Dynamic Skill Builds (`security_event`)
- **`skill_created`** (severity 2): A new dynamic skill (JSON pipeline) was created and either activated or set to pending. Data includes skill name, pipeline step types, test result, sandbox level.
- **`skill_disabled`** (severity 2): A dynamic skill was disabled/removed. Data includes skill name, previous status, usage count.

#### Negotiation State Changes (`trust_signal`)
- **`negotiation_initiated`** (severity 2): Agent-to-agent negotiation started. Data includes both DIDs, service type, offered price, trust discount.
- **`negotiation_accepted`** (severity 2): Negotiation reached agreement. Data includes agreed price, number of rounds.
- **`negotiation_rejected`** (severity 3): Negotiation failed — one party rejected. Data includes last price, reason.
- **`negotiation_countered`** (severity 3): Counter-offer in progress. Data includes both parties' counter-prices.
- **`negotiation_delegated`** (severity 2): Accepted negotiation resulted in task delegation. Data includes delegation ID, agreed price.
- **`negotiation_expired`** (severity 3): Negotiation timed out without resolution. Data includes rounds completed, last status.

#### DLP PII Detection (`security_event`)
- **`pii_redacted`** (severity 4): Tool output contained PII that was automatically redacted before entering LLM context or memory storage. Data includes task ID, tool name, detected PII categories (e.g., `ssn`, `creditCard`, `email`), findings count, source (`tool_output` or `memory_storage`).
- **`pii_blocked`** (severity 7): Tool output contained PII and the org's DLP policy is in `block` mode — the entire tool output was withheld from the LLM. Data includes task ID, tool name, detected PII categories, findings count, source. Higher severity because the agent's task may fail without the tool output.

#### User Action Audit Trail (`user_action`)
- **Event types**: Derived from `{method}_{actionCategory}` (e.g., `post_auth`, `put_team`, `get_settings`).
- **6 action categories**: `auth` (login/logout/signup), `team` (invite/remove/role change), `settings` (preferences/LLM config), `2fa` (TOTP enable/disable/verify), `saml` (SSO config), `scim` (provisioning).
- **Severity mapping**: `delete_*` or `post_team` → 4, `post_*`/`put_*`/`patch_*` → 3, `get_*` → 2.
- **Data fields**: `userId`, `email`, `method`, `path`, `normalizedPath`, `actionCategory`, `statusCode`, `responseTimeMs`, `ipAddress`, `userAgent`, `requestSummary` (sanitized mutation body, max 2KB).
- **Source**: Identity service Express middleware (`auditMiddleware.ts`) captures on `res.on('finish')`, fires-and-forgets to SIEM intake. Excludes `/health`, `/metrics`, `OPTIONS`, `HEAD`.

---

## 4. Envelope Format

Every SIEM event is delivered as a JSON envelope:

```json
{
  "version": "1.0",
  "id": "siem_a1b2c3d4e5f6...",
  "timestamp": "2026-02-26T14:30:00.000Z",
  "source": "dat-platform",
  "orgDid": "did:dat:testnet:org_abc123",
  "eventCategory": "security_event",
  "eventType": "tool_denied",
  "severity": 4,
  "agentDid": "did:dat:testnet:agent_xyz789",
  "data": {
    "source": "trust_gate",
    "tool": "web/web_search",
    "reason": "Authorization denied: insufficient trust score",
    "trustScore": 42.5,
    "sandboxLevel": "ADAPTIVE",
    "taskId": "task_abc123",
    "denialType": "authorization_denied"
  },
  "signature": "a1b2c3...hex...",
  "signedAt": "2026-02-26T14:30:00.001Z",
  "signerPublicKey": "302a300506032b6570032100..."
}
```

### Field Reference

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `version` | string | Yes | Always `"1.0"` |
| `id` | string | Yes | Unique event ID (`siem_` + 32 hex chars) |
| `timestamp` | string | Yes | ISO 8601 when the event occurred |
| `source` | string | Yes | Always `"dat-platform"` |
| `orgDid` | string | Yes | Organization DID that owns this event |
| `eventCategory` | string | Yes | One of: `trust_signal`, `security_event`, `investigation`, `approval`, `user_action` |
| `eventType` | string | Yes | Specific event type within the category |
| `severity` | number | Yes | 1 (info) to 10 (critical) |
| `agentDid` | string | No | Agent DID if the event relates to a specific agent |
| `data` | object | Yes | Event-specific payload (varies by type) |
| `signature` | string | No | Ed25519 hex signature of the unsigned envelope |
| `signedAt` | string | No | ISO 8601 when the signature was produced |
| `signerPublicKey` | string | No | Ed25519 public key (hex DER/SPKI) for verification |

### Severity Scale

| Level | Label | Examples |
|-------|-------|----------|
| 1 | Info | Login success, exoneration |
| 2 | Low | Trust signal success, approval vote, skill created, negotiation accepted |
| 3 | Notice | Rejection, negotiation counter/expired |
| 4 | Warning | Tool denied, auth service unavailable, silence warning |
| 5 | Medium | 2FA failure, selective reporting penalty |
| 6 | High | Action failure, login failure |
| 7 | Elevated | Account locked, action blocked |
| 8 | Severe | Violation, investigation frozen |
| 9 | Critical | Threat detected |
| 10 | Emergency | Fraud, blacklisted |

---

## 5. Ed25519 Envelope Signing

### How It Works

1. The org-webhook service generates an Ed25519 key pair on first use
2. The private key is encrypted at rest (AES-256-GCM) and stored in Redis
3. The public key is stored in Redis and exposed via `GET /api/v1/siem/signing-key`
4. Before delivery, the forwarder:
   - Serializes the envelope to JSON (without signature fields)
   - Signs the JSON with Ed25519
   - Adds `signature`, `signedAt`, and `signerPublicKey` to the envelope
5. The signature is also sent in the `X-DAT-SIEM-Signature` HTTP header

### Verification Steps (for SIEM consumers)

```python
# Python verification example
import json
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_der_public_key

def verify_siem_event(envelope: dict, public_key_hex: str) -> bool:
    # 1. Extract and remove signature fields
    signature_hex = envelope.pop('signature', None)
    envelope.pop('signedAt', None)
    envelope.pop('signerPublicKey', None)

    if not signature_hex:
        return False  # Unsigned event

    # 2. Reconstruct the original unsigned payload
    payload = json.dumps(envelope, separators=(',', ':'))

    # 3. Load the public key
    public_key_der = bytes.fromhex(public_key_hex)
    public_key = load_der_public_key(public_key_der)

    # 4. Verify
    try:
        public_key.verify(
            bytes.fromhex(signature_hex),
            payload.encode('utf-8')
        )
        return True
    except Exception:
        return False
```

```javascript
// Node.js verification example
const crypto = require('crypto');

function verifySiemEvent(envelope, publicKeyHex) {
  const signatureHex = envelope.signature;
  const unsigned = { ...envelope };
  delete unsigned.signature;
  delete unsigned.signedAt;
  delete unsigned.signerPublicKey;

  const payload = JSON.stringify(unsigned);
  const publicKey = crypto.createPublicKey({
    key: Buffer.from(publicKeyHex, 'hex'),
    format: 'der',
    type: 'spki',
  });

  return crypto.verify(
    null,
    Buffer.from(payload),
    publicKey,
    Buffer.from(signatureHex, 'hex')
  );
}
```

### Key Management

- **Generation**: Automatic on first SIEM event delivery
- **Storage**: Redis keys `dat:siem:signing:privateKey` (AES-256-GCM encrypted) and `dat:siem:signing:publicKey` (raw hex)
- **Rotation**: Delete Redis keys + restart org-webhook service. New key pair auto-generates. Update SIEM verification config with new public key from `GET /api/v1/siem/signing-key`
- **Backup**: Keys persist in Redis. If Redis is wiped, new keys auto-generate (SIEM consumer needs updated public key)

---

## 6. Configuration & Setup

### Dashboard Setup

1. Navigate to **Settings** > **Integrations** tab
2. Find the **SIEM Export** card
3. Enter:
   - **Endpoint URL**: Your SIEM webhook URL (e.g., `https://inputs.splunkcloud.com/services/collector/event`)
   - **Auth Type**: Bearer Token, Custom Header, or None
   - **Auth Token**: Your SIEM's authentication token
   - **Event Categories**: Select which categories to forward (trust signals, security events, investigations, approvals)
4. Click **Save Configuration**
5. Click **Test Connection** to verify delivery

### SIEM-Specific Setup

#### Splunk HEC (HTTP Event Collector)
```
Endpoint URL: https://<your-splunk>:8088/services/collector/event
Auth Type: Bearer
Auth Token: <HEC token>
```

#### Microsoft Sentinel (Log Analytics)
```
Endpoint URL: https://<workspace-id>.ods.opinsights.azure.com/api/logs?api-version=2016-04-01
Auth Type: Custom Header
Header Name: Authorization
Header Value: SharedKey <workspace-id>:<base64-encoded-signature>
```

#### Elastic SIEM
```
Endpoint URL: https://<your-elastic>:9200/dat-siem-events/_doc
Auth Type: Bearer
Auth Token: <API key>
```

#### Datadog
```
Endpoint URL: https://http-intake.logs.datadoghq.com/api/v2/logs
Auth Type: Custom Header
Header Name: DD-API-KEY
Header Value: <your-datadog-api-key>
```

---

## 7. Delivery Pipeline

### Source Service → Org-Webhook (Internal)

```
Source service builds event payload:
  { orgDid, eventCategory, eventType, agentDid?, data }

POST {ORG_WEBHOOK_URL}/api/v1/siem/events
  Headers: X-Admin-Secret: {REPUTATION_ADMIN_SECRET}
  Timeout: 2 seconds (AbortSignal.timeout)
  Error handling: .catch(() => {}) — fire-and-forget
```

### Org-Webhook → Customer SIEM (External)

```
1. Receive event via POST /events
2. Respond 200 immediately (non-blocking)
3. Asynchronously:
   a. Look up SiemConfig for orgDid (Redis cache, 5-min TTL)
   b. Check: enabled? category subscribed? failure count < 10?
   c. Build SiemEnvelope (version, id, timestamp, severity, data)
   d. Sign envelope with Ed25519
   e. Add auth headers (Bearer/Custom/None)
   f. POST to customer endpoint (5-second timeout)
   g. Track delivery status (lastDeliveryAt, consecutiveFailures)
   h. Clear Redis cache on status change
```

### Failure Handling

| Scenario | Behavior |
|----------|----------|
| Source → org-webhook timeout (>2s) | Source ignores, event lost |
| Org-webhook → SIEM timeout (>5s) | Logged as failed, consecutiveFailures incremented |
| SIEM returns 4xx/5xx | Logged as failed, consecutiveFailures incremented |
| 10 consecutive failures | Auto-disabled (events silently dropped until reconfigured) |
| Redis unavailable | Falls through to PostgreSQL lookup (slower but functional) |
| Ed25519 signing fails | Envelope delivered unsigned (graceful degradation) |
| CREDENTIAL_ENCRYPTION_KEY missing | Auth token decryption fails, delivery skipped |

---

## 8. Dashboard UI

### Settings → Integrations → SIEM Export

The SIEM Export card in the Settings page provides:

- **Endpoint URL** input (HTTPS required, localhost blocked)
- **Auth Type** selector (Bearer / Custom Header / None)
- **Auth Token** input (masked, not returned by API)
- **Event Categories** checkboxes (trust signals, security events, investigations, approvals)
- **Enable/Disable** toggle
- **Status indicator**: Shows last delivery time, status (success/failed), and consecutive failure count
- **Save** / **Test** / **Remove** buttons

---

## 9. API Reference

### Internal Intake (Service-to-Service)

#### `POST /api/v1/siem/events`
**Auth**: `X-Admin-Secret` header
**Purpose**: Source services forward events here

```json
{
  "orgDid": "did:dat:testnet:org_abc123",
  "agentDid": "did:dat:testnet:agent_xyz789",
  "eventCategory": "security_event",
  "eventType": "tool_denied",
  "data": { "tool": "web/web_search", "reason": "..." }
}
```

Response: `{ "success": true }` (immediate, delivery is async)

### Admin Configuration (Session Auth)

#### `GET /api/v1/siem/config`
Returns current SIEM configuration for the authenticated org.

#### `PUT /api/v1/siem/config`
Create or update SIEM configuration.

```json
{
  "endpointUrl": "https://inputs.splunkcloud.com/services/collector/event",
  "authType": "bearer",
  "authToken": "your-hec-token",
  "eventTypes": ["trust_signal", "security_event", "investigation", "approval", "user_action"],
  "enabled": true
}
```

#### `DELETE /api/v1/siem/config`
Remove SIEM configuration entirely.

#### `POST /api/v1/siem/test`
Send a test event to the configured endpoint. Returns delivery status.

### Public Endpoint

#### `GET /api/v1/siem/signing-key`
**Auth**: None (public)
**Purpose**: Returns the Ed25519 public key for SIEM signature verification.

```json
{
  "success": true,
  "data": {
    "algorithm": "Ed25519",
    "format": "DER/SPKI (hex-encoded)",
    "publicKey": "302a300506032b6570032100...",
    "verificationInstructions": ["..."]
  }
}
```

---

## 10. Greybeard Review — Point-by-Point Comparison

An external architecture reviewer ("Greybeard") provided recommendations for SIEM integration. Here is a detailed comparison of their suggestions versus what we built, with counter-comments.

### Recommendation 1: Async Fire-and-Forget Architecture

> **Greybeard**: "Every webhook push must be non-blocking (fire-and-forget). If the customer's Splunk is slow, your agent must not stall mid-tool-call."

**Our Implementation**: Exceeds this recommendation.

| Aspect | Recommendation | DAT Implementation | Status |
|--------|---------------|-------------------|--------|
| Non-blocking delivery | Fire-and-forget | `AbortSignal.timeout(2000)` + `.catch(() => {})` on ALL source services | **Exceeds** |
| Source isolation | Don't block callers | Org-webhook responds `200` immediately, delivers asynchronously | **Exceeds** |
| Timeout | Reasonable timeout | 2s for source→intake, 5s for intake→SIEM | **Exceeds** |
| Failure isolation | Graceful degradation | Auto-disable after 10 failures, Redis/DB fallback, unsigned fallback | **Exceeds** |

**Counter-comment**: The Greybeard suggested a simple fire-and-forget; we implemented a two-stage pipeline with separate timeouts for internal (2s) and external (5s) delivery, plus auto-disable self-healing. This is more resilient than a single-hop fire-and-forget.

### Recommendation 2: Standardized Audit Payload with Ed25519 Signature

> **Greybeard**: "Signed JSON envelope — version, timestamp, event type, agent DID, severity 1-10, structured data. Ed25519 signature for tamper-proof audit."

**Our Implementation**: Full match with enhancements.

| Aspect | Recommendation | DAT Implementation | Status |
|--------|---------------|-------------------|--------|
| Envelope structure | version, timestamp, type, DID, severity, data | All fields + `id`, `source`, `orgDid`, `eventCategory` | **Exceeds** |
| Severity scale | 1-10 | 1-10 with explicit mapping per event type + category fallback | **Exceeds** |
| Ed25519 signature | Yes | Yes — auto-generated key pair, encrypted at rest, public key exposed via API | **Full match** |
| Signature format | Not specified | Hex in JSON body (`signature` field) + HTTP header (`X-DAT-SIEM-Signature`) | **Exceeds** |
| Public key distribution | Not specified | `GET /api/v1/siem/signing-key` with verification instructions + code examples | **Exceeds** |
| Verification | Not specified | Python + Node.js verification code examples in documentation | **Exceeds** |

**Counter-comment**: The Greybeard suggested Ed25519 without specifying key management. We implemented full lifecycle: auto-generation, AES-256-GCM encrypted storage in Redis, public key API endpoint with verification instructions, and graceful degradation (unsigned delivery if signing fails). The dual delivery (JSON body + HTTP header) allows both application-level and HTTP-level verification.

### Recommendation 3: Three High-Value Export Triggers

> **Greybeard**: "Trust gate denials (every time the OPA policy denies a tool call), WASM skill compilations (every build_skill pipeline event), and financial escrow state changes."

**Our Implementation**: 2 of 3 matched exactly, 1 adapted with better alternative.

| Trigger | Recommendation | DAT Implementation | Status |
|---------|---------------|-------------------|--------|
| Trust gate denials | Every OPA denial | `tool_denied`, `auth_service_unavailable`, `violation`, `action_blocked` — 4 event types covering all denial paths | **Exceeds** |
| WASM skill compilations | build_skill events | `skill_created` (with step types, test result, sandbox level) + `skill_disabled` | **Full match** |
| Financial escrow state changes | Escrow events | **Substituted**: Agent-to-agent negotiation state changes (6 event types) | **Adapted** |

**Counter-comment on escrow vs. negotiation**: The Greybeard recommended escrow state changes, but:

1. **Escrow → reputation signaling already exists**: The escrow service already sends bond update signals to the reputation service, which forwards to SIEM via the existing trust_signal category. Escrow slash/freeze/release events already surface as SIEM events through this pipeline.

2. **Negotiation is the gap**: Agent-to-agent negotiations (price offers, counter-offers, acceptances, delegations) had zero observability before this enhancement. These are the M2M financial transactions that enterprise SOCs need to monitor — an agent autonomously agreeing to pay another agent $0.005 per trust query.

3. **Higher signal value**: Escrow events are rare (bond deposits/slashes). Negotiation events are frequent and represent active economic activity between agents — exactly what a SOC analyst would want to monitor for unauthorized spend or collusion.

### Recommendation 4: Implementation Approach

> **Greybeard**: "audit_webhooks DB table with encrypted URL/token, or simple env-var based configuration."

**Our Implementation**: Full database model with encrypted storage.

| Aspect | Recommendation | DAT Implementation | Status |
|--------|---------------|-------------------|--------|
| Config storage | DB table or env var | `SiemConfig` Prisma model with full CRUD | **Exceeds** |
| Token encryption | Encrypted URL/token | AES-256-GCM encrypted auth tokens at rest | **Full match** |
| Per-org scoping | Not specified | Per-org configuration (each org has its own SIEM endpoint) | **Exceeds** |
| Config UI | Not specified | Dashboard Settings → Integrations → SIEM Export card with full management | **Exceeds** |
| Redis caching | Not specified | 5-minute TTL Redis cache with negative result caching | **Exceeds** |
| Auto-disable | Not specified | 10 consecutive failures → auto-disable | **Additional** |
| Delivery tracking | Not specified | lastDeliveryAt, lastDeliveryStatus, consecutiveFailures in DB | **Additional** |

**Counter-comment**: The Greybeard suggested a minimal approach (table or env var). We built a production-grade pipeline with Redis-cached config lookup, per-org configuration via dashboard UI, AES-256-GCM token encryption, delivery tracking, and self-healing auto-disable. This is what enterprise customers actually need for day-2 operations.

### Summary Table

| Greybeard Recommendation | DAT Status | Notes |
|--------------------------|------------|-------|
| Fire-and-forget non-blocking | **Exceeds** | Two-stage pipeline, auto-disable, Redis/DB fallback |
| Standardized JSON envelope | **Exceeds** | Full envelope + orgDid + unique ID + category taxonomy |
| Ed25519 signatures | **Full match** | Auto-key-gen, encrypted storage, public key API, dual delivery |
| Severity 1-10 scale | **Exceeds** | Per-event-type + per-category fallback mapping |
| Trust gate denial events | **Exceeds** | 4 event types covering all denial paths |
| WASM skill build events | **Full match** | skill_created + skill_disabled with pipeline metadata |
| Financial state changes | **Adapted** | Negotiation events (6 types) instead of escrow (already covered) |
| DB-based config | **Exceeds** | Full CRUD + UI + Redis cache + encrypted tokens + auto-disable |

### What DAT Has That the Greybeard Didn't Mention

1. **Two-stage delivery isolation**: Source services are completely decoupled from external SIEM delivery. A slow SIEM never affects the calling service.

2. **Per-org event category filtering**: Organizations choose which event categories to receive (trust_signal, security_event, investigation, approval, user_action). Reduces noise for orgs that only care about security events.

3. **Dashboard configuration UI**: Full admin UI for SIEM setup with test connectivity, status monitoring, and one-click reconfiguration.

4. **Delivery status tracking**: Every delivery attempt is tracked (timestamp, status, failure count) — visible in the dashboard for operational awareness.

5. **Self-healing auto-disable**: After 10 consecutive failures, forwarding stops automatically. This prevents wasted HTTP calls to a dead endpoint and avoids filling up connection pools.

6. **Negative result caching**: If an org hasn't configured SIEM, that fact is cached (`__none__` sentinel) to avoid repeated DB lookups.

7. **Signing key API endpoint**: `GET /api/v1/siem/signing-key` with verification instructions and code examples — no manual key exchange needed.

8. **HTTP header + JSON body signatures**: Dual verification paths for different SIEM consumer architectures.

9. **User action audit trail**: Every API call logged with userId, IP, method, path, statusCode, responseTimeMs, action category (auth/team/settings/2fa/saml/scim). Forwarded to SIEM with `eventCategory: 'user_action'`. 90-day retention cleanup. Fire-and-forget Express middleware.

---

## 11. Enterprise Justification

### Why DAT Needs SIEM Export

#### 1. SOC2 Compliance (Control CC7.2 — System Monitoring)
SOC2 requires continuous monitoring of system components. SIEM export provides:
- Real-time forwarding of all trust signals, security events, and governance actions
- Tamper-evident audit trail (Ed25519 signed envelopes)
- Configurable severity levels for alert routing

#### 2. Zero-Trust Agent Observability
In a zero-trust model, every agent action is verified. SIEM export surfaces:
- Every tool call authorization decision (granted or denied)
- Trust score changes that cross sandbox level boundaries
- Dynamic skill creation (code-level visibility into what agents build)
- Agent-to-agent negotiations (financial transactions between autonomous agents)

#### 3. Incident Response Acceleration
When an incident occurs (e.g., agent behaving anomalously):
- SOC analysts see DAT events alongside network/endpoint events
- Correlation rules can trigger on combinations (e.g., "trust drop + tool denial + anomaly detection alert")
- Response time drops from "check a separate dashboard" to "already in our SIEM"

#### 4. Regulatory Requirements
- **EU AI Act**: Article 12 requires "logging capabilities" for high-risk AI systems
- **HIPAA**: Requires audit trails for systems handling protected health information
- **PCI DSS**: Requires logging and monitoring of all access to network resources
- **SOX**: Requires audit trail of financial system events (agent negotiations)

#### 5. Customer Requirement
Enterprise prospects consistently list "SIEM integration" as a procurement requirement. Without it, DAT cannot pass security questionnaires from Fortune 500 companies. This is a gate, not a feature.

---

## 12. Deployment & Operations

### Environment Variables

Required on org-webhook service:
```env
CREDENTIAL_ENCRYPTION_KEY=<64-char hex>    # AES-256-GCM for auth token + signing key encryption
REPUTATION_ADMIN_SECRET=<64-char hex>      # X-Admin-Secret for intake endpoint auth
REDIS_URL=redis://redis:6379               # Redis for config cache + signing keys
DATABASE_URL=postgresql://...              # PostgreSQL for SiemConfig model
```

Required on source services (reputation, identity, dat-agent):
```env
ORG_WEBHOOK_URL=http://org-webhook-service:3016    # SIEM intake endpoint
REPUTATION_ADMIN_SECRET=<64-char hex>               # Shared admin secret
```

### Database

The `siem_configs` table is created via Prisma schema or raw SQL:

```sql
CREATE TABLE IF NOT EXISTS siem_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_did TEXT NOT NULL UNIQUE,
  endpoint_url TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'bearer',
  auth_token TEXT,
  auth_header_name TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  event_types TEXT[] NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_delivery_at TIMESTAMPTZ,
  last_delivery_status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Nginx Routing

```nginx
location /api/v1/siem {
    proxy_pass http://org-webhook-service:3016;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

### Redis Keys

| Key | TTL | Purpose |
|-----|-----|---------|
| `dat:siem:config:{orgDid}` | 300s | Cached SiemConfig (or `__none__` for negative) |
| `dat:siem:signing:privateKey` | None | AES-256-GCM encrypted Ed25519 private key |
| `dat:siem:signing:publicKey` | None | Raw hex Ed25519 public key |

### Monitoring

- Check `lastDeliveryAt` and `lastDeliveryStatus` in the SIEM config (via dashboard or API)
- Alert on `consecutiveFailures >= 5` (approaching auto-disable threshold)
- Monitor org-webhook service logs for `SIEM delivery failed` warnings
- Track Redis connection health (fallback to DB is slower)

---

## 13. Troubleshooting

### Events Not Arriving at SIEM

1. **Check SIEM config exists**: `GET /api/v1/siem/config` (requires session auth)
2. **Check enabled**: Is the config `enabled: true`?
3. **Check failure count**: If `consecutiveFailures >= 10`, re-save the config to reset
4. **Check event types**: Is the event category in the `eventTypes` array?
5. **Test connectivity**: `POST /api/v1/siem/test` sends a test event
6. **Check source env vars**: Ensure `ORG_WEBHOOK_URL` and `REPUTATION_ADMIN_SECRET` are set on source services
7. **Check nginx routing**: Verify `/api/v1/siem` routes to org-webhook:3016

### Signature Verification Failing

1. **Get fresh public key**: `GET /api/v1/siem/signing-key`
2. **Check key format**: Public key is hex-encoded DER/SPKI format
3. **Verify payload reconstruction**: Remove `signature`, `signedAt`, and `signerPublicKey` fields from the envelope before verifying
4. **Check JSON serialization**: The payload is `JSON.stringify()` with default formatting (no extra spaces)

### Auth Token Issues

1. **CREDENTIAL_ENCRYPTION_KEY must be set**: Without it, token encryption/decryption fails
2. **Token not returned by API**: The `GET /config` endpoint returns `hasAuthToken: true/false`, never the actual token
3. **Token rotation**: Re-save the config with a new token to rotate

### Auto-Disable Recovery

When SIEM forwarding is auto-disabled (10 consecutive failures):
1. Fix the underlying issue (endpoint URL, auth token, network connectivity)
2. Re-save the SIEM configuration via dashboard or `PUT /api/v1/siem/config`
3. The failure counter resets to 0 on save
4. Test with `POST /api/v1/siem/test` to verify

---

## File Inventory

### New Files
| File | Lines | Purpose |
|------|-------|---------|
| `org-webhook/src/types/siem.ts` | ~145 | SIEM types, envelope interface, severity mapping, Zod schemas |
| `org-webhook/src/services/siemForwarder.ts` | ~340 | SIEM delivery engine, Redis cache, Ed25519 signing, AES-256-GCM |
| `org-webhook/src/routes/siem.ts` | ~340 | REST endpoints: intake, config CRUD, test, signing-key |
| `docs/SIEM-WEBHOOK-EXPORT.md` | This file | Architecture, operations, review comparison |

### Modified Files
| File | Changes |
|------|---------|
| `org-webhook/src/index.ts` | Mounted SIEM routes |
| `org-webhook/prisma/schema.prisma` | Added `SiemConfig` model |
| `reputation/src/routes/reputation.ts` | Added `forwardToSiem()` for trust signals |
| `identity/src/services/securityEvents.ts` | Added `forwardToSiem()` for security events |
| `dat-agent/src/routes/tasks.ts` | Added inline SIEM forwarding for approval votes |
| `dat-agent/src/services/trustGate.ts` | Added SIEM forwarding for denials, violations, blocked actions |
| `dat-agent/src/mcp-servers/skillBuilder.ts` | Added SIEM forwarding for skill creation/removal |
| `dat-agent/src/services/negotiationService.ts` | Added SIEM forwarding for 6 negotiation state transitions |
| `infrastructure/nginx/nginx.conf` | Added `/api/v1/siem` location blocks |
| `docker-compose.yml` | Added `ORG_WEBHOOK_URL` + secrets to 4 services |
| `docker-compose.prod.yml` | Same env var additions for production |
| `website/pages/dashboard-settings.html` | SIEM Export card in Integrations tab |
| `website/js/dashboard-settings.js` | SIEM config load/save/test/remove functions |
| `website/js/api.js` | `DAT_API.siem` namespace (4 methods) |
