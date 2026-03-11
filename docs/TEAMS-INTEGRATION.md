# Microsoft Teams Bot Gateway — Setup & Operations Guide

**Version:** 1.1.0
**Date:** March 1, 2026
**Status:** Deployed — live on datops.ai, Azure Bot registered (Single Tenant)

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [How It Works (Non-Technical)](#2-how-it-works-non-technical)
3. [Why Teams + DAT](#3-why-teams--dat)
4. [Data Flow](#4-data-flow)
5. [Setup — Prerequisites](#5-setup--prerequisites)
6. [Setup — Azure Bot Registration](#6-setup--azure-bot-registration)
7. [Setup — Deploy Gateway Service](#7-setup--deploy-gateway-service)
8. [Setup — Register User Mapping](#8-setup--register-user-mapping)
9. [Setup — Teams App Manifest (Sideloading)](#9-setup--teams-app-manifest-sideloading)
10. [API Reference](#10-api-reference)
11. [Identity Mapping Management](#11-identity-mapping-management)
12. [Result Delivery & Streaming](#12-result-delivery--streaming)
13. [HITL Approvals via Adaptive Cards](#13-hitl-approvals-via-adaptive-cards)
14. [Multi-Channel Alerting (x402 + Token Budget)](#14-multi-channel-alerting-x402--token-budget)
15. [Redis Keys Reference](#15-redis-keys-reference)
16. [Environment Variables](#16-environment-variables)
17. [Monitoring & Logs](#17-monitoring--logs)
18. [Troubleshooting](#18-troubleshooting)
19. [Key Files Reference](#19-key-files-reference)
20. [Comparison: Telegram vs Slack vs Teams](#20-comparison-telegram-vs-slack-vs-teams)

---

## 1. Architecture Overview

```
         User's Teams Client (Desktop / Mobile / Web)
         ┌──────────────────────────┐
         │   @DAT Agent Bot         │
         │   "Find flights to NYC"  │
         └────────────┬─────────────┘
                      │ Bot Framework Channel
                      ▼
         ┌──────────────────────────┐
         │   Azure Bot Service      │
         │   (Bot Framework)        │
         └────────────┬─────────────┘
                      │ POST /gateway/teams/webhook
                      │ Authorization: Bearer <JWT>
                      ▼
┌────────────────────────────────────────────────────────────────┐
│  DAT Gateway Service (port 3004)                               │
│  /gateway/teams/*                                              │
│                                                                │
│  ┌──────────────┐   ┌──────────────┐   ┌───────────────────┐  │
│  │teamsAuth.ts  │──▶│ teams.ts     │──▶│ teamsService.ts   │  │
│  │(JWT+JWKS     │   │ (routes)     │   │ (OAuth2 token,    │  │
│  │ validation)  │   │              │   │  mapping, task,   │  │
│  │              │   │              │   │  streaming, HITL) │  │
│  └──────────────┘   └──────────────┘   └────────┬──────────┘  │
│                                                   │             │
│  ┌──────────────────────────────────────┐        │             │
│  │ Redis                                 │◀───────┘             │
│  │ dat:teams:mapping:{teamsUserId}       │  Identity lookup     │
│  │   → { agentDid, organizationDid,     │                      │
│  │       conversationId, serviceUrl,    │                      │
│  │       tenantId }                     │                      │
│  └──────────────────────────────────────┘                      │
└──────────────────────────┬─────────────────────────────────────┘
                           │ POST /api/v1/agent/tasks
                           │ X-Admin-Secret (service-to-service)
                           ▼
              ┌──────────────────────────┐
              │ DAT Agent Service        │
              │ (port 3018)              │
              │ ReAct Loop + MCP Tools   │
              │ (web, email, browser...) │
              └────────────┬─────────────┘
                           │ Redis Pub/Sub
                           │ dat:agent:stream:{taskId}
                           │ { type: 'step'/'complete'/'approval_requested' }
                           ▼
              ┌──────────────────────────┐
              │ teamsService.ts          │
              │ subscribeToTaskResult()  │
              │ TeamsStreamBuffer        │
              │ → sendMessage()          │
              │ → updateMessage()        │
              │ → sendAdaptiveCard()     │
              └────────────┬─────────────┘
                           │ Bot Connector REST API
                           │ POST {serviceUrl}/v3/conversations/...
                           │ Authorization: Bearer <OAuth2 token>
                           ▼
              ┌──────────────────────────┐
              │ Azure Bot Service        │
              │ → User sees result       │
              │   in Teams chat          │
              └──────────────────────────┘
```

**Key difference from Telegram/Slack:** Teams uses TWO separate auth flows:
- **Inbound** (Teams → Gateway): JWT tokens validated via JWKS (RS256 public keys from Microsoft)
- **Outbound** (Gateway → Teams): OAuth2 client_credentials token cached in Redis

---

## 2. How It Works (Non-Technical)

Think of the Teams bot as a **text-based remote control** for your DAT AI agent, built right into the enterprise messaging tool your team already uses.

**The problem:** The DAT agent is powerful — it can search the web, check email, browse websites, fill forms, delegate to other agents — but accessing it requires the web dashboard or Telegram (personal messaging).

**The solution:** The Teams bot brings the AI agent into your enterprise workspace:

1. **You type a message** in Teams — "Check my email for anything urgent" or "Find apartments in Denver under $2000"
2. **The bot responds "Working on it..."** — Your message becomes a task for your personal DAT agent
3. **The agent works** — It runs its ReAct loop, using whatever tools it needs
4. **Live progress appears** — The "Working on it..." message updates in real-time with step-by-step progress
5. **You get the result** — The progress message disappears and the final answer appears cleanly in your Teams chat
6. **You approve actions** — When the agent needs permission (send email, build skill), you see an interactive Adaptive Card with Approve/Deny buttons

**Why Teams over Telegram?**
- Enterprise IT can control access (Azure AD integration)
- Works alongside existing Teams channels and meetings
- Adaptive Cards provide richer interactive approval UIs
- Compliance and audit trails through Microsoft 365

---

## 3. Why Teams + DAT

| What You Get | Without Teams | With Teams |
|--------------|--------------|------------|
| Access to your agent | Dashboard or Telegram | Directly in your enterprise workspace |
| Task creation | Login → Dashboard → Type task | Type in Teams chat |
| HITL approvals | Dashboard modal or Telegram buttons | Adaptive Cards with rich context |
| Enterprise compliance | N/A | Azure AD, Microsoft 365 audit logs |
| Team collaboration | Individual only | @mention the bot in channels |
| Spend/budget alerts | Telegram/Slack only | Teams + Telegram + Slack + SIEM |

---

## 4. Data Flow

### 4.1 Inbound: User Message → Agent Task

```
1. User sends message (DM or @mention) in Teams
2. Azure Bot Service forwards activity to POST /gateway/teams/webhook
3. Gateway validates JWT via JWKS (RS256, issuer: api.botframework.com or tenant-specific)
4. Activity type routing:
   a. "invoke" → handleInvokeActivity() → synchronous invokeResponse
   b. "message" → respond 200 immediately, process async:
      - Strip <at>BotName</at> tags from text
      - Resolve teamsUserId → Redis mapping → { agentDid, organizationDid }
      - Update serviceUrl/conversationId (they change per Azure region)
      - Send "Working on it..." → capture activityId for streaming
      - POST task to dat-agent:3018/api/v1/agent/tasks
      - Subscribe to dat:agent:stream:{taskId} (Redis Pub/Sub)
   c. "conversationUpdate" → welcome message when bot added
   d. "installationUpdate" → log event
5. DAT agent picks up task from queue, runs ReAct loop
```

### 4.2 Outbound: Agent Result → Teams Message

```
1. DAT agent completes task (or fails/times out)
2. Orchestrator publishes to Redis Pub/Sub:
   Channel: dat:agent:stream:{taskId}
   Payload: { type: 'complete', status: 'completed', result: '...' }
3. teamsService.ts subscriber receives event
4. TeamsStreamBuffer.complete() is called:
   a. Deletes "Working on it..." status message (clean conversation flow)
   b. Sends final result as new message (truncated to 4000 chars)
5. Gateway acquires OAuth2 token (cached in Redis)
6. Gateway calls Bot Connector REST API:
   POST {serviceUrl}/v3/conversations/{conversationId}/activities
   Authorization: Bearer <OAuth2 token>
7. User sees result in Teams chat
```

### 4.3 Step Streaming

```
1. Agent emits step events to Redis Pub/Sub:
   { type: 'step', step: { iteration: 1, thought: '...', action: { tool: '...' } } }
2. TeamsStreamBuffer accumulates steps
3. Every 2.5 seconds, buffer flushes via message update:
   PUT {serviceUrl}/v3/conversations/{conversationId}/activities/{statusActivityId}
4. User sees progressive "Working on your task..." updates
5. Max 10 visible steps, older ones summarized as "... N earlier steps"
```

### 4.4 HITL Approval Flow

```
1. Agent encounters a tool requiring approval (e.g., send_email)
2. Orchestrator publishes: { type: 'approval_requested', tool, args, riskLevel, ... }
3. teamsService.ts builds Adaptive Card (tool-specific renderers)
4. Card sent via sendAdaptiveCard() with ✅ Approve / ❌ Deny buttons
5. Redis stores short ID mapping: dat:teams:approval:{shortId} → { taskId, approvalId, ... }
6. User clicks button → Teams sends invoke activity
7. handleInvokeActivity() resolves shortId → calls dat-agent approval endpoint
8. Returns invokeResponse synchronously (stops Teams loading spinner)
9. Card replaced with "✅ Approved" or "❌ Denied" status card
```

**Critical difference from Telegram/Slack:** Teams invoke activities MUST return a synchronous response. Telegram/Slack use fire-and-forget webhooks with separate API calls to update messages. Teams waits for the response and shows a loading spinner.

---

## 5. Setup — Prerequisites

1. **Azure account** with permission to create Bot resources
2. **DAT platform** running with gateway service on port 3004
3. **Domain with HTTPS** — Teams requires HTTPS for the messaging endpoint
4. **Admin access** to Microsoft Teams tenant (for sideloading)

---

## 6. Setup — Azure Bot Registration

### Step 1: Create Azure Bot resource

1. Go to [Azure Portal](https://portal.azure.com)
2. Search "Azure Bot" → Create
3. **Bot handle**: `dat-agent-bot` (or any unique name)
4. **Type of App**: Single Tenant or Multi Tenant (both supported — Single Tenant recommended for enterprise)
5. **Creation Type**: Create new Microsoft App ID
6. Click Create → wait for deployment

> **Single Tenant vs Multi Tenant:** Single Tenant restricts the bot to your Azure AD tenant only. The gateway auto-detects based on `TEAMS_TENANT_ID` — when set, it uses tenant-specific OAuth2 endpoints and accepts tenant-specific JWT issuers. When empty, it falls back to multi-tenant `botframework.com` endpoints.

### Step 2: Get App ID and Secret

1. Open the created Bot resource
2. Go to **Configuration**
3. Copy the **Microsoft App ID** — this is `TEAMS_APP_ID`
4. Go to **App registrations** → your app → **Certificates & secrets** → **New client secret**
5. **IMPORTANT:** Copy the **Value** column — this is `TEAMS_APP_SECRET`. Do NOT use the **Secret ID** (a GUID like `8ba467a5-...`). The Secret Value is a longer string (e.g., `X7j8Q~tyaBZO~...`). Azure only shows the Value once at creation time.
6. Note the **Tenant ID** from the Bot Configuration page → this is `TEAMS_TENANT_ID`

### Step 3: Set Messaging Endpoint

1. In Bot Configuration → **Messaging endpoint**:
   ```
   https://www.datops.ai/gateway/teams/webhook
   ```
2. Save

### Step 4: Enable Teams Channel

1. In the Bot resource → **Channels**
2. Click **Microsoft Teams** → Connect
3. Accept the terms → Done

---

## 7. Setup — Deploy Gateway Service

### Step 1: Add environment variables to VPS

```bash
ssh root@<YOUR_VPS_IP>
cd /path/to/dat-platform

# Edit .env file
cat >> .env << 'EOF'
# MS Teams Bot Gateway
TEAMS_APP_ID=<your-azure-app-id>
TEAMS_APP_SECRET=<your-azure-app-secret>
TEAMS_TENANT_ID=<your-azure-tenant-id>
EOF
```

### Step 2: Rebuild and restart

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml build gateway-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d gateway-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### Step 3: Verify

```bash
# Check discovery endpoint
curl -s https://www.datops.ai/gateway/teams/ | jq .

# Expected:
# {
#   "integration": "teams",
#   "version": "1.0.0",
#   "status": "active",
#   ...
# }
```

---

## 8. Setup — Register User Mapping

Map a Teams user to their DAT agent:

```bash
# Get the Teams user ID (from Azure AD or Teams admin center)
# The user ID is the Azure AD object ID (GUID format)

curl -X POST https://www.datops.ai/gateway/teams/mappings \
  -H "Content-Type: application/json" \
  -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET" \
  -d '{
    "teamsUserId": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    "agentDid": "did:dat:testnet:agent_example_0005",
    "organizationDid": "did:dat:testnet:org_example_00000000"
  }'
```

The `conversationId` and `serviceUrl` will be auto-populated from the first message the user sends to the bot.

---

## 9. Setup — Teams App Manifest (Sideloading)

Create a Teams app package for sideloading:

### manifest.json

```json
{
  "$schema": "https://developer.microsoft.com/en-us/json-schemas/teams/v1.16/MicrosoftTeams.schema.json",
  "manifestVersion": "1.16",
  "version": "1.0.0",
  "id": "<TEAMS_APP_ID>",
  "developer": {
    "name": "DatOps, Inc.",
    "websiteUrl": "https://www.datops.ai",
    "privacyUrl": "https://www.datops.ai/privacy",
    "termsOfUseUrl": "https://www.datops.ai/terms"
  },
  "name": { "short": "DAT Agent", "full": "DAT Agent — AI Assistant" },
  "description": {
    "short": "Your personal AI agent in Teams",
    "full": "Send tasks to your DAT agent directly from Microsoft Teams. The agent can search the web, check email, browse websites, and more."
  },
  "icons": { "color": "color.png", "outline": "outline.png" },
  "accentColor": "#6366F1",
  "bots": [
    {
      "botId": "<TEAMS_APP_ID>",
      "scopes": ["personal", "team", "groupChat"],
      "commandLists": [
        {
          "scopes": ["personal"],
          "commands": [
            { "title": "help", "description": "Show usage instructions" },
            { "title": "status", "description": "Check bot connection status" }
          ]
        }
      ]
    }
  ],
  "permissions": ["identity", "messageTeamMembers"],
  "validDomains": ["www.datops.ai"]
}
```

### Package and Sideload

1. Create `color.png` (192x192) and `outline.png` (32x32) icons
2. Zip `manifest.json` + both icons into `dat-agent-bot.zip`
3. In Teams → Apps → Manage your apps → Upload a custom app
4. Select the zip → Install

---

## 10. API Reference

### 10.1 Discovery — `GET /gateway/teams/`

Returns integration status and available endpoints.

```bash
curl https://www.datops.ai/gateway/teams/
```

**Response:**
```json
{
  "integration": "teams",
  "version": "1.0.0",
  "status": "active",
  "endpoints": {
    "webhook": "POST /gateway/teams/webhook",
    "mappings": {
      "register": "POST /gateway/teams/mappings",
      "list": "GET /gateway/teams/mappings",
      "remove": "DELETE /gateway/teams/mappings/:teamsUserId"
    }
  },
  "documentation": "https://www.datops.ai/docs/integrations/teams"
}
```

### 10.2 Webhook — `POST /gateway/teams/webhook`

Receives all Bot Framework activity types. Authenticated via JWT+JWKS.

**Auth:** `Authorization: Bearer <JWT>` (sent by Azure Bot Service)

**Activity types handled:**
| Type | Behavior | Response |
|------|----------|----------|
| `invoke` | Adaptive Card button press → synchronous invokeResponse | 200 + JSON body |
| `message` | DM or @mention → create task → stream results | 200 (async) |
| `conversationUpdate` | Bot added → welcome message | 200 (async) |
| `installationUpdate` | Bot installed/uninstalled → log | 200 (async) |

### 10.3 Register Mapping — `POST /gateway/teams/mappings`

**Auth:** `X-Admin-Secret` header

**Body:**
```json
{
  "teamsUserId": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
  "agentDid": "did:dat:testnet:agent_...",
  "organizationDid": "did:dat:testnet:org_...",
  "conversationId": "",
  "serviceUrl": "",
  "tenantId": ""
}
```

**Note:** `conversationId`, `serviceUrl`, and `tenantId` are optional at registration time — they are auto-populated from the first inbound message.

### 10.4 List Mappings — `GET /gateway/teams/mappings`

**Auth:** `X-Admin-Secret` header

### 10.5 Delete Mapping — `DELETE /gateway/teams/mappings/:teamsUserId`

**Auth:** `X-Admin-Secret` header

---

## 11. Identity Mapping Management

Teams identity mapping uses the same bidirectional Redis pattern as Telegram and Slack:

```
Forward:  dat:teams:mapping:{teamsUserId} → { agentDid, organizationDid, conversationId, serviceUrl, tenantId }
Reverse:  dat:teams:reverse:{agentDid}    → teamsUserId
```

**Dynamic serviceUrl:** Unlike Telegram/Slack, Teams uses a dynamic `serviceUrl` that varies by Azure region and can change between messages. The mapping is auto-updated on every inbound message via `updateMappingServiceUrl()` (fire-and-forget).

---

## 12. Result Delivery & Streaming

### TeamsStreamBuffer

The `TeamsStreamBuffer` class provides buffered step streaming, matching the Telegram `StreamBuffer` and Slack `SlackStreamBuffer` patterns:

| Property | Value |
|----------|-------|
| Flush interval | 2.5 seconds |
| Max visible steps | 10 |
| Thought truncation | 80 characters |
| Message size limit | 4,000 characters |
| Result timeout | 5 minutes |

**Flow:**
1. Task created → "Working on it..." message sent → `statusActivityId` captured
2. Step events accumulated in buffer
3. Every 2.5s, buffer flushes via `PUT /v3/conversations/{conversationId}/activities/{statusActivityId}`
4. On completion: status message **deleted** (`DELETE .../activities/{statusActivityId}`), result sent as new message
5. On failure: status message **deleted**, error sent as new message

> **Why delete instead of update?** The old behavior updated the status to "✅ Completed in N steps." which left a noisy artifact in the conversation. Deleting it gives a cleaner flow — user sees only their message and the agent's result.

---

## 13. HITL Approvals via Adaptive Cards

When the agent encounters a tool requiring human approval, an Adaptive Card is sent to the Teams conversation.

### Tool-Specific Card Renderers

| Tool | Card Header | Details Shown |
|------|------------|---------------|
| `build_skill` | 🔧 Skill Builder — Approval Required | Skill name, pipeline steps, code snippets |
| `send_email` / `send_formatted_email` | 📧 Email — Approval Required | To, Subject, Body preview (500 chars) |
| `delegate_task` / `delegate_with_agreement` | 🤝 Delegation — Approval Required | Delegatee DID, Task description |
| Other tools | 🔐 Approval Required | Tool name, Risk level, Arguments JSON |

### Multi-Sig Support

Cards display:
- Trust score and sandbox level
- Required approval count (e.g., "2 of 3")
- Required roles (e.g., "security, compliance")
- Progress dots after partial votes (●●○)

### Invoke Response Pattern

**Critical:** Teams Adaptive Card button presses arrive as `invoke` activities that require a synchronous response. The handler:

1. Parses `Action.Submit` data → extracts `{ action, shortId }`
2. Resolves `dat:teams:approval:{shortId}` from Redis
3. Calls `POST /tasks/{taskId}/approvals/{approvalId}/respond` on dat-agent
4. Updates the Adaptive Card to show resolved status
5. Returns `{ statusCode: 200, type: 'invokeResponse', value: { status: 200 } }`

Without the `invokeResponse`, Teams shows an infinite loading spinner on the button.

---

## 14. Multi-Channel Alerting (x402 + Token Budget)

Teams is integrated as an alert channel in both spend alerting systems:

### x402 Spend Alerter (gateway)

`x402Alerter.ts` imports `sendMessage` from `teamsService.ts` and resolves the Teams conversation via the reverse mapping chain:

```
dat:teams:reverse:{agentDid} → teamsUserId → dat:teams:mapping:{teamsUserId} → { conversationId, serviceUrl }
```

### Token Budget Alerter (dat-agent)

`tokenBudgetAlerter.ts` uses direct OAuth2 client_credentials + Bot Connector REST API (can't import gateway modules). Implements its own `getTeamsToken()` with the same Redis-cached pattern.

### Enabling Teams Alerts

When configuring spend thresholds or LLM budget limits in the dashboard (Settings → Governance), select "Teams" as an alert channel alongside Telegram/Slack/SIEM.

---

## 15. Redis Keys Reference

| Key Pattern | Purpose | TTL |
|-------------|---------|-----|
| `dat:teams:mapping:{teamsUserId}` | Forward identity mapping | Persistent |
| `dat:teams:reverse:{agentDid}` | Reverse lookup (for alerts) | Persistent |
| `dat:teams:approval:{shortId}` | HITL approval callback mapping | 600s (10 min) |
| `dat:teams:bot:token` | Cached OAuth2 bearer token | ~3400s (token expiry - 120s buffer) |

---

## 16. Environment Variables

| Variable | Service | Description |
|----------|---------|-------------|
| `TEAMS_APP_ID` | gateway, dat-agent | Azure Bot App ID (Microsoft App ID) |
| `TEAMS_APP_SECRET` | gateway, dat-agent | Azure Bot App Secret **Value** (NOT the Secret ID — see Step 2) |
| `TEAMS_TENANT_ID` | gateway | Azure AD Tenant ID (optional, for logging) |
| `REPUTATION_ADMIN_SECRET` | gateway | Shared secret for mapping CRUD + task creation |
| `DAT_AGENT_URL` | gateway | dat-agent service URL (default: `http://dat-agent-service:3018`) |
| `REDIS_URL` | gateway, dat-agent | Redis connection URL |

---

## 17. Monitoring & Logs

### Gateway Startup Log

```
Teams Bot: CONFIGURED           ← TEAMS_APP_ID is set
Teams Bot: NOT CONFIGURED       ← TEAMS_APP_ID is missing
```

### Key Log Messages

| Log | Meaning |
|-----|---------|
| `Teams activity received` | Inbound activity from Bot Framework |
| `Teams message event processing` | Message being processed (includes text length) |
| `Teams message task created` | Task successfully created in dat-agent |
| `Registered Teams mapping` | New identity mapping created |
| `Teams OAuth token cached` | New outbound token acquired |
| `Teams approval processed` | HITL approval vote recorded |
| `Teams task delivery timed out` | 5-minute timeout for result delivery |

### Health Check

```bash
# Discovery endpoint (no auth required)
curl -s https://www.datops.ai/gateway/teams/ | jq .status
# Expected: "active"
```

---

## 18. Troubleshooting

### Bot doesn't respond to messages

1. **Check JWT validation:** Azure Bot must send `Authorization: Bearer <JWT>` with correct audience (`TEAMS_APP_ID`). Check gateway logs for "Invalid Teams JWT token"
2. **Check messaging endpoint:** Azure Bot Configuration must point to `https://www.datops.ai/gateway/teams/webhook`
3. **Check mapping:** `GET /gateway/teams/mappings` — user must be registered
4. **Check nginx routing:** `/gateway/teams/` should proxy to gateway:3004

### Adaptive Card buttons show loading spinner forever

The invoke activity handler isn't returning the response synchronously. Check:
- `handleInvokeActivity()` must be called BEFORE `res.status().send()`
- Response must include `invokeResponse` in the body
- Redis approval mapping (`dat:teams:approval:{shortId}`) must not have expired

### OAuth2 token errors (outbound)

**AADSTS7000215: Invalid client secret** — You're using the Secret **ID** (a GUID) instead of the Secret **Value** (a longer string like `X7j8Q~...`). Go to App registrations → Certificates & secrets → copy the Value column (only visible at creation time; create a new secret if needed).

```bash
# Check if token is cached
redis-cli GET dat:teams:bot:token

# If empty, check credentials:
# - TEAMS_APP_ID must match the Azure Bot App ID
# - TEAMS_APP_SECRET must be the Secret VALUE (not the Secret ID)
# - For Single Tenant: TEAMS_TENANT_ID must match Azure AD tenant
```

### serviceUrl changes between messages

This is expected. Teams uses different Azure regions and the `serviceUrl` changes accordingly. The mapping auto-updates on every inbound message via `updateMappingServiceUrl()`. If sending proactive messages, always use the latest serviceUrl from Redis.

### Message updates fail (streaming)

The `statusActivityId` from the initial "Working on it..." message is required for streaming. If `sendMessage()` returns null:
- OAuth2 token may be expired (check Redis cache)
- `serviceUrl` may be stale (check mapping)
- Activity ID format may have changed (check Bot Framework docs)

---

## 19. Conversation Memory & Task Chain Memory

Teams conversations maintain per-user memory across tasks, enabling follow-up context and multi-step workflows.

### Conversation Memory

**Redis key:** `dat:agent:memory:teams:{conversationId}`

- **Storage**: Last 5 task summaries (goal + truncated result, 800 chars max)
- **TTL**: 24 hours
- **Isolation**: Per conversation ID — each Teams user has independent memory
- **Loading**: Injected into system prompt as "Recent Conversation History" before each task
- **Clear**: User sends "clear" to reset

### Task Chain Memory

**Redis keys:** `dat:agent:chain:teams:{conversationId}` (Hash tracker) + `dat:agent:chain:ctx:{chainId}` (List of entries)

- **Storage**: Up to 10 structured ChainEntry objects per chain (goal, status, toolsUsed, resultSummary, category)
- **Chain timeout**: 2 hours — tasks sent within 2h of each other are automatically linked
- **TTL**: 24 hours (both tracker and entries)
- **Isolation**: Per conversation ID (same as conversation memory)
- **Loading**: Injected into system prompt as "Task Chain Context" between Long-Term Memory and Conversation History
- **Pronoun resolution**: Enables "those", "that", "the results" to resolve from prior chain steps

### Example (Multi-Step Workflow)

```
User: "Find apartments in Dublin OH under $1500"
Agent: (completes search, stores chain entry #1 with goal + results)

User: "Email the top 3 to jane@example.com"
Agent: (loads chain context, sees apartment search results in entry #1,
        knows "top 3" refers to listings, sends email, stores chain entry #2)

User: "Block my calendar for Saturday to visit them"
Agent: (loads chain context with entries #1 + #2,
        knows "them" = apartments from entry #1, creates calendar event)
```

### Memory Architecture

| Layer | Key Pattern | TTL | Purpose |
|-------|-------------|-----|---------|
| Conversation Memory | `dat:agent:memory:teams:{conversationId}` | 24h | Last 5 flat summaries for quick follow-ups |
| Task Chain Memory | `dat:agent:chain:teams:{conversationId}` | 24h (2h chain timeout) | Structured cross-task context for multi-step workflows |
| Semantic RAG Memory | pgvector `agent_memories` table | Permanent | Long-term recall ("What apartments did I search last week?") |

---

## 20. Key Files Reference

| File | Purpose |
|------|---------|
| `gateway/src/middleware/teamsAuth.ts` | JWT+JWKS inbound validation + admin secret check |
| `gateway/src/services/teamsService.ts` | OAuth2 token mgmt, Bot Connector REST API, TeamsStreamBuffer, Adaptive Card HITL, identity mapping, task delivery |
| `gateway/src/routes/teams.ts` | Discovery, webhook (all activity types), mapping CRUD |
| `gateway/src/services/x402Alerter.ts` | Teams channel in x402 spend alert dispatcher |
| `dat-agent/src/services/tokenBudgetAlerter.ts` | Teams channel in LLM cost budget alert dispatcher |
| `docker-compose.yml` | TEAMS_APP_ID/SECRET/TENANT_ID env vars (gateway + dat-agent) |
| `docker-compose.prod.yml` | Same env vars for production |

---

## 21. Comparison: Telegram vs Slack vs Teams

| Feature | Telegram | Slack | Teams |
|---------|----------|-------|-------|
| **Inbound auth** | Webhook secret header | HMAC-SHA256 signature | JWT+JWKS (RS256) |
| **Outbound auth** | Bot token in URL | OAuth bot token | OAuth2 client_credentials |
| **Outbound API** | Telegram Bot API (HTTP) | Slack Web API (@slack/web-api) | Bot Connector REST API (HTTP) |
| **Interactive UI** | Inline keyboard buttons | Block Kit (JSON) | Adaptive Cards (JSON) |
| **Button response** | callback_query (async) | block_actions (async) | invoke (MUST be synchronous) |
| **Step streaming** | editMessageText | chat.update | PUT activities/{id} |
| **Message limit** | 4096 chars | 4000 chars | ~4000 chars |
| **@mention format** | N/A | `<@U12345>` | `<at>BotName</at>` |
| **Service URL** | Static (api.telegram.org) | Static (slack.com/api) | Dynamic (per Azure region) |
| **Voice messages** | ✅ (Whisper transcription) | ❌ | ❌ |
| **SDK used** | None (raw HTTP) | @slack/web-api | None (raw HTTP + jsonwebtoken + jwks-rsa) |
| **Dependencies added** | 0 | 1 (@slack/web-api) | 2 (jsonwebtoken, jwks-rsa) |
| **Identity mapping** | `dat:telegram:mapping:*` | `dat:slack:mapping:*` | `dat:teams:mapping:*` |
| **Alert channels** | x402 + token budget | x402 + token budget | x402 + token budget |
| **Enterprise features** | Personal use | Workspace-level | Azure AD, Microsoft 365 compliance |
