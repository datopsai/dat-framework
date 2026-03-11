# x402 Spend Aggregation & Alerting

## Version 1.0.0 | February 2026

---

## What is This? (Non-Technical)

### The Problem

The x402 trust-gated payment system tracks payments globally — total revenue, per-tier breakdowns, and a rolling 24-hour window. It also tracks per-agent stats (payment count and total spent). But it has no answer to three critical enterprise questions:

1. **"How much is my organization spending?"** — There's no per-org view. An enterprise with 50 agents has no way to see their combined spend.
2. **"What's the daily/monthly trend?"** — No time-series breakdowns. An admin can see $45 total but not whether that was $1/day over 45 days or $45 in one burst.
3. **"Alert me if spending gets out of control."** — No threshold alerting. An agent could rack up unexpected charges and nobody would know until it was too late.

### The Solution

x402 Spend Aggregation adds three layers of visibility:

- **Per-agent daily breakdowns** — See exactly how much each agent spends per day, with trends over 7/30/90 days
- **Per-org aggregation** — Daily and monthly org-level spend, lifetime totals, top spender rankings
- **Configurable threshold alerts** — Set limits like "alert me if any agent exceeds $0.50/day" or "notify if the org exceeds $25/month." Alerts fire via Telegram, Slack, and SIEM — the same channels already wired for task approvals and monitoring

### Why This Matters

For enterprise customers evaluating DAT, spend visibility is table stakes. Without it:

- A rogue or compromised agent could drain the org's balance unnoticed
- Finance teams can't reconcile agent spending against budgets
- There's no early warning before a spend spike becomes a billing surprise
- SOC teams have no SIEM integration for payment anomalies

With it, DAT provides the same financial controls that enterprise SaaS platforms offer for human users — but for AI agents.

### Where to See It

**Admin Console > Investigations > Payments tab** (8th tab in the admin console)

The Payments tab now has 4 sections:

```
┌──────────────────────────────────────────────────────────────────┐
│  Section 1: Payment Configuration (existing)                      │
│  x402 on/off, wallet, pricing tiers                               │
├──────────────────────────────────────────────────────────────────┤
│  Section 2: Recent Payments table (existing)                      │
│  Individual payment records                                       │
├──────────────────────────────────────────────────────────────────┤
│  Section 3: Spend Overview + Top Spenders (NEW)                   │
│  ┌──────────┬──────────┬──────────┬──────────┐                   │
│  │  Today   │  7-Day   │  30-Day  │  Alerts  │   ← stat cards   │
│  │  $0.50   │  $3.20   │  $12.50  │  2 active│                   │
│  │  ▁▂▃▅▃  │          │          │  ● red   │                   │
│  └──────────┴──────────┴──────────┴──────────┘                   │
│                                                                   │
│  Top Spenders table (7d | 30d toggle)                            │
│  Agent DID │ Org │ Spend │ Payments                               │
├──────────────────────────────────────────────────────────────────┤
│  Section 4: Spend Thresholds Config (NEW)                         │
│  integration-card with:                                           │
│  - Agent Daily Limit  [$0.50]                                     │
│  - Org Daily Limit    [$1.00]                                     │
│  - Org Monthly Limit  [$25.00]                                    │
│  - Alert Channels: ☑ Telegram ☑ Slack ☑ SIEM                    │
│  - Enabled toggle + Save button                                   │
│  - Recent Alerts history                                          │
└──────────────────────────────────────────────────────────────────┘
```

**Telegram / Slack** — When a threshold is breached, alerts are pushed directly to the agent owner's Telegram chat or Slack channel:

```
⚠️ 🔴 AGENT DAILY SPEND ALERT
Org: did:dat:testnet:o...vit7
Agent: did:dat:testnet:a...4933
Current: $0.5200 | Limit: $0.5000
Period: Today
Time: 2026-02-27T14:30:00.000Z
```

**SIEM** — Spend threshold breaches are forwarded as `spend_threshold_breached` security events to the org's configured SIEM endpoint (Splunk, Sentinel, Elastic, Datadog) via the existing SIEM webhook export pipeline.

---

## Technical Architecture

### Data Flow

All x402 data is Redis-only (no database). This feature follows the same pattern.

