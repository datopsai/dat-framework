# Okta Integration — Setup & Operations Guide

**Version:** 1.0.0
**Date:** February 16, 2026
**Status:** Phase 1 Live on Production (Event Hook + Trust Query + DID Mapping) — deployed Feb 16, 2026
**Strategic Context:** Competitive Strategy Move 6 — see `docs/COMPETITIVE-STRATEGY.md` Section 3.6

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [How It Works (Non-Technical)](#2-how-it-works-non-technical)
3. [Why Okta + DAT](#3-why-okta--dat)
4. [Data Flow](#4-data-flow)
5. [Setup — Prerequisites](#5-setup--prerequisites)
6. [Setup — Generate Secrets on VPS](#6-setup--generate-secrets-on-vps)
7. [Setup — Deploy Gateway Service](#7-setup--deploy-gateway-service)
8. [Setup — Configure Okta Event Hook](#8-setup--configure-okta-event-hook)
9. [Setup — Register DID Mappings](#9-setup--register-did-mappings)
10. [API Reference](#10-api-reference)
11. [Event Mapping Reference](#11-event-mapping-reference)
12. [Trust Tier System](#12-trust-tier-system)
13. [DID Mapping Management](#13-did-mapping-management)
14. [Redis Keys Reference](#14-redis-keys-reference)
15. [Environment Variables](#15-environment-variables)
16. [Monitoring & Logs](#16-monitoring--logs)
17. [Troubleshooting](#17-troubleshooting)
18. [Key Files Reference](#18-key-files-reference)
19. [Phase 2 Roadmap](#19-phase-2-roadmap)

---

## 1. Architecture Overview

```
                         Okta Tenant
                    ┌─────────────────────┐
                    │  System Log Events   │
                    │  (auth, MFA, locks)  │
                    └─────────┬───────────┘
                              │ Event Hook POST
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  DAT Gateway Service (port 3004)                                │
│  /gateway/okta/hooks/events                                     │
│                                                                 │
│  ┌─────────────┐    ┌──────────────┐    ┌──────────────────┐   │
│  │ oktaAuth.ts  │───▶│ okta.ts      │───▶│ oktaEventMapper  │   │
│  │ (webhook     │    │ (routes)     │    │ .ts              │   │
│  │  secret)     │    │              │    │ (map + forward)  │   │
│  └─────────────┘    └──────────────┘    └────────┬─────────┘   │
│                                                   │              │
│  ┌─────────────────────────────────────┐         │              │
│  │ Redis                                │◀────────┘              │
│  │ dat:okta:mapping:{oktaId} → agentDid │  DID lookup           │
│  └─────────────────────────────────────┘                        │
└──────────────────────────────┬──────────────────────────────────┘
                               │ Fire-and-forget POST (2s timeout)
                               ▼
                    ┌─────────────────────┐
                    │ Reputation Service   │
                    │ (port 3006)          │
                    │ /api/v1/reputation/  │
                    │   :did/update        │
                    └─────────────────────┘

           ┌───────────────────────────────────┐
           │  Okta Policy Engine               │
           │  (or any external platform)       │
           └──────────────┬────────────────────┘
                          │ Trust Query GET
                          ▼
           ┌───────────────────────────────────┐
           │  /gateway/okta/trust/:agentDid    │
           │  → proxies to Reputation Service  │
           │  → returns score + tier           │
           │    (allow / monitor / step_up /   │
           │     deny)                         │
           └───────────────────────────────────┘
```

---

## 2. How It Works (Non-Technical)

Think of Okta as the **bouncer at the door** — it checks IDs and lets agents in. DAT is the **reputation system** — it tracks how agents behave once they're inside.

**The problem:** Okta can authenticate an AI agent (verify it's who it claims to be), but it can't tell you whether that agent is *trustworthy*. An agent with valid credentials could still be misbehaving, gaming the system, or acting suspiciously.

**The solution:** DAT's Okta integration creates a two-way bridge:

1. **Okta tells DAT what's happening** — When an agent logs in, fails MFA, gets locked out, or triggers a security threat, Okta sends these events to DAT. DAT uses them as trust signals — successful logins build trust, account locks reduce it, security threats tank it.

2. **DAT tells Okta how much to trust** — When Okta needs to make a policy decision (should this agent access sensitive data?), it asks DAT for a trust score. DAT responds with a score and a recommendation: "allow", "allow with monitoring", "require extra authentication", or "deny".

**The result:** Okta gets behavioral intelligence it doesn't have. Enterprises get continuous trust assessment instead of binary allow/deny decisions.

---

## 3. Why Okta + DAT

| Okta Does Well | Okta Can't Do | DAT Fills the Gap |
|----------------|---------------|-------------------|
| Agent authentication (who are you?) | Behavioral trust scoring | Continuous trust score (0-100) across 4 pillars |
| MFA enforcement | Anti-farming detection | Velocity caps, diversity weighting, diminishing returns |
| SSO federation | ML anomaly detection | 3-model ensemble (Isolation Forest, Autoencoder, LSTM) |
| Policy engine (allow/deny) | Trust-based policy tiers | 4-tier recommendations (allow/monitor/step_up/deny) |
| System Log events | Cross-platform reputation | Aggregated trust from multiple signal sources |
| 19,000+ enterprise customers | Investigation & governance | Shadow scoring, exoneration, admin governance console |

**Market opportunity:** Okta has 19,000+ enterprise customers deploying AI agents with authentication but no behavioral trust scoring. DAT fills this gap as a complementary trust intelligence layer.

---

## 4. Data Flow

### 4.1 Inbound: Okta Event → DAT Trust Signal

```
1. Agent authenticates via Okta (login, MFA, SSO, etc.)
2. Okta System Log records the event
3. Okta Event Hook sends POST to /gateway/okta/hooks/events
4. Gateway verifies webhook secret (Authorization: Bearer <secret>)
5. For each event in payload:
   a. Look up Okta actor ID in Redis → resolve to DAT agent DID
   b. Map Okta event type to DAT signal type (9 mappings)
   c. Adjust signal based on outcome (SUCCESS vs FAILURE)
   d. Fire-and-forget POST to Reputation Service /api/v1/reputation/:did/update
6. Respond 200 to Okta within 3 seconds (Okta timeout constraint)
7. Reputation Service processes signal → updates trust score
```

### 4.2 Outbound: Trust Query (Okta → DAT → Response)

```
1. Okta policy engine (or external system) needs trust decision
2. GET /gateway/okta/trust/:agentDid with X-Okta-API-Key header
3. Gateway verifies API key
4. Proxy request to Reputation Service GET /api/v1/reputation/:agentDid
5. Enhance response with tier recommendation:
   - 80-100 → "allow" (full access)
   - 50-79  → "allow_with_monitoring" (enhanced logging)
   - 30-49  → "step_up_authentication" (require MFA/extra verification)
   - 0-29   → "deny" (block access)
6. Return trust score + tier + pillar breakdown to caller
```

### 4.3 DID Mapping: Connecting Okta IDs to DAT DIDs

```
Okta events use Okta user/app IDs (e.g., "00u1abcdef")
DAT uses Decentralized Identifiers (e.g., "did:dat:mainnet:agent_abc123")

These are different systems — a mapping layer connects them:

1. Enterprise admin registers mapping via POST /gateway/okta/mappings
2. Mapping stored in Redis (bidirectional):
   - dat:okta:mapping:{oktaId} → did:dat:mainnet:agent_abc123
   - dat:okta:reverse:{did}   → 00u1abcdef
3. When Okta event arrives, actor.id is looked up → resolved to DID
4. If no mapping found → event is logged but dropped (no signal created)
```

---

## 5. Setup — Prerequisites

Before configuring the Okta integration:

1. **DAT Platform running** — Gateway service (port 3004) and Reputation service (port 3006) must be up
2. **Redis running** — DID mappings are stored in Redis
3. **Okta tenant** — You need an Okta admin account to configure Event Hooks
4. **Agent registered in DAT** — The agent must have a `did:dat:` DID before mapping
5. **Network access** — Okta must be able to reach your gateway endpoint (HTTPS required for Event Hooks)

**Note:** The Okta integration works without Okta configured — the Event Hook endpoint simply returns "ready" status, trust queries proxy to the reputation service normally, and DID mappings can be pre-configured before connecting Okta.

---

## 6. Setup — Generate Secrets on VPS

SSH into the VPS and generate two secrets:

```bash
ssh root@<YOUR_VPS_IP>

# Generate webhook secret (Okta will include this in Event Hook Authorization header)
OKTA_WEBHOOK_SECRET=$(openssl rand -hex 32)
echo "OKTA_WEBHOOK_SECRET=$OKTA_WEBHOOK_SECRET"

# Generate API key (external systems use this to query trust scores)
OKTA_API_KEY_SECRET=$(openssl rand -hex 32)
echo "OKTA_API_KEY_SECRET=$OKTA_API_KEY_SECRET"

# Add to .env file
cd /path/to/dat-platform
echo "" >> .env
echo "# Okta Integration (Move 6)" >> .env
echo "OKTA_WEBHOOK_SECRET=$OKTA_WEBHOOK_SECRET" >> .env
echo "OKTA_API_KEY_SECRET=$OKTA_API_KEY_SECRET" >> .env
echo "OKTA_EVENT_HOOK_ENABLED=true" >> .env

# Verify
grep OKTA .env
```

**Expected output:**
```
OKTA_WEBHOOK_SECRET=<64-character hex string>
OKTA_API_KEY_SECRET=<64-character hex string>
OKTA_EVENT_HOOK_ENABLED=true
```

**Save these values** — you'll need `OKTA_WEBHOOK_SECRET` when configuring the Okta Event Hook, and `OKTA_API_KEY_SECRET` for any systems querying trust scores.

---

## 7. Setup — Deploy Gateway Service

After adding secrets to `.env`, rebuild and restart the gateway:

```bash
cd /path/to/dat-platform

# Pull latest code
git pull

# Rebuild gateway service
docker compose -f docker-compose.yml -f docker-compose.prod.yml build gateway-service

# Restart gateway + nginx (nginx caches upstream IPs)
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d gateway-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx

# Verify gateway is running
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=20 gateway-service
```

**Expected log output:**
```
DAT Gateway Service running on port 3004
MCP Endpoint: http://localhost:3004/gateway/mcp
A2A Endpoint: http://localhost:3004/gateway/a2a
Okta Endpoint: http://localhost:3004/gateway/okta
```

**Verify integration discovery endpoint:**
```bash
curl https://www.datops.ai/gateway/okta/
```

**Expected response:**
```json
{
  "integration": "okta",
  "version": "1.0.0",
  "status": "active",
  "eventHookEnabled": true,
  "endpoints": {
    "eventHook": { "verification": "GET /gateway/okta/hooks/events", "receiver": "POST /gateway/okta/hooks/events" },
    "trustQuery": { "single": "GET /gateway/okta/trust/:agentDid", "batch": "POST /gateway/okta/trust/batch" },
    "mappings": { "register": "POST /gateway/okta/mappings", "list": "GET /gateway/okta/mappings", "remove": "DELETE /gateway/okta/mappings/:oktaId" }
  },
  "documentation": "https://www.datops.ai/docs/integrations/okta"
}
```

**Verify Event Hook endpoint is reachable:**
```bash
curl https://www.datops.ai/gateway/okta/hooks/events
```

**Expected response:**
```json
{ "status": "ready", "eventHookEnabled": true }
```

---

## 8. Setup — Configure Okta Event Hook

In the Okta Admin Console:

### 8.1 Create Event Hook

1. Go to **Workflow > Event Hooks**
2. Click **Create Event Hook**
3. Configure:
   - **Name:** `DAT Trust Signal Integration`
   - **URL:** `https://www.datops.ai/gateway/okta/hooks/events`
   - **Authentication field:** `Authorization`
   - **Authentication secret:** `Bearer <your OKTA_WEBHOOK_SECRET value>`
4. Click **Save & Continue**

### 8.2 Verification Challenge

Okta will send a one-time GET request with an `x-okta-verification-challenge` header. The DAT gateway automatically responds with `{ "verification": "<challenge_value>" }`. This should succeed immediately.

If verification fails:
- Check that the gateway is reachable from the internet (HTTPS required)
- Check gateway logs: `docker compose logs --tail=50 gateway-service | grep -i okta`
- Ensure nginx is routing `/gateway/` to port 3004

### 8.3 Subscribe to Events

After verification, select which Okta events to forward:

| Okta Event Type | DAT Signal | Recommended |
|-----------------|------------|-------------|
| `user.session.start` | action_success | Yes |
| `user.authentication.auth_via_mfa` | action_success | Yes |
| `user.authentication.sso` | action_success | Yes |
| `policy.evaluate_sign_on.fail` | action_failure | Yes |
| `user.account.lock` | violation | Yes |
| `app.oauth2.token.grant.revoke` | action_failure | Optional |
| `security.threat.detected` | fraud | Yes |
| `user.lifecycle.deactivate` | action_blocked | Yes |
| `app.generic.unauth_app_access_attempt` | violation | Yes |

**Tip:** Start with the "Yes" events. Add more as needed. Unknown event types are silently ignored (logged at debug level).

### 8.4 Verify End-to-End

After configuring the hook, trigger a test event in Okta (e.g., log in as a user). Then check:

```bash
# Check gateway logs for processed events
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=50 gateway-service | grep "Okta events processed"
```

### 8.5 Live Connection (Feb 16, 2026)

The Event Hook has been verified and is live on a real Okta tenant:

- **Okta tenant**: `your-org-admin.okta.com` (Your Organization)
- **Hook name**: DAT Trust Signal Integration
- **Status**: Active, Verified
- **Events subscribed**: User's MFA factor activated, User sign in attempt, User account unlock by admin, User risk detected
- **DID mapping**: `00u106u2fot67ZK1B698` → `did:dat:testnet:agent_22279c0070644a69`
- **Pipeline proven**: Okta login → gateway (mapped: 1) → reputation signal (`source: "third_party"`, `"Okta: user.session.start (SUCCESS)"`) → trust score 59.42 → ERC-8004 bridge → Sepolia tx `0xd1d52310c04cc44a15884016a60f17e439162d92257c17016fbda1b0d6eac5fb`

---

## 9. Setup — Register DID Mappings

Before Okta events can affect trust scores, you must map Okta user/app IDs to DAT agent DIDs.

### 9.1 Register a Mapping

```bash
curl -X POST https://www.datops.ai/gateway/okta/mappings \
  -H "Content-Type: application/json" \
  -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET" \
  -d '{
    "oktaUserId": "00u1abcdef",
    "agentDid": "did:dat:mainnet:agent_abc123"
  }'
```

**Expected response:**
```json
{
  "success": true,
  "data": {
    "oktaUserId": "00u1abcdef",
    "agentDid": "did:dat:mainnet:agent_abc123"
  }
}
```

### 9.2 List All Mappings

```bash
curl https://www.datops.ai/gateway/okta/mappings \
  -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET"
```

**Expected response:**
```json
{
  "success": true,
  "data": {
    "mappings": [
      { "oktaUserId": "00u1abcdef", "agentDid": "did:dat:mainnet:agent_abc123" }
    ],
    "count": 1
  }
}
```

### 9.3 Delete a Mapping

```bash
curl -X DELETE https://www.datops.ai/gateway/okta/mappings/00u1abcdef \
  -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET"
```

### 9.4 Finding Okta User IDs

In the Okta Admin Console:
- Go to **Directory > People** (or **Applications > Applications**)
- Click on a user/app → the URL contains the ID (e.g., `https://admin.okta.com/admin/user/00u1abcdef`)
- Or use the Okta API: `GET /api/v1/users?search=email eq "agent@example.com"`

---

## 10. API Reference

### 10.1 Event Hook — Verification Challenge

```
GET /gateway/okta/hooks/events
```

**Headers:**
- `x-okta-verification-challenge: <challenge_value>` (sent by Okta during setup)

**Response (with challenge):**
```json
{ "verification": "<challenge_value>" }
```

**Response (without challenge — health check):**
```json
{ "status": "ready", "eventHookEnabled": true }
```

---

### 10.2 Event Hook — Receive Events

```
POST /gateway/okta/hooks/events
```

**Headers:**
- `Authorization: Bearer <OKTA_WEBHOOK_SECRET>` (required)
- `Content-Type: application/json`

**Body (Okta Event Hook payload):**
```json
{
  "eventType": "com.okta.event_hook",
  "data": {
    "events": [
      {
        "uuid": "abc-123",
        "published": "2026-02-16T16:43:07.000Z",
        "eventType": "user.session.start",
        "severity": "INFO",
        "actor": {
          "id": "00u1abcdef",
          "type": "User",
          "alternateId": "agent@example.com",
          "displayName": "AI Agent Alpha"
        },
        "outcome": { "result": "SUCCESS" },
        "target": [
          { "id": "0oa1xyz", "type": "AppInstance", "displayName": "My App" }
        ]
      }
    ]
  }
}
```

**Response:**
```json
{
  "success": true,
  "processed": 1,
  "mapped": 1,
  "unmapped": 0
}
```

**Response codes:**
- `200` — Events processed (even if some unmapped)
- `401` — Missing or invalid webhook secret
- `503` — `OKTA_WEBHOOK_SECRET` not configured on server

---

### 10.3 Trust Query — Single Agent

```
GET /gateway/okta/trust/:agentDid
```

**Headers:**
- `X-Okta-API-Key: <OKTA_API_KEY_SECRET>` (required)

**Response:**
```json
{
  "success": true,
  "data": {
    "agentDid": "did:dat:mainnet:agent_abc123",
    "trustScore": 72.5,
    "tier": "allow_with_monitoring",
    "tierDescription": "Agent is trusted — allow with enhanced monitoring",
    "pillars": {
      "reliability": 75.0,
      "performance": 80.0,
      "compliance": 65.0,
      "security": 70.0
    },
    "investigationState": "active",
    "totalInteractions": 142,
    "lastActivity": "2026-02-16T15:30:00.000Z"
  }
}
```

---

### 10.4 Trust Query — Batch

```
POST /gateway/okta/trust/batch
```

**Headers:**
- `X-Okta-API-Key: <OKTA_API_KEY_SECRET>` (required)
- `Content-Type: application/json`

**Body:**
```json
{
  "agentDids": [
    "did:dat:mainnet:agent_abc123",
    "did:dat:mainnet:agent_def456"
  ]
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "results": [
      {
        "agentDid": "did:dat:mainnet:agent_abc123",
        "trustScore": 72.5,
        "tier": "allow_with_monitoring",
        "investigationState": "active"
      },
      {
        "agentDid": "did:dat:mainnet:agent_def456",
        "error": "not_found"
      }
    ],
    "total": 2,
    "queried": 2
  }
}
```

**Limits:** Maximum 100 DIDs per batch request.

---

### 10.5 DID Mapping — Register

```
POST /gateway/okta/mappings
```

**Headers:**
- `X-Admin-Secret: <REPUTATION_ADMIN_SECRET>` (required)
- `Content-Type: application/json`

**Body:**
```json
{
  "oktaUserId": "00u1abcdef",
  "agentDid": "did:dat:mainnet:agent_abc123"
}
```

**Response:** `201 Created`
```json
{
  "success": true,
  "data": { "oktaUserId": "00u1abcdef", "agentDid": "did:dat:mainnet:agent_abc123" }
}
```

---

### 10.6 DID Mapping — List All

```
GET /gateway/okta/mappings
```

**Headers:**
- `X-Admin-Secret: <REPUTATION_ADMIN_SECRET>` (required)

**Response:**
```json
{
  "success": true,
  "data": {
    "mappings": [
      { "oktaUserId": "00u1abcdef", "agentDid": "did:dat:mainnet:agent_abc123" }
    ],
    "count": 1
  }
}
```

---

### 10.7 DID Mapping — Delete

```
DELETE /gateway/okta/mappings/:oktaId
```

**Headers:**
- `X-Admin-Secret: <REPUTATION_ADMIN_SECRET>` (required)

**Response:**
```json
{ "success": true, "data": { "oktaId": "00u1abcdef", "removed": true } }
```

---

## 11. Event Mapping Reference

### 11.1 Okta Event Type → DAT Signal

| Okta Event Type | DAT Signal | Pillar | Impact | Description |
|-----------------|-----------|--------|--------|-------------|
| `user.session.start` | `action_success` | reliability | normal | Agent started a session |
| `user.authentication.auth_via_mfa` | `action_success` | security | normal | MFA authentication passed |
| `user.authentication.sso` | `action_success` | reliability | normal | SSO authentication passed |
| `policy.evaluate_sign_on.fail` | `action_failure` | compliance | normal | Sign-on policy evaluation failed |
| `user.account.lock` | `violation` | security | high | Account was locked |
| `app.oauth2.token.grant.revoke` | `action_failure` | security | normal | OAuth token was revoked |
| `security.threat.detected` | `fraud` | security | critical | Security threat detected |
| `user.lifecycle.deactivate` | `action_blocked` | compliance | normal | User was deactivated |
| `app.generic.unauth_app_access_attempt` | `violation` | security | high | Unauthorized access attempt |

### 11.2 Outcome Override

If an Okta event has `outcome.result === "FAILURE"` but the mapped signal type is `action_success`, the signal is automatically downgraded to `action_failure`. This handles cases like a failed MFA attempt (event type says "auth_via_mfa" but outcome says "FAILURE").

### 11.3 Signal Source Tagging

Trust signals originating from Okta are tagged differently from internal signals so they're identifiable in the audit log:

| Field | Okta Signal | Internal Signal |
|-------|-------------|-----------------|
| `source` | `third_party` | `automated` or `system` |
| `description` | `"Okta: user.session.start (SUCCESS)"` | `null` or generic |
| `metadata.integration` | `"okta"` | absent |
| `metadata.oktaEventType` | e.g., `"user.session.start"` | absent |
| `metadata.oktaEventId` | Okta event UUID | absent |
| `metadata.oktaSeverity` | `"INFO"`, `"WARN"`, `"ERROR"` | absent |
| `metadata.oktaOutcome` | `"SUCCESS"`, `"FAILURE"` | absent |
| `metadata.actorDisplayName` | e.g., `"Signa Cloud"` | absent |

**Example signal from audit log:**
```json
{
  "type": "positive",
  "category": "performance",
  "source": "third_party",
  "signal": "action_success",
  "description": "Okta: user.session.start (SUCCESS)",
  "metadata": {
    "integration": "okta",
    "oktaEventType": "user.session.start",
    "oktaEventId": "8e6aea2f-0b70-11f1-bb22-93276b714bf8",
    "oktaOutcome": "SUCCESS",
    "oktaSeverity": "INFO",
    "actorDisplayName": "Signa Cloud",
    "pillar": "reliability",
    "timestamp": "2026-02-16T19:49:07.881Z"
  }
}
```

This enrichment is applied in `reputationService.ts` → `calculateAdjustments()` after the event type switch. All Okta event types (success, failure, violation, fraud) get tagged automatically when `details.source === 'okta_event_hook'`.

### 11.4 Unmapped Events

Okta event types not in the mapping table are silently ignored. They are logged at `debug` level with the event type for future reference. To add new mappings, edit the `OKTA_EVENT_MAP` in `oktaEventMapper.ts`.

---

## 12. Trust Tier System

The trust query API returns a tier recommendation based on the agent's trust score. This maps to Okta policy actions:

| Trust Score | Tier | Okta Policy Action | Description |
|-------------|------|-------------------|-------------|
| 80 - 100 | `allow` | Allow full access | Agent is highly trusted |
| 50 - 79 | `allow_with_monitoring` | Allow with enhanced audit logging | Agent is trusted but should be monitored |
| 30 - 49 | `step_up_authentication` | Require MFA or additional verification | Agent has low trust, needs extra checks |
| 0 - 29 | `deny` | Block access | Agent is untrusted, deny the request |

### 12.1 How to Use in Okta Policies

In Okta's Expression Language (for custom policies):

```
// Pseudo-code for Okta policy rule
if (datTrustTier == "allow") {
    // Grant access with standard permissions
} else if (datTrustTier == "allow_with_monitoring") {
    // Grant access but enable enhanced audit logging
} else if (datTrustTier == "step_up_authentication") {
    // Require step-up MFA before granting access
} else {
    // Deny access entirely
}
```

### 12.2 Investigation States

Agents under investigation have modified trust behavior:

| Investigation State | Trust Behavior | Tier Override |
|--------------------|---------------|---------------|
| `active` | Normal trust scoring | No override |
| `investigating` | Normal scoring continues | No override |
| `frozen` | Score locked at 30 (shadow scores tracked) | Forces `step_up_authentication` |
| `blacklisted` | Score permanently 0 | Forces `deny` |

---

## 13. DID Mapping Management

### 13.1 Why Mappings Are Needed

Okta and DAT use different identifier systems:
- **Okta:** User IDs like `00u1abcdef` or application IDs like `0oa1xyz`
- **DAT:** Decentralized Identifiers like `did:dat:mainnet:agent_abc123`

The mapping layer bridges these systems. Without a mapping, Okta events for an actor are logged but don't affect any DAT trust score.

### 13.2 Storage

Mappings are stored in Redis (not a database) because the gateway service has no database connection. Redis provides:
- Fast O(1) lookups during event processing
- Bidirectional mapping (Okta ID → DID and DID → Okta ID)
- Persistence across container restarts (Redis data survives restarts)

**Important:** Redis data is not backed up by the standard `scripts/backup.sh` (which backs up PostgreSQL databases). If Redis data is lost, mappings must be re-registered. Consider exporting mappings periodically via `GET /gateway/okta/mappings`.

### 13.3 Bulk Registration

For registering many mappings at once, script it:

```bash
# Example: Register mappings from a CSV file
while IFS=, read -r okta_id agent_did; do
  curl -s -X POST https://www.datops.ai/gateway/okta/mappings \
    -H "Content-Type: application/json" \
    -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET" \
    -d "{\"oktaUserId\": \"$okta_id\", \"agentDid\": \"$agent_did\"}"
  echo ""
done < mappings.csv
```

---

## 14. Redis Keys Reference

| Key Pattern | Value | TTL | Purpose |
|-------------|-------|-----|---------|
| `dat:okta:mapping:{oktaUserId}` | `did:dat:...:agent_xyz` | None (persistent) | Okta ID → DAT DID mapping |
| `dat:okta:reverse:{agentDid}` | `00u1abcdef` | None (persistent) | DAT DID → Okta ID reverse lookup |

**Viewing mappings in Redis:**
```bash
# SSH into VPS
docker exec -it dat-redis redis-cli -a $REDIS_PASSWORD

# List all Okta mappings
SCAN 0 MATCH dat:okta:mapping:* COUNT 100

# Look up a specific mapping
GET dat:okta:mapping:00u1abcdef

# Reverse lookup
GET dat:okta:reverse:did:dat:mainnet:agent_abc123
```

---

## 15. Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `OKTA_WEBHOOK_SECRET` | Yes (for events) | — | Shared secret for Okta Event Hook authorization |
| `OKTA_API_KEY_SECRET` | Yes (for queries) | — | API key for external trust query authentication |
| `OKTA_EVENT_HOOK_ENABLED` | No | `true` | Set to `false` to disable event processing |
| `REPUTATION_SERVICE_URL` | No | `http://localhost:3006` | URL of the reputation service (for forwarding signals and trust queries) |
| `REPUTATION_ADMIN_SECRET` | Yes (for mappings) | — | Admin secret for DID mapping management |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis connection URL (for DID mapping storage) |

**Set in:** `docker-compose.yml` (dev), `docker-compose.prod.yml` (production), `.env` file on VPS.

---

## 16. Monitoring & Logs

### 16.1 Gateway Logs

```bash
# All gateway logs
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=100 gateway-service

# Filter for Okta-specific logs
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=100 gateway-service | grep -i okta

# Follow logs in real-time
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f gateway-service | grep -i okta
```

### 16.2 Log Messages

| Log Message | Level | Meaning |
|-------------|-------|---------|
| `Okta verification challenge received` | info | Okta sent a verification challenge (one-time setup) |
| `Okta events processed` | info | Events received and processed (shows total/mapped/unmapped) |
| `Okta DID mapping registered` | info | New mapping registered |
| `Okta DID mapping removed` | info | Mapping deleted |
| `Invalid Okta webhook secret` | warn | Event Hook sent wrong secret — check configuration |
| `Invalid Okta API key` | warn | Trust query sent wrong API key |
| `OKTA_WEBHOOK_SECRET not configured` | warn | Secret not set — events will be rejected |
| `Unmapped Okta event type` | debug | Event type not in mapping table (silently ignored) |
| `Okta event not mapped` | debug | Event received but no DID mapping for actor |
| `Reputation forwarding failed` | debug | Reputation service unreachable (best effort, non-blocking) |

### 16.3 Health Check

```bash
# Quick check — should return { "status": "ready", "eventHookEnabled": true }
curl https://www.datops.ai/gateway/okta/hooks/events
```

---

## 17. Troubleshooting

### 17.1 Okta Verification Challenge Fails

**Symptom:** Event Hook setup in Okta fails at verification step.

**Causes & Fixes:**
1. **Gateway not reachable** — Ensure `https://www.datops.ai/gateway/okta/hooks/events` returns a response (try `curl` from your local machine)
2. **Nginx not routing** — Check that `/gateway/` location block exists in nginx.conf and points to `gateway-service:3004`
3. **Gateway not running** — `docker compose ps gateway-service` should show "Up"
4. **HTTPS required** — Okta Event Hooks require HTTPS endpoints. Cloudflare Tunnel handles this for datops.ai

### 17.2 Events Received But Not Affecting Trust Scores

**Symptom:** `mapped: 0, unmapped: N` in response or logs.

**Causes & Fixes:**
1. **No DID mapping** — Register mappings via `POST /gateway/okta/mappings`. The Okta actor ID must match exactly
2. **Unknown event type** — Check that the Okta event type is in the mapping table (see Section 11)
3. **Check actor ID** — The Okta event's `actor.id` must match a registered mapping. Use `GET /gateway/okta/mappings` to verify

### 17.3 Trust Query Returns 404

**Symptom:** `GET /gateway/okta/trust/:agentDid` returns "Agent not found".

**Causes & Fixes:**
1. **Agent not in DAT** — The agent DID must exist in the reputation service. Register the agent first via the identity service
2. **Typo in DID** — DIDs are case-sensitive. Verify exact format: `did:dat:mainnet:agent_...` or `did:dat:testnet:agent_...`
3. **Reputation service down** — Check `docker compose ps reputation-service`

### 17.4 401 on Event Hook

**Symptom:** Okta events rejected with 401.

**Causes & Fixes:**
1. **Wrong secret** — Verify `OKTA_WEBHOOK_SECRET` in `.env` matches what's configured in Okta Event Hook
2. **Missing Bearer prefix** — Okta should send `Authorization: Bearer <secret>`. The gateway handles both `Bearer <secret>` and raw `<secret>` formats
3. **Secret not loaded** — Restart gateway after changing `.env`: `docker compose restart gateway-service`

### 17.5 Events Processed But Trust Score Unchanged

**Symptom:** `mapped: 1` but reputation score doesn't change.

**Causes & Fixes:**
1. **Reputation service connectivity** — Gateway forwards to `REPUTATION_SERVICE_URL` (fire-and-forget). Check if reputation service is reachable from gateway container
2. **Signal processing** — Check reputation service logs for errors: `docker compose logs --tail=50 reputation-service`
3. **Anti-farming** — DAT's anti-farming system may cap gains if the agent has hit velocity limits (+10/day max)

---

## 18. Key Files Reference

### Gateway Service (`src/services/gateway/`)

| File | Description |
|------|-------------|
| `src/routes/okta.ts` | 7 routes: GET/POST hooks, GET/POST trust queries, POST/GET/DELETE mappings |
| `src/services/oktaEventMapper.ts` | Event mapping table (9 types), DID resolution, reputation forwarding, mapping CRUD |
| `src/middleware/oktaAuth.ts` | 3 auth middlewares: webhook secret, API key, admin secret |
| `src/index.ts` | Route mounting: `/gateway/okta` (no verifyIdentity — uses own auth) |

### Infrastructure

| File | Description |
|------|-------------|
| `docker-compose.yml` | Gateway service env vars (dev) |
| `docker-compose.prod.yml` | Gateway service env vars (production) |
| `infrastructure/nginx/nginx.conf` | `/gateway/` routes to gateway-service:3004 (both server blocks) |

### Documentation

| File | Description |
|------|-------------|
| `docs/OKTA-INTEGRATION.md` | This file — setup, operations, API reference |
| `docs/COMPETITIVE-STRATEGY.md` | Move 6 strategy, 3-phase plan, event mapping reference (Section 3.6, Appendix A) |
| `CLAUDE.md` | Okta Integration section (quick reference) |

---

## 19. Phase 2 Roadmap

Phase 1 (current) provides the foundation. Phase 2 adds deeper Okta integration:

### Phase 2: XAA Protocol Support (2-3 weeks)

**Cross-App Access (XAA)** is Okta's implementation of the IETF ID-JAG protocol. It enables three-party trust:

```
Requesting App → Okta IdP → Resource App
                    │
                    └── DAT trust claims injected into XAA token
```

- Implement OAuth 2.0 Token Exchange (RFC 8693) endpoint in gateway
- Enrich XAA assertion JWTs with DAT trust claims:
  ```json
  {
    "dat_trust_score": 72.5,
    "dat_trust_tier": "allow_with_monitoring",
    "dat_reliability": 75.0,
    "dat_security": 70.0,
    "dat_investigation_state": "active"
  }
  ```
- Register as XAA trust provider in Okta

### Phase 3: Deep Integration (3-4 weeks)

- **OIN Manager submission** — List DAT in the Okta Integration Network (5,000+ apps)
- **Embeddable trust dashboard widget** — iframe-able trust visualization for Okta admin portal
- **Bidirectional credential sync** — Okta Verified Digital Credentials (VDC) ↔ DAT Verifiable Credentials
- **Governance triggers** — Okta suspend/unsuspend ↔ DAT investigate/exonerate

### Phase 3+: Advanced Features

- **Inline hooks** — Real-time trust check during Okta authentication flow (not just event-based)
- **Risk factor contribution** — Feed DAT trust score as a risk factor into Okta Adaptive MFA
- **Multi-tenant support** — Multiple Okta tenants mapping to different DAT organizations
- **Okta Workflows connector** — Drag-and-drop DAT trust actions in Okta Workflows

---

*Last updated: February 16, 2026*
