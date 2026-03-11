# DAT Trust Score Features v2

| Field | Value |
|-------|-------|
| **Version** | 2.0.0 |
| **Date** | February 2026 |
| **Services** | monitoring-service, reputation-service, escrow-service |
| **Related** | [Trust Score System](./TRUST-SCORE-SYSTEM.md), [Sandbox Architecture](./SANDBOX-ARCHITECTURE.md), [ML Anomaly Detection](./ML-ANOMALY-DETECTION.md) |

---

## Table of Contents

1. [Overview](#1-overview)
2. [Feature 1: Event Forwarding Pipeline](#2-feature-1-event-forwarding-pipeline)
   - [Non-Technical Explanation](#21-non-technical-explanation)
   - [Technical Implementation](#22-technical-implementation)
   - [Data Flow](#23-data-flow)
3. [Feature 2: Proof of Stake Trust Multiplier](#3-feature-2-proof-of-stake-trust-multiplier)
   - [Non-Technical Explanation](#31-non-technical-explanation)
   - [Technical Implementation](#32-technical-implementation)
   - [Formula & Calculation](#33-formula--calculation)
4. [Feature 3: Oracle Verification for Top Agents](#4-feature-3-oracle-verification-for-top-agents)
   - [Non-Technical Explanation](#41-non-technical-explanation)
   - [Technical Implementation](#42-technical-implementation)
   - [Verification Workflow](#43-verification-workflow)
5. [How All Three Features Work Together](#5-how-all-three-features-work-together)
6. [Deployment & Configuration](#6-deployment--configuration)

---

## 1. Overview

These three features strengthen the DAT trust score system by closing gaps in how trust is measured, incentivized, and verified:

| Feature | Problem Solved | Impact |
|---------|---------------|--------|
| Event Forwarding | Monitoring data never reached the anomaly detector — only the chatbot sent events | More data = smarter anomaly detection |
| Proof of Stake | No financial incentive to behave well; bad actors had nothing to lose | Agents with "skin in the game" earn higher trust |
| Oracle Verification | Top-ranked agents could game the score without human oversight | Humans verify the highest-trust agents periodically |

**Key facts:**
- All three features are backward compatible — existing agents are unaffected
- No changes to the trust score formula itself; these add new inputs and verification layers
- Each feature operates independently — disabling one doesn't break the others

---

## 2. Feature 1: Event Forwarding Pipeline

### 2.1 Non-Technical Explanation

**What it does:** Connects the monitoring system to the anomaly detection system so that *all* agent activity is analyzed for suspicious patterns — not just chatbot interactions.

**Analogy:** Imagine a bank that has security cameras in the lobby (chatbot) but not in the vault or ATM areas (other services). Previously, the fraud detection team (anomaly detection) only saw lobby footage. Now, every camera in the building sends footage to the fraud team automatically.

**Why it matters:**
- Before this change, 95% of agent activity was invisible to the anomaly detector
- The chatbot was the only service sending events — all other services (gateway, authorization, binding, etc.) logged events to the monitoring service, but those events were never forwarded
- Now, every event that passes through the monitoring service is also sent to the anomaly detector for ML-based analysis
- More data means the ML models (Isolation Forest, Autoencoder, LSTM) train on a fuller picture and catch more suspicious patterns

**What happens in practice:**
1. An agent makes an API call (e.g., registers a DID, verifies a credential)
2. The gateway or service logs the event to the monitoring service
3. The monitoring service stores the event in its own database (TimescaleDB)
4. **New:** The monitoring service also forwards the event to the anomaly detection service
5. The anomaly detection service adds it to its event buffer and uses it for ML training and real-time scoring

**What doesn't change:**
- Events are still stored in the monitoring database as before
- The chatbot still sends its own events directly (this is additive, not a replacement)
- If the anomaly detection service is unavailable, events are still stored — forwarding is "fire-and-forget"

### 2.2 Technical Implementation

**Modified file:** `src/services/monitoring/src/routes/events.ts`

The forwarding is implemented as a fire-and-forget HTTP POST with a 2-second timeout. It never blocks the response to the original event sender.

**Status Mapping:**

The monitoring service uses free-form status strings, but the anomaly detection service expects a strict enum. The mapper handles the translation:

```
Monitoring Status    →  Anomaly Detection Status
─────────────────────────────────────────────────
success, ok, 200     →  success
failure, error, 500  →  failure
blocked, denied, 403 →  blocked
(anything else)      →  skipped (event not forwarded)
```

**Event Transformation:**

```
Monitoring Event Format              →  Anomaly Detection Format
────────────────────────────────────────────────────────────────
event.action.type                    →  actionType
event.action.name                    →  actionName
event.action.target                  →  target
event.result.status                  →  status (mapped)
event.result.responseTime            →  responseTime
event.context.ipAddress              →  ipAddress
event.context.geolocation            →  geolocation
event.agentDid                       →  agentDid
event.eventId                        →  eventId
event.timestamp                      →  timestamp
```

**Filtering rules:**
- Events without an `agentDid` are skipped (system events)
- Events where `agentDid` doesn't start with `did:dat:` are skipped (anomaly detection requires valid DIDs)
- Events with unmappable status values are skipped

**Error handling:** All errors are caught and logged at `debug` level. A failure in forwarding never affects the monitoring service's response to the caller.

### 2.3 Data Flow

```
┌──────────────┐     POST /events      ┌──────────────────┐
│   Gateway    │ ──────────────────────▶│                  │
│   Service    │                        │   Monitoring     │──── Store in TimescaleDB
│              │                        │   Service        │
└──────────────┘                        │   (port 3005)    │
                                        │                  │
┌──────────────┐     POST /events       │                  │
│   Auth       │ ──────────────────────▶│                  │
│   Service    │                        └────────┬─────────┘
└──────────────┘                                 │
                                                 │ Fire-and-forget
                                                 │ POST /api/v1/webhook/events
                                                 ▼
┌──────────────┐     POST /webhook     ┌──────────────────┐
│   Chatbot    │ ─────────────────────▶│  Anomaly         │
│   Service    │  (existing, direct)   │  Detection       │──── Redis buffer
└──────────────┘                       │  Service         │     (max 10K events)
                                       │  (port 3008)     │──── ML training
                                       └──────────────────┘     (≥100 events)
```

**Environment variable:**
- `ANOMALY_DETECTION_URL` — Set on monitoring-service to `http://anomaly-detection-service:3008`
- If not set, forwarding is silently disabled (backward compatible)

---

## 3. Feature 2: Proof of Stake Trust Multiplier

### 3.1 Non-Technical Explanation

**What it does:** Agents that put up a financial bond (like a security deposit) earn a trust bonus of up to 1.5x on their trust score.

**Analogy:** Think of it like a security deposit when renting an apartment. A tenant who puts down a $5,000 deposit is more trustworthy than one who puts down nothing — they have money at stake if they cause damage. Similarly, an agent that locks up funds in a bond has "skin in the game." If they misbehave, their bond gets slashed (reduced as a penalty). This financial incentive makes their trust score more credible.

**How it works for agents:**
1. An organization deposits a bond in the escrow service for their agent (e.g., 10,000 DAT_CREDIT)
2. The escrow service notifies the reputation service: "This agent now has 10,000 in active bonds"
3. The reputation service calculates a multiplier: a 10,000 bond gives a 1.05x multiplier
4. The agent's trust score is boosted — if their base score is 80, it becomes 84 (80 × 1.05)
5. If the bond is released or slashed, the multiplier drops and the trust score adjusts down

**Key rules:**
- **Maximum bonus is 1.5x** (50% increase) — even a billion-dollar bond won't give more than 1.5x
- **The cap is 100,000 DAT_CREDIT** — at this point you get the full 1.5x multiplier
- **Only active, well-behaved agents benefit** — frozen, blacklisted, or zero-score agents get no multiplier
- **It doesn't create trust from nothing** — an agent with a score of 0 still has 0 even with a bond. It amplifies existing trust
- **Bond can be slashed** — if the agent misbehaves, the escrow service reduces their bond, and their trust multiplier drops accordingly

**Example scenarios:**

| Bond Amount | Multiplier | Agent with Score 70 | Agent with Score 90 |
|-------------|-----------|---------------------|---------------------|
| 0 | 1.00x | 70.00 | 90.00 |
| 10,000 | 1.05x | 73.50 | 94.50 |
| 50,000 | 1.25x | 87.50 | 100.00 (capped) |
| 100,000+ | 1.50x | 100.00 (capped) | 100.00 (capped) |

### 3.2 Technical Implementation

**Modified files:**
- `src/services/reputation/src/services/reputationService.ts` — Bond multiplier logic
- `src/services/reputation/src/routes/reputation.ts` — `POST /:agentDid/bond-update` endpoint
- `src/services/escrow/src/services/bondService.ts` — Notification to reputation service

**Cross-service communication:**

The reputation service and escrow service use separate databases (`dat_reputation` and `dat_escrow`). They cannot query each other's tables. Instead, they communicate via HTTP:

```
Escrow Service                         Reputation Service
┌─────────────┐                        ┌──────────────────┐
│ Bond changes │ ── POST bond-update ─▶│ Cache in Redis   │
│ (deposit,    │    (fire-and-forget)   │ Recalculate      │
│  release,    │    X-Admin-Secret      │ trust score      │
│  slash,      │    header              │                  │
│  unlock)     │                        │                  │
└─────────────┘                        └──────────────────┘
```

**Where the multiplier is applied in the trust score pipeline:**

```
Step 1: Base score = (reliability × 0.30) + (performance × 0.25) +
                     (compliance × 0.25) + (security × 0.20)

Step 2: + Signal adjustment (decay-weighted positive/negative signals)

Step 3: × Bond multiplier (1.0 to 1.5)    ◄── NEW

Step 4: Cross-pillar floor check (any pillar < 20 → cap at 50)

Step 5: Clamp to [0, 100]
```

**Redis caching:**
- Key: `dat:reputation:bond:{agentDid}`
- Value: total active bond amount (number)
- TTL: 24 hours (86,400 seconds)
- Refreshed whenever the escrow service sends a bond-update notification

**API endpoint:**

```
POST /api/v1/reputation/:agentDid/bond-update
Headers: X-Admin-Secret: <secret>
Body: { "totalActiveBond": 50000, "currency": "DAT_CREDIT" }

Response: {
  "agentDid": "did:dat:testnet:agent_abc123",
  "totalActiveBond": 50000,
  "bondMultiplier": 1.25,
  "trustScore": 87.50,
  "timestamp": "2026-02-11T19:00:00.000Z"
}
```

**Escrow notification points** (all fire-and-forget):
- `deposit()` — after creating a new bond
- `unlockFunds()` — after releasing escrowed funds back to available
- `slashFunds()` — after permanently removing funds as penalty
- `releaseBond()` — after returning entire bond to organization

### 3.3 Formula & Calculation

```
Constants:
  BOND_MULTIPLIER_MAX = 0.5    (maximum bonus percentage)
  BOND_CAP = 100,000           (bond amount for full multiplier)

Multiplier = 1.0 + min(totalActiveBond / BOND_CAP, BOND_MULTIPLIER_MAX)

Conditions for applying multiplier:
  - trustScore > 0           (can't amplify zero)
  - investigationState === 'active'  (no bonus for investigated/frozen/blacklisted agents)

Application:
  adjustedScore = min(100, trustScore × multiplier)
```

**Examples:**

```
Bond = 0        → multiplier = 1.0 + min(0/100000, 0.5) = 1.00
Bond = 10,000   → multiplier = 1.0 + min(0.1, 0.5) = 1.10
Bond = 50,000   → multiplier = 1.0 + min(0.5, 0.5) = 1.50
Bond = 200,000  → multiplier = 1.0 + min(2.0, 0.5) = 1.50 (capped)
```

---

## 4. Feature 3: Oracle Verification for Top Agents

### 4.1 Non-Technical Explanation

**What it does:** Adds human-in-the-loop verification for the highest-trust agents on the platform. Think of it as an audit system where real humans periodically review the top-ranked agents to make sure they earned their scores legitimately.

**Analogy:** Consider the "verified" checkmark on social media. Anyone can accumulate followers, but the blue checkmark means a human at the platform reviewed the account and confirmed it's authentic. Oracle verification is similar — a human auditor reviews the agent's activity history, trust signals, and behavior patterns, then stamps it as "verified" or flags it as problematic.

**Why it matters:**
- Automated scoring systems can be gamed. An agent might find patterns that boost its score without genuinely being trustworthy
- The top 100 agents carry the most influence on the platform — if any of them are fraudulent, it undermines trust in the entire system
- Human reviewers can spot subtle manipulation that ML models might miss (e.g., an agent that only does easy tasks to build score, then switches to malicious behavior)
- The "Oracle Verified" badge is the highest trust indicator on the platform — platinum tier, visible to all users

**How it works:**
1. An admin opens the Oracle tab in the Admin Console
2. They see a list of top 100 agents that haven't been verified recently (in the last 30 days)
3. The admin assigns a verification to themselves (or another verifier)
4. The verifier reviews the agent's history, trust signals, behavior patterns, and any red flags
5. The verifier completes the review with either **pass** or **fail**:
   - **Pass:** The agent receives the "Oracle Verified" badge (platinum tier, expires after 90 days)
   - **Fail:** The agent is flagged, and the admin can optionally trigger a full investigation (freezing the agent's score)
6. After 90 days, the badge expires and the agent needs re-verification to keep it

**What the admin sees:**

| Panel | Information |
|-------|-------------|
| Stats Cards | Pending, In Progress, Verified, Failed counts + coverage percentage |
| Pending Table | Agent DID, Trust Score, Rank, Verification Status, Last Verified, Actions |
| Completion Modal | Pass/Fail toggle, Findings text, Risk Flags, Trigger Investigation checkbox |

**Key rules:**
- Only admins can assign, start, and complete verifications
- An agent can only have one active verification at a time (prevents duplicate work)
- Verifications expire after 14 days if not completed (configurable per assignment)
- The badge expires after 90 days — agents must be re-verified to maintain it
- Failed verification can automatically trigger the investigation system (freeze + lock trust at 30)

### 4.2 Technical Implementation

**New files:**
- `src/services/reputation/src/routes/oracle.ts` — 6 API endpoints
- `src/services/reputation/prisma/schema.prisma` — `OracleVerification` model

**Modified files:**
- `src/services/reputation/src/index.ts` — Route registration
- `src/services/reputation/src/routes/badges.ts` — `oracle_verified` badge definition
- `infrastructure/nginx/nginx.conf` — `/api/v1/oracle` routing
- `website/pages/dashboard-investigations.html` — Oracle tab UI
- `website/js/dashboard-investigations.js` — Oracle tab logic
- `website/js/api.js` — Oracle API methods

**Database schema:**

New model `OracleVerification`:

```
┌─────────────────────────────────────────────────────────┐
│                    OracleVerification                    │
├─────────────────────────────────────────────────────────┤
│ id                        UUID (primary key)            │
│ agentDid                  String (FK → ReputationScore) │
│ verifierDid               String                        │
│ verifierName              String?                       │
│ status                    pending | in_progress |       │
│                           passed | failed | expired     │
│ verificationLevel         standard | enhanced           │
│ trustScoreAtVerification  Decimal(5,2)                  │
│ rankAtVerification        Int                           │
│ findings                  String?                       │
│ evidence                  String?                       │
│ riskFlags                 Json?                         │
│ assignedAt                DateTime                      │
│ startedAt                 DateTime?                     │
│ completedAt               DateTime?                     │
│ expiresAt                 DateTime                      │
│ createdAt                 DateTime                      │
│ updatedAt                 DateTime                      │
├─────────────────────────────────────────────────────────┤
│ Indexes: [agentDid, status], [verifierDid], [status]   │
│ Table name: oracle_verifications                        │
└─────────────────────────────────────────────────────────┘
```

New fields on `ReputationScore`:

```
oracleVerificationStatus   String?    // null, pending, verified, failed
lastOracleVerifiedAt       DateTime?  // Last time agent passed verification
```

**API Endpoints (all admin-protected):**

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/v1/oracle/stats` | Verification statistics and top-100 coverage percentage |
| GET | `/api/v1/oracle/pending` | Top 100 agents needing verification (not verified in 30 days) |
| POST | `/api/v1/oracle/assign` | Assign a verification to a verifier |
| PUT | `/api/v1/oracle/:verificationId/start` | Mark verification as in progress |
| PUT | `/api/v1/oracle/:verificationId/complete` | Complete with pass/fail result |
| GET | `/api/v1/oracle/:agentDid/history` | Verification history for an agent |

### 4.3 Verification Workflow

```
                    ┌──────────┐
                    │  Admin   │
                    │ Console  │
                    └────┬─────┘
                         │
                    ┌────▼─────┐
                    │ View     │  GET /pending
                    │ Pending  │  Top 100 agents not verified in 30 days
                    │ Agents   │
                    └────┬─────┘
                         │
                    ┌────▼─────┐
                    │ Assign   │  POST /assign
                    │ Verifier │  Creates OracleVerification record
                    │          │  Sets agent status to 'pending'
                    └────┬─────┘
                         │
                    ┌────▼─────┐
                    │ Start    │  PUT /:id/start
                    │ Review   │  Checks expiry, marks 'in_progress'
                    └────┬─────┘
                         │
                  ┌──────┴──────┐
                  │             │
             ┌────▼────┐  ┌────▼────┐
             │  PASS   │  │  FAIL   │  PUT /:id/complete
             └────┬────┘  └────┬────┘
                  │             │
        ┌─────────┤        ┌───┤
        │         │        │   │
   ┌────▼────┐ ┌──▼───┐  ┌▼───▼──────────┐
   │ Award   │ │ Set  │  │ Set status     │
   │ Oracle  │ │agent │  │ to 'failed'    │
   │Verified │ │status│  │                │
   │ Badge   │ │'veri-│  │ Optionally     │
   │(90-day  │ │fied' │  │ trigger        │
   │ expiry) │ │      │  │ investigation  │
   └─────────┘ └──────┘  │ (freeze agent) │
                          └────────────────┘
```

**Badge details:**
- Type: `oracle_verified`
- Tier: Platinum (highest tier)
- Name: "Oracle Verified"
- Description: "Independently verified by human oracle auditor"
- Expiry: 90 days from verification completion
- Re-earnable: Yes — new verification creates a new badge

**Integration with Investigation System:**

When a verification fails and the admin checks "Trigger Investigation":
1. The agent's `investigationState` is set to `investigating`
2. This blocks the agent from earning trust (403 on score updates)
3. This excludes the agent from the leaderboard
4. The admin can then review further and either unfreeze or blacklist

---

## 5. How All Three Features Work Together

These three features form a layered trust assurance system:

```
Layer 1: DATA COLLECTION (Event Forwarding)
─────────────────────────────────────────────
All agent activity from all services flows to anomaly detection.
More data → better ML models → catches more suspicious patterns.

Layer 2: FINANCIAL INCENTIVES (Proof of Stake)
─────────────────────────────────────────────
Agents with bonds have "skin in the game."
Bad behavior → bond slashed → trust drops → financial loss.
Good behavior → trust multiplier → higher visibility → more business.

Layer 3: HUMAN OVERSIGHT (Oracle Verification)
─────────────────────────────────────────────
Humans verify the top agents periodically.
Catches gaming that ML misses.
Platinum badge = highest trust signal on the platform.
```

**Combined scenario:**

1. An agent registers and starts building trust through legitimate actions
2. Its events flow through monitoring → anomaly detection (Feature 1), providing data for ML analysis
3. The agent's organization deposits a 50,000 DAT_CREDIT bond (Feature 2), boosting trust by 1.25x
4. The agent reaches the top 100 and gets assigned for oracle verification (Feature 3)
5. A human verifier reviews the agent's history and passes it → "Oracle Verified" badge
6. The agent now has: high base score + bond multiplier + oracle verified badge = maximum trust

**If the agent misbehaves:**
1. Anomaly detection (Feature 1) catches unusual patterns and flags it
2. Investigation is triggered → agent is frozen → bond multiplier disabled (Feature 2)
3. Oracle verification fails → badge revoked (Feature 3)
4. Bond is slashed by the escrow service → financial penalty
5. Trust score drops to 30 (frozen) or 0 (blacklisted)

---

## 6. Deployment & Configuration

### Environment Variables

| Variable | Service | Value | Purpose |
|----------|---------|-------|---------|
| `ANOMALY_DETECTION_URL` | monitoring-service | `http://anomaly-detection-service:3008` | Event forwarding target |
| `REPUTATION_SERVICE_URL` | escrow-service | `http://reputation-service:3006` | Bond update notifications |
| `REPUTATION_ADMIN_SECRET` | escrow-service | (set in `.env`) | Admin auth for bond updates |

### Redis Keys

| Key Pattern | TTL | Purpose |
|-------------|-----|---------|
| `dat:reputation:bond:{agentDid}` | 24h | Cached bond amount for multiplier calculation |
| `dat:reputation:{agentDid}` | varies | Agent reputation cache (invalidated on bond/oracle changes) |
| `dat:anomaly:events_buffer` | none | Anomaly detection event buffer (max 10K events) |

### Database Migration

The `OracleVerification` model requires a Prisma migration:

```bash
cd src/services/reputation
npx prisma migrate dev --name add-oracle-verification
```

### Nginx Routes

```
/api/v1/oracle → reputation-service:3006  (both port 443 and 8080 server blocks)
```

### Container Rebuild

After deployment, rebuild the 3 modified services:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build \
  reputation-service monitoring-service escrow-service

# IMPORTANT: Always restart nginx after recreating containers
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

---

## Phase 2: Oracle Automation & Consensus

Phase 2 adds three capabilities on top of the Phase 1 oracle verification system: a background sync worker that automates housekeeping, multi-verifier consensus tracking, and re-verification reminders for expiring badges.

No schema changes or new dependencies are required — Phase 2 builds entirely on the existing `OracleVerification` and `Badge` models from Phase 1.

---

### Feature 4: Oracle Sync Background Worker

#### Non-Technical Explanation

Think of the oracle system like a professional certification program. In Phase 1, we built the ability for human verifiers to review and certify top agents. But certifications expire, and someone needs to clean up expired ones, notice when new agents enter the top 100, and flag certifications that are about to expire.

The Oracle Sync Worker is like an overnight office administrator who runs every 30 minutes and handles four tasks:

1. **Expires overdue reviews** — If a verifier was assigned a review but never completed it before the deadline, the worker marks it as expired so the agent can be reassigned to someone else.

2. **Cleans up expired badges** — When an "Oracle Verified" badge passes its expiration date, the worker removes it and resets the agent's verification status. The agent remains in the top 100 but is now marked as needing re-verification.

3. **Tracks top-100 changes** — The worker compares the current top 100 agents against the previous list (stored in Redis). If new agents entered or old ones dropped out, it logs the changes. This ensures newly promoted agents get flagged for verification.

4. **Counts expiring-soon badges** — Badges expiring within the next 7 days are counted so the admin dashboard can show a warning.

#### Technical Details

**Implementation:** `reputationService.ts` → `runOracleSyncJob()`

The sync job runs in the reputation service as a `setInterval` background worker (same pattern as the signal decay worker):

```
Startup delay: 45 seconds (after decay worker at 30s)
Interval: 30 minutes
Redis key: dat:oracle:top100 (no TTL — always overwritten)
```

**Job Steps:**

1. **Auto-expire verifications:** Query `OracleVerification` where status is `pending` or `in_progress` and `expiresAt < now()`. Update each to `status: 'expired'`.

2. **Auto-expire badges:** Query `Badge` where `badgeType = 'oracle_verified'` and `expiresAt < now()`. Delete each badge. If no active (non-expired) badge remains for that agent, reset `oracleVerificationStatus` to `null` and `lastOracleVerifiedAt` to `null` on `ReputationScore`. Invalidate Redis cache for the agent.

3. **Top-100 diff:** Fetch current top 100 active agents (ordered by trust score). Compare against the Redis-cached list (`dat:oracle:top100`). Compute `entered[]` (new DIDs) and `exited[]` (removed DIDs). Store updated list in Redis.

4. **Expiring-soon count:** Count badges where `badgeType = 'oracle_verified'` and `expiresAt` is between now and 7 days from now.

**Return value:**
```json
{
  "expiredVerifications": 2,
  "expiredBadges": 1,
  "top100Changes": { "entered": ["did:dat:..."], "exited": ["did:dat:..."] },
  "expiringSoon": 3,
  "durationMs": 142
}
```

**Worker lifecycle** (`index.ts`):
- `startOracleSyncWorker()` called after `startDecayRefreshWorker()` in `start()`
- Timer stored in module-level `oracleSyncTimer` variable
- Cleared on SIGTERM/SIGINT alongside decay timer

---

### Feature 5: Multi-Verifier Consensus

#### Non-Technical Explanation

In Phase 1, a single verifier could mark an agent as verified or failed. But what if two different verifiers disagree? Consensus tracking solves this by keeping a history of all verification attempts for each agent and computing a majority verdict:

- **Verified** — More verifiers passed it than failed it
- **Failed** — More verifiers failed it than passed it
- **Disputed** — Equal number of passes and failures (needs more reviews)
- **None** — No completed verifications yet

When an admin clicks "Assign" to start a new verification, the modal now shows the agent's verification history: how many times it was previously verified, how many times it failed, and how many unique verifiers have reviewed it. This gives the new verifier important context before they begin their review.

#### Technical Details

**API Endpoint:** `GET /api/v1/oracle/:agentDid/consensus`

Returns all verifications for an agent with a computed consensus summary:

```json
{
  "agentDid": "did:dat:agent:abc123",
  "consensus": {
    "passed": 2,
    "failed": 1,
    "pending": 0,
    "expired": 0,
    "total": 3,
    "uniqueVerifiers": 2,
    "verdict": "verified"
  },
  "verifications": [...]
}
```

**Verdict algorithm** (majority-based):
```
if total == 0 → "none"
if passed > failed → "verified"
if failed > passed → "failed"
if passed == failed → "disputed"
```

**Route placement:** Declared before `/:agentDid/history` to avoid being captured by the parameterized route.

**Frontend integration:** After auto-starting a verification, `oracleAssignVerification()` fetches the consensus endpoint and displays a summary in the modal info section showing pass/fail counts, unique verifier count, and a color-coded verdict badge.

**Badge creation fix:** The `PUT /:verificationId/complete` endpoint's badge creation check now filters by expiry. Previously, an expired `oracle_verified` badge would block creation of a new one after re-verification. The fix adds:
```
OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
```

---

### Feature 6: Expiring-Soon Reminders

#### Non-Technical Explanation

When an agent's Oracle Verified badge is about to expire (within 7 days), the admin console now shows a warning section. This gives administrators time to schedule a re-verification before the badge expires, maintaining continuous verification coverage.

The dashboard shows:
- A new "Expiring Soon" stat card in the Oracle tab
- A dedicated table listing agents whose badges are about to expire
- Color-coded urgency badges: amber for 4-7 days remaining, red (pulsing) for 3 days or less
- A "Re-verify" button to immediately start a new verification

#### Technical Details

**Backend:** The `GET /api/v1/oracle/pending` endpoint now includes an `expiringSoon` array in its response:

```json
{
  "agents": [...],
  "total": 25,
  "top100Total": 100,
  "expiringSoon": [
    {
      "agentDid": "did:dat:agent:abc123",
      "trustScore": 85.50,
      "daysUntilExpiry": 3,
      "badgeExpiresAt": "2026-02-18T00:00:00.000Z"
    }
  ]
}
```

The endpoint queries badges where `badgeType = 'oracle_verified'` and `expiresAt` is between now and 7 days from now, then enriches each with the agent's trust score from `ReputationScore`.

**Frontend:**
- `renderExpiringSoonSection(agents)` — renders the expiring-soon table with urgency badges
- CSS classes: `.expiry-badge.soon` (amber, 4-7 days) and `.expiry-badge.urgent` (red with pulse animation, ≤3 days)
- The Re-verify button reuses the existing `oracle-assign` action handler
- Section auto-hides when there are no expiring badges

**Cache versions bumped:** `api.js?v=9`, `dashboard-investigations.js?v=3`

---

### How Phase 2 Connects to Phase 1

```
Phase 1 (Foundation)                    Phase 2 (Automation)
┌──────────────────────┐               ┌──────────────────────┐
│ Manual verification  │──────────────→│ Auto-expire overdue  │
│ Assign → Start →     │               │ verifications &      │
│ Complete workflow     │               │ badges every 30 min  │
├──────────────────────┤               ├──────────────────────┤
│ Single verifier      │──────────────→│ Multi-verifier       │
│ pass/fail decision   │               │ consensus tracking   │
│                      │               │ (verified/failed/    │
│                      │               │  disputed verdict)   │
├──────────────────────┤               ├──────────────────────┤
│ Badge with expiry    │──────────────→│ Expiring-soon alerts │
│ date (90 days)       │               │ in admin dashboard   │
│                      │               │ (7-day warning)      │
├──────────────────────┤               ├──────────────────────┤
│ Top-100 on-demand    │──────────────→│ Top-100 change       │
│ query                │               │ detection (Redis     │
│                      │               │  cached diff)        │
└──────────────────────┘               └──────────────────────┘
```

### Deployment

Phase 2 requires only a reputation-service rebuild:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build reputation-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

No database migrations needed — all Phase 2 features use existing tables and columns from Phase 1.