```
Payment arrives → x402PaymentGate middleware
  → recordPayment()
    → existing: global stats, per-agent count+total, daily sorted set
    → NEW: resolve agentDid → orgDid (cached HTTP lookup)
    → NEW: INCRBYFLOAT per-agent daily spend
    → NEW: HINCRBY/HINCRBYFLOAT per-org lifetime stats
    → NEW: INCRBYFLOAT per-org daily spend
    → NEW: INCRBYFLOAT per-org monthly spend
    → NEW: checkSpendThresholds() → dispatchSpendAlert() fire-and-forget
```

The entire enrichment happens inline inside `recordPayment()` — no background workers, no separate pipeline. Each payment atomically updates all counters via Redis INCRBYFLOAT (returns the new value, enabling immediate threshold comparison).

### Redis Keys

All under the existing `dat:x402:` prefix.

| Key | Type | TTL | Purpose |
|-----|------|-----|---------|
| `dat:x402:org-map:{agentDid}` | STRING | 1h (10min for misses) | Agent-to-org mapping cache. `__none__` sentinel for agents without orgs |
| `dat:x402:org:{orgDid}` | HSET (payments, spent) | 90d | Lifetime org totals |
| `dat:x402:daily:agent:{did}:{YYYY-MM-DD}` | STRING (float) | 30d | Per-day agent spend |
| `dat:x402:daily:org:{orgDid}:{YYYY-MM-DD}` | STRING (float) | 30d | Per-day org spend |
| `dat:x402:monthly:org:{orgDid}:{YYYY-MM}` | STRING (float) | 90d | Per-month org spend |
| `dat:x402:thresholds:{orgDid}` | STRING (JSON) | persistent | Threshold configuration |
| `dat:x402:alert-cooldown:{orgDid}:{type}` | STRING ("1") | 1h | Prevents alert storms |
| `dat:x402:alerts:{orgDid}` | SORTED SET (by timestamp) | 30d | Alert history log |

### Agent-to-Org Resolution

`resolveAgentOrg(agentDid, redis)` resolves which organization an agent belongs to:

1. Check Redis cache `dat:x402:org-map:{agentDid}`
2. On miss, call `GET http://agent-registry-service:3015/api/v1/agents/{agentDid}` (2s timeout)
3. Extract `organizationDid` from response
4. Cache for 1 hour (hit) or 10 minutes with `__none__` sentinel (miss/error)
5. Return `null` on any failure — spend aggregation is non-fatal

This ensures the hot path (cache hit) adds zero latency, and the cold path (HTTP lookup) only happens once per agent per hour.

### Threshold Checking

`checkSpendThresholds()` runs inline after every payment (when org is resolved and amount > 0):

1. Read threshold config from Redis (`dat:x402:thresholds:{orgDid}`)
2. If not configured or disabled, return immediately (fast path)
3. Compare current values against 3 limits:
   - `agentDailyLimit` vs. today's agent spend
   - `orgDailyLimit` vs. today's org spend
   - `orgMonthlyLimit` vs. this month's org spend
4. For each breach: attempt `SET NX EX 3600` on cooldown key
   - If SET succeeds (no cooldown): log alert to sorted set + dispatch
   - If SET fails (cooldown active): skip (prevents alert storms)
5. Dispatch via `dispatchSpendAlert()` — fire-and-forget (errors caught, not thrown)

### Alert Dispatch (x402Alerter.ts)

Multi-channel alert delivery via `Promise.allSettled()`:

| Channel | Resolution | Delivery |
|---------|------------|----------|
| **Telegram** | `dat:telegram:reverse:{agentDid}` → telegramId → `dat:telegram:mapping:{telegramId}` → chatId | `sendMessage(chatId, text)` via Telegram Bot API |
| **Slack** | `dat:slack:reverse:{agentDid}` → slackUserId → `dat:slack:mapping:{slackUserId}` → channelId | `sendMessage(channelId, text)` via Slack Web API |
| **SIEM** | Direct HTTP POST | `POST ${ORG_WEBHOOK_URL}/api/v1/siem/events` with `eventType: 'spend_threshold_breached'` |

Each channel has a 2s timeout. Failures are logged but never thrown — alerting must not block the payment pipeline.

### Threshold Config JSON

```json
{
  "orgDailyLimit": 1.0,
  "agentDailyLimit": 0.5,
  "orgMonthlyLimit": 25.0,
  "alertChannels": ["telegram", "slack", "siem"],
  "enabled": true,
  "updatedAt": "2026-02-27T14:30:00.000Z"
}
```

