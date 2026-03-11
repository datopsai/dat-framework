# Activity Watchdog & Reporting Fidelity System

## Context

DAT's trust scores are fundamentally self-reported. An agent that stops reporting failures — whether due to technical issues, intentional gaming, or behavioral drift — retains its trust score indefinitely. The rogue agent audit revealed we have zero detection for silence, selective reporting, or gradual escalation. This plan implements the user's 4-part framework: Heartbeat, Cross-Reference Monitoring, ML Baseline Detection, and Reporting Fidelity scoring.

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                  REPORTING FIDELITY SYSTEM                   │
├──────────────┬──────────────┬───────────────┬───────────────┤
│  1. LIVENESS │ 2. CROSS-REF │ 3. ML BASELINE│ 4. FIDELITY   │
│  Heartbeat   │ Auth vs Rep  │ LSTM frequency│ Sub-metric of │
│  endpoint    │ gap ratio    │ deviation     │ Compliance    │
│  + watchdog  │ detection    │ detection     │ pillar        │
└──────┬───────┴──────┬───────┴───────┬───────┴───────┬───────┘
       │              │               │               │
       ▼              ▼               ▼               ▼
  reputation    monitoring +     anomaly-        reputation
  service       authorization    detection       service
                service          service
```

## What We're Building (Phased)

### Phase 1: Heartbeat + Activity Watchdog (This Implementation)
- Heartbeat endpoint for agents to prove liveness
- Background watchdog worker detecting silence
- Silence tier system: active → warning → penalized → dormant
- Leaderboard recency filter
- Admin endpoint for silent agents
- Freshness decay in trust score calculation

### Phase 2: Cross-Reference Monitoring (Future)
- Per-agent request counting in authorization service (currently stateless, no Prisma schema)
- Gap ratio computation: `(TotalAuthorizations - TotalReportedEvents) / TotalAuthorizations`
- Requires: Adding Prisma to authorization service + Redis counters + hourly aggregation worker
- **Blocked by**: Authorization service has no database — needs schema creation first

### Phase 3: ML Baseline Detection (Future)
- Add `timeSinceLastEvent` and `eventFrequencyPerHour` features to Isolation Forest
- LSTM already groups by agent — will learn reporting frequency patterns once features are added
- Add `latencyDeviation` feature to detect "latency spiking but no failures reported"
- **Effort**: ~30 lines in anomaly pipeline, model retrain happens automatically

### Phase 4: Reporting Fidelity as 5th Pillar (Future — Promotion)
- **Phase 1 starts it** as a Compliance sub-metric (±0.5 weight signals for heartbeat liveness)
- Phase 4 **promotes** it to a full 5th pillar: `reportingFidelityScore` (Decimal, 0-100)
- New weights: reliability 0.25, performance 0.20, compliance 0.20, security 0.15, reportingFidelity 0.20
- Three components: Consistency (reporting frequency), Integrity (auth vs rep gap from Phase 2), Liveness (heartbeat rate)
- Cross-pillar floor updated: `min(all 5 pillars) < 20 → cap trust at 50`
- Requires: DB migration, `recalculateTrustScore()` formula rewrite, dashboard pillar visualizations (radar chart, pillar bars, detail modal), SDK response updates
- **Promoted after**: Phase 2 + 3 provide enough data to validate fidelity signal accuracy

---

## Phase 1 Implementation Plan

### Step 1: Schema Changes

**File:** `src/services/reputation/prisma/schema.prisma`

Add to `ReputationScore` model:
```prisma
// Activity Watchdog
activityTier          String    @default("active") @map("activity_tier")
lastHeartbeat         DateTime? @map("last_heartbeat")
silencePenaltyApplied DateTime? @map("silence_penalty_applied")
expectedActivityDays  Int       @default(7) @map("expected_activity_days")
```

Fields:
- `activityTier` — `active` | `warning` | `penalized` | `dormant`. Persisted so it survives restarts
- `lastHeartbeat` — Separate from `lastActivity` (which updates on every signal). Allows agents to prove liveness without generating trust events
- `silencePenaltyApplied` — Prevents double-penalty within 24h cooldown
- `expectedActivityDays` — Configurable per agent (default 7). Batch agents can be set to 30

### Step 2: Silence Tier System

"Last proof of life" = `max(lastActivity, lastHeartbeat)` with null-safety.

| Tier | Trigger | Effect | Reversible |
|------|---------|--------|------------|
| `active` | Proof of life < 1× expected days | Normal operation | N/A |
| `warning` | Proof of life ≥ 1× and < 2× expected | Neutral `silence_warning` signal created. No score impact | Yes — any signal or heartbeat clears |
| `penalized` | Proof of life ≥ 2× and < 4× expected | Reliability -3 per day (via penalty signal). Excluded from "rising" leaderboard | Yes — resumed activity clears tier |
| `dormant` | Proof of life ≥ 4× expected | Reliability -5, compliance -2 per day. Excluded from all leaderboards. Auto-escalated to `investigating`. `dormant_agent` badge applied | Tier clears on activity, but investigation needs admin resolution |

Penalty cooldown: Max 1 penalty per 24h per agent (checked via `silencePenaltyApplied` timestamp).

Default thresholds at `expectedActivityDays=7`: warning at 7d, penalty at 14d, dormant at 28d.

### Step 3: Background Watchdog Worker

**File:** `src/services/reputation/src/index.ts`

Follow existing pattern (decay refresh worker at line 184, oracle sync worker at line 204):

```
WATCHDOG_INTERVAL = 15 * 60 * 1000   (15 minutes)
WATCHDOG_STARTUP_DELAY = 60_000       (60 seconds)
Redis lock: dat:watchdog:lock (EX 300, NX)
```

**`runActivityWatchdog()` method in `reputationService.ts`:**

1. Query all `ReputationScore` where `investigationState` IN (`active`, `investigating`)
2. For each agent, compute `daysSinceActivity`
3. Determine target tier based on `daysSinceActivity / expectedActivityDays`
4. If tier changed: apply transition (create signals, apply penalties, escalate if dormant)
5. If already penalized/dormant and `silencePenaltyApplied` > 24h ago: apply recurring penalty
6. Batch processing: 100 agents per query, paginated
7. Return summary: `{ scanned, warnings, penalized, dormant, escalated, durationMs }`

Grace period on first deployment: If `silencePenaltyApplied` is null (never penalized), first assessment applies warning regardless of computed tier. Next cycle (15 min later) escalates to correct tier.

### Step 4: Heartbeat Endpoint

**File:** `src/services/reputation/src/routes/reputation.ts`

```
POST /api/v1/reputation/:agentDid/heartbeat
```

Route ordering: Before generic `/:agentDid` routes. After `/admin/silent`.

Behavior:
- No auth required (heartbeat for a DID you don't own is harmless — it helps the real owner)
- Rate limited: 1/min per agent via Redis `SET dat:watchdog:heartbeat:{did} EX 60 NX`
- Updates `lastHeartbeat = new Date()` on ReputationScore
- If agent in `warning`/`penalized`: transitions to `active`, clears `silencePenaltyApplied`
- If agent `dormant` with auto-investigation: clears dormant tier, investigation stays (admin resolves)
- Does NOT update `lastActivity` or create trust signals
- Returns: `{ agentDid, activityTier, lastHeartbeat, lastActivity, nextExpectedActivity }`

Zod schema:
```typescript
const HeartbeatSchema = z.object({
  metadata: z.record(z.unknown()).optional(),
});
```

### Step 5: Admin Silent Agents Endpoint

**File:** `src/services/reputation/src/routes/reputation.ts`

```
GET /api/v1/reputation/admin/silent
```

Route ordering: After `/admin/investigating`, before `/:agentDid`.

Requires admin auth (`requireAdmin`). Query params:
- `tier` — filter by `warning` | `penalized` | `dormant` | all (default)
- `minDaysSilent` — minimum days since last activity (default: 7)
- `limit` — max results (default: 100)

Returns agent list with `activityTier`, `trustScore`, `lastActivity`, `lastHeartbeat`, `daysSilent`, `expectedActivityDays`, `investigationState`, plus summary counts.

### Step 6: Leaderboard Recency Filter

**File:** `src/services/reputation/src/routes/leaderboard.ts`

Add to all leaderboard queries (`GET /`, `/stats`, `/category/:category`):

```typescript
const maxInactiveDays = parseInt(req.query.maxInactiveDays as string) || 90;
const cutoff = new Date(Date.now() - maxInactiveDays * 24 * 60 * 60 * 1000);
whereClause.lastActivity = { gte: cutoff };
```

Default 90 days (generous — dormant tier kicks in at 28d by default). Configurable via `?maxInactiveDays=30`.

Update cache key to include `maxInactiveDays` to prevent stale cached results.

### Step 7: Freshness Decay in Trust Score

**File:** `src/services/reputation/src/services/reputationService.ts`

In `recalculateTrustScore()`, after bond multiplier and before cross-pillar floor:

```typescript
// Freshness decay: trust drifts toward 50 (neutral) for inactive agents
const lastProofOfLife = score.lastHeartbeat
  ? new Date(Math.max(score.lastActivity.getTime(), score.lastHeartbeat.getTime()))
  : score.lastActivity;
