# Investigation Review Modal & Exoneration System

## Document Version
- **Version:** 1.2.0
- **Date:** February 12, 2026
- **Services:** reputation-service (port 3006), anomaly-detection (port 3008), verifier/DVN (port 3010)
- **Related:** [Trust Score System](../../docs/TRUST-SCORE-SYSTEM.md), [Trust Score v2](../../docs/TRUST-SCORE-FEATURES-V2.md), [ML Anomaly Detection](../../docs/ML-ANOMALY-DETECTION.md)

---

## Table of Contents
1. [What This Changes (Non-Technical)](#1-what-this-changes-non-technical)
2. [Why This Matters](#2-why-this-matters)
3. [The Five Capabilities](#3-the-five-capabilities)
4. [Shadow Score Tracking (Non-Technical)](#4-shadow-score-tracking-non-technical)
5. [Exoneration Logic (Non-Technical)](#5-exoneration-logic-non-technical)
6. [Technical Architecture](#6-technical-architecture)
7. [Schema Changes](#7-schema-changes)
8. [Backend Implementation](#8-backend-implementation)
9. [Frontend Implementation](#9-frontend-implementation)
10. [API Reference](#10-api-reference)
11. [Files Modified](#11-files-modified)
12. [Verification Plan](#12-verification-plan)
13. [DVN Consensus Progress Bar (Implemented)](#13-dvn-consensus-progress-bar-implemented)
14. [DVN Force Resolve & Consensus Timeout (Implemented)](#14-dvn-force-resolve--consensus-timeout-implemented)
15. [DVN Internal Oracle Mode (Future)](#15-dvn-internal-oracle-mode-future)

---

## 1. What This Changes (Non-Technical)

Currently, when an admin investigates an AI agent on the DAT platform, they see a simple popup that says "Are you sure you want to freeze this agent?" with a text box for a reason. It is the equivalent of a judge making a ruling with only a sticky note in front of them.

This enhancement transforms that simple popup into a **full investigation command center** -- a detailed review panel that gives the admin everything they need to make an informed decision:

- **Evidence at a glance**: What triggered the investigation, when it happened, and what the agent's scores look like
- **Behavioral analysis**: Charts showing the agent's reliability, performance, compliance, and security -- plus a timeline of recent activity and any anomaly detection results
- **Four clear actions**: Exonerate (clear the agent), Extend Lock (keep investigating), Convict (freeze the score), or Hard Reset (permanent blacklist)
- **DVN audit option**: Request an independent verification from the Decentralized Verifier Network if the admin is unsure
- **Mandatory audit trail**: Every decision requires a written reason (10-2000 characters) and optional evidence link

Most importantly, this introduces **shadow scoring** -- a system where an agent's "what-if" score continues to be calculated in the background while it is frozen. This means when an agent is cleared (exonerated), their score can be partially restored based on what would have happened if they had never been frozen, rather than starting over from scratch at 30.

---

## 2. Why This Matters

### The Problem
The current investigation workflow has three gaps:

1. **Blind decisions**: Admins click "Freeze" or "Blacklist" without seeing the agent's full behavioral profile, anomaly detection data, or trust score breakdown. The popup shows only the agent's DID and a warning.

2. **No fair recovery**: When an agent is frozen (score locked at 30) and later cleared, it stays at 30. The agent must rebuild its entire reputation from scratch -- even if it was innocent and would have continued earning trust during the investigation. This is unfair to agents that were falsely flagged.

3. **No audit discipline**: Actions can be taken with a 3-character reason ("yes") and no evidence link. There is no dispute record created. This makes it difficult to review past administrative decisions.

### The Solution
- **Rich context** before every decision (evidence header, pillar charts, anomaly data)
- **Shadow scoring** so innocent agents are not permanently penalized for being investigated
- **Structured resolution** with minimum 10-character reason, evidence URL, and automatic audit signal creation

### Impact on Existing Behavior
- Frozen agents now **receive score updates silently** (written to shadow fields). The visible score stays locked at 30 -- external behavior is unchanged.
- Blacklisted agents still get 403 on score updates (no change).
- The existing "unfreeze" action (from escrow slash rejection) is unchanged -- it still leaves scores at 30. The new "exonerate" action is a separate, richer flow with score restoration.
- All existing API contracts are backward compatible. New fields are nullable.

---

## 3. The Five Capabilities

### Capability 1: Evidence Header
| What the admin sees | Where the data comes from |
|---|---|
| **Trigger Source** badge (Escrow Slash, Anomaly Detection, Manual Review) | Inferred from trust signals -- reuses existing `loadActionModalSource()` logic |
| **Incident Timestamp** (when the agent was frozen) | New `frozenAt` field on ReputationScore |
| **Locked Score vs Shadow Score** (SVG padlock icon + "30 (Locked) \| Shadow: 78.5") | Visible `trustScore` (30) vs computed shadow trust from new shadow fields. Shadow value is color-coded: green (≥50), amber (30-49), red (<30) |

### Capability 2: Behavioral Deep-Dive
Three sub-tabs inside the review modal:

**Pillars tab**: A radar chart showing the 4 trust pillars (Reliability, Performance, Compliance, Security) overlaid with both the locked scores (30 each) and the shadow scores (what the scores would be if the agent weren't frozen). Below the chart, 4 gradient bars show the same data in linear form. Each bar includes a **shadow marker line** -- a glowing green vertical line positioned at the shadow score value, with the per-pillar delta shown as text (e.g., "30.0 → 72.4 (+42.4)").

**Timeline tab**: A sparkline (small area chart) showing the last 48 hours of trust signal activity -- positive signals above the line, negative below. Below the chart, a table of the 10 most recent signals with type, description, weight, and timestamp. At the top of the tab, a **patience bonus card** shows the current shadow scoring state: locked score, shadow score, delta, and the projected exoneration result calculated using the formula `preFreeze + (gains × 0.5) + (penalties × 1.0)`.

**Anomaly tab**: If the anomaly detection service has data for this agent, shows the risk level (low/medium/high/critical), overall anomaly score, individual model scores (Isolation Forest, Autoencoder, LSTM) as progress bars, and a list of detected anomalies with descriptions. If no data exists, shows a message: "No ML anomaly data available."

### Capability 3: Action Suite ("The Gavel")
Four action buttons replace the old freeze/unfreeze/blacklist buttons:

| Action | Result | Trust Impact |
|---|---|---|
| **Exonerate** | Restore to Active | Pre-freeze score restored + 50% of "held gains" from shadow scoring. Trigger signal neutralized. |
| **Extend Lock** | Stay in Investigating | No score change. Gives more time for review. |
| **Convict (Freeze)** | Set to Frozen | Score locked at 30 (if not already frozen). |
| **Hard Reset** | Set to Blacklisted | Score reset to 0. Permanent. Cannot be reversed. |

Each button has a descriptive tooltip on hover. The Exonerate tooltip dynamically calculates and shows the projected post-exoneration trust score based on current shadow data (e.g., "Restores pre-freeze scores + patience bonus (shadow gains × 0.5, penalties × 1.0) | Projected: ~77.6").

### Capability 4: DVN Audit Integration
A "Request DVN Audit" button triggers a verification round through the Decentralized Verifier Network (port 3010). The modal shows a **consensus progress bar** that appears immediately after round creation and tracks verifier responses in real-time. The bar fills as verifiers vote, with color coding (indigo = in progress, green = passed, red = failed). An admin notification fires when consensus is reached, with actionable guidance ("Consider Exoneration" or "Consider Hard Reset").

**Current state (Phase 4 pre-verifier):** No external verifier agents are registered. Rounds stay at "0/0 verifiers" with status "submitted." The UI handles this gracefully — showing "waiting for verifiers to respond..." and will support Force Resolve and Consensus Timeout (see Sections 14-15) to allow end-to-end testing without real verifiers.

### Capability 5: Audit Trail
Every action taken through the review modal:
- Requires a written resolution (10-2000 characters)
- Accepts an optional evidence URL
- Creates a trust signal with the resolution as metadata (permanent record)
- For exonerations: creates a positive signal with full details (pre-freeze scores, held gains, patience bonus)

---

## 4. Shadow Score Tracking (Non-Technical)

### The Analogy
Imagine a student who is suspended from school pending investigation. During the suspension:
- **Old system**: The student's grades freeze. When cleared, they come back but their GPA reflects the frozen period -- months of "no grades" that drag down their average. They must catch up from behind.
- **New system**: The school continues grading the student's submitted work in the background (shadow grades). When cleared, the student gets credit for 50% of the grades they earned during suspension. The other 50% is lost as a "cost of uncertainty" -- fair, but not punitive.

### How It Works
1. When an agent is **frozen**, the system takes a snapshot of its current scores ("pre-freeze scores") and initializes "shadow scores" at the same values.
2. While frozen, the agent's visible trust score stays locked at 30. But when other services report events (successful actions, failures, etc.), the system computes what the score adjustment **would have been** and applies it to the shadow scores instead.
3. Shadow scores follow all the same rules as real scores -- diminishing returns, velocity caps, maturity multipliers, penalties at full strength.
4. When the admin clicks **Exonerate**, the system calculates the difference between the shadow scores and the pre-freeze scores:
   - Positive differences (held gains) are applied at **50%** -- the "patience bonus"
   - Negative differences (penalties during freeze) are applied at **100%** -- the agent is still accountable
5. The final scores are: `pre-freeze + (held gains x 0.5) + (penalties x 1.0)`
6. The shadow fields are cleared and the agent returns to normal operation.

### Example Scenario
```
Agent "ShopBot" has these scores before being frozen:
  Reliability: 82, Performance: 75, Compliance: 70, Security: 80
  Trust Score: 77.1

Investigation starts -- agent is frozen:
  Visible scores: all locked at 30, Trust = 30
  Shadow scores initialized at: R=82, P=75, C=70, S=80

During 5 days of investigation, events continue:
  3 successful actions → shadow R: 82 → 84.5 (held gain: +2.5)
  1 fast response → shadow P: 75 → 76.2 (held gain: +1.2)
  No compliance/security events → shadow C=70, S=80

Admin clicks "Exonerate":
  Held gains: R=+2.5, P=+1.2, C=0, S=0
  Patience bonus (50%): R=+1.25, P=+0.6
  Final: R=83.25, P=75.6, C=70, S=80
  Trust Score recalculated: ~77.6 (slightly higher than pre-freeze)
```

---

## 5. Exoneration Logic (Non-Technical)

### What Happens When You Click "Exonerate"

1. **Score Restoration**: The agent's scores jump from 30 back to approximately where they were before the investigation, plus a small bonus for "good behavior" during the freeze period.

2. **Signal Cleanup**: The negative trust signal that triggered the investigation (e.g., "escrow_slash_freeze" or "fraud_detected") is **neutralized** -- its weight is set to zero so it no longer affects the score calculation. It remains in the database for audit purposes but stops dragging the score down.

3. **Clean Record**: A new positive signal is created that says "Investigation cleared: Exonerated by Admin" with full details of what happened -- the pre-freeze scores, held gains, and patience bonus. This becomes part of the agent's permanent record.

4. **State Transition**: The agent moves from "frozen" (or "investigating") back to "active." It can earn trust, appear on the leaderboard, and receive badges again.

### What Exoneration Does NOT Do
- It does **not** ignore penalties that occurred during the freeze. If something bad happened while the agent was frozen (e.g., other services reported failures), those penalties are applied at full strength.
- It does **not** restore the exact pre-freeze score. There is always a 50% reduction on positive gains -- the "cost of uncertainty."
- It does **not** guarantee the agent ends up with a higher score than before. If there were more penalties than gains during the freeze, the final score could be lower than the pre-freeze score.

---

## 6. Technical Architecture

### Data Flow: Shadow Scoring

```
Normal Agent (active):
  Event → updateScore() → adjustScore() → update DB columns → recalculateTrustScore()

Frozen Agent (shadow scoring):
  Event → updateScore() → adjustScore(using shadow values) → update shadow_* DB columns
                                                            → update counters
                                                            → create TrustSignal
                                                            → DO NOT recalculate visible trust
                                                            → return score (shows 30)
```

### Data Flow: Exoneration

```
Admin clicks "Exonerate" in Review Modal
  ↓
Frontend: POST /api/v1/reputation/:agentDid/exonerate
  { reason: "...", evidence: "https://...", neutralizeSignalId: "uuid" }
  ↓
Backend: exonerateAgent()
  1. Load preFreezeScores (JSON field)
  2. Load shadow scores (shadow_* columns)
  3. Calculate held gains per pillar: max(0, shadow - preFreeze)
  4. Calculate penalties per pillar: min(0, shadow - preFreeze)
  5. Final = preFreeze + (gains * 0.5) + (penalties * 1.0)
  6. Neutralize trigger signal (weight → 0)
  7. Create exoneration annotation signal
  8. Update DB: scores = final, state = active, clear shadow/preFreeze
  9. Recalculate trust score (applies bond multiplier, cross-pillar floor)
  10. Invalidate Redis caches
  ↓
Response: { restoredScores, heldGains, patienceBonus, finalTrustScore }
  ↓
Frontend: Show success notification with details
```

### Data Flow: Review Modal Loading

```
Admin clicks "Review" button on investigations table
  ↓
openReviewModal(agentDid)
  ↓
Instant render: Evidence header from cached investigation data
  (pillar scores, frozenAt, shadow scores, preFreezeScores — all from expanded getInvestigated() response)
  ↓
Parallel async fetches (Promise.allSettled):
  ├── DAT_API.signals.list(agentDid, { limit: 50 })      → Timeline + trigger source
  ├── DAT_API.anomalyDetection.getLatest(agentDid)        → Anomaly tab (may 404)
  └── DAT_API.dvn.listRounds({ agentDid, limit: 3 })     → DVN status (may 404)
  ↓
Render: Radar chart, gradient bars, sparkline, anomaly comparison, DVN status
  ↓
Show gavel buttons based on current investigation state
```

---

## 7. Schema Changes

### New Fields on `ReputationScore` Model

| Field | Type | DB Column | Purpose |
|-------|------|-----------|---------|
| `shadowReliability` | Decimal(5,2)? | `shadow_reliability` | Shadow reliability score (null when not frozen) |
| `shadowPerformance` | Decimal(5,2)? | `shadow_performance` | Shadow performance score |
| `shadowCompliance` | Decimal(5,2)? | `shadow_compliance` | Shadow compliance score |
| `shadowSecurity` | Decimal(5,2)? | `shadow_security` | Shadow security score |
| `preFreezeScores` | Json? | `pre_freeze_scores` | Snapshot: `{ trustScore, reliability, performance, compliance, security }` |
| `frozenAt` | DateTime? | `frozen_at` | When the agent was frozen (null when active) |

All fields are nullable (backwards compatible). Existing agents are unaffected.

**Migration**: `npx prisma migrate dev --name add_shadow_scores`

### Why JSON for `preFreezeScores`?
The pre-freeze data is a snapshot used only during exoneration. It does not need to be independently queried or indexed. A single JSON column is cleaner than 5 additional Decimal columns for data that is read/written as a unit.

---

## 8. Backend Implementation

### File: `src/services/reputation/prisma/schema.prisma`
Add 6 new fields to `ReputationScore` (see Section 7).

### File: `src/services/reputation/src/services/reputationService.ts`

**8A. Modify `updateScore()` (~line 297)**

Replace the frozen agent 403 error with shadow scoring logic:

```
Current behavior (frozen):
  throw new Error('score updates blocked')   → HTTP 403

New behavior (frozen):
  1. Read shadow values (or pre-freeze as fallback for first update)
  2. Create a synthetic "score" object using shadow values instead of real values
  3. Run calculateAdjustments() against shadow values
  4. Write results to shadow_* columns (not real score columns)
  5. Still update counters (totalInteractions, successfulActions, etc.)
  6. Still create trust signals (for audit trail)
  7. Do NOT recalculate visible trust score
  8. Return current score (still shows 30)

Blacklisted: still throws error (permanent block, no shadow)
```

**8B. Modify freeze logic (2 places)**

In `freezeAndLockTrust()` (~line 1170) and `setInvestigationState()` when `newState === 'frozen'` (~line 1122):
- Before overwriting scores to 30, store pre-freeze snapshot in `preFreezeScores` JSON
- Initialize shadow fields at pre-freeze values
- Set `frozenAt` to current timestamp

**8C. Modify blacklist logic (2 places)**

In `hardResetAndBlacklist()` (~line 1230) and `setInvestigationState()` when `newState === 'blacklisted'`:
- Clear shadow fields, preFreezeScores, frozenAt (all set to null)

**8D. Modify unfreeze logic**

In `unfreezeAgent()` (~line 1272):
- Clear shadow fields, preFreezeScores, frozenAt
- Scores stay at 30 (existing behavior for escrow slash rejection)

**8E. New method: `exonerateAgent()`**

Parameters: `agentDid, reason, evidence?, neutralizeSignalId?`

Returns: `{ previousState, restoredScores, heldGains, patienceBonus, finalTrustScore }`

Full logic (see Section 6 data flow):
1. Validate agent is frozen or investigating
2. Load pre-freeze scores and shadow scores
3. Calculate held gains (positive deltas only) and penalties (negative deltas)
4. Apply patience bonus: 0.5x on gains, 1.0x on penalties
5. Neutralize trigger signal if specified (set weight to 0)
6. Create exoneration annotation signal (positive, weight 0.3)
7. Update DB with final scores, clear shadow/preFreeze/frozenAt, set state to active
8. Recalculate trust score and invalidate caches

**8F. Expand `getAgentsByInvestigationState()` (~line 1309)**

Add to Prisma `select` and return mapping: `reliabilityScore`, `performanceScore`, `complianceScore`, `securityScore`, `firstSeen`, `totalInteractions`, `fraudIncidents`, `violations`, `warnings`, `frozenAt`, `preFreezeScores`, `shadowReliability`, `shadowPerformance`, `shadowCompliance`, `shadowSecurity`

### File: `src/services/reputation/src/routes/reputation.ts`

**8G. New endpoint: `POST /:agentDid/exonerate`**

Admin-only. Placed alongside existing `/:agentDid/escrow-action` and `/:agentDid/state` routes.

Zod validation: `reason: z.string().min(10).max(2000)`, `evidence: z.string().optional()`, `neutralizeSignalId: z.string().uuid().optional()`

---

## 9. Frontend Implementation

### File: `website/js/dashboard-charts.js`

**9A. New function: `createRadarChart(axes, size, options)`**

Pure SVG radar chart for the 4 trust pillars. Follows existing patterns: returns HTML string, uses `uid()` for unique IDs, `@keyframes` animation, dark theme colors.

4-axis polygon (top=Reliability, right=Performance, bottom=Compliance, left=Security). Background grid at 25/50/75/100%, data polygon with semi-transparent fill.

### File: `website/js/api.js`

**9B. New API methods:**

| Method | Endpoint | Service |
|--------|----------|---------|
| `reputation.exonerate(agentDid, data)` | `POST /reputation/:did/exonerate` | reputation:3006 |
| `anomalyDetection.getLatest(agentDid)` | `GET /detect/:did` | anomaly:3008 |
| `anomalyDetection.getHistory(agentDid)` | `GET /anomaly/agents/:did/history` | anomaly:3008 |
| `dvn.createRound(data)` | `POST /rounds/create` | verifier:3010 |
| `dvn.getRound(roundId)` | `GET /rounds/:id` | verifier:3010 |
| `dvn.listRounds(params)` | `GET /rounds` | verifier:3010 |

All use existing nginx routes (no nginx changes needed).

### File: `website/pages/dashboard-investigations.html`

**9C. Replace action modal HTML**

Replace the existing `actionModal` (560px wide, simple info + reason + buttons) with a wider (900px) review modal containing:

1. **Evidence Header**: DID, trigger source badge, incident timestamp (`frozenAt`), locked score (30) vs shadow score
2. **Behavioral Sub-tabs**: [Pillars] [Timeline] [Anomaly] with content panels
3. **Gavel Grid**: 4 action buttons (exonerate/extend/convict/hardreset) in a 2x2 grid
4. **Audit Form**: Slide-in section after action selection with resolution textarea (10-2000 chars + counter), evidence URL input, and confirm button
5. **DVN Status**: Section in evidence header showing DVN round status if one exists

**9D. CSS additions**

New CSS classes for: `.review-modal`, `.review-evidence`, `.review-subtabs`, `.review-subtab`, `.review-panel`, `.gavel-grid`, `.gavel-btn` (4 color variants), `.review-audit-form`, `.char-counter`, `.pillar-bar-row`, `.risk-badge` (4 severity variants), `.dvn-status`, responsive breakpoints.

### File: `website/js/dashboard-investigations.js`

**9E. Replace `confirmAction()` with `openReviewModal(agentDid)`**

New flow:
1. Read agent data from `investigationsState.agents` (now includes pillar scores, frozenAt, shadow scores)
2. Instant-render evidence header from cached data
3. Parallel async fetches: signals (timeline), anomaly detection, DVN rounds
4. Render radar chart + gradient bars, sparkline, anomaly comparison
5. Show gavel buttons based on state (investigating: all 4; frozen: exonerate + hardreset; blacklisted: none). Each button has a `title` tooltip -- the Exonerate tooltip dynamically computes the projected trust score from shadow data

**9F. Gavel action handler**

On button click: show audit form → validate resolution (10-2000 chars) → call appropriate API → show result notification → refresh table → close modal.

Action mapping:
- `exonerate` → `DAT_API.reputation.exonerate()`
- `extend` → `DAT_API.reputation.setInvestigationState()` → investigating
- `convict` → `DAT_API.reputation.escrowAction()` → freeze
- `hardreset` → `DAT_API.reputation.escrowAction()` → blacklist

**9G. Modify `renderInvestigationsTable()`**

Replace per-agent freeze/unfreeze/blacklist buttons with a single "Review" button that opens `openReviewModal()`. Keep state-change dropdown as secondary quick-action. For frozen/investigating agents, the trust score column shows a **shadow vitality indicator** inline: `30 (72.4)` where the parenthesized value is the computed shadow trust score, color-coded green (≥50), amber (30-49), or red (<30). Trend arrows use the shadow delta when available.

**9H. DVN audit button & consensus progress bar**

"Request DVN Audit" button in evidence header. On click: `DAT_API.dvn.createRound({ agentDid, requestedLevel: 'standard', requesterDid: orgDid })`.

**Immediate feedback**: After round creation, an initial progress bar renders immediately into `#reviewDvnStatus` (0/0 verifiers, "Round created — waiting for verifiers to respond..."). The `dvnRoundRequested` flag prevents `renderDvnStatus()` from hiding this initial state before the first API poll returns data.

**Polling**: `pollDvnStatus(agentDid)` fires the first poll after 1 second, then every 10 seconds. Polls `GET /rounds?agentDid=...&limit=1` and calls `renderDvnStatus()` which renders: DVN Round status badge, consensus progress bar (fill based on `respondedV / totalV`), and completion status. Admin notification via `showNotification()` on final state transition.

**API envelope**: Verifier service returns `{ success, data: { rounds } }`. All DVN functions (`renderDvnStatus`, `pollDvnStatus`, `loadReviewAsyncData`) unwrap this envelope before accessing rounds.

**Modal reopen**: `loadReviewAsyncData()` detects existing rounds on modal open, disables button to "Requested", and resumes polling for active rounds.

**Poll cleanup**: `stopDvnPolling()` cancels `dvnPollTimeoutId` + `dvnPollIntervalId` on modal open, modal close, and new poll start — prevents stale data from a previous agent's DVN poll leaking into a different agent's modal.

---

## 10. API Reference

### New Endpoint

```
POST /api/v1/reputation/:agentDid/exonerate
Authorization: Admin (session cookie or X-Admin-Secret header)

Request Body:
{
  "reason": "Investigation complete. Agent behavior was legitimate. Anomaly was a false positive.",
  "evidence": "https://audit.example.com/report/12345",
  "neutralizeSignalId": "uuid-of-trigger-signal"
}

Response (200):
{
  "agentDid": "did:dat:testnet:agent_abc123",
  "previousState": "frozen",
  "restoredScores": {
    "reliability": 83.25,
    "performance": 75.60,
    "compliance": 70.00,
    "security": 80.00
  },
  "heldGains": {
    "reliability": 2.50,
    "performance": 1.20,
    "compliance": 0,
    "security": 0
  },
  "patienceBonus": {
    "reliability": 1.25,
    "performance": 0.60,
    "compliance": 0,
    "security": 0
  },
  "finalTrustScore": 77.56,
  "timestamp": "2026-02-12T15:30:00.000Z"
}

Errors:
  400: Agent is active or blacklisted (cannot exonerate)
  400: Validation error (reason too short/long)
  404: Agent not found
```

### Modified Endpoint

```
GET /api/v1/reputation/admin/investigating
Response now includes additional fields per agent:
{
  "agents": [{
    "agentDid": "...",
    "investigationState": "frozen",
    "trustScore": 30,
    "reliabilityScore": 30,      // NEW
    "performanceScore": 30,      // NEW
    "complianceScore": 30,       // NEW
    "securityScore": 30,         // NEW
    "firstSeen": "...",          // NEW
    "totalInteractions": 1250,   // NEW
    "fraudIncidents": 0,         // NEW
    "violations": 1,             // NEW
    "warnings": 0,               // NEW
    "frozenAt": "...",           // NEW
    "preFreezeScores": {...},    // NEW
    "shadowReliability": 84.5,   // NEW
    "shadowPerformance": 76.2,   // NEW
    "shadowCompliance": 70.0,    // NEW
    "shadowSecurity": 80.0       // NEW
  }]
}
```

---

## 11. Files Modified

### Backend (4 files)
| File | Changes |
|------|---------|
| `src/services/reputation/prisma/schema.prisma` | Add 6 fields to ReputationScore |
| `src/services/reputation/src/services/reputationService.ts` | Shadow scoring in updateScore(), exonerateAgent(), freeze/unfreeze/blacklist modifications, expanded getAgentsByInvestigationState() |
| `src/services/reputation/src/routes/reputation.ts` | Add POST /:agentDid/exonerate endpoint |
| `src/services/reputation/src/routes/signals.ts` | (minor) Signal neutralization support (set weight to 0) |

### Frontend (4 files)
| File | Changes |
|------|---------|
| `website/js/dashboard-charts.js` | Add createRadarChart() SVG function |
| `website/js/api.js` | Add reputation.exonerate(), anomalyDetection.*, dvn.* namespaces |
| `website/js/dashboard-investigations.js` | Replace confirmAction() with openReviewModal(), gavel action handlers, signal timeline, anomaly tab, DVN integration |
| `website/pages/dashboard-investigations.html` | Replace action modal HTML, add review modal CSS |

### Section 14 Changes (Force Resolve & Consensus Timeout — Implemented)
| File | Changes |
|------|---------|
| `src/services/verifier/src/routes/rounds.ts` | Added PUT /:roundId/resolve endpoint (admin force resolve) |
| `src/services/verifier/src/services/roundService.ts` | Added forceResolve() method — sets status, finalDecision, completedAt, metadata.forceResolved |
| `website/js/api.js` | Added dvn.resolveRound(roundId, decision, reason) method |
| `website/js/dashboard-investigations.js` | Force Pass/Fail buttons in renderDvnStatus(), timeout state after 5 min, forceResolveDvn() handler, dvnTimedOut state variable |
| `website/pages/dashboard-investigations.html` | CSS for force resolve buttons (.dvn-force-resolve, .dvn-force-btn) and timeout state (.dvn-progress-result.timed-out) |

### No Changes Needed
- nginx.conf (existing routes cover /detect, /rounds, /anomaly — `/api/v1/rounds` prefix routes to verifier:3010)
- anomaly-detection service (using existing endpoints)
- Other dashboard pages (change is scoped to investigations page)

---

## 12. Verification Plan

1. **Schema migration**: Run migration locally, verify 6 new columns in `reputation_scores` table
2. **Shadow scoring**: Freeze an agent → POST score updates → verify shadow_* columns update while visible scores stay at 30, verify trust signals are still created
3. **Exoneration**: POST /exonerate → verify scores restore to pre-freeze + 0.5x held gains, state returns to active, shadow/preFreeze/frozenAt cleared, exoneration signal created
4. **Backward compat**: Verify existing freeze/unfreeze/blacklist flows still work (escrow actions, state changes)
5. **Review modal**: Open on investigating/frozen agent → verify evidence header, locked vs shadow scores display
6. **Radar chart**: Verify 4-pillar chart renders correctly with data polygon
7. **Signal timeline**: Verify sparkline shows 48h of bucketed signal activity
8. **Anomaly tab**: Verify graceful 404 handling; if data available, verify model scores and anomaly list
9. **Gavel actions**: Test all 4 with resolution text + evidence URL, verify correct API calls and result notifications
10. **DVN audit**: Click "Request DVN Audit" → verify round creation, progress bar appears immediately, button changes to "Requested"
11. **DVN reopen**: Close and reopen modal → verify progress bar persists, button stays "Requested", no stale data from other agents
12. **DVN poll cleanup**: Open Agent A review → request DVN → close → open Agent B review → verify no DVN data leaks from Agent A
13. **Audit trail**: Verify exoneration creates signal with metadata (preFreezeScores, heldGains, patienceBonus)
14. **Deploy**: Rebuild reputation-service, run migration on VPS, restart nginx
15. **Grep check**: No remaining `confirmAction(` calls for investigation actions

---

## 13. DVN Consensus Progress Bar (Implemented)

### What Was Built

The DVN integration now has a full visual consensus tracking system in the review modal:

**Immediate feedback**: When the admin clicks "Request DVN Audit," a progress bar appears instantly — before the first API poll. This shows "DVN Round: Pending" with an empty progress track and "Round created — waiting for verifiers to respond..." text.

**Real-time polling**: After 1 second, the first API poll fires. Subsequent polls run every 10 seconds for up to 5 minutes. Each poll updates the progress bar with actual verifier response data.

**Progress bar states**:
| State | Bar Color | Display |
|-------|-----------|---------|
| In progress, 0 verifiers | Indigo | `0 / 0 verifiers` + "waiting for verifiers..." |
| In progress, partial | Indigo | `2 / 5 verifiers` + "Awaiting 3 more responses..." |
| Completed, passed | Green | `5 / 5 verifiers` + "✓ Verification Passed" |
| Completed, failed | Red | `5 / 5 verifiers` + "✗ Verification Failed" |

**Admin notifications**: When a round transitions to a final state:
- Passed: "DVN Audit Complete: Verification PASSED for [DID]. Consider Exoneration."
- Failed: "DVN Audit Complete: Verification FAILED for [DID]. Consider Hard Reset."

**Modal reopen persistence**: When closing and reopening the modal, the system detects existing rounds via `loadReviewAsyncData()`, renders the progress bar from API data, disables the button to "Requested," and resumes polling for active rounds.

**Poll isolation**: `stopDvnPolling()` cancels any active poll timeout/interval on modal open, close, and new poll start. This prevents a previous agent's DVN data from leaking into a different agent's modal.

### Technical Details

**API envelope**: The verifier service (port 3010) returns `{ success: true, data: { rounds: [...] } }`. All DVN functions unwrap this envelope: `renderDvnStatus()`, `pollDvnStatus()`, and `loadReviewAsyncData()`.

**DOM elements**:
- `#reviewDvnBtn` — "Request DVN Audit" / "Requested" button in evidence header
- `#reviewDvnInline` — Status text next to button ("DVN round created — verifiers notified")
- `#reviewDvnStatus` — Progress bar container below sub-tabs (starts `display:none`, shown by `renderDvnStatus()`)

**State variables**:
- `dvnRoundRequested` (boolean) — Prevents `renderDvnStatus()` from hiding the initial progress bar before API data arrives
- `dvnPreviousStatus` (string) — Tracks round status for transition detection (notification trigger)
- `dvnPollTimeoutId` / `dvnPollIntervalId` — Track active poll for cleanup

### Current Limitation

No verifier agents are registered (Phase 4 infrastructure). All rounds stay at `status: "submitted"` with `assignmentCount: 0` and `voteCount: 0`. The progress bar shows "0/0 verifiers" indefinitely. This is addressed by Force Resolve and Consensus Timeout in Section 14.

---

## 14. DVN Force Resolve & Consensus Timeout (Implemented)

### Problem

Without registered verifier agents, DVN rounds cannot reach consensus. The progress bar stays at "0/0 verifiers" forever. This prevents end-to-end testing of the exoneration and hard reset flows, and in production, rounds should never hang indefinitely.

### 14A. Force Resolve (Admin Override)

**Purpose**: Allow admins to manually resolve a DVN round when no verifiers are available, enabling the full investigation workflow to be exercised.

**Trigger condition**: A round has `assignmentCount === 0` AND is older than 60 seconds.

**UI changes** (review modal):
- When the trigger condition is met, show two buttons below the progress bar: **"Force Pass"** (green) and **"Force Fail"** (red)
- Label: "No verifiers available. Admin can force-resolve this round."
- On click: Call `PUT /api/v1/rounds/:roundId/resolve` with `{ decision: 'approved' | 'rejected', resolvedBy: 'admin' }`
- After resolve: Progress bar updates to final state (green "✓ Passed" or red "✗ Failed"), admin notification fires, Force buttons disappear

**Backend changes** (verifier service, port 3010):
- New endpoint: `PUT /api/v1/rounds/:roundId/resolve` (admin-only)
- Validates round exists and is not already completed
- Sets `status` to `approved` or `rejected`, `finalDecision` to the decision, `completedAt` to now
- Returns updated round data

**Reputation integration**:
- Force Pass → Treat as positive DVN consensus signal → Can support Exoneration decision
- Force Fail → Treat as negative DVN consensus signal → Can support Hard Reset decision
- The DVN result is advisory — the admin still makes the final gavel decision

### 14B. Consensus Timeout

**Purpose**: Prevent rounds from hanging indefinitely, even in production with real verifiers.

**Timeout window**: 5 minutes (matches the existing UI poll window of 30 polls × 10 seconds).

**Implementation approach**:

**Option A — Frontend timeout (simpler, implement first)**:
- After 5 minutes of polling with no completion, show a "Timed Out" state in the progress bar
- Display: amber bar, "⏱ Consensus Timed Out — No verifier responses received"
- Show the Force Resolve buttons (same as 14A)
- The round stays "submitted" in the database — the timeout is a UI-only concept

**Option B — Backend timeout (production-ready, implement later)**:
- Background worker in verifier service checks for rounds older than the configured timeout
- Transitions round to `status: 'timed_out'` in the database
- `renderDvnStatus()` handles the `timed_out` status with amber styling

**Reputation impact of timeout**: Neutral. No signal is created. The agent's shadow score remains unchanged. The admin can still take gavel actions based on other evidence (anomaly data, signal timeline). The timeout simply means "DVN could not provide input on this case."

### 14C. Implementation Plan

**Phase 1 — Frontend timeout + Force Resolve UI** (implement now):

| Step | Details |
|------|---------|
| 1. Add Force Resolve buttons | In `renderDvnStatus()`: when round exists with `assignmentCount === 0` and age > 60s, render "Force Pass" and "Force Fail" buttons |
| 2. Add timeout state | In `pollDvnStatus()`: after 30 polls (5 min), render "Timed Out" state with Force buttons |
| 3. Backend endpoint | `PUT /api/v1/rounds/:roundId/resolve` in verifier service — admin auth, validates round, sets final status |
| 4. Wire button handlers | `forceResolveDvn(roundId, decision)` → calls resolve endpoint → re-renders progress bar → fires notification |
| 5. Update nginx | Add `/api/v1/rounds/:id/resolve` route to verifier upstream (if not already covered by `/api/v1/rounds` prefix) |

**Phase 2 — Backend timeout worker** (implement with Phase 4 verifier onboarding):

| Step | Details |
|------|---------|
| 1. Configurable timeout | `DVN_ROUND_TIMEOUT_MS` env var (default: 300000 = 5 min) |
| 2. Background worker | `setInterval` in verifier service checks for expired rounds |
| 3. Status transition | `submitted` → `timed_out` after timeout, with `completedAt` set |
| 4. Frontend handling | `renderDvnStatus()` handles `timed_out` status (amber bar, neutral text) |

### 14D. Data Flow: Force Resolve

```
Admin sees "0/0 verifiers" for 60+ seconds
  ↓
Force Pass / Force Fail buttons appear
  ↓
Admin clicks "Force Pass"
  ↓
Frontend: PUT /api/v1/rounds/:roundId/resolve
  { decision: "approved", resolvedBy: "admin" }
  ↓
Verifier service: Update round status, set finalDecision, completedAt
  ↓
Response: Updated round data
  ↓
Frontend: renderDvnStatus() shows green "✓ Verification Passed (Admin Override)"
  ↓
Notification: "DVN Audit Complete: Verification PASSED (Admin Override). Consider Exoneration."
  ↓
Admin clicks Exonerate → standard exoneration flow (Section 5)
```

---

## 15. DVN Internal Oracle Mode (Future)

### Concept

Until external verifier agents are onboarded, the platform can use its own Anomaly Detection Service (port 3008) as an automated "internal oracle" to provide DVN-like consensus without human verifiers.

### How It Would Work

1. **Auto-attestation**: When a DVN round is created, the system automatically queries the anomaly detection service for the agent's latest risk assessment
2. **Risk-to-verdict mapping**:
   - ML risk "Low" → auto-submit positive consensus (equivalent to "Pass")
   - ML risk "Medium" → leave round open for admin review (no auto-vote)
   - ML risk "High" / "Critical" → auto-submit negative consensus (equivalent to "Fail")
3. **UI indicator**: Progress bar tooltip shows "System currently in Internal Oracle mode. Verdict based on Anomaly Detection baseline."
4. **Transition**: When real verifiers register, Internal Oracle becomes one vote among many rather than the sole decider

### Why This Is Deferred

- **Cross-service dependency**: Creates a new coupling between anomaly-detection (port 3008) and verifier (port 3010) that doesn't exist today
- **ML maturity**: The anomaly detection models need more training data to be reliable as an automated judge
- **Complexity**: Auto-voting requires careful design around edge cases (what if anomaly service is down? what if model returns inconclusive results?)
- **Force Resolve covers the immediate need**: Admins can manually resolve rounds today, making the full investigation flow testable without the complexity of automated oracle voting

### Prerequisites for Implementation

1. Anomaly detection service has processed sufficient training data (>1000 events per agent class)
2. False positive rate of ML models is documented and acceptable for automated decisions
3. Verifier service has an internal API for submitting programmatic votes (not just human verifier votes)
4. Feature flag `ENABLE_INTERNAL_ORACLE` for gradual rollout