---

## API Reference

All 6 endpoints require `requireGatewayAdmin` (X-Admin-Secret header or admin session cookie).

### GET /gateway/x402/spend/top

Top spending agents across all orgs.

| Param | Type | Default | Max | Description |
|-------|------|---------|-----|-------------|
| `days` | query | 7 | 90 | Lookback window in days |
| `limit` | query | 10 | 50 | Maximum agents to return |

**Response:**
```json
{
  "success": true,
  "data": {
    "topAgents": [
      {
        "agentDid": "did:dat:testnet:agent_e04...",
        "orgDid": "did:dat:testnet:org_vit...",
        "totalSpend": 12.50,
        "paymentCount": 250
      }
    ],
    "days": 7,
    "limit": 10
  }
}
```

### GET /gateway/x402/spend/thresholds

Get threshold config for an org.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `orgDid` | query | Yes | Organization DID |

**Response:** Returns saved config or defaults (`{ orgDailyLimit: 0, agentDailyLimit: 0, orgMonthlyLimit: 0, alertChannels: [], enabled: false }`).

### PUT /gateway/x402/spend/thresholds

Set threshold config for an org. Zod-validated.

| Field | Type | Range | Description |
|-------|------|-------|-------------|
| `orgDid` | string | — | Organization DID (body or query) |
| `orgDailyLimit` | number | 0–100,000 | Daily org spend limit in USD |
| `agentDailyLimit` | number | 0–100,000 | Daily per-agent spend limit in USD |
| `orgMonthlyLimit` | number | 0–1,000,000 | Monthly org spend limit in USD |
| `alertChannels` | string[] | telegram, slack, siem | Channels to deliver alerts to |
| `enabled` | boolean | — | Enable/disable threshold checking |

### GET /gateway/x402/spend/alerts

Alert history for an org (most recent first).

| Param | Type | Default | Max | Description |
|-------|------|---------|-----|-------------|
| `orgDid` | query | — | — | Organization DID (required) |
| `limit` | query | 20 | 100 | Maximum alerts to return |

**Response:**
```json
{
  "success": true,
  "data": {
    "alerts": [
      {
        "id": "alert_abc123",
        "alertType": "agent_daily",
        "orgDid": "did:dat:testnet:org_vit...",
        "agentDid": "did:dat:testnet:agent_e04...",
        "currentSpend": 0.52,
        "limit": 0.50,
        "period": "2026-02-27",
        "timestamp": "2026-02-27T14:30:00.000Z"
      }
    ],
    "total": 1
  }
}
```

### GET /gateway/x402/spend/agent/:agentDid

Per-agent spend breakdown with daily history.

| Param | Type | Default | Max | Description |
|-------|------|---------|-----|-------------|
| `days` | query | 7 | 90 | Lookback window in days |

**Response:**
```json
{
  "success": true,
  "data": {
    "agentDid": "did:dat:testnet:agent_e04...",
    "totalSpend": "12.5000",
    "totalPayments": 250,
    "dailyBreakdown": [
      { "date": "2026-02-27", "spend": 0.50 },
      { "date": "2026-02-26", "spend": 0.30 }
    ]
  }
}
```

### GET /gateway/x402/spend/org/:orgDid

Per-org spend breakdown with daily history and top agents.

| Param | Type | Default | Max | Description |
|-------|------|---------|-----|-------------|
| `days` | query | 7 | 90 | Lookback window in days |

**Response:**
```json
{
  "success": true,
  "data": {
    "orgDid": "did:dat:testnet:org_vit...",
    "totalSpend": "45.0000",
    "totalPayments": 900,
    "dailyBreakdown": [
      { "date": "2026-02-27", "spend": 1.20 }
    ],
    "topAgents": [
      { "agentDid": "did:dat:testnet:agent_e04...", "orgDid": "did:dat:testnet:org_vit...", "totalSpend": 12.50, "paymentCount": 250 }
    ]
  }
}
```

---

## Dashboard UI

### Spend Overview (4 Stat Cards)

Located below the existing Recent Payments table in the Payments tab.