const daysSilent = (Date.now() - lastProofOfLife.getTime()) / (1000 * 60 * 60 * 24);

if (daysSilent > score.expectedActivityDays) {
  const decayRatio = Math.min(1.0, (daysSilent / score.expectedActivityDays - 1) / 3);
  const freshnessPull = (trustScore - 50) * decayRatio * 0.2;
  trustScore -= freshnessPull;

  // Audit signal for freshness decay (weight: 0 to avoid double-counting)
  if (freshnessPull > 0.1) {
    await this.prisma.trustSignal.create({
      data: {
        agentDid,
        type: 'negative',
        category: 'performance',
        source: 'system',
        signal: 'freshness_decay',
        weight: 0,
        description: `Trust decay: -${freshnessPull.toFixed(2)} pts (${Math.round(daysSilent)}d silent)`,
        metadata: { daysSilent, decayRatio, freshnessPull, trustBefore, trustAfter },
      },
    });
  }
}
```

Effect: Agent at trust 80 silent for 28d (4× default) → trust pulled 20% toward 50 → ~74. Combined with existing signal decay (~76 from decay alone), total brings them to ~72.

**Audit trail:** When `freshnessPull > 0.1`, a `freshness_decay` TrustSignal is created with `weight: 0` (audit-only — decay is already applied directly to `trustScore`, so the signal avoids double-counting). Metadata includes `daysSilent`, `decayRatio`, `freshnessPull`, `trustBefore`, and `trustAfter` for full transparency. These signals appear on the dashboard Audit Logs page under the "Trust Decay" filter.

### Step 8: Activity Recovery in updateScore()

**File:** `src/services/reputation/src/services/reputationService.ts`

In `updateScore()`, when a signal is received for an agent in non-active tier:

```typescript
if (score.activityTier !== 'active') {
  await prisma.reputationScore.update({
    where: { agentDid },
    data: {
      activityTier: 'active',
      silencePenaltyApplied: null,
    },
  });
  // Create audit signal
  await this.addTrustSignal(agentDid, {
    type: 'neutral', category: 'compliance', source: 'system',
    signal: 'silence_recovered', weight: 0,
    description: `Agent resumed reporting after ${score.activityTier} tier`,
  });
}
```

### Step 9: Admin Activity Config Endpoint

**File:** `src/services/reputation/src/routes/reputation.ts`

```
PUT /api/v1/reputation/:agentDid/activity-config
```

Admin-only. Body: `{ expectedActivityDays: 30 }`. Allows configuring batch agents differently from real-time agents.

---

## Redis Keys

| Key | Purpose | TTL |
|-----|---------|-----|
| `dat:watchdog:lock` | Distributed lock for watchdog worker | 300s |
| `dat:watchdog:heartbeat:{agentDid}` | Rate limit: 1 heartbeat/min | 60s |
| `dat:watchdog:summary` | Cached last run summary | 900s |

## Files Modified

| File | Changes |
|------|---------|
| `src/services/reputation/prisma/schema.prisma` | Add 4 fields to ReputationScore |
| `src/services/reputation/src/services/reputationService.ts` | `runActivityWatchdog()`, `getSilentAgents()`, freshness decay in `recalculateTrustScore()`, tier recovery in `updateScore()` |
| `src/services/reputation/src/index.ts` | Add watchdog background worker (startup + interval + shutdown) |
| `src/services/reputation/src/routes/reputation.ts` | Heartbeat endpoint, admin silent agents, activity config endpoint |
| `src/services/reputation/src/routes/leaderboard.ts` | Add `maxInactiveDays` filter + cache key update |
| `docker-compose.yml` | No changes needed (all in reputation service) |
| `docker-compose.prod.yml` | No changes needed |

## Interaction with Existing Systems

- **Signal decay**: Complementary — decay reduces old signal weight, watchdog penalizes silence directly
- **Bond multiplier**: Not affected — penalties are direct score reductions, bond amplifies remaining trust
- **Investigation system**: Dormant tier auto-escalates to `investigating`, admin resolves
- **Anti-farming**: Watchdog penalties bypass anti-farming pipeline (they're system-generated penalties, not agent-reported)
- **Anomaly detection**: Watchdog forwards synthetic events to anomaly-detection via existing `forwardToAnomalyDetection()`

## Verification

1. **Type-check**: `cd src/services/reputation && npx tsc --noEmit`
2. **DB migration**: `cd src/services/reputation && npx prisma db push`
3. **Test heartbeat**: `curl -X POST localhost:3006/api/v1/reputation/did:dat:testnet:agent_test/heartbeat`
4. **Test silent agents**: `curl localhost:3006/api/v1/reputation/admin/silent -H 'X-Admin-Secret: ...'`
5. **Test leaderboard filter**: `curl 'localhost:3006/api/v1/leaderboard?maxInactiveDays=30'`
6. **Wait 15 min** for watchdog to run, check logs for tier transitions
7. **Deploy**: Rebuild reputation service, restart nginx, verify on VPS

## Phase Status

| Phase | Status | Description |
|-------|--------|-------------|
| Phase 1 — Heartbeat + Silence Tiers | ✅ Complete | Heartbeat endpoint, watchdog worker, silence tiers, freshness decay, leaderboard recency |
| Phase 2 — Cross-Reference Monitoring | ✅ Complete | Redis auth counters in authorization service, gap ratio computation, selective reporting signals |
| Phase 3 — ML Baseline Detection | ✅ Complete | 3 anomaly features (timeSinceLastEvent, eventFrequencyPerHour, latencyDeviation), model versioning |
| Phase 4 — Reporting Fidelity as 5th Pillar | ✅ Complete | `reportingFidelityScore` as 5th trust pillar (0.20 weight), 3 sub-components (Consistency, Integrity, Liveness) |

## Phase 4: Reporting Fidelity as 5th Pillar

Promoted reporting fidelity from compliance sub-metric to full 5th trust pillar.

**New weights**: reliability 0.25, performance 0.20, compliance 0.20, security 0.15, reportingFidelity 0.20

**Three sub-components** of `reportingFidelityScore`:
- **Consistency** (40%) — Signal frequency variance over last 7 days. Coefficient of variation scaled to 0-100. Steady reporting = high consistency
- **Integrity** (40%) — Gap ratio from Phase 2 `computeGapRatio()`. `100 × (1 - gapRatio)`. Defaults to 50 if insufficient authorization data
- **Liveness** (20%) — Heartbeat freshness vs expected activity days. `100 × (1 - daysSinceHB / (expectedDays × 2))`

**Key design**: RF is computed/derived (not event-adjusted like other 4 pillars). Recalculated from live data each time `recalculateTrustScore()` runs. DB field `reportingFidelityScore` persists the computed value. Shadow field `shadowReportingFidelity` tracks shadow value during freeze.

**Schema**: `reportingFidelityScore` (Decimal(5,2), default 50), `shadowReportingFidelity` (Decimal? (5,2)), `reportingFidelityScore` in ReputationHistory

**Cross-pillar floor**: Updated to include RF — if any of 5 pillars < 20, trust capped at 50
