# WhatsApp Bot Gateway — Setup & Operations Guide

**Version**: 1.0.0
**Last Updated**: 2026-03-06
**Service**: Gateway (port 3004) at `/gateway/whatsapp/*`
**API**: Meta WhatsApp Cloud API (Graph API v21.0)

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [How It Works (Non-Technical)](#2-how-it-works-non-technical)
3. [Why WhatsApp + DAT](#3-why-whatsapp--dat)
4. [Data Flow](#4-data-flow)
5. [Prerequisites](#5-prerequisites)
6. [Setup — Create Meta App & WhatsApp Business](#6-setup--create-meta-app--whatsapp-business)
7. [Setup — Generate Secrets & Deploy](#7-setup--generate-secrets--deploy)
8. [Setup — Configure Webhook](#8-setup--configure-webhook)
9. [Setup — Register User Mapping](#9-setup--register-user-mapping)
10. [API Reference](#10-api-reference)
11. [Identity Mapping Management](#11-identity-mapping-management)
12. [Result Delivery System](#12-result-delivery-system)
13. [WhatsAppStreamBuffer (Silent Step Accumulation)](#13-whatsappstreambuffer-silent-step-accumulation)
14. [HITL Approvals via Interactive Buttons](#14-hitl-approvals-via-interactive-buttons)
15. [Voice Message Transcription](#15-voice-message-transcription)
16. [Email Alert Context](#16-email-alert-context)
17. [Message Formatting](#17-message-formatting)
18. [Multi-Channel Alerting](#18-multi-channel-alerting)
19. [Conversation Memory](#19-conversation-memory)
20. [Redis Keys Reference](#20-redis-keys-reference)
21. [Environment Variables](#21-environment-variables)
22. [Monitoring & Logs](#22-monitoring--logs)
23. [Troubleshooting](#23-troubleshooting)
24. [Key Files Reference](#24-key-files-reference)
25. [Platform Comparison (Telegram vs Slack vs Teams vs WhatsApp)](#25-platform-comparison)

---

## 1. Architecture Overview

```
                    WhatsApp Cloud API
                    (graph.facebook.com)
                          |
                   HMAC-SHA256 signed
                     webhook POST
                          |
                          v
    +---------------------------------------------+
    |              Gateway Service (:3004)         |
    |  /gateway/whatsapp/webhook                   |
    |                                              |
    |  1. Verify X-Hub-Signature-256 (HMAC)        |
    |  2. Respond 200 immediately (fire-and-forget)|
    |  3. Parse entry[0].changes[0].value          |
    |  4. Route: text | voice | button_reply       |
    |  5. Resolve Redis mapping → agentDid         |
    |  6. Create task via dat-agent:3018            |
    |  7. Subscribe Redis Pub/Sub for result        |
    |  8. WhatsAppStreamBuffer accumulates silently |
    |  9. Send combined summary + result on done    |
    +---------------------------------------------+
         |                              |
    Redis Pub/Sub              POST /api/v1/agent/tasks
    dat:agent:stream:{id}              |
         |                              v
         |                   +-------------------+
         +-----------------> | dat-agent (:3018) |
                             | ReAct loop        |
                             | MCP tool servers  |
                             +-------------------+
```

**Key constraint**: WhatsApp Cloud API has **no message editing endpoint**. Unlike Telegram (`editMessageText`), Slack (`chat.update`), and Teams (`PUT /activities/{id}`), WhatsApp messages cannot be updated after sending. The `WhatsAppStreamBuffer` handles this by accumulating steps silently and sending a combined summary with the final result.

---

## 2. How It Works (Non-Technical)

Think of the WhatsApp adapter as a translator between your WhatsApp messages and the DAT agent:

1. **You send a message** on WhatsApp to the bot's phone number
2. **Meta forwards it** to our server via a secure webhook
3. **The server verifies** the message is authentic (not spoofed)
4. **Your identity is resolved** — the server looks up which DAT agent belongs to your phone number
5. **A task is created** for the agent to work on
6. **The agent works silently** — unlike Telegram/Slack/Teams, you won't see live "thinking" updates (WhatsApp doesn't support editing messages)
7. **You get the final result** as a single comprehensive message with a summary of what the agent did

For **voice messages**, the audio is transcribed using OpenAI Whisper before processing.

For **approval requests** (when the agent needs your permission for sensitive actions like sending an email), you'll see buttons to Approve or Deny right in the chat.

---

## 3. Why WhatsApp + DAT

| Without DAT | With DAT |
|-------------|----------|
| WhatsApp is just a messaging app | WhatsApp becomes a command center for your AI agent |
| No AI agent access from mobile | Send tasks and get results from anywhere, anytime |
| Must open a dashboard to use agent | Natural language interface — just type what you need |
| No approval workflow on mobile | Approve/deny sensitive actions with one tap |
| No voice-to-agent capability | Send voice messages, agent processes the transcription |
| No proactive notifications | Receive monitoring alerts and email notifications |

**WhatsApp vs other DAT channels:**
- **2B+ monthly active users** — WhatsApp is the world's most popular messaging app
- **End-to-end encrypted** — messages between you and WhatsApp are encrypted (webhook uses HTTPS + HMAC verification)
- **Works on any phone** — no app installation beyond WhatsApp itself
- **Voice native** — built-in voice message support with Whisper transcription

---

## 4. Data Flow

### 4.1 Inbound Message Flow (User → Agent)

```
User types message on WhatsApp
    → Meta Cloud API receives message
    → POST /gateway/whatsapp/webhook (with X-Hub-Signature-256)
    → Gateway verifies HMAC-SHA256 signature
    → Responds 200 immediately (fire-and-forget)
    → Extracts sender phone number (whatsappUserId)
    → Checks message type:
        text       → resolve mapping → create task
        audio      → download media → Whisper transcribe → create task
        button_reply → resolve shortId → approve/reject
        statuses   → ignore (delivery receipts)
    → Sends "Working on it..." text message
    → POST /api/v1/agent/tasks (X-Admin-Secret)
    → Subscribe to dat:agent:stream:{taskId}
```

### 4.2 Outbound Result Flow (Agent → User)

```
Orchestrator publishes to dat:agent:stream:{taskId}
    → Gateway subscriber receives event
    → Event type routing:
        step              → WhatsAppStreamBuffer accumulates silently
        approval_requested → sendApprovalMessage (interactive buttons)
        approval_resolved  → send status update
        complete (success) → send summary + result via formatForWhatsapp()
        complete (failed)  → send error + step summary
    → WhatsApp Cloud API POST /messages
    → User receives message on WhatsApp
```

### 4.3 Identity Mapping Flow

```
Admin registers mapping:
    POST /gateway/whatsapp/mappings
    {
        whatsappUserId: "14155552671",    (phone number, E.164 format)
        agentDid: "did:dat:testnet:agent_...",
        organizationDid: "did:dat:testnet:org_..."
    }
    → Redis SET dat:whatsapp:mapping:{whatsappUserId}
    → Redis SET dat:whatsapp:reverse:{agentDid}
```

### 4.4 Connected Apps Loading

When a task is created from WhatsApp, the `organizationDid` is passed via task metadata. This enables the orchestrator to load Connected Apps (email-mcp, browser, etc.) for the correct organization, even though WhatsApp webhook calls use admin-secret auth instead of user sessions.

---

## 5. Prerequisites

Before setting up the WhatsApp adapter, you need:

1. **A Meta Business Account** — [business.facebook.com](https://business.facebook.com)
2. **A Meta App** — Created in the [Meta Developer Dashboard](https://developers.facebook.com/apps/)
3. **WhatsApp Business Platform access** — Added to your Meta App
4. **A phone number** — Either a test number (free, limited to 5 recipients) or a production phone number
5. **A running DAT platform** — Gateway service deployed and accessible via HTTPS
6. **A domain with HTTPS** — WhatsApp webhooks require HTTPS (Cloudflare Tunnel handles this for datops.ai)
7. **(Optional) OpenAI API key** — For voice message transcription via Whisper

---

## 6. Setup — Create Meta App & WhatsApp Business

### Step 1: Create a Meta App

1. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps/)
2. Click **Create App**
3. Select **Other** as use case
4. Select **Business** as app type
5. Enter app name (e.g., "DAT Agent Bot")
6. Select your Meta Business Account
7. Click **Create App**

### Step 2: Add WhatsApp Product

1. In the App Dashboard, click **Add Product**
2. Find **WhatsApp** and click **Set Up**
3. Select your Meta Business Account
4. This creates a **WhatsApp Business Account** and gives you a **test phone number**

### Step 3: Collect Required Values

From the **App Dashboard → WhatsApp → API Setup** page, note:

| Value | Location | Example |
|-------|----------|---------|
| **Phone Number ID** | "From" phone number dropdown → ID below | `123456789012345` |
| **WhatsApp Business Account ID** | Top of API Setup page | `987654321098765` |
| **Temporary Access Token** | "Generate" button (expires 24h) | `EAABsb...` |
| **App Secret** | App Dashboard → Settings → Basic → App Secret | `abc123def456...` |

### Step 4: Get a Permanent Access Token

The temporary token expires in 24 hours. For production:

1. Go to **Business Settings → System Users**
2. Create a new System User (Admin role)
3. Click **Generate Token** for your Meta App
4. Select permissions: `whatsapp_business_messaging`, `whatsapp_business_management`
5. Generate and save the token — this is your permanent `WHATSAPP_ACCESS_TOKEN`

### Step 5: Add Test Recipients (Test Number Only)

If using the test phone number (not a production number):

1. Go to **App Dashboard → WhatsApp → API Setup**
2. Under "To" field, click **Manage phone number list**
3. Add up to 5 phone numbers that can receive messages
4. Each recipient must verify via SMS code

---

## 7. Setup — Generate Secrets & Deploy

### Step 1: Generate Verify Token

```bash
# Generate a random verify token for webhook verification
openssl rand -hex 32
# Example output: a1b2c3d4e5f6... (64 chars)
```

### Step 2: Set Environment Variables on VPS

```bash
ssh youruser@<YOUR_VPS_IP>
sudo bash -c 'cat >> /path/to/dat-platform/.env << EOF

# WhatsApp Bot Gateway
WHATSAPP_PHONE_NUMBER_ID=123456789012345
WHATSAPP_APP_SECRET=your_app_secret_from_meta_dashboard
WHATSAPP_ACCESS_TOKEN=your_permanent_access_token
WHATSAPP_VERIFY_TOKEN=your_generated_verify_token
EOF'
```

### Step 3: Rebuild and Deploy Gateway Service

```bash
sudo bash -c 'cd /path/to/dat-platform && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml build gateway-service && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d gateway-service && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx'
```

### Step 4: Verify Deployment

```bash
curl -s https://www.datops.ai/gateway/whatsapp/ | jq .
```

Expected response when configured:
```json
{
  "integration": "whatsapp",
  "version": "1.0.0",
  "status": "active",
  "endpoints": {
    "webhook": {
      "verify": "GET /gateway/whatsapp/webhook",
      "receive": "POST /gateway/whatsapp/webhook"
    },
    "mappings": {
      "register": "POST /gateway/whatsapp/mappings",
      "list": "GET /gateway/whatsapp/mappings",
      "remove": "DELETE /gateway/whatsapp/mappings/:whatsappUserId"
    }
  },
  "documentation": "https://www.datops.ai/docs/integrations/whatsapp"
}
```

---

## 8. Setup — Configure Webhook

### Step 1: Register Webhook URL in Meta Dashboard

1. Go to **App Dashboard → WhatsApp → Configuration**
2. Under **Webhook**, click **Edit**
3. Set:
   - **Callback URL**: `https://www.datops.ai/gateway/whatsapp/webhook`
   - **Verify token**: The token you generated in Step 7.1 (`WHATSAPP_VERIFY_TOKEN`)
4. Click **Verify and Save**

Meta will send a GET request to your callback URL with:
- `hub.mode=subscribe`
- `hub.verify_token=your_verify_token`
- `hub.challenge=random_string`

The gateway responds with the `hub.challenge` value if the verify token matches.

### Step 2: Subscribe to Webhook Events

After verification succeeds:

1. Under **Webhook fields**, click **Subscribe** for:
   - `messages` — incoming messages (text, voice, interactive button replies)
2. Optionally subscribe to:
   - `message_template_status_update` — if using message templates

**Do NOT subscribe to**:
- `message_deliveries` — delivery receipts (generates excessive webhook traffic)

### Step 3: Verify Webhook is Active

Check gateway logs:
```bash
sudo bash -c 'cd /path/to/dat-platform && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml logs gateway-service --tail=20'
```

Look for:
```
WhatsApp Bot: CONFIGURED
```

---

## 9. Setup — Register User Mapping

Each WhatsApp user needs a mapping to a DAT agent. This tells the gateway which agent to use when a specific phone number sends a message.

### Register a Mapping

```bash
curl -X POST https://www.datops.ai/gateway/whatsapp/mappings \
  -H "Content-Type: application/json" \
  -H "X-Admin-Secret: YOUR_REPUTATION_ADMIN_SECRET" \
  -d '{
    "whatsappUserId": "14155552671",
    "agentDid": "did:dat:testnet:agent_example_0005",
    "organizationDid": "did:dat:testnet:org_example_00000000"
  }'
```

**Notes:**
- `whatsappUserId` is the user's phone number in E.164 format (country code + number, no `+` prefix)
- `agentDid` must be a registered DAT agent
- `organizationDid` must match the agent's organization
- Multiple phone numbers can map to the same agent

### List Mappings

```bash
curl -s https://www.datops.ai/gateway/whatsapp/mappings \
  -H "X-Admin-Secret: YOUR_REPUTATION_ADMIN_SECRET" | jq .
```

### Remove a Mapping

```bash
curl -X DELETE https://www.datops.ai/gateway/whatsapp/mappings/14155552671 \
  -H "X-Admin-Secret: YOUR_REPUTATION_ADMIN_SECRET"
```

---

## 10. API Reference

### 10.1 Discovery Endpoint

```
GET /gateway/whatsapp/
```

No authentication required. Returns integration status and available endpoints.

### 10.2 Webhook Verification (Meta Setup)

```
GET /gateway/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=TOKEN&hub.challenge=CHALLENGE
```

Called by Meta during webhook registration. Returns `hub.challenge` as plain text if `hub.verify_token` matches `WHATSAPP_VERIFY_TOKEN`.

### 10.3 Webhook Receiver

```
POST /gateway/whatsapp/webhook
```

**Auth**: `X-Hub-Signature-256` header (HMAC-SHA256 of raw body using `WHATSAPP_APP_SECRET`)

**Body**: Meta webhook event payload containing `entry[0].changes[0].value`

**Response**: Always `200 OK` (fire-and-forget pattern)

**Handled message types**:
- `statuses` — Delivery receipts (ignored)
- `interactive.button_reply` — HITL approval responses (processed before text)
- `audio` — Voice messages (transcribed via Whisper, then processed as text)
- `text.body` — Text messages (main flow)

**Special commands**:
- `clear` or `/clear` — Clears conversation memory for the user

### 10.4 Register Mapping

```
POST /gateway/whatsapp/mappings
```

**Auth**: `X-Admin-Secret` header

**Body**:
```json
{
  "whatsappUserId": "14155552671",
  "agentDid": "did:dat:testnet:agent_...",
  "organizationDid": "did:dat:testnet:org_..."
}
```

**Response** (201):
```json
{
  "success": true,
  "data": {
    "whatsappUserId": "14155552671",
    "agentDid": "did:dat:testnet:agent_...",
    "organizationDid": "did:dat:testnet:org_..."
  }
}
```

### 10.5 List Mappings

```
GET /gateway/whatsapp/mappings
```

**Auth**: `X-Admin-Secret` header

**Response** (200):
```json
{
  "success": true,
  "data": [
    {
      "whatsappUserId": "14155552671",
      "agentDid": "did:dat:testnet:agent_...",
      "organizationDid": "did:dat:testnet:org_...",
      "conversationId": "14155552671"
    }
  ]
}
```

### 10.6 Remove Mapping

```
DELETE /gateway/whatsapp/mappings/:whatsappUserId
```

**Auth**: `X-Admin-Secret` header

**Response** (200):
```json
{
  "success": true,
  "data": { "removed": "14155552671" }
}
```

---

## 11. Identity Mapping Management

WhatsApp identity mappings use a bidirectional Redis pattern matching the other messaging adapters.

### Forward Mapping (Phone → Agent)

```
Key:   dat:whatsapp:mapping:{whatsappUserId}
Value: { "agentDid": "did:dat:...", "organizationDid": "did:dat:...", "conversationId": "14155552671" }
TTL:   Persistent (no expiry)
```

The `conversationId` is set to the `whatsappUserId` (phone number) since WhatsApp conversations are 1:1 with the business phone number.

### Reverse Mapping (Agent → Phone)

```
Key:   dat:whatsapp:reverse:{agentDid}
Value: "14155552671"
TTL:   Persistent (no expiry)
```

Used by:
- Multi-channel alerters (x402 spend alerts, token budget alerts)
- Proactive monitoring (Telegram notifier — WhatsApp notifier is future work)

### Resolution Chain

When a message arrives from phone number `14155552671`:

```
1. redis.get("dat:whatsapp:mapping:14155552671")
   → { agentDid: "did:dat:testnet:agent_a874...", organizationDid: "did:dat:testnet:org_...", conversationId: "14155552671" }

2. Create task with:
   - createdBy: "__whatsapp__"
   - metadata: { organizationDid, source: "whatsapp", conversationId: "14155552671" }
```

---

## 12. Result Delivery System

### Redis Pub/Sub Subscription

After creating a task, the gateway subscribes to the task's Redis Pub/Sub channel:

```
Channel: dat:agent:stream:{taskId}
```

### Event Types

| Event Type | Action |
|-----------|--------|
| `step` | WhatsAppStreamBuffer accumulates silently (no message sent) |
| `approval_requested` | Send interactive button message with approve/deny options |
| `approval_resolved` | Send approval status update |
| `complete` (status: `completed`) | Send summary + formatted result |
| `complete` (status: `failed`) | Send error message + step summary |
| `complete` (status: `cancelled`) | Send cancellation message |

### Timeout Handling

- **5-minute timeout**: If no completion event is received within 5 minutes, the gateway sends a timeout message and cleans up the subscriber
- **Subscriber cleanup**: The Redis subscriber is properly disconnected on completion, failure, or timeout

---

## 13. WhatsAppStreamBuffer (Silent Step Accumulation)

### The Problem

WhatsApp Cloud API has **no message editing endpoint**. The `editMessageText` pattern used by Telegram, `chat.update` by Slack, and `PUT /activities/{id}` by Teams cannot be replicated on WhatsApp.

### The Solution

`WhatsAppStreamBuffer` accumulates ReAct loop steps silently in memory and sends a single comprehensive message when the task completes.

### Behavior

| Phase | What Happens | User Sees |
|-------|-------------|-----------|
| Task start | "Working on it..." message sent | "Working on it..." |
| Steps 1-N | Steps accumulated in buffer (max 10 visible) | Nothing new |
| Completion | Summary + result sent as new message | Full result with step summary |
| Failure | Error + step summary sent | Error details |

### Output Format (Success)

```
_Completed in 7 steps_
_... 2 earlier steps_
> web_search: searching for apartments in Dublin OH...
> extract: parsing 12 results...
> schedule_event: blocking calendar for viewing...
> send_formatted_email: drafting email to wife...
> send_formatted_email: sending email...

Here are 5 apartment listings I found in Dublin, OH:

1. *The Reserve at Tuttle Crossing* — $1,450/mo
   2 bed / 2 bath / 1,100 sqft
   ...
```

### Output Format (Failure)

```
Sorry, I couldn't complete that task.

_Error: Budget limit exceeded — daily LLM cost threshold reached_

_Steps completed (3):_
> web_search: searching for apartments...
> extract: parsing results...
> (failed at step 4)
```

---

## 14. HITL Approvals via Interactive Buttons

When the agent needs to execute a sensitive tool (e.g., `send_email`, `build_skill`, `delegate_task`), it requests human approval before proceeding.

### Interactive Button Message

WhatsApp supports **interactive messages** with up to **3 reply buttons** (20-character titles max).

```
Request from your DAT agent:

*Tool*: send_formatted_email
*Risk*: high

To: jane@example.com
Subject: Apartment listings in Dublin OH

Approvals needed: 1

[✅ Approve]  [❌ Deny]
```

### Approval Flow

```
1. Orchestrator requests approval
   → publishes { type: 'approval_requested', approvalId, taskId, tool, args, ... }

2. Gateway receives event via Redis Pub/Sub
   → Generates shortId (first 8 chars of approvalId)
   → Stores in Redis: dat:whatsapp:approval:{shortId} → { taskId, approvalId, whatsappUserId, tool, requiredApprovals }
   → Sends interactive button message (approve/deny)

3. User taps "✅ Approve" button
   → Meta sends webhook with interactive.button_reply.id = "approve:{shortId}"
   → Gateway resolves shortId from Redis
   → POST /api/v1/agent/tasks/{taskId}/approvals/{approvalId}/respond
     with { decision: "approved" }
   → Sends confirmation: "✅ *Approved* — executing send_formatted_email..."

4. Agent proceeds with tool execution
```

### Tool-Specific Renderers

The approval message is customized based on the tool type:

| Tool | Format |
|------|--------|
| `build_skill` | Shows skill name, description, pipeline steps with types/queries |
| `send_email` / `send_formatted_email` | Shows recipient preview |
| `delegate_task` / `delegate_with_agreement` | Shows delegatee DID |
| All others | Generic format with tool name, risk level, truncated args |

### Multi-Sig Support

When multiple approvals are required:

```
Request from your DAT agent:

*Tool*: build_skill
*Risk*: high

Skill: price_tracker
Steps: web_search → extract → transform → format

Approvals needed: 2
Required roles: security, engineering

[✅ Approve]  [❌ Deny]
```

After a partial vote:
```
✅ Vote recorded. Progress: 1/2
Required roles remaining: engineering
```

### Edge Cases

| Scenario | Behavior |
|----------|----------|
| Double-tap button | Second tap shows "Already resolved" |
| Approval expires (20 min TTL) | "Approval expired" message |
| Mapping removed mid-approval | "No mapping found" error |
| Single rejection (veto) | Immediately denied, agent notified |

---

## 15. Voice Message Transcription

WhatsApp voice messages are transcribed using OpenAI Whisper before being processed as text tasks.

### Flow

```
1. User records and sends voice message on WhatsApp
2. Webhook receives message.type === "audio" with message.audio.id
3. Gateway downloads media:
   a. GET https://graph.facebook.com/v21.0/{mediaId} → { url: "..." }
   b. GET url (with Bearer auth) → binary audio data
4. POST to OpenAI Whisper: /v1/audio/transcriptions
   - model: "whisper-1"
   - file: audio.ogg (from binary data)
5. Send preview: 📝 "your transcribed text..."
6. Send "Working on it..."
7. Create task with transcribed text as goal
```

### Requirements

- `OPENAI_API_KEY` environment variable must be set
- Without it, voice messages return an error: "Voice transcription is not available"

### Supported Audio Formats

WhatsApp sends voice messages as OGG/Opus format. Whisper supports: mp3, mp4, mpeg, mpga, m4a, wav, webm, and ogg.

---

## 16. Email Alert Context

The WhatsApp adapter integrates with the proactive monitoring system to provide contextual email responses.

### How It Works

1. A monitoring job (email_check type) detects a new email
2. The monitoring worker sends a push alert via WhatsApp:
   ```
   📧 NEW EMAIL

   From: boss@company.com
   Subject: Q2 Budget Review

   Reply "Read it" to have your DAT agent process this.
   ```
3. The alert context is stored in Redis: `dat:whatsapp:email_alert:{whatsappUserId}`
4. When the user replies "Read it", "Check my emails", or "Check my inbox":
   - The handler detects the pattern via regex
   - Reads the stored email alert context from Redis
   - Rewrites the bare text into an actionable goal with provider information
   - Creates a task with the enriched goal

---

## 17. Message Formatting

WhatsApp has its own formatting syntax that differs from Markdown.

### Supported Formatting

| Style | WhatsApp Syntax | Markdown Equivalent |
|-------|----------------|-------------------|
| Bold | `*text*` | `**text**` |
| Italic | `_text_` | `*text*` |
| Strikethrough | `~text~` | `~~text~~` |
| Monospace | `` ```text``` `` | `` ```text``` `` |

### Conversion Rules (`formatForWhatsapp`)

1. Extract code blocks and inline code to placeholders (prevent double-processing)
2. Convert `**bold**` to `*bold*` (using temp markers to avoid bold/italic conflict)
3. Convert `*italic*` to `_italic_`
4. Convert `~~strike~~` to `~strike~`
5. Convert `[text](url)` to just `url` (WhatsApp auto-links URLs, no link text syntax)
6. Convert `# Heading` to `*Heading*` (bold)
7. Convert `---` to `———` (em dashes, no horizontal rule support)
8. Restore code block placeholders
9. Collapse 3+ consecutive newlines to 2

### Message Limits

| Limit | Value | Handling |
|-------|-------|----------|
| Text message | 4096 chars | Truncate + append "_(Result truncated...)_" |
| Interactive body | 1024 chars | Truncate to 1000 chars + "..." |
| Button title | 20 chars | Truncate at 20 chars |
| Button callback data | 256 chars | Short IDs used (8 chars) |
| Max buttons | 3 per message | Slice to first 3 |

---

## 18. Multi-Channel Alerting

WhatsApp is integrated as an alert channel in both the x402 spend alerter and the token budget alerter.

### x402 Spend Alerts (`x402Alerter.ts`)

When x402 payment thresholds are breached, alerts can be sent via WhatsApp:

```
Alert flow:
1. recordPayment() detects threshold breach
2. checkSpendThresholds() fires alert
3. dispatchSpendAlert(channels: ['whatsapp', ...])
4. alertViaWhatsapp():
   a. redis.get("dat:whatsapp:reverse:{agentDid}") → whatsappUserId
   b. sendWhatsapp(whatsappUserId, alertMessage)
```

Uses the imported `sendMessage` from `whatsappService.ts` (gateway-internal).

### Token Budget Alerts (`tokenBudgetAlerter.ts`)

When LLM cost budgets are exceeded, alerts can include WhatsApp:

```
Alert flow:
1. llmRateLimitManager detects budget threshold
2. dispatchTokenBudgetAlert(channels: ['whatsapp', ...])
3. alertViaWhatsapp():
   a. redis.get("dat:whatsapp:reverse:{agentDid}") → whatsappUserId
   b. Direct fetch to WhatsApp Cloud API (can't import gateway modules)
```

The dat-agent service uses **direct WhatsApp Cloud API calls** (not the gateway's `sendMessage`) because it cannot import gateway modules. This matches the Teams alerter pattern in `tokenBudgetAlerter.ts`.

### Enabling WhatsApp Alerts

Add `'whatsapp'` to the channels array in threshold configuration:

```json
{
  "alertChannels": ["telegram", "slack", "whatsapp", "siem"],
  "agentDailyLimit": 5.00,
  "orgDailyLimit": 25.00,
  "orgMonthlyLimit": 200.00
}
```

---

## 19. Conversation Memory & Task Chain Memory

WhatsApp conversations maintain per-user memory across tasks, enabling follow-up context and multi-step workflows.

### Conversation Memory

**Redis key:** `dat:agent:memory:whatsapp:{whatsappUserId}`

Example: `dat:agent:memory:whatsapp:14155552671`

- **Storage**: Last 5 task summaries (goal + truncated result, 800 chars max)
- **TTL**: 24 hours
- **Isolation**: Per phone number — each WhatsApp user has independent memory
- **Loading**: Injected into system prompt as "Recent Conversation History" before each task
- **Clear**: User sends "clear" or "/clear" to reset

### Task Chain Memory

**Redis keys:** `dat:agent:chain:whatsapp:{whatsappUserId}` (Hash tracker) + `dat:agent:chain:ctx:{chainId}` (List of entries)

- **Storage**: Up to 10 structured ChainEntry objects per chain (goal, status, toolsUsed, resultSummary, category)
- **Chain timeout**: 2 hours — tasks sent within 2h of each other are automatically linked
- **TTL**: 24 hours (both tracker and entries)
- **Isolation**: Per phone number (same as conversation memory)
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
| Conversation Memory | `dat:agent:memory:whatsapp:{phone}` | 24h | Last 5 flat summaries for quick follow-ups |
| Task Chain Memory | `dat:agent:chain:whatsapp:{phone}` | 24h (2h chain timeout) | Structured cross-task context for multi-step workflows |
| Semantic RAG Memory | pgvector `agent_memories` table | Permanent | Long-term recall ("What apartments did I search last week?") |

---

## 20. Redis Keys Reference

| Key Pattern | Type | TTL | Purpose |
|-------------|------|-----|---------|
| `dat:whatsapp:mapping:{whatsappUserId}` | String (JSON) | Persistent | Forward mapping: phone → agent |
| `dat:whatsapp:reverse:{agentDid}` | String | Persistent | Reverse mapping: agent → phone |
| `dat:whatsapp:approval:{shortId}` | String (JSON) | 1200s (20 min) | HITL approval callback data |
| `dat:whatsapp:email_alert:{whatsappUserId}` | String (JSON) | Persistent | Email alert context for "Read it" replies |
| `dat:agent:stream:{taskId}` | Pub/Sub | N/A | Task events (steps, completions, approvals) |
| `dat:agent:memory:whatsapp:{whatsappUserId}` | List | 24h | Conversation memory (last 5 summaries) |
| `dat:agent:chain:whatsapp:{whatsappUserId}` | Hash | 24h | Chain tracker (chainId, lastTaskId, lastTaskAt, sequence) |
| `dat:agent:chain:ctx:{chainId}` | List | 24h | Chain entries (up to 10 ChainEntry JSON objects) |

### Comparison with Other Platforms

| Key | Telegram | Slack | Teams | WhatsApp |
|-----|----------|-------|-------|----------|
| Mapping | `dat:telegram:mapping:{id}` | `dat:slack:mapping:{id}` | `dat:teams:mapping:{id}` | `dat:whatsapp:mapping:{phone}` |
| Reverse | `dat:telegram:reverse:{did}` | `dat:slack:reverse:{did}` | `dat:teams:reverse:{did}` | `dat:whatsapp:reverse:{did}` |
| Approval | `dat:telegram:approval:{sid}` | `dat:slack:approval:{sid}` | `dat:teams:approval:{sid}` | `dat:whatsapp:approval:{sid}` |
| Memory | `dat:agent:memory:telegram:{chatId}` | `dat:agent:memory:slack:{channelId}` | `dat:agent:memory:teams:{convId}` | `dat:agent:memory:whatsapp:{phone}` |
| Approval TTL | 600s (10 min) | 600s | 600s | 1200s (20 min) |

---

## 21. Environment Variables

### Gateway Service

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `WHATSAPP_PHONE_NUMBER_ID` | Yes | — | Phone Number ID from Meta Dashboard |
| `WHATSAPP_APP_SECRET` | Yes | — | App Secret from Meta Dashboard (HMAC signing) |
| `WHATSAPP_ACCESS_TOKEN` | Yes | — | Permanent System User token |
| `WHATSAPP_VERIFY_TOKEN` | Yes | — | Custom token for webhook verification |
| `REPUTATION_ADMIN_SECRET` | Yes | — | Admin secret for mapping CRUD |
| `DAT_AGENT_URL` | No | `http://dat-agent-service:3018` | dat-agent service URL |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis connection URL |
| `OPENAI_API_KEY` | No | — | OpenAI key for Whisper voice transcription |

### dat-agent Service (for Token Budget Alerter)

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `WHATSAPP_ACCESS_TOKEN` | No | — | For direct WhatsApp API calls in alerter |
| `WHATSAPP_PHONE_NUMBER_ID` | No | — | For constructing Cloud API URL in alerter |

---

## 22. Monitoring & Logs

### Check Service Status

```bash
# Discovery endpoint
curl -s https://www.datops.ai/gateway/whatsapp/ | jq .status

# Gateway logs
sudo bash -c 'cd /path/to/dat-platform && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  logs gateway-service --tail=50 | grep -i whatsapp'
```

### Key Log Messages

| Log Message | Meaning |
|-------------|---------|
| `WhatsApp Bot: CONFIGURED` | Service started with valid env vars |
| `WhatsApp Bot: NOT CONFIGURED` | Missing `WHATSAPP_ACCESS_TOKEN` |
| `WhatsApp webhook verified` | Meta verification challenge succeeded |
| `WhatsApp message from {phone}` | Inbound message received |
| `WhatsApp: no mapping for user` | Phone number not registered |
| `WhatsApp task created` | Task successfully submitted to agent |
| `WhatsApp approval sent` | HITL approval buttons sent |
| `WhatsApp button reply` | User pressed approve/deny |
| `WhatsApp voice transcribed` | Whisper transcription succeeded |
| `WhatsApp send failed` | Cloud API returned non-200 |

---

## 23. Troubleshooting

### Webhook Verification Fails

**Symptom**: Meta shows "Verification failed" when configuring webhook

**Checks**:
1. Verify the callback URL is correct: `https://www.datops.ai/gateway/whatsapp/webhook`
2. Verify `WHATSAPP_VERIFY_TOKEN` matches what you entered in Meta Dashboard
3. Check gateway logs for incoming GET request
4. Ensure nginx routes `/gateway/` to gateway service (should work with existing wildcard)

```bash
# Test locally
curl "https://www.datops.ai/gateway/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=YOUR_TOKEN&hub.challenge=test123"
# Should return: test123
```

### Messages Not Arriving

**Symptom**: Sending messages to bot phone number, but no webhook received

**Checks**:
1. Verify webhook subscription includes `messages` field
2. Check if using test number — recipient must be in the allowed list
3. Check Meta App status (should be "Live" for production, "Development" for test)
4. Check gateway logs for any incoming POST requests

### Signature Verification Fails (403)

**Symptom**: Webhook returns 403, logs show signature mismatch

**Checks**:
1. Verify `WHATSAPP_APP_SECRET` matches the App Secret in Meta Dashboard (Settings → Basic)
2. Ensure the raw body is being used for HMAC computation (not parsed JSON)
3. Check that no middleware is modifying the request body before auth middleware

### "No mapping found" Error

**Symptom**: Bot responds with nothing (message silently dropped)

**Fix**: Register a mapping for the sender's phone number:
```bash
curl -X POST https://www.datops.ai/gateway/whatsapp/mappings \
  -H "Content-Type: application/json" \
  -H "X-Admin-Secret: YOUR_SECRET" \
  -d '{"whatsappUserId":"PHONE_NUMBER","agentDid":"did:dat:...","organizationDid":"did:dat:..."}'
```

### Access Token Expired

**Symptom**: All outbound messages fail with 401/403 from Meta API

**Fix**:
- If using temporary token: generate a new one in Meta Dashboard
- If using System User token: tokens are long-lived but can be revoked — regenerate if needed
- Update `WHATSAPP_ACCESS_TOKEN` in `.env` and restart gateway

### Voice Messages Not Transcribing

**Symptom**: Voice messages return "Voice transcription is not available"

**Fix**: Set `OPENAI_API_KEY` environment variable and restart gateway service

### Bot Not Sending Replies

**Symptom**: Task completes but no message delivered to WhatsApp

**Checks**:
1. Verify `WHATSAPP_ACCESS_TOKEN` is valid (not expired)
2. Verify `WHATSAPP_PHONE_NUMBER_ID` is correct
3. Check if recipient is in the test number's allowed list (if using test number)
4. Check for 24-hour messaging window limitation (production numbers)

### 24-Hour Messaging Window

**Important**: WhatsApp Business API enforces a 24-hour messaging window. You can only send messages to a user within 24 hours of their last message to you. After 24 hours, you must use approved **Message Templates**.

**Current behavior**: The DAT adapter uses free-form text messages (not templates). This works because:
- The user always initiates the conversation
- Responses are sent within seconds/minutes of the user's message
- Proactive monitoring alerts may fail if the user hasn't messaged in 24+ hours

**Future work**: Implement Message Templates for proactive alerts to work outside the 24-hour window.

---

## 24. Key Files Reference

| File | Lines | Purpose |
|------|-------|---------|
| `gateway/src/routes/whatsapp.ts` | ~260 | Route handlers: discovery, webhook verify (GET), webhook receive (POST), mapping CRUD |
| `gateway/src/services/whatsappService.ts` | ~580 | Core service: Cloud API helpers, WhatsAppStreamBuffer, identity mapping, HITL approvals, task delivery, voice transcription |
| `gateway/src/middleware/whatsappAuth.ts` | ~107 | HMAC-SHA256 signature verification + admin secret auth |
| `gateway/src/services/messageFormatter.ts` | — | `formatForWhatsapp()` — Markdown to WhatsApp format converter |
| `gateway/src/services/x402Alerter.ts` | — | `alertViaWhatsapp()` — x402 spend alert channel (uses whatsappService) |
| `gateway/src/index.ts` | — | Route mounting: `app.use('/gateway/whatsapp', whatsappRoutes)` |
| `dat-agent/src/services/tokenBudgetAlerter.ts` | — | `alertViaWhatsapp()` — token budget alert channel (direct API) |
| `dat-agent/src/services/memoryManager.ts` | — | `getUserKey()` — WhatsApp memory key: `whatsapp:{conversationId}` |
| `docker-compose.yml` | — | WhatsApp env vars for gateway + dat-agent services |
| `docker-compose.prod.yml` | — | WhatsApp env vars (production overrides) |

---

## 25. Platform Comparison

| Feature | Telegram | Slack | Teams | WhatsApp |
|---------|----------|-------|-------|----------|
| **Inbound Auth** | Secret header | HMAC-SHA256 | JWT+JWKS (RS256) | HMAC-SHA256 |
| **Auth Header** | `X-Telegram-Bot-Api-Secret-Token` | Computed: `v0:{ts}:{body}` | `Authorization: Bearer <JWT>` | `X-Hub-Signature-256` |
| **Outbound Auth** | Bot token in URL | OAuth bot token | OAuth2 client_credentials | Bearer access token |
| **Outbound API** | Telegram Bot API | Slack Web API (SDK) | Bot Connector REST | Meta Graph API v21.0 |
| **Message Editing** | `editMessageText` | `chat.update` | `PUT /activities/{id}` | **Not supported** |
| **Step Streaming** | Live updates | Live updates | Live updates | **Silent accumulation** |
| **Interactive UI** | Inline keyboards | Block Kit buttons | Adaptive Cards | Interactive buttons |
| **Button Response** | `callback_query` (async) | `block_actions` (async) | `invoke` (sync!) | `button_reply` (async) |
| **Max Buttons** | Unlimited | 5 | 6 | **3** |
| **Button Title Limit** | Unlimited | Unlimited | Unlimited | **20 chars** |
| **Message Limit** | 4096 chars | 4000 chars | ~4000 chars | 4096 chars |
| **Formatting** | HTML | mrkdwn | Markdown | WhatsApp (*bold*, _italic_) |
| **Voice Messages** | Whisper | No | No | Whisper |
| **Clear Command** | `/clear` or `clear` | `clear` | `clear` | `clear` or `/clear` |
| **Service URL** | Static | Static | **Dynamic** (per region) | Static |
| **SDK Required** | None | @slack/web-api | None (+ 2 JWT libs) | None |
| **Approval TTL** | 600s (10 min) | 600s | 600s | 1200s (20 min) |
| **Memory Key** | `telegram:{chatId}` | `slack:{channelId}` | `teams:{convId}` | `whatsapp:{phone}` |
| **Threading** | N/A (DM only) | Thread replies | Thread replies | N/A (DM only) |
| **Enterprise** | Personal | Workspace | Azure AD | Business Account |
| **24h Window** | No limit | No limit | No limit | **24h reply window** |
| **Users** | 900M MAU | 32M DAU | 320M MAU | **2B+ MAU** |

---

## Quick Start Checklist

- [ ] Create Meta App at [developers.facebook.com](https://developers.facebook.com/apps/)
- [ ] Add WhatsApp product to Meta App
- [ ] Get Phone Number ID, App Secret from Meta Dashboard
- [ ] Create System User permanent access token
- [ ] Generate verify token: `openssl rand -hex 32`
- [ ] Set 4 env vars on VPS (PHONE_NUMBER_ID, APP_SECRET, ACCESS_TOKEN, VERIFY_TOKEN)
- [ ] Rebuild and deploy gateway service
- [ ] Verify discovery: `curl https://www.datops.ai/gateway/whatsapp/`
- [ ] Configure webhook URL in Meta Dashboard
- [ ] Subscribe to `messages` webhook field
- [ ] Register user mapping via admin API
- [ ] Send test message to bot phone number
- [ ] Verify response received
- [ ] (Optional) Set `OPENAI_API_KEY` for voice message support
- [ ] (Optional) Add `whatsapp` to alert channels for spend/budget thresholds