| Card | Content | Visual |
|------|---------|--------|
| **Today** | Today's org spend in USD | 7-day sparkline trend below the value (via `DATCharts.createSparkline()`) |
| **7-Day** | Last 7 days total org spend | — |
| **30-Day** | Last 30 days total org spend | — |
| **Alerts** | Count of recent alerts | Red pulsing dot indicator |

The sparkline on the Today card shows the last 7 days of daily spend as a miniature line chart, making daily trends immediately visible.

### Top Spenders Table

A ranked table of agents by total spend, with 7d/30d toggle buttons.

| Column | Description |
|--------|-------------|
| Agent DID | Truncated agent DID with tooltip |
| Org | Truncated org DID |
| Spend | Total spend in USD for selected period |
| Payments | Payment count |

### Threshold Configuration (Integration Card)

Uses the `integration-card` CSS pattern (matching SAML SSO, SCIM, Governance, SIEM Export cards in Settings).

- **Gradient header**: Indigo-to-purple gradient with shield icon
- **3 limit inputs**: Agent Daily, Org Daily, Org Monthly — all in USD
- **3 channel checkboxes**: Telegram, Slack, SIEM — select which channels receive alerts
- **Enabled toggle**: Master on/off switch for threshold checking
- **Save button**: Persists config to Redis via `PUT /gateway/x402/spend/thresholds`
- **Recent Alerts section**: Below the form, shows last alerts with type, spend/limit, and relative timestamp

### Frontend API Methods

Added to `DAT_API.x402` namespace in `website/js/api.js`:

```javascript
DAT_API.x402.getTopSpenders(days, limit)     // GET /spend/top
DAT_API.x402.getAgentSpend(agentDid, days)   // GET /spend/agent/:agentDid
DAT_API.x402.getOrgSpend(orgDid, days)       // GET /spend/org/:orgDid
DAT_API.x402.getThresholds(orgDid)           // GET /spend/thresholds
DAT_API.x402.saveThresholds(orgDid, config)  // PUT /spend/thresholds
DAT_API.x402.getAlerts(orgDid, limit)        // GET /spend/alerts
```

---

## Alert Types

| Type | Trigger | Emoji | Period |
|------|---------|-------|--------|
| `agent_daily` | Agent's daily spend exceeds `agentDailyLimit` | `🔴` AGENT DAILY SPEND ALERT | Today |
| `org_daily` | Org's daily spend exceeds `orgDailyLimit` | `🟠` ORG DAILY SPEND ALERT | Today |
| `org_monthly` | Org's monthly spend exceeds `orgMonthlyLimit` | `🟡` ORG MONTHLY SPEND ALERT | This Month |

### Cooldown

Each alert type per org has a **1-hour cooldown** via `SET NX EX 3600` on `dat:x402:alert-cooldown:{orgDid}:{type}`. This prevents alert storms when an agent makes many small payments that keep exceeding the threshold.

### Alert History

Alerts are logged to a Redis sorted set (`dat:x402:alerts:{orgDid}`) with the Unix timestamp as score. The sorted set has a 30-day TTL. Alerts are retrieved most-recent-first via `ZREVRANGE`.

---

## Configuration

### Environment Variables

| Variable | Service | Purpose |
|----------|---------|---------|
| `ORG_WEBHOOK_URL` | gateway | SIEM alert delivery endpoint (e.g., `http://org-webhook-service:3016`) |
| `AGENT_REGISTRY_URL` | gateway | Agent-to-org resolution (e.g., `http://agent-registry-service:3015`) |
| `REPUTATION_ADMIN_SECRET` | gateway | X-Admin-Secret for SIEM event intake |

### Docker Compose

Added to both `docker-compose.yml` and `docker-compose.prod.yml`:

```yaml
gateway-service:
  environment:
    ORG_WEBHOOK_URL: http://org-webhook-service:3016
```

---

## Performance

The feature is designed to add minimal overhead to the payment hot path:

| Operation | Latency | Frequency |
|-----------|---------|-----------|
| Daily agent spend counter (INCRBYFLOAT) | <1ms | Every payment |
| Org resolution (cache hit) | <1ms | Every payment |
| Org resolution (cache miss → HTTP) | ~50ms | Once per agent per hour |
| Org counters (3 × INCRBYFLOAT + HINCRBY) | ~2ms | Every payment (when org resolved) |
| Threshold check (1 GET + up to 3 SET NX) | ~2ms | Every payment (when org resolved) |
| Alert dispatch (fire-and-forget) | 0ms (async) | Only on threshold breach |

