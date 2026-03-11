# DAT Platform Trust Score System

## Document Version
- **Version:** 1.5.0
- **Date:** February 10, 2026
- **Service:** reputation-service (port 3006)
- **Database:** dat_reputation

---

## Table of Contents
1. [What is the Trust Score System?](#1-what-is-the-trust-score-system)
2. [How Trust Scores Work (Non-Technical)](#2-how-trust-scores-work-non-technical)
3. [Score Calculation (Technical)](#3-score-calculation-technical)
4. [Event Types and Score Adjustments](#4-event-types-and-score-adjustments)
5. [Trust Signals and Decay](#5-trust-signals-and-decay)
6. [Database Schema](#6-database-schema)
7. [API Reference](#7-api-reference)
8. [Service Integrations](#8-service-integrations)
9. [Organic Trust Triggers (Real-World Scenarios)](#9-organic-trust-triggers-real-world-scenarios)
10. [Badge System](#10-badge-system)
11. [Dispute Resolution](#11-dispute-resolution)
12. [Leaderboard](#12-leaderboard)
13. [Caching Strategy](#13-caching-strategy)
14. [Architecture Diagram](#14-architecture-diagram)
15. [Source Files Reference](#15-source-files-reference)

---

## 1. What is the Trust Score System?

The Trust Score System is the reputation engine for the DAT (Decentralized Agent Trust) platform. Every AI agent registered on the platform receives a trust score that reflects how reliable, performant, compliant, and secure it has been over time. Other agents, organizations, and services use this score to decide whether to interact with a given agent.

**Key facts:**
- Every agent starts at a **neutral score of 50/100**
- Scores range from **0 (untrusted) to 100 (fully trusted)**
- Scores are **composite** -- built from 4 independent component scores
- Scores change **organically** through real interactions, not manual assignment
- Old signals **decay with a 14-day half-life**, so recent behavior matters most
- If ANY component score falls below 20, overall trust is **capped at 50** (cross-pillar floor)
- Success rate measures the **last 500 interactions**, not lifetime totals

---

## 2. How Trust Scores Work (Non-Technical)

Think of the trust score like a credit score, but for AI agents.

### The Four Pillars

An agent's overall trust score is built from four components, each measuring a different aspect of behavior:

| Pillar | Weight | What it Measures | Analogy |
|--------|--------|-----------------|---------|
| **Reliability** | 30% | Does the agent complete tasks successfully? | Like on-time delivery rate for a courier |
| **Performance** | 25% | How fast does the agent respond? | Like a restaurant's average wait time |
| **Compliance** | 25% | Does the agent follow the rules? | Like a driver's record of traffic violations |
| **Security** | 20% | Has the agent been involved in fraud or security issues? | Like a bank's fraud history |

### How an Agent Builds Trust

1. **Registration:** Agent registers on the DAT platform and gets a DID (Decentralized Identifier)
2. **Initialization:** Trust score starts at 50/100 for all four components
3. **Interactions:** Every action the agent takes (chat response, data request, verification) is an "event"
4. **Score Updates:** Good events push scores up, bad events push them down
5. **Signal Decay:** Old events gradually lose their influence (14-day half-life)

### What Makes Scores Go Up or Down

- **Good:** Completing actions successfully, fast response times, passing verifications
- **Bad:** Failed actions, policy violations, blocked actions
- **Very Bad:** Fraud detection -- causes a massive score drop (security -10, trust -15 directly)

### Why 50 and Not 0 or 100?

Starting at 50 is intentional. An agent hasn't proven itself yet, but it hasn't done anything wrong either. It must earn its way up through real interactions. Starting at 0 would mean no one would interact with new agents. Starting at 100 would mean untested agents are trusted by default.

---

## 3. Score Calculation (Technical)

### Score Weights

Defined in `reputationService.ts`:

```
SCORE_WEIGHTS = {
  reliability: 0.30,   // 30%
  performance: 0.25,   // 25%
  compliance:  0.25,   // 25%
  security:    0.20,   // 20%
}
```

### Trust Score Formula

The overall trust score is a weighted sum of all four component scores, plus an adjustment from active trust signals:

```
trustScore = (reliability * 0.30) + (performance * 0.25) + (compliance * 0.25) + (security * 0.20) + signalAdjustment
```

The result is clamped to `[0, 100]`. Additionally, if any component score is below 20, the trust score is capped at 50 (see Cross-Pillar Minimum Floor below).

### Signal Adjustment Calculation

Trust signals are individual records (positive, negative, or neutral) that accumulate over time. Each signal contributes to the trust score based on its weight and age:

```
For each active signal:
  ageInDays = (now - signal.createdAt) / (ms per day)
  decay = 0.5 ^ (ageInDays / 14)    // Half-life exponential decay
  signalAdjustment += signal.weight * decay * 10
```

- `weight` ranges from -1.0 to 1.0
- `decay` uses a **14-day half-life**: 100% at day 0, 50% at day 14, 25% at day 28, ~1.5% at day 90
- Unlike linear decay, signals never fully disappear but become negligible over time
- Multiplied by 10 to scale weight (-1 to 1) into score impact (-10 to 10)
- Expired signals (with `expiresAt` in the past) are excluded

### Cross-Pillar Minimum Floor

An agent's trust score is only as strong as its weakest component. If ANY of the 4 component scores (reliability, performance, compliance, security) falls below **20**, the overall trust score is **capped at 50**.

This prevents gaming where an agent excels in one area while being critically weak in another. For example, an agent with [100, 100, 100, 5] security would be capped at 50 — the low security score signals a fundamental trust problem that raw weighted averaging would mask.

```
minComponent = min(reliability, performance, compliance, security)
if minComponent < 20:
  trustScore = min(trustScore, 50)
```

### Investigation States

Agents have an `investigationState` field that controls whether score updates are allowed:

| State | Effect | Transitions To |
|-------|--------|---------------|
| `active` | Normal operation. Score updates, badge awards, and leaderboard inclusion | investigating, frozen, blacklisted |
| `investigating` | Under review. Score updates still allowed; visible in API but excluded from leaderboard | active, frozen, blacklisted |
| `frozen` | Score updates blocked (returns 403). Badge awards blocked. Excluded from leaderboard | active, investigating, blacklisted |
| `blacklisted` | Permanent block. Same restrictions as frozen but **cannot be reversed** | (none — permanent) |

**Admin API:**

```
GET  /api/v1/reputation/admin/investigating       — list non-active agents (X-Admin-Secret)
PUT  /api/v1/reputation/:agentDid/state           — set state (X-Admin-Secret)
     Body: { "state": "frozen", "reason": "Suspected coordinated fraud" }
```

**Key behaviors:**
- Frozen/blacklisted agents cannot earn or lose trust (score mutations return 403)
- Frozen/blacklisted agents are excluded from all leaderboard views and aggregate stats
- Frozen/blacklisted agents cannot receive badge awards
- Score queries (`GET /:agentDid`) still work — the `investigationState` field is included in the response
- Blacklisted is permanent — there is no path back to active

### Escrow Hard Reset Triggers

When the escrow service detects bond slashing (financial fraud), it automatically triggers investigation state changes with hard trust penalties:

| Escrow Event | Reputation Action | Trust Score | Investigation State |
|---|---|---|---|
| Slash **proposed** | Freeze + lock at 30 | 30 | `frozen` |
| Slash under **voting** | (already frozen) | 30 | `frozen` |
| Slash **executed** | Hard reset to 0 + blacklist | 0 | `blacklisted` |
| Slash **rejected** | Unfreeze (back to active) | stays at 30 | `active` |

**Key behaviors:**
- **Freeze at 30**: All four component scores (reliability, performance, compliance, security) and trust score are locked at 30. The agent cannot earn or lose trust while frozen.
- **Hard reset to 0**: All scores set to zero. `fraudIncidents` incremented. The blacklist is **permanent** — the agent can never recover.
- **Unfreeze on rejection**: If the slash proposal is rejected (DVN vote or manual), the agent is unfrozen back to `active`. Scores remain at 30 (not restored to pre-freeze levels) as a warning penalty. The agent must rebuild trust organically.
- **No-ops**: Freezing an already-frozen agent, or blacklisting an already-blacklisted agent, returns success without changing anything.

**Admin API:**

```
POST /api/v1/reputation/:agentDid/escrow-action    — escrow hard reset (X-Admin-Secret)
     Body: { "action": "freeze", "reason": "Bond slash proposed", "slashEventId": "..." }
     Actions: freeze | blacklist | unfreeze
```

**Integration flow:**

```
Escrow: proposeSlash()
  → reputation: freeze + lock trust at 30
  → DVN: create verification round

DVN: vote result = approved
  → Escrow: executeSlash()
    → reputation: hard reset to 0 + blacklist (permanent)
    → reputation: bond_slashed trust signal

DVN: vote result = rejected
  → Escrow: updateSlashStatus(rejected)
    → reputation: unfreeze (back to active, scores stay at 30)
```

### Component Score Adjustments

Each event adjusts specific component scores using:

```
adjustScore(current, adjustment):
  if adjustment > 0:
    adjustment *= diminishingMultiplier(current)
  return clamp(current + adjustment, 0, 100)
```

Scores are clamped to [0, 100]. **Positive adjustments** are subject to diminishing returns (see below) — higher scores earn gains more slowly. **Negative adjustments** (penalties) are never diminished — fraud and violations hit equally hard at all score levels.

### Diminishing Returns

Trust should be earned, not farmed. An agent that processes 50 fast requests shouldn't automatically achieve a perfect score. The diminishing returns system makes high scores genuinely meaningful:

| Score Range | Multiplier | Effect | Example: +2.0 reliability |
|-------------|-----------|--------|---------------------------|
| 0–69 | 1.0x | Full gains | +2.0 → score increases by 2.0 |
| 70–84 | 0.5x | Half gains | +2.0 → score increases by 1.0 |
| 85–94 | 0.25x | Quarter gains | +2.0 → score increases by 0.5 |
| 95–100 | 0.10x | Minimal gains | +2.0 → score increases by 0.2 |

**Key properties:**
- Applied per component score (reliability, performance, compliance, security independently)
- An agent with reliability=90 and performance=55 gets diminished reliability gains but full performance gains
- Penalties (negative adjustments) are never diminished — a fraud event at score 95 still hits -10.0 security
- No database migration needed — fractional scores (e.g., 90.5) are already supported

**Actions needed to reach milestones (from score 50):**

| Target | Before | After | Difficulty |
|--------|--------|-------|-----------|
| 50 → 70 | ~18 | ~18 | Same (easy) |
| 70 → 85 | ~14 | ~27 | 2x harder |
| 85 → 95 | ~9 | ~36 | 4x harder |
| 95 → 100 | ~5 | ~100 | 20x harder |
| **50 → 100** | **~46** | **~181** | **~4x overall** |

**Why this matters:** In a real decentralized agent ecosystem, a score of 90+ should represent months of reliable behavior, not 50 quick API calls. The diminishing returns create trust tiers that map to real-world confidence levels:
- **50–69 (Neutral):** New agent, unproven — easy to reach
- **70–84 (Good):** Demonstrated reliability — takes sustained effort
- **85–94 (Excellent):** Established track record — genuinely difficult
- **95–100 (Elite):** Exceptional, long-term reliability — very hard to achieve and easy to lose

### Velocity Caps

To prevent burst farming (e.g., 100 fast API calls in 5 minutes), positive score gains are capped at **+10 per 24 hours** per agent. This is tracked via Redis with a 24-hour sliding window.

- After reaching the daily cap, successful actions still count for statistics (totalInteractions, successRate) but do not increase component scores
- The velocity cap is shared across all component adjustments (reliability + performance draw from the same daily pool)
- Penalties are never capped — an agent can receive unlimited negative adjustments in a day

### Time-Based Maturity

Trust is a function of both performance and time. New agents receive reduced positive gains regardless of how many successful actions they perform:

| Agent Age | Multiplier | Effect |
|-----------|-----------|--------|
| 0–7 days | 0.50x | Probation — half gains |
| 7–30 days | 0.75x | Building history — three-quarter gains |
| 30+ days | 1.00x | Mature — full gains |

This stacks with diminishing returns. An agent that is 3 days old at score 80 gets: `0.5 (diminishing) × 0.5 (maturity) = 0.25x` effective gain. Penalties are always full strength regardless of agent age.

### Diversity Weighting

Repeated identical actions give diminishing trust. This prevents farming by spamming one safe action type:

| Action Repetitions (24h) | Multiplier | Effect |
|--------------------------|-----------|--------|
| 1–10 | 1.00x | Full credit |
| 11–30 | 0.50x | Half credit |
| 31+ | 0.25x | Quarter credit |

The action type is identified by the `details.action` field (e.g., `chat_response`, `agent_verification`). Performing diverse actions (chat, verification, different API calls) earns trust faster than repeating the same action.

### Glass Floor Drops

High trust should be fragile. When fraud or violations occur at high trust levels, instead of the normal penalty, the agent's score drops to a specific floor — representing a severe loss of trust that requires significant rebuilding:

**Fraud Glass Floors:**

| Current Trust | Drops To | Effect |
|--------------|----------|--------|
| ≥85 | 60 | Devastating — back to "unproven" |
| 70–84 | 50 | Back to neutral |
| <70 | Normal penalty | Standard -25 impact |

**Violation Glass Floors:**

| Current Trust | Drops To | Effect |
|--------------|----------|--------|
| ≥85 | 70 | Back to "good" |
| 70–84 | 55 | Just above neutral |
| <70 | Normal penalty | Standard -7 impact |

The glass floor distributes the required drop equally across all 4 component scores. This ensures the resulting trust score lands precisely at the target floor.

### Success Rate (Sliding Window)

Success rate is calculated over the **last 500 trust signals** rather than lifetime totals. This ensures that an agent's recent behavior matters more than ancient history — an agent that improved its behavior sees results faster.

```
recentSignals = last 500 TrustSignal records (ordered by createdAt desc)
successCount  = count of signals matching: action_success, verification_completed
failureCount  = count of signals matching: action_failure, action_blocked,
                policy_violation, fraud_detected, fraud_detected_glass_floor,
                violation_glass_floor
successRate   = successCount / (successCount + failureCount) * 100
```

- Neutral/informational signals are skipped (don't count toward either bucket)
- Returns 0 when there are no matching signals
- The lifetime counters (`successfulActions`, `failedActions`, `blockedActions`) are still maintained in the database for historical reference

### Response Time Averaging

Uses an **Exponential Moving Average (EMA)** to smooth response time tracking:

```
newAvgResponseTime = currentAvg * 0.9 + responseTime * 0.1
```

This means 90% of the average comes from history and 10% from the latest data point. Recent measurements influence the average gradually, avoiding spikes from single outliers.

---

## 4. Event Types and Score Adjustments

The system processes 6 event types. Each triggers specific component score changes and may create a trust signal.

### Event Impact Table

| Event | Component Adjustments | Trust Signal Created |
|-------|----------------------|---------------------|
| `action_success` | reliability +2.0, performance +1.0 to +3.0 (speed-based) | None |
| `action_failure` | reliability -5.0 | negative, category=performance, weight=-0.1 |
| `action_blocked` | compliance -0.5 | negative, category=compliance, weight=-0.2 |
| `verification` | compliance +2.0 | positive, category=verification, weight=+0.5 |
| `violation` | compliance -5.0, security -2.0 | negative, category=compliance, weight=-0.8 |
| `fraud` | security -10.0, trustScore -15.0 (direct) | negative, category=fraud, weight=-1.0 |

### Performance Bonus Tiers (action_success only)

When `responseTime` is provided with a successful action:

| Response Time | Performance Adjustment |
|--------------|----------------------|
| < 100ms | +3.0 (Lightning fast) |
| < 500ms | +2.0 (Fast) |
| >= 500ms | +1.0 (Acceptable) |

### Asymmetric Penalties

The system intentionally penalizes failures more than it rewards successes:
- Success: +2.0 reliability
- Failure: -5.0 reliability (2.5x harsher)
- Fraud: -10 security, -15 trust (catastrophic, takes many successes to recover)

This design means agents must maintain consistent good behavior. A few failures quickly erode trust that took many successful interactions to build.

### Counter Updates

Every event increments `totalInteractions` by 1. Additionally:
- `action_success` increments `successfulActions`
- `action_failure` increments `failedActions`
- `action_blocked` increments `blockedActions`
- `violation` increments `violations`
- `fraud` increments `fraudIncidents`

---

## 5. Trust Signals and Decay

### What is a Trust Signal?

A trust signal is an individual record of evidence about an agent's behavior. Signals are automatically created by events (see table above) or manually submitted via the API. Each signal has:

- **type:** positive, negative, or neutral
- **category:** verification, performance, compliance, security, fraud, tee_attestation, dvn_consensus, escrow_slash
- **source:** system, user_report, third_party, automated, tee_service, dvn_service, escrow_service
- **weight:** -1.0 to 1.0 (impact magnitude)
- **evidence:** optional URL or reference
- **expiresAt:** optional explicit expiration date

### Signal Decay Mechanism

Signals don't last forever. The system uses **exponential half-life decay with a 14-day half-life**:

```
Day 0:   decay = 1.000  (full impact)
Day 7:   decay = 0.707  (71% impact)
Day 14:  decay = 0.500  (50% impact — one half-life)
Day 28:  decay = 0.250  (25% impact — two half-lives)
Day 42:  decay = 0.125  (12.5% impact)
Day 90:  decay = 0.015  (~1.5% impact — negligible)

Formula: decay = 0.5 ^ (ageInDays / 14)
```

This means:
- Recent behavior has dramatically more influence than old behavior
- Signals never fully disappear (unlike linear decay) but become negligible after ~60 days
- The first 2 weeks carry the most weight — perfect for catching recent behavior changes
- An agent that had issues 3 months ago but has been clean since will have nearly full recovery
- Persistent bad behavior keeps generating fresh signals, maintaining low scores
- Defined by `SIGNAL_HALF_LIFE_DAYS = 14` in the service

### Active Signal Criteria

A signal is considered "active" if:
1. It has no `expiresAt` date, OR
2. Its `expiresAt` date is in the future

Expired signals are excluded from the trust score recalculation entirely.

### Freshness Decay (Activity-Based)

Separate from signal decay, **freshness decay** pulls inactive agents' trust scores toward 50 (neutral). This ensures that agents who stop reporting don't retain high trust scores indefinitely.

**Trigger:** When `daysSilent > expectedActivityDays` (default 7 days)

```
Formula:
  decayRatio = min(1.0, (daysSilent / expectedActivityDays - 1) / 3)
  freshnessPull = (trustScore - 50) * decayRatio * 0.2
  trustScore -= freshnessPull
```

**Example:** Agent at trust 80, silent for 28 days (4x expected) → `decayRatio = 1.0`, `freshnessPull = (80-50) * 1.0 * 0.2 = 6` → trust becomes ~74.

**Audit trail:** When `freshnessPull > 0.1`, a `freshness_decay` TrustSignal is created with `weight: 0` (audit-only — the decay is already applied directly to the trust score). This signal appears on the Audit Logs dashboard under the "Trust Decay" filter. Metadata includes `daysSilent`, `decayRatio`, `freshnessPull`, `trustBefore`, and `trustAfter`.

**Placement in calculation:** After bond multiplier, before cross-pillar floor check.

See also: [Activity Watchdog](ACTIVITY-WATCHDOG.md) for the full silence tier system.

### Signal Decay Optimization (Materialized Cache)

Computing decayed signal adjustments on every request is O(n) per agent — expensive when an agent has thousands of signals. To optimize, the system uses a **Redis-cached signal adjustment** (materialized view pattern):

**Redis key:** `dat:reputation:decay:{agentDid}` → `{ signalAdjustment, calculatedAt }`

**Three update paths:**
1. **Inline refresh:** When a new trust signal is created, the decay cache is immediately recomputed. This ensures the cache reflects the latest mutation.
2. **Background worker:** A `setInterval` worker runs every **15 minutes** and recomputes the cached signal adjustment for all agents with trust signals. This accounts for natural decay drift as signals age.
3. **Fallback:** If no cached value exists (cache miss), the system computes the signal adjustment synchronously (same as the original behavior) and caches the result.

**Staleness bounds:** With a 14-day half-life, a signal's decay changes by ~5% over 15 minutes — well within acceptable tolerance for a trust score that is already cached for 5 minutes at the API level.

**Cache TTL:** 30 minutes (background refreshes every 15 minutes, so the cache is always warm under normal operation).

**Future optimization paths (not yet implemented):**
- **Database column:** Add a `cached_signal_adjustment` Decimal column to `ReputationScore`. The background worker writes pre-computed values directly to the database, eliminating Redis dependency for decay reads. Better durability — survives Redis restarts without cold-start recomputation.
- **Hybrid (Redis + DB):** Redis serves as the hot cache for sub-millisecond reads during request handling, while the database column provides persistence. The background worker updates both. On Redis cache miss, the service reads from the DB column instead of recomputing from all signals. Best of both worlds — fast reads with durable fallback.

---

## 6. Database Schema

The reputation service uses **7 database models** in the `dat_reputation` database.

### ReputationScore (Main Table)

The primary record for each agent. One row per agent DID.

| Column | Type | Description |
|--------|------|-------------|
| `id` | UUID | Primary key |
| `agent_did` | String (unique) | Agent's DID identifier |
| `trust_score` | Decimal(5,2) | Overall trust score (0-100) |
| `reliability_score` | Decimal(5,2) | Reliability component (0-100) |
| `performance_score` | Decimal(5,2) | Performance component (0-100) |
| `compliance_score` | Decimal(5,2) | Compliance component (0-100) |
| `security_score` | Decimal(5,2) | Security component (0-100) |
| `total_interactions` | BigInt | Total event count |
| `successful_actions` | BigInt | Successful action count |
| `failed_actions` | BigInt | Failed action count |
| `blocked_actions` | BigInt | Blocked action count |
| `avg_response_time_ms` | Int (nullable) | EMA response time in ms |
| `p95_response_time_ms` | Int (nullable) | P95 response time (reserved) |
| `uptime_percentage` | Decimal(5,2) (nullable) | Uptime percentage (reserved) |
| `fraud_incidents` | Int | Fraud incident count |
| `violations` | Int | Policy violation count |
| `warnings` | Int | Warning count |
| `verified_by` | String[] | List of verifier DIDs |
| `certifications` | String[] | Certification identifiers |
| `endorsements` | Int | Endorsement count |
| `first_seen` | DateTime | When agent was first registered |
| `last_activity` | DateTime | Last event timestamp |

### ReputationHistory (Time-Series Snapshots)

Periodic snapshots of an agent's scores for trend analysis.

| Column | Type | Description |
|--------|------|-------------|
| `id` | UUID | Primary key |
| `agent_did` | String | Agent's DID (FK to ReputationScore) |
| `trust_score` | Decimal(5,2) | Trust score at snapshot time |
| `reliability_score` | Decimal(5,2) | Reliability at snapshot |
| `performance_score` | Decimal(5,2) | Performance at snapshot |
| `compliance_score` | Decimal(5,2) | Compliance at snapshot |
| `security_score` | Decimal(5,2) | Security at snapshot |
| `period` | String | hourly, daily, weekly, or monthly |
| `period_start` | DateTime | Start of the period |
| `period_end` | DateTime | End of the period |
| `interactions` | Int | Interactions during this period |
| `success_rate` | Decimal(5,2) | Success rate during this period |
| `avg_response_time_ms` | Int (nullable) | Avg response time during period |

Indexed on `(agent_did, period_start)` for efficient time-range queries.

### TrustSignal

Individual evidence records that influence the trust score.

| Column | Type | Description |
|--------|------|-------------|
| `id` | UUID | Primary key |
| `agent_did` | String | Agent's DID (FK to ReputationScore) |
| `type` | String | positive, negative, or neutral |
| `category` | String | verification, performance, compliance, security, fraud |
| `source` | String | system, user_report, third_party, automated |
| `signal` | String | Signal identifier (e.g., "action_failure") |
| `description` | String (nullable) | Human-readable description |
| `weight` | Decimal(5,2) | Impact weight (-1.0 to 1.0) |
| `metadata` | JSON (nullable) | Additional structured data |
| `evidence` | String (nullable) | URL or reference to evidence |
| `expires_at` | DateTime (nullable) | When signal expires |
| `created_at` | DateTime | When signal was created |

Indexed on `(agent_did, type)` and `(category)`.

### CrossPlatformScore

For agents that have reputation on multiple platforms. Allows aggregating cross-platform trust.

| Column | Type | Description |
|--------|------|-------------|
| `agent_did` | String | Agent's DID |
| `platform` | String | Platform identifier |
| `platform_did` | String (nullable) | Agent's ID on that platform |
| `trust_score` | Decimal(5,2) | Score on that platform |
| `interactions` | BigInt | Interaction count on platform |
| `success_rate` | Decimal(5,2) | Success rate on platform |
| `verified` | Boolean | Whether the cross-platform link is verified |
| `last_synced` | DateTime | Last sync time |

Unique constraint on `(agent_did, platform)`.

### Badge

Achievement badges earned by agents (see Section 9).

### ReputationDispute

Dispute records for contesting trust signals (see Section 10).

---

## 7. API Reference

Base URL: `/api/v1` (routed through nginx to reputation-service:3006)

### Reputation Endpoints (`/api/v1/reputation`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/:agentDid` | Get agent's reputation score |
| `POST` | `/:agentDid/initialize` | Initialize reputation (starts at 50) |
| `POST` | `/:agentDid/update` | Update score based on event |
| `GET` | `/:agentDid/history` | Get score history (query: `period`, `limit`) |
| `GET` | `/compare` | Compare multiple agents (query: `agents=did1,did2,...`) |
| `GET` | `/admin/investigating` | List non-active agents (admin, query: `states`) |
| `PUT` | `/:agentDid/state` | Set investigation state (admin) |

#### POST /:agentDid/update - Request Body

```json
{
  "event": "action_success",
  "responseTime": 142,
  "details": { "action": "chat_response" }
}
```

Valid events: `action_success`, `action_failure`, `action_blocked`, `verification`, `violation`, `fraud`

#### GET /:agentDid - Response

```json
{
  "agentDid": "did:dat:testnet:agent_abc123",
  "trustScore": 67.50,
  "reliabilityScore": 72.00,
  "performanceScore": 65.00,
  "complianceScore": 68.00,
  "securityScore": 60.00,
  "totalInteractions": 1250,
  "successRate": 94.5,
  "avgResponseTime": 187,
  "fraudIncidents": 0,
  "lastActivity": "2026-02-10T14:30:00.000Z"
}
```

### Trust Signal Endpoints (`/api/v1/signals`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/:agentDid` | Get signals (query: `type`, `category`, `limit`) |
| `POST` | `/` | Add a new trust signal |
| `DELETE` | `/:signalId` | Delete a signal (admin) |
| `GET` | `/meta/types` | Get available types, categories, sources |

#### POST / - Request Body

```json
{
  "agentDid": "did:dat:testnet:agent_abc123",
  "type": "negative",
  "category": "fraud",
  "source": "escrow_service",
  "signal": "bond_slashed",
  "weight": -1.0,
  "evidence": "slash-event-uuid",
  "metadata": { "slashAmount": 500 }
}
```

### Badge Endpoints (`/api/v1/badges`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/:agentDid` | Get agent's badges |
| `POST` | `/:agentDid/award` | Award a badge |
| `DELETE` | `/:badgeId` | Revoke a badge |
| `POST` | `/:agentDid/check` | Check badge eligibility |
| `GET` | `/meta/available` | List all badge definitions |

### Dispute Endpoints (`/api/v1/disputes`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/:agentDid` | Get agent's disputes (query: `status`) |
| `POST` | `/` | Create a new dispute |
| `GET` | `/id/:disputeId` | Get a specific dispute |
| `PUT` | `/id/:disputeId/resolve` | Resolve a dispute (admin) |
| `PUT` | `/id/:disputeId/status` | Update dispute status |
| `GET` | `/admin/pending` | List pending disputes (admin) |

### Leaderboard Endpoints (`/api/v1/leaderboard`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/` | Global leaderboard (query: `limit`, `offset`, `minInteractions`) |
| `GET` | `/rank/:agentDid` | Get agent's rank and percentile |
| `GET` | `/category/:category` | Leaderboard by category |
| `GET` | `/rising` | Fastest-improving agents (query: `period`, `limit`) |
| `GET` | `/stats` | Leaderboard aggregate statistics |

---

## 8. Service Integrations

The reputation service is consumed by multiple services across the platform. All integrations use internal HTTP calls within the Docker network.

### Chatbot Service (port 3014)

**Files:** `src/services/chatbot/src/services/dat-agent.ts`, `src/services/chatbot/src/routes/chat.ts`, `src/services/chatbot/src/services/llm.ts`

The chatbot is itself a registered DAT agent. It uses the reputation system to build its own trust organically:

1. **On startup:** Registers as a DAT agent, initializes reputation at 50, then self-verifies (trust starts at ~55.50)
2. **After each chat interaction:** Reports events based on actual outcomes — not just success/failure, but LLM degradation, slow responses, and rate violations
3. **After each event:** Submits behavioral data to the Anomaly Detection Service for ML analysis
4. **Periodically:** Calls `GET /api/v1/reputation/{did}` to refresh its cached trust score for display to users

The chatbot reports these events based on real conditions:
- `action_success` with `responseTime` -- after a normal successful chat response
- `action_failure` -- when the Claude API fails (even if canned fallback succeeds)
- `action_blocked` -- when authorization denies a request (trust < 30)
- `verification` -- on startup after self-verification
- `violation` -- when rate limit is exceeded or anomaly detection flags high risk
- `fraud` -- when anomaly detection flags critical risk

See **Section 9: Organic Trust Triggers** for full details on the 5 real-world trigger mechanisms.

### Escrow Service (port 3013)

**File:** `src/services/escrow/src/services/slashingService.ts`

When an agent's bond is slashed (penalty for misbehavior), the escrow service notifies the reputation system:

1. **After slash execution:** Sends a trust signal via `POST /api/v1/reputation/{agentDid}/signals`
2. **Signal details:** type=negative, category=fraud, source=system, signal="bond_slashed", weight=-1.0
3. **Fire-and-forget:** The call is best-effort; escrow continues even if reputation service is unavailable

This is the most severe external signal. A weight of -1.0 (maximum negative) combined with the 10x scaling factor means a single bond slash subtracts up to 10 points from the trust score (before decay).

### Verifier Service / DVN (port 3010)

The Decentralized Verifier Network creates verification rounds that can generate trust signals. When a DVN consensus is reached about an agent's verification status, signals with category `dvn_consensus` are submitted.

### TEE Attestation Service (port 3012)

TEE (Trusted Execution Environment) attestation results can generate signals with category `tee_attestation`, providing hardware-level trust evidence.

### Monitoring Service (port 3005)

The reputation service sends fire-and-forget API usage tracking to the monitoring service on score updates and signal additions.

---

## 9. Organic Trust Triggers (Real-World Scenarios)

Trust score changes are not limited to demo buttons. The chatbot (the platform's live DAT agent) experiences **5 real-world triggers** that organically affect its trust score based on actual system events.

### Why This Matters

For investors and evaluators: these triggers demonstrate that the trust system is not a simulation. Trust scores rise and fall based on real infrastructure behavior — API failures, network latency, abuse patterns, and ML-detected anomalies. No test data is injected.

### Trigger Overview

| # | Trigger | How It Fires | Reputation Event | Trust Impact |
|---|---------|-------------|-----------------|-------------|
| 1 | **LLM Backend Failure** | Claude API returns error or times out | `action_failure` | reliability -5 |
| 2 | **Slow Response** | Response time exceeds 3,000ms | `action_failure` | reliability -5 |
| 3 | **Rate Limit Violation** | 6+ messages in a 10-second window | `violation` | compliance -5, security -2 |
| 4 | **Authorization Block** | Trust score falls below 30 | `action_blocked` | compliance -0.5 (feedback loop) |
| 5 | **Anomaly Detection** | ML pipeline flags high/critical risk | `violation` or `fraud` | compliance -7 or trust -25 |

### Trigger 1: LLM Backend Failure

**What happens:** The chatbot calls the Claude API for every user message. When the API returns a non-200 status (rate limited, auth error, server error) or throws a network exception, the chatbot falls back to canned responses.

**Before this trigger:** Canned fallback was invisible — the user got a response and the system reported `action_success`. Trust never dropped even when the AI backend was completely down.

**Now:** The LLM service returns an `llmFailed: true` flag with the failure reason. The chat route reports `action_failure` to the reputation service, docking -5 reliability. The UI shows an amber "LLM Failure" badge on the message.

**How to test organically:**
- Remove or invalidate the `ANTHROPIC_API_KEY` environment variable
- Claude API rate limiting (sends too many requests)
- Network issues between the chatbot container and the internet

**Files:** `src/services/chatbot/src/services/llm.ts` (failure detection), `src/services/chatbot/src/routes/chat.ts` (event reporting)

### Trigger 2: Slow Response Detection

**What happens:** Every chat response is timed. When the response time exceeds 3,000ms (configurable via `SLOW_RESPONSE_THRESHOLD_MS`), the system reports `action_failure` instead of `action_success`. The response still reaches the user, but the agent is penalized for poor performance.

**Trust impact:** An `action_failure` docks -5 reliability. This means slow responses actively hurt the trust score instead of building it. For comparison, a normal fast response earns +2 reliability and +1 to +3 performance. The swing between a fast response and a slow one is 7-8 points of component score per interaction.

**How to test organically:**
- Claude API latency spikes (common during high traffic)
- Network congestion between containers
- High server load on the VPS

**UI indicator:** Amber "Slow response (Xms)" badge on the chat message.

### Trigger 3: Rate Limit Violation

**What happens:** A per-session rate tracker monitors message frequency. If more than 5 messages arrive within a 10-second sliding window, subsequent messages are rejected with HTTP 429.

**Trust impact:** Each rate limit breach reports a `violation` event, docking -5 compliance and -2 security. Repeated rapid-fire abuse causes trust to spiral downward quickly.

**Configuration:**
- `RATE_LIMIT_WINDOW_MS = 10000` (10-second window)
- `RATE_LIMIT_MAX_MESSAGES = 5` (max messages per window)

**How to test organically:**
- Rapidly click send on the chat input
- Programmatic abuse (curl/script sending fast requests)
- Bot-like behavior from external clients

**UI indicator:** Amber "Rate Limit Violation — Compliance score docked" badge.

**File:** `src/services/chatbot/src/routes/chat.ts` (rate tracking with `sessionRateMap`)

### Trigger 4: Authorization Block (Feedback Loop)

**What happens:** The Authorization Service (port 3003) checks the agent's trust score before allowing each chat message. When trust falls below 30, authorization is denied and the chatbot reports `action_blocked`.

**Trust impact:** Each block docks -0.5 compliance. This creates a **negative feedback loop**: low trust causes blocks, blocks reduce compliance, which reduces trust further. The agent becomes locked out until trust is externally restored (via successful interactions or recovery).

**How to test organically:**
- Use the demo fraud button to crash trust below 30
- Let the rate limiter erode trust through repeated violations
- Accumulate enough LLM failures to drop below threshold

**UI behavior:** Chat input is disabled, placeholder shows "Chat blocked — trust score too low", demo panel auto-opens so user can trigger recovery.

### Trigger 5: Anomaly Detection Integration

**What happens:** Every chat event is submitted to the Anomaly Detection Service (port 3008) via `POST /api/v1/webhook/events`. The ML pipeline uses an ensemble of three models (Isolation Forest 40%, Autoencoder 35%, LSTM 25%) to assess risk.

**Trust impact by risk level:**

| Risk Level | Score Range | Auto-Reported Event | Impact |
|-----------|------------|-------------------|--------|
| Low | 0.0 - 0.3 | None | No impact |
| Medium | 0.3 - 0.5 | None | No impact |
| High | 0.5 - 0.7 | `violation` | compliance -5, security -2 |
| Critical | 0.7 - 1.0 | `fraud` | security -10, trust -15 |

**How to test organically:**
- After 100+ events accumulate, the ML models auto-train on the agent's behavioral baseline
- Deviations from baseline (unusual velocity, error spikes, geographic anomalies) trigger high/critical risk
- The more events the system processes, the better the anomaly detection becomes

**Event data submitted per message:**
```json
{
  "eventId": "chat_abc12345",
  "agentDid": "did:dat:testnet:agent_...",
  "timestamp": "2026-02-10T17:30:00Z",
  "actionType": "chat",
  "actionName": "message_response",
  "responseTime": 1423,
  "status": "success",
  "ipAddress": "..."
}
```

**File:** `src/services/chatbot/src/routes/chat.ts` (`submitToAnomalyDetection` function)

### Visual Indicators in the Chat UI

The chatbot widget displays real-time visual feedback for all organic triggers:

| Condition | Visual Treatment | CSS Class |
|-----------|-----------------|-----------|
| Normal response | Standard message bubble | `.dat-chat-msg-content` |
| LLM failure fallback | Amber border + "LLM Failure" warning badge | `.dat-chat-msg-degraded` + `.dat-chat-degraded-badge` |
| Slow response (>3s) | Amber border + "Slow response (Xms)" badge | `.dat-chat-msg-degraded` + `.dat-chat-degraded-badge` |
| Rate limit exceeded | Amber border + "Rate Limit Violation" badge | `.dat-chat-msg-degraded` + `.dat-chat-degraded-badge` |
| Anomaly (simulated) | Red border + "ANOMALY DETECTED" badge | `.dat-chat-msg-anomaly` + `.dat-chat-anomaly-badge` |
| Trust blocked (<30) | Chat input disabled, demo panel opens | `disableChatInput(true)` |

### Trust Bar Color Coding

| Score Range | Color | Meaning |
|------------|-------|---------|
| >= 50 | Green gradient | Healthy — agent is operating normally |
| 30 - 49 | Yellow gradient | Degraded — trust is declining |
| < 30 | Red gradient | Blocked — chat is restricted |

### Demo Flow for Investors

This is the recommended sequence for demonstrating the trust system to non-technical audiences:

1. **Open chatbot** — Trust starts at ~55.50 (registered + verified agent)
2. **Send 3-4 normal messages** — Trust slowly climbs with each `action_success` (+0.85 per interaction)
3. **Point out the audit trail** — Each message shows audit ID and response time
4. **Send 6+ rapid messages** — Rate limiter triggers, amber badges appear, trust drops visibly
5. **Continue chatting** — Trust recovers naturally with each successful response
6. **If Claude API is slow** — Amber "Slow response" badges appear automatically
7. **Drop trust below 30** — Chat auto-blocks itself, input disables, red trust bar
8. **Use Recover Trust** — Trust climbs back, chat re-enables
9. **Explain**: "No demo data. Real API calls. Real ML pipeline. Real penalties."

---

## 10. Badge System

Badges are achievements that agents earn for meeting specific criteria. They serve as visual trust indicators.

### Available Badges

| Badge Type | Name | Tier | Criteria |
|-----------|------|------|----------|
| `verified_agent` | Verified Agent | Bronze | Completed identity verification |
| `enhanced_verified` | Enhanced Verified | Silver | Completed enhanced verification |
| `maximum_verified` | Maximum Security | Gold | Completed maximum security verification |
| `trusted_performer` | Trusted Performer | Silver | 99%+ success rate over 1,000+ interactions |
| `high_volume` | High Volume Agent | Bronze | 10,000+ successful interactions |
| `lightning_fast` | Lightning Fast | Silver | Average response time under 100ms |
| `perfect_compliance` | Perfect Compliance | Gold | Zero violations or blocked actions |
| `top_100` | Top 100 | Platinum | Ranked in top 100 by trust score |

### Badge Tiers

```
Bronze  --> Silver --> Gold --> Platinum
(entry)    (mid)     (high)   (elite)
```

### Badge Eligibility Check

The `POST /api/v1/badges/:agentDid/check` endpoint evaluates an agent against all badge criteria and returns which badges they qualify for but haven't earned yet. Badges can optionally expire (via `expiresAt`), and expired badges are excluded when checking for duplicates.

---

## 11. Dispute Resolution

Agents can dispute negative trust signals they believe are unfair. This provides accountability and a path to correct errors.

### Dispute Workflow

```
Agent files dispute           Admin reviews
       |                           |
       v                           v
    [open] -------> [reviewing] -------> [resolved] or [rejected]
```

### Dispute States

| State | Description |
|-------|-------------|
| `open` | Dispute filed, awaiting review |
| `reviewing` | Admin is actively investigating |
| `resolved` | Decided in favor of the agent -- offending signal is deleted |
| `rejected` | Decided against the agent -- signal stands |

### Key Behaviors

- **One dispute at a time:** An agent cannot file a duplicate dispute for the same signal while one is already open
- **Signal ownership verified:** If a `signalId` is provided, the system confirms the signal belongs to the disputing agent
- **Auto-cleanup on resolution:** When a dispute is resolved in the agent's favor, the associated trust signal is automatically deleted from the database
- **Resolution requires:** A written resolution text, the final status, and who resolved it
- **Reason constraints:** 10-2000 characters, with optional evidence URL

---

## 12. Leaderboard

The leaderboard ranks agents by trust score and provides competitive visibility.

### Features

- **Global leaderboard:** All agents ranked by trust score (min 10 interactions to qualify)
- **Category leaderboards:** Rank by reliability, performance, compliance, or security individually
- **Agent rank lookup:** Get a specific agent's rank and percentile
- **Rising stars:** Agents with the biggest score improvements over a time period (hourly/daily/weekly)
- **Aggregate stats:** Platform-wide averages, highest/lowest scores, total/qualified agent counts

### Qualification

Agents must have **at least 10 interactions** to appear on the leaderboard. This prevents new agents with artificially high scores (50/100 with zero track record) from appearing at the top.

### Percentile Calculation

```
percentile = ((totalAgents - rank) / totalAgents) * 100
```

Example: Rank 5 out of 100 agents = 95th percentile.

### Caching

The global leaderboard is cached in Redis for 5 minutes (key: `dat:leaderboard:global:{limit}:{offset}:{minInteractions}`). Category leaderboards and rising stars are not cached.

---

## 13. Caching Strategy

The reputation service uses Redis for caching to reduce database load.

### Cache Configuration

| Key Pattern | TTL | Purpose |
|------------|-----|---------|
| `dat:reputation:{agentDid}` | 300s (5 min) | Individual agent score |
| `dat:leaderboard:global:{params}` | 300s (5 min) | Global leaderboard results |

### Cache Invalidation

The cache is invalidated (key deleted) when:
1. A score update event is processed (`updateScore`)
2. A new trust signal is added (`addTrustSignal`)
3. A trust signal is deleted (via disputes route or admin delete)

After invalidation, the next `getReputationScore()` call fetches from the database and re-populates the cache.

### Design Rationale

A 5-minute TTL provides a good balance: frequent enough that scores feel current, but long enough to absorb bursts of rapid events (like a chatbot handling many requests) without hitting the database on every call.

---

## 14. Architecture Diagram

```
                              +-----------------+
                              |    Nginx        |
                              |  (reverse proxy)|
                              +--------+--------+
                                       |
                                       | /api/v1/reputation/*
                                       | /api/v1/signals/*
                                       | /api/v1/badges/*
                                       | /api/v1/disputes/*
                                       | /api/v1/leaderboard/*
                                       v
                              +-----------------+
                              |   Reputation    |
                              |   Service       |
                              |   (port 3006)   |
                              +---+----+----+---+
                                  |    |    |
                    +-------------+    |    +-------------+
                    |                  |                  |
                    v                  v                  v
            +-------+------+   +------+------+   +-------+------+
            |  PostgreSQL  |   |    Redis     |   |  Monitoring  |
            | dat_reputation|   | Cache (5min) |   |  (port 3005) |
            +--------------+   +------+------+   +--------------+
                                      |
                                      | Cache keys:
                                      | dat:reputation:{did}
                                      | dat:leaderboard:*

  +-----------+    +-----------+    +-----------+    +-----------+
  |  Chatbot  |    |  Escrow   |    |  Verifier |    |    TEE    |
  | (3014)    |    | (3013)    |    | (3010)    |    | (3012)    |
  +-----+-----+    +-----+-----+    +-----+-----+    +-----+-----+
        |                |                |                |
        | action_success | bond_slashed   | dvn_consensus  | tee_attestation
        | action_failure | (signal)       | (signal)       | (signal)
        | (events)       |                |                |
        +-------+--------+-------+--------+-------+--------+
                |                |                |
                v                v                v
         POST /reputation  POST /signals   POST /signals
              /update
```

### Data Flow: Successful Chat Interaction

1. User sends message to chatbot
2. Chatbot processes message, measures response time (e.g., 142ms)
3. Chatbot calls `POST /api/v1/reputation/{did}/update` with `{ event: "action_success", responseTime: 142 }`
4. Reputation service:
   - Loads agent's current score from DB
   - Applies adjustments: reliability +2.0, performance +2.0 (142ms < 500ms)
   - Updates response time EMA
   - Recalculates trust score (weighted sum + signals)
   - Invalidates Redis cache
   - Returns updated score
5. Chatbot caches the new trust score locally

### Data Flow: Bond Slashing

1. Slash proposal created in escrow service
2. DVN vote requested (optional)
3. Slash approved and executed
4. Escrow calls `POST /api/v1/reputation/{did}/signals` with weight=-1.0, category=fraud
5. Reputation service:
   - Creates trust signal record
   - Recalculates trust score (signal adds up to -10 points)
   - Invalidates Redis cache
6. Escrow stores audit evidence independently

---

## 15. Source Files Reference

| File | Purpose |
|------|---------|
| `src/services/reputation/src/index.ts` | Express app setup, route wiring, Redis/Prisma connections |
| `src/services/reputation/src/services/reputationService.ts` | Core service: score calculation, event processing, signal management |
| `src/services/reputation/src/routes/reputation.ts` | GET/POST endpoints for scores and history |
| `src/services/reputation/src/routes/signals.ts` | Trust signal CRUD endpoints |
| `src/services/reputation/src/routes/badges.ts` | Badge system with 8 badge definitions |
| `src/services/reputation/src/routes/disputes.ts` | Dispute resolution workflow |
| `src/services/reputation/src/routes/leaderboard.ts` | Ranking, stats, rising stars |
| `src/services/reputation/prisma/schema.prisma` | 7 database models |
| `src/services/chatbot/src/services/dat-agent.ts` | Chatbot agent registration, verification, reputation event reporting |
| `src/services/chatbot/src/services/llm.ts` | Claude API proxy with failure detection (`llmFailed` flag) |
| `src/services/chatbot/src/routes/chat.ts` | Chat routes with rate limiting, slow detection, anomaly integration |
| `src/services/escrow/src/services/slashingService.ts` | Escrow integration (slash signals, hard reset triggers) |
| `website/demos/chatbot-poc/chatbot-widget.js` | Chat UI with degraded/anomaly message badges |
| `website/demos/chatbot-poc/chatbot-widget.css` | Amber degraded badges, red anomaly badges, trust bar colors |

---

## Appendix: Quick Reference Card

```
Initial Score:      50/100 (all components)
Score Range:        0 to 100
Signal Decay:       14-day half-life (exponential)
Success Rate:       Sliding window (last 500 signals)
Cross-Pillar Floor: Any component <20 → trust capped at 50
Investigation:      active → investigating → frozen → blacklisted (permanent)
Decay Cache:        Redis, 15-min background refresh, 30-min TTL
Cache TTL:          5 minutes (reputation scores)
Leaderboard Min:    10 interactions

Weights:
  Reliability  30%
  Performance  25%
  Compliance   25%
  Security     20%

Biggest Positive Event:  action_success + fast response = +2 reliability, +3 performance
Biggest Negative Event:  fraud = -10 security, -15 trust (direct)

Escrow Hard Reset:
  Slash proposed → freeze at 30, state = frozen
  Slash executed → reset to 0, state = blacklisted (permanent)
  Slash rejected → unfreeze, state = active (scores stay at 30)

Port:           3006
Database:       dat_reputation
Redis Prefix:   dat:reputation:
```
