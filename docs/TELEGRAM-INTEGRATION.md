# Telegram Bot Gateway — Setup & Operations Guide

**Version:** 1.0.0
**Date:** February 21, 2026
**Status:** Live on Production — deployed Feb 21, 2026
**Bot:** [@DatOpsAIBot](https://t.me/DatOpsAIBot)

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [How It Works (Non-Technical)](#2-how-it-works-non-technical)
3. [Why Telegram + DAT](#3-why-telegram--dat)
4. [Data Flow](#4-data-flow)
5. [Setup — Prerequisites](#5-setup--prerequisites)
6. [Setup — Create Telegram Bot](#6-setup--create-telegram-bot)
7. [Setup — Generate Secrets on VPS](#7-setup--generate-secrets-on-vps)
8. [Setup — Deploy Gateway Service](#8-setup--deploy-gateway-service)
9. [Setup — Register Webhook](#9-setup--register-webhook)
10. [Setup — Register User Mapping](#10-setup--register-user-mapping)
11. [API Reference](#11-api-reference)
12. [Identity Mapping Management](#12-identity-mapping-management)
13. [Result Delivery System](#13-result-delivery-system)
14. [Redis Keys Reference](#14-redis-keys-reference)
15. [Environment Variables](#15-environment-variables)
16. [Monitoring & Logs](#16-monitoring--logs)
17. [Troubleshooting](#17-troubleshooting)
18. [Key Files Reference](#18-key-files-reference)
19. [Phase 2 Roadmap](#19-phase-2-roadmap)

---

## 1. Architecture Overview

```
         User's Phone / Telegram App
         ┌──────────────────────────┐
         │   @DatOpsAIBot           │
         │   "Find flights to NYC"  │
         └────────────┬─────────────┘
                      │ Telegram Bot API
                      ▼
         ┌──────────────────────────┐
         │   Telegram Servers       │
         │   (api.telegram.org)     │
         └────────────┬─────────────┘
                      │ POST /gateway/telegram/webhook
                      │ X-Telegram-Bot-Api-Secret-Token
                      ▼
┌────────────────────────────────────────────────────────────────┐
│  DAT Gateway Service (port 3004)                               │
│  /gateway/telegram/*                                           │
│                                                                │
│  ┌──────────────┐   ┌──────────────┐   ┌───────────────────┐  │
│  │telegramAuth  │──▶│ telegram.ts  │──▶│ telegramService   │  │
│  │.ts           │   │ (routes)     │   │ .ts               │  │
│  │(webhook      │   │              │   │ (mapping +        │  │
│  │ secret)      │   │              │   │  task + delivery)  │  │
│  └──────────────┘   └──────────────┘   └────────┬──────────┘  │
│                                                   │             │
│  ┌──────────────────────────────────────┐        │             │
│  │ Redis                                 │◀───────┘             │
│  │ dat:telegram:mapping:{telegramId}     │  Identity lookup     │
│  │   → { agentDid, organizationDid,     │                      │
│  │       chatId }                        │                      │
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
                           │ { type: 'complete', result }
                           ▼
              ┌──────────────────────────┐
              │ telegramService.ts       │
              │ subscribeToTaskResult()  │
              │ → sendMessage(chatId,    │
              │     result)              │
              └────────────┬─────────────┘
                           │ POST /sendMessage
                           ▼
              ┌──────────────────────────┐
              │ Telegram API             │
              │ → User sees result       │
              │   in chat                │
              └──────────────────────────┘
```

---

## 2. How It Works (Non-Technical)

Think of the Telegram bot as a **text-based remote control** for your DAT AI agent. Instead of opening a laptop and using the dashboard, you open Telegram on your phone and type what you need.

**The problem:** The DAT agent is powerful — it can search the web, check your email, browse websites, fill forms — but you can only access it from the web dashboard on a computer.

**The solution:** The Telegram bot gives you a mobile-first interface:

1. **You type a message** — "Check my email for anything urgent" or "Find flights from Austin to Columbus on Saturday"
2. **The bot responds "Working on it..."** — Your message is converted into a task for your personal DAT agent
3. **The agent works** — It runs its ReAct loop, using whatever tools it needs (web search, email, browser, etc.)
4. **You get the result in Telegram** — The bot sends back the agent's answer, right in the chat

**The result:** Your AI agent is now in your pocket. No laptop needed. Ask it anything, anywhere.

**Who can use it?** Only users whose Telegram accounts have been mapped to a DAT agent by an admin. Unmapped users get a friendly "not registered" message.

---

## 3. Why Telegram + DAT

| What You Get | Without Telegram | With Telegram |
|--------------|-----------------|---------------|
| Access to your agent | Dashboard only (laptop) | Phone, tablet, desktop — anywhere |
| Task creation | Login → Dashboard → Type task | Open Telegram → Type message |
| Response time | Check back on dashboard | Push notification on your phone |
| Multi-step tasks | Watch the dashboard | Fire and forget — result comes to you |
| Email/calendar tasks | Same as above | "Check my email" from bed |
| Web research | Same as above | "Find cheap flights to NYC" while commuting |

**Real-world example — the apartment test:**
```
You: Find 3 apartments in Dublin Ohio, email the links to my wife, block off Saturday on my calendar

Bot: Working on it...

[2 minutes later]

Bot: Here's what I found and did:

1. Found 3 apartments in Dublin, OH:
   - Riverside Commons — $1,450/mo, 2BR...
   - Dublin Village — $1,200/mo, 1BR...
   - Bridge Park Apartments — $1,650/mo, 2BR...

2. Emailed links to wife@example.com ✓
3. Created "Apartment Viewing" event on Saturday 10am-2pm ✓
```

All from your phone. No laptop. No dashboard.

---

## 4. Data Flow

### 4.1 Inbound: User Message → Agent Task

```
1. User sends message to @DatOpsAIBot on Telegram
2. Telegram Bot API sends POST to /gateway/telegram/webhook
3. Gateway verifies X-Telegram-Bot-Api-Secret-Token header
4. Gateway responds 200 OK immediately (fire-and-forget — Telegram expects <1s)
5. In background:
   a. Extract telegramId, chatId, text from update payload
   b. Handle /start command → welcome message (skip task creation)
   c. Look up telegramId in Redis → resolve to { agentDid, organizationDid, chatId }
   d. If no mapping → reply "Not registered" with instructions
   e. Reply "Working on it..." confirmation
   f. POST task to dat-agent:3018/api/v1/agent/tasks:
      - X-Admin-Secret header (service-to-service auth)
      - createdBy: "__telegram__"
      - metadata: { organizationDid, source: "telegram", chatId }
   g. Subscribe to dat:agent:stream:{taskId} (Redis Pub/Sub)
6. DAT agent picks up task from queue, runs ReAct loop
```

### 4.2 Outbound: Agent Result → Telegram Message

```
1. DAT agent completes task (or fails/times out)
2. Orchestrator publishes to Redis Pub/Sub:
   - Channel: dat:agent:stream:{taskId}
   - Event: { type: "complete", status: "completed", result: "..." }
3. telegramService subscriber receives the event
4. Formats result (truncates to 4096 chars if needed)
5. POST to https://api.telegram.org/bot{TOKEN}/sendMessage
   - chat_id: chatId from mapping
   - text: result
   - parse_mode: Markdown
6. User sees result in Telegram chat
```

### 4.3 Identity Mapping: Connecting Telegram IDs to DAT Agents

```
Telegram uses numeric user IDs (e.g., 123456789)
DAT uses Decentralized Identifiers (e.g., "did:dat:testnet:agent_a874dd1d...")

A mapping layer connects them:

1. Admin registers mapping via POST /gateway/telegram/mappings
2. Mapping stored in Redis (bidirectional):
   - dat:telegram:mapping:{telegramId} → { agentDid, organizationDid, chatId }
   - dat:telegram:reverse:{agentDid}   → telegramId
3. When user sends message, from.id is looked up → resolved to agent DID
4. If no mapping found → "Not registered" reply (no task created)
```

### 4.4 Connected Apps Resolution

```
Telegram tasks need organizationDid to load Connected Apps (email, calendar, etc.):

1. Telegram gateway includes organizationDid in task metadata
2. tasks.ts uses fallback: auth.organizationDid || metadata.organizationDid
   (admin-secret auth has no organizationDid, so metadata is used)
3. Orchestrator calls loadOrgConnectedApps(organizationDid)
4. External MCP tools (email-mcp, etc.) are loaded for the task
5. Agent can now use email, calendar, and other connected tools
```

---

## 5. Setup — Prerequisites

Before configuring the Telegram integration:

1. **DAT Platform running** — Gateway service (port 3004) and DAT Agent service (port 3018) must be up
2. **Redis running** — Identity mappings and Pub/Sub for result delivery
3. **Agent registered in DAT** — The user's agent must have a `did:dat:` DID
4. **Organization registered** — The org must exist with Connected Apps configured (email, etc.)
5. **Network access** — Telegram must be able to reach your gateway endpoint (HTTPS required for webhooks)

**Note:** The Telegram integration works without a bot token configured — routes mount but the discovery endpoint shows `status: "not_configured"`, and the webhook endpoint returns 503.

---

## 6. Setup — Create Telegram Bot

1. Open Telegram and message [@BotFather](https://t.me/BotFather)
2. Send `/newbot`
3. Choose a display name (e.g., "DAT Agent")
4. Choose a username (e.g., `DatOpsAIBot` — must end in `bot`)
5. BotFather responds with a bot token like: `8104683412:AAFHLXBTQt440mxtHyIYvBs3u4REGX5Udi8`
6. Save this token — you'll need it for the next step

**Optional customization via BotFather:**
- `/setdescription` — Set bot description (shown when user first opens chat)
- `/setabouttext` — Set "About" text (shown in bot profile)
- `/setuserpic` — Upload a profile photo for the bot

---

## 7. Setup — Generate Secrets on VPS

SSH into the VPS and generate a webhook secret:

```bash
ssh root@<YOUR_VPS_IP>

# Generate a random 64-char hex webhook secret
openssl rand -hex 32
# Example output: 3ed7562a46cf3b9a0f3eaa2777bae036078c39d53b73a215c7524c31c8f176fd

# Add both values to .env
cd /path/to/dat-platform
nano .env
```

Add these lines to `.env`:
```bash
TELEGRAM_BOT_TOKEN=<your-bot-token-from-botfather>
TELEGRAM_WEBHOOK_SECRET=<generated-hex-secret>
```

---

## 8. Setup — Deploy Gateway Service

Rebuild and restart the gateway service to pick up the new env vars:

```bash
cd /path/to/dat-platform

# Rebuild gateway service
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build gateway

# IMPORTANT: Restart nginx (caches upstream IPs)
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

Verify the integration is active:

```bash
curl https://www.datops.ai/gateway/telegram/
```

Expected response:
```json
{
  "integration": "telegram",
  "version": "1.0.0",
  "status": "active",
  "endpoints": { ... }
}
```

If `status` is `"not_configured"`, the `TELEGRAM_BOT_TOKEN` env var is not set or the container wasn't rebuilt.

---

## 9. Setup — Register Webhook

Register the webhook URL with Telegram's API. This is a one-time setup:

```bash
curl -X POST https://www.datops.ai/gateway/telegram/setup-webhook \
  -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET" \
  -H "Content-Type: application/json"
```

The default webhook URL is `https://www.datops.ai/gateway/telegram/webhook`. To use a custom URL:

```bash
curl -X POST https://www.datops.ai/gateway/telegram/setup-webhook \
  -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"webhookUrl": "https://custom-domain.com/gateway/telegram/webhook"}'
```

Expected response:
```json
{
  "success": true,
  "data": {
    "webhookUrl": "https://www.datops.ai/gateway/telegram/webhook",
    "message": "Webhook registered successfully with Telegram"
  }
}
```

**Verify webhook is set** (via Telegram API directly):
```bash
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
```

---

## 10. Setup — Register User Mapping

Each Telegram user must be mapped to a DAT agent before they can use the bot.

### Step 1: Get the user's Telegram ID

The easiest way is to have the user message the bot. Check gateway logs:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs gateway --tail 50 | grep "Telegram message"
```

Look for:
```
Telegram message received {"telegramId":"123456789","chatId":123456789,"textLength":5}
```

### Step 2: Get the user's agent DID and org DID

```bash
# List agents
curl https://www.datops.ai/api/v1/agents \
  -H "Cookie: dat_api_key=<session-cookie>"

# Or check the dashboard agents page
```

### Step 3: Register the mapping

```bash
curl -X POST https://www.datops.ai/gateway/telegram/mappings \
  -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "telegramId": "123456789",
    "agentDid": "did:dat:testnet:agent_example_0005",
    "organizationDid": "did:dat:testnet:org_example_00000000"
  }'
```

Expected response:
```json
{
  "success": true,
  "data": {
    "telegramId": "123456789",
    "agentDid": "did:dat:testnet:agent_example_0005",
    "organizationDid": "did:dat:testnet:org_example_00000000",
    "chatId": 123456789
  }
}
```

The user can now send messages to the bot and receive agent results.

---

## 11. API Reference

### 11.1 Discovery (GET /gateway/telegram/)

Returns integration status and available endpoints. No auth required.

**Response:**
```json
{
  "integration": "telegram",
  "version": "1.0.0",
  "status": "active",
  "endpoints": {
    "webhook": "POST /gateway/telegram/webhook",
    "mappings": {
      "register": "POST /gateway/telegram/mappings",
      "list": "GET /gateway/telegram/mappings",
      "remove": "DELETE /gateway/telegram/mappings/:telegramId"
    },
    "setup": "POST /gateway/telegram/setup-webhook"
  },
  "documentation": "https://www.datops.ai/docs/integrations/telegram"
}
```

### 11.2 Webhook Receiver (POST /gateway/telegram/webhook)

Receives Telegram update payloads. Must respond within 1 second.

**Auth:** `X-Telegram-Bot-Api-Secret-Token` header (set by Telegram automatically)

**Request body** (from Telegram):
```json
{
  "update_id": 123456789,
  "message": {
    "message_id": 42,
    "from": {
      "id": 123456789,
      "first_name": "User"
    },
    "chat": {
      "id": 123456789,
      "type": "private"
    },
    "text": "Check my email for anything urgent"
  }
}
```

**Response:** Always `200 OK` with `{ "ok": true }` (fire-and-forget pattern)

**Processing rules:**
- Only handles updates with `message.text` (ignores edits, callbacks, media, stickers)
- `/start` command → welcome message (no task created)
- All other text → treated as agent task goal

### 11.3 Register Mapping (POST /gateway/telegram/mappings)

Maps a Telegram user to a DAT agent.

**Auth:** `X-Admin-Secret` header

**Request body:**
```json
{
  "telegramId": "123456789",
  "agentDid": "did:dat:testnet:agent_example_0005",
  "organizationDid": "did:dat:testnet:org_example_00000000",
  "chatId": 123456789
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| telegramId | string | Yes | Telegram user ID (numeric string) |
| agentDid | string | Yes | DAT agent DID (must start with `did:dat:`) |
| organizationDid | string | Yes | DAT organization DID (must start with `did:dat:`) |
| chatId | number | No | Telegram chat ID (defaults to telegramId for private chats) |

**Response (201):**
```json
{
  "success": true,
  "data": {
    "telegramId": "123456789",
    "agentDid": "did:dat:testnet:agent_example_0005",
    "organizationDid": "did:dat:testnet:org_example_00000000",
    "chatId": 123456789
  }
}
```

**Error (400):**
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Required: telegramId, agentDid (did:dat:...), organizationDid (did:dat:...)",
    "details": [...]
  }
}
```

### 11.4 List Mappings (GET /gateway/telegram/mappings)

Lists all registered Telegram-to-DAT mappings.

**Auth:** `X-Admin-Secret` header

**Response:**
```json
{
  "success": true,
  "data": {
    "mappings": [
      {
        "telegramId": "123456789",
        "mapping": {
          "agentDid": "did:dat:testnet:agent_example_0005",
          "organizationDid": "did:dat:testnet:org_example_00000000",
          "chatId": 123456789
        }
      }
    ],
    "count": 1
  }
}
```

### 11.5 Remove Mapping (DELETE /gateway/telegram/mappings/:telegramId)

Removes a Telegram user mapping.

**Auth:** `X-Admin-Secret` header

**Response:**
```json
{
  "success": true,
  "data": { "telegramId": "123456789", "removed": true }
}
```

**Error (404):**
```json
{
  "success": false,
  "error": {
    "code": "MAPPING_NOT_FOUND",
    "message": "No mapping found for this Telegram ID"
  }
}
```

### 11.6 Setup Webhook (POST /gateway/telegram/setup-webhook)

One-time setup: registers webhook URL with Telegram Bot API.

**Auth:** `X-Admin-Secret` header

**Request body (optional):**
```json
{
  "webhookUrl": "https://www.datops.ai/gateway/telegram/webhook"
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "webhookUrl": "https://www.datops.ai/gateway/telegram/webhook",
    "message": "Webhook registered successfully with Telegram"
  }
}
```

**Errors:**
- `503 NOT_CONFIGURED` — `TELEGRAM_BOT_TOKEN` not set
- `502 TELEGRAM_API_ERROR` — Telegram API rejected the webhook URL

---

## 12. Identity Mapping Management

### How Mappings Work

Telegram users are identified by numeric IDs (e.g., `123456789`). DAT agents are identified by DIDs (e.g., `did:dat:testnet:agent_example_0005`). The mapping layer bridges these two identity systems.

**Bidirectional storage in Redis:**
```
dat:telegram:mapping:123456789 → {
  "agentDid": "did:dat:testnet:agent_example_0005",
  "organizationDid": "did:dat:testnet:org_example_00000000",
  "chatId": 123456789
}

dat:telegram:reverse:did:dat:testnet:agent_example_0005 → "123456789"
```

The forward mapping (`mapping:{telegramId}`) is used when a Telegram message arrives to find the corresponding DAT agent. The reverse mapping (`reverse:{agentDid}`) enables future features like proactive notifications from agent to user.

### Why organizationDid is Required

The `organizationDid` field is critical for Connected Apps. When a task is created via the Telegram gateway:

1. The gateway sends `organizationDid` in the task metadata
2. The dat-agent service uses it to load Connected Apps for that org
3. This gives the agent access to email, calendar, and other tools the org has configured

Without `organizationDid`, the agent would say "I don't have email access tools" — even though email-mcp is configured.

### Mapping Lifecycle

```
Register → User sends messages → Agent processes tasks → (Optional) Remove mapping

- No expiry — mappings persist until explicitly removed
- One mapping per Telegram user (overwriting is allowed)
- One-to-one: each Telegram user maps to exactly one DAT agent
- Multiple Telegram users can map to the same DAT agent
```

---

## 13. Result Delivery System

### How Results Get Back to Telegram

The result delivery system uses Redis Pub/Sub to bridge the DAT agent's task completion with Telegram message delivery.

```
Agent completes task
        │
        ▼
orchestrator.completeTask()
  → redis.publish("dat:agent:stream:{taskId}", {
      type: "complete",
      status: "completed",
      result: "Here are the flights I found...",
      timestamp: "2026-02-21T..."
    })
        │
        ▼
telegramService subscriber
  (created when task was started)
  → receives message on dat:agent:stream:{taskId}
  → calls sendMessage(chatId, result)
        │
        ▼
Telegram Bot API
  POST /sendMessage → User sees result
```

### Event Types Handled

| Event | Status | Action |
|-------|--------|--------|
| `type: 'complete'` | `completed` | Send `result` to user |
| `type: 'complete'` | `failed` | Send error message to user |
| `type: 'complete'` | `cancelled` | Send cancellation notice |
| `type: 'status'` | `completed/failed/cancelled` | Same as above (alternate format) |
| `type: 'approval_requested'` | — | Notify user to check dashboard (don't cleanup — wait for approval) |

### Timeout Handling

- **5-minute timeout** per task subscription
- If no completion event received within 5 minutes:
  - Sends: "Your task is taking longer than expected. You can check the status on the dashboard. Task ID: `{taskId}`"
  - Cleans up subscriber (unsubscribe + disconnect)

### Message Formatting

- **Parse mode:** Markdown
- **Max length:** 4096 characters (Telegram limit)
- **Truncation:** If result exceeds limit, truncates and appends: "_(Result truncated. View full details on the dashboard.)_"
- **Timeout:** 5 seconds for Telegram API calls (fire-and-forget)

---

## 14. Redis Keys Reference

| Key | Type | TTL | Description |
|-----|------|-----|-------------|
| `dat:telegram:mapping:{telegramId}` | String | None | Forward mapping: `{ agentDid, organizationDid, chatId }` JSON |
| `dat:telegram:reverse:{agentDid}` | String | None | Reverse mapping: `telegramId` string |
| `dat:agent:stream:{taskId}` | Pub/Sub Channel | N/A | Task completion events (published by orchestrator, consumed by subscriber) |

**Comparison with Okta integration:**

| Telegram | Okta |
|----------|------|
| `dat:telegram:mapping:{telegramId}` | `dat:okta:mapping:{oktaId}` |
| `dat:telegram:reverse:{agentDid}` | `dat:okta:reverse:{did}` |

Same bidirectional pattern, different key prefixes.

---

## 15. Environment Variables

### Gateway Service

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `TELEGRAM_BOT_TOKEN` | Yes | — | Bot token from @BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | Yes | — | 64-char hex secret for webhook verification |
| `DAT_AGENT_URL` | No | `http://dat-agent-service:3018` | DAT agent service URL |
| `REPUTATION_ADMIN_SECRET` | Yes | — | Shared admin secret for service-to-service auth |

### Docker Compose

In both `docker-compose.yml` and `docker-compose.prod.yml`, the gateway service has:

```yaml
environment:
  - TELEGRAM_BOT_TOKEN=${TELEGRAM_BOT_TOKEN:-}
  - TELEGRAM_WEBHOOK_SECRET=${TELEGRAM_WEBHOOK_SECRET:-}
  - DAT_AGENT_URL=http://dat-agent-service:3018
```

### VPS .env File

```bash
# Telegram Bot Gateway
TELEGRAM_BOT_TOKEN=8104683412:AAFHLXBTQt440mxtHyIYvBs3u4REGX5Udi8
TELEGRAM_WEBHOOK_SECRET=3ed7562a46cf3b9a0f3eaa2777bae036078c39d53b73a215c7524c31c8f176fd
```

---

## 16. Monitoring & Logs

### Gateway Logs

```bash
# All gateway logs
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs gateway --tail 100

# Telegram-specific logs
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs gateway --tail 100 | grep -i telegram
```

**Key log messages:**

| Log Message | Level | Meaning |
|-------------|-------|---------|
| `Telegram message received` | info | Incoming message (with telegramId, chatId, textLength) |
| `Telegram task created` | info | Task successfully created (with taskId, goalLength) |
| `Telegram update ignored` | debug | Non-text update received (edit, callback, media) |
| `Telegram webhook registered` | info | Webhook URL registered with Telegram API |
| `Registered Telegram mapping` | info | New user mapping created |
| `Removed Telegram mapping` | info | User mapping deleted |
| `Failed to send Telegram message` | warn | Telegram API call failed |
| `Telegram task delivery timed out` | warn | 5-min timeout reached |
| `Telegram webhook processing error` | error | Unhandled error in webhook handler |
| `Failed to create agent task` | error | dat-agent service unreachable |
| `Invalid Telegram webhook secret` | warn | Rejected request with wrong secret |

### DAT Agent Logs

```bash
# Check agent task processing
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs dat-agent-service --tail 100 | grep -E "task|__telegram__"
```

### Health Checks

```bash
# Check Telegram integration status
curl https://www.datops.ai/gateway/telegram/

# Check gateway health
curl https://www.datops.ai/health

# Check dat-agent health
curl https://www.datops.ai/api/v1/agent/identity

# Verify webhook is registered with Telegram
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
```

---

## 17. Troubleshooting

### Bot doesn't respond at all

1. **Check webhook is registered:**
   ```bash
   curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
   ```
   If `url` is empty, run the webhook setup again (Section 9).

2. **Check gateway is running:**
   ```bash
   curl https://www.datops.ai/gateway/telegram/
   ```
   Should return `status: "active"`.

3. **Check nginx is routing correctly:**
   ```bash
   curl -v https://www.datops.ai/gateway/telegram/
   ```
   If 502, restart nginx: `docker compose restart nginx`

4. **Check gateway logs for webhook errors:**
   ```bash
   docker compose logs gateway --tail 50 | grep -i "telegram\|webhook"
   ```

### Bot says "Working on it..." but never responds

1. **Check Redis Pub/Sub events are being published:**
   The orchestrator must publish `complete` events. Check dat-agent logs:
   ```bash
   docker compose logs dat-agent-service --tail 50
   ```

2. **Check the task status:**
   ```bash
   curl https://www.datops.ai/api/v1/agent/tasks \
     -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET"
   ```
   Look for tasks with `createdBy: "__telegram__"`. If status is `running`, the agent is still working. If `failed`, check the error.

3. **Task stuck in "running":**
   Could be a timing issue (task created during service restart). Create a new task from Telegram.

### Bot says "I don't have email access tools"

**Root cause:** `organizationDid` not being passed to the orchestrator.

1. **Verify the mapping has organizationDid:**
   ```bash
   curl https://www.datops.ai/gateway/telegram/mappings \
     -H "X-Admin-Secret: $REPUTATION_ADMIN_SECRET"
   ```
   Each mapping must have a valid `organizationDid`.

2. **Verify Connected Apps are registered for the org:**
   Check the Settings → Connected Apps section on the dashboard.

3. **Verify the tasks.ts fallback is deployed:**
   The fix is `organizationDid: auth.organizationDid || (metadata as any)?.organizationDid` in `dat-agent/src/routes/tasks.ts`.

### Bot says "Not registered"

The user's Telegram ID isn't mapped. Register it (Section 10).

To find the user's Telegram ID, check gateway logs after they message the bot:
```bash
docker compose logs gateway --tail 20 | grep "Telegram message"
```

### Bot says "Agent service unavailable"

The dat-agent service is down or unreachable:
```bash
# Check dat-agent is running
docker compose ps dat-agent-service

# Restart if needed
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart dat-agent-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### Webhook secret mismatch (401 errors)

1. Check the secret in `.env` matches what was sent to Telegram during setup
2. Re-run webhook setup (Section 9) to re-register with the current secret
3. Verify with `getWebhookInfo` that Telegram has the correct URL

---

## 18. Conversation Memory & Task Chain Memory

Telegram conversations maintain per-user memory across tasks, enabling follow-up context and multi-step workflows.

### Conversation Memory

**Redis key:** `dat:agent:memory:telegram:{chatId}`

- **Storage**: Last 5 task summaries (goal + truncated result, 800 chars max)
- **TTL**: 24 hours
- **Isolation**: Per chat ID — each Telegram user has independent memory
- **Loading**: Injected into system prompt as "Recent Conversation History" before each task
- **Clear**: User sends "clear" or "/clear" to reset

### Task Chain Memory

**Redis keys:** `dat:agent:chain:telegram:{chatId}` (Hash tracker) + `dat:agent:chain:ctx:{chainId}` (List of entries)

- **Storage**: Up to 10 structured ChainEntry objects per chain (goal, status, toolsUsed, resultSummary, category)
- **Chain timeout**: 2 hours — tasks sent within 2h of each other are automatically linked
- **TTL**: 24 hours (both tracker and entries)
- **Isolation**: Per chat ID (same as conversation memory)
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
| Conversation Memory | `dat:agent:memory:telegram:{chatId}` | 24h | Last 5 flat summaries for quick follow-ups |
| Task Chain Memory | `dat:agent:chain:telegram:{chatId}` | 24h (2h chain timeout) | Structured cross-task context for multi-step workflows |
| Semantic RAG Memory | pgvector `agent_memories` table | Permanent | Long-term recall ("What apartments did I search last week?") |

---

## 19. Key Files Reference

| File | Purpose |
|------|---------|
| `src/services/gateway/src/routes/telegram.ts` | 6 route handlers: discovery, webhook, mappings CRUD, webhook setup |
| `src/services/gateway/src/services/telegramService.ts` | Core service: sendMessage, Redis mappings, task creation, Pub/Sub result delivery |
| `src/services/gateway/src/middleware/telegramAuth.ts` | 2 auth middlewares: verifyTelegramWebhook, verifyTelegramAdmin |
| `src/services/gateway/src/index.ts` | Route mounting: `app.use('/gateway/telegram', telegramRoutes)` |
| `src/services/dat-agent/src/routes/tasks.ts` | createdBy override + organizationDid metadata fallback for service-to-service callers |
| `src/services/dat-agent/src/services/orchestrator.ts` | Redis Pub/Sub publish in completeTask() and failTask() |
| `docker-compose.yml` | Gateway env vars (TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, DAT_AGENT_URL) |
| `docker-compose.prod.yml` | Same env vars for production |

---

## 20. Future Roadmap

### Completed (Phase 2)

- ✅ **Inline approval buttons** — Telegram inline keyboard (✅ Approve / ❌ Deny) with callback_query handling
- ✅ **WhatsApp adapter** — 4th omnichannel adapter deployed (Meta Graph API v21.0)
- ✅ **Conversation context** — Per-user conversation memory (Redis) + task chain memory for multi-step workflows
- ✅ **Buffered step streaming** — StreamBuffer with 2.5s flush interval + editMessageText updates
- ✅ **Voice messages** — Whisper transcription via OpenAI API

### Planned Enhancements

1. **Rich media responses** — Send images (screenshots from browser MCP), file attachments, and formatted cards instead of plain text

2. **Group chat support** — Allow bot to be added to Telegram groups, with @mention-based task triggering

3. **Self-registration** — Allow users to link their own Telegram account to their DAT agent via a verification code (no admin needed)

4. **Task status polling** — `/status` command to check running task status without waiting for completion

5. **Multi-language support** — Detect user's Telegram language setting and respond in their preferred language