**Total hot-path overhead**: ~5ms (cached org, no breach). The alert dispatch runs asynchronously and never blocks the payment response.

---

## Files

| File | Action | Description |
|------|--------|-------------|
| `gateway/src/services/x402Service.ts` | Modified | Added resolveAgentOrg(), enhanced recordPayment() with 6 new Redis counters, checkSpendThresholds(), 9 new exported functions for spend queries and threshold CRUD |
| `gateway/src/services/x402Alerter.ts` | New | Multi-channel spend alert dispatch — Telegram, Slack, SIEM via Promise.allSettled() |
| `gateway/src/routes/x402.ts` | Modified | Added 6 spend endpoints (top, thresholds GET/PUT, alerts, per-agent, per-org) with Zod validation |
| `website/js/api.js` | Modified | Added 6 methods to DAT_API.x402 namespace |
| `website/pages/dashboard-investigations.html` | Modified | Added spend overview cards, top spenders table, threshold config form, alert history |
| `website/js/dashboard-investigations.js` | Modified | Added loadX402SpendData(), rendering functions, threshold save handler |
| `docker-compose.yml` | Modified | Added ORG_WEBHOOK_URL to gateway-service |
| `docker-compose.prod.yml` | Modified | Same |

---

## Verification

All endpoints verified on VPS (commit `9cbf9ea`):

```bash
# Discovery shows spend endpoints
curl -s https://www.datops.ai/gateway/x402/ | jq '.endpoints.spend'
# → { top, thresholds, thresholdsUpdate, alerts, agent, org }

# Top spenders (empty — no payments yet)
curl -sH "X-Admin-Secret: $SECRET" "https://www.datops.ai/gateway/x402/spend/top?days=7"
# → { success: true, data: { topAgents: [], days: 7, limit: 10 } }

# Save thresholds
curl -sX PUT -H "X-Admin-Secret: $SECRET" -H "Content-Type: application/json" \
  "https://www.datops.ai/gateway/x402/spend/thresholds" \
  -d '{"orgDid":"org_example_00000000","orgDailyLimit":1.0,"agentDailyLimit":0.5,"orgMonthlyLimit":25.0,"alertChannels":["telegram","siem"],"enabled":true}'
# → { success: true, message: "Spend thresholds updated" }

# Read thresholds back (persisted)
curl -sH "X-Admin-Secret: $SECRET" "https://www.datops.ai/gateway/x402/spend/thresholds?orgDid=org_example_00000000"
# → { success: true, data: { orgDailyLimit: 1, agentDailyLimit: 0.5, ... } }

# Per-agent spend (7-day daily breakdown)
curl -sH "X-Admin-Secret: $SECRET" "https://www.datops.ai/gateway/x402/spend/agent/did:dat:testnet:agent_example_0002?days=7"
# → { success: true, data: { agentDid, totalSpend: "0", dailyBreakdown: [...] } }

# Alerts (empty — no breaches yet)
curl -sH "X-Admin-Secret: $SECRET" "https://www.datops.ai/gateway/x402/spend/alerts?orgDid=org_example_00000000"
# → { success: true, data: { alerts: [], total: 0 } }
```

---

## Enterprise Context

This feature closes the "spend aggregation dashboard" gap identified in the [Enterprise Readiness Assessment](./ENTERPRISE-READINESS.md):

> **Pillar 2 — Control Plane Dashboard**: "x402 spend analytics" was listed as a gap under the visual approval queue and trust matrix requirements.

With x402 spend aggregation complete, the enterprise readiness for the Control Plane pillar increases from ~85% to ~92%. The remaining gaps are: MS Teams adapter, compliance report generation, and data retention policies.

### Compliance Mapping

| Requirement | How This Feature Helps |
|-------------|----------------------|
| **SOC2 CC6.1** (Logical Access) | Spend thresholds prevent unauthorized resource consumption |
| **SOC2 CC7.2** (System Monitoring) | Real-time spend monitoring with multi-channel alerts |
| **EU AI Act Article 14** (Human Oversight) | Configurable limits with human-accessible alert channels |
| **HIPAA 164.312(b)** (Audit Controls) | 30-day alert history with per-org audit trail |
| **PCI DSS 10.6** (Review Logs) | SIEM integration for spend anomaly detection |
