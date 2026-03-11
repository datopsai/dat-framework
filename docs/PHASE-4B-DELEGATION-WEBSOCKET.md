# DAT Agent Phase 4B — Trust Signals, Delegation Hardening, WebSocket Streaming (v1.0.0)

## Overview

Phase 4B extends the multi-agent delegation system (Phase 4A) with three features that close critical gaps in trust attribution, network resilience, and real-time communication.

| Feature | Problem Solved | Lines Changed |
|---------|---------------|---------------|
| Trust Propagation Signals | Delegation outcomes don't feed trust scores — delegators and delegatees gain nothing from successful work or good judgment | ~120 across 4 files |
| Cross-Service Delegation Hardening | A single fetch failure kills external delegation — no health check, no retry, no mandatory signature enforcement | ~100 across 3 files |
| WebSocket Streaming | SSE is unidirectional (server→client) — clients can't cancel tasks or approve HITL actions through the event stream | ~550 across 4 files |

All three features are deployed and operational.

---

## Feature 1: Trust Propagation Signals

### Problem

In Phase 4A, delegation is fire-and-forget from a trust perspective. A delegatee that consistently completes work gets no reliability credit. A delegator that consistently picks the right specialist for each job gets no judgment credit. There's no accountability signal when delegation fails either.

### Solution: Dual Attribution

Every delegation outcome emits **two** trust signals — one for the delegatee (work execution quality) and one for the delegator (judgment quality):

```
Delegation Completes Successfully:
  → Delegatee gets: delegation_execution_success (reliability +3, performance +2)
  → Delegator gets: delegation_judgment_good   (reliability +3, performance +2)

Delegation Fails:
  → Delegatee gets: delegation_execution_failure (reliability -4, performance -3)
  → Delegator gets: delegation_judgment_bad      (reliability -4, performance -3)
```

### Anti-Gaming Guards

Trust signals are **skipped** in two scenarios to prevent gaming:

1. **Self-delegation** (`delegatorDid === delegateeDid`): An agent delegating to itself shouldn't earn trust from both sides
2. **Fleet-internal delegation** (same org AND `AGENT_ROLE === 'orchestrator'`): Orchestrator→specialist delegation within the same fleet is auto-approved and predetermined — it doesn't demonstrate judgment quality

### Data Flow

```
DelegationService.delegateTask()
  → pollDelegationResult() returns completed/failed
  → Check: !isSelfDid && !isFleetInternal && (completed || failed)
  → TrustGate.reportDelegationOutcome()
    → DATFrameworkAgent.reportReputationEvent('delegation_success', ...)
      → POST /api/v1/reputation/{delegateeDid}/update  (execution signal)
      → POST /api/v1/reputation/{delegatorDid}/update   (judgment signal)
    → ReputationService.calculateAdjustments()
      → case 'delegation_success': reliability +3, performance +2, successfulActions++
      → case 'delegation_failure': reliability -4, performance -3, failedActions++
    → TrustSignal created with:
      → category: 'delegation'
      → source: details.source (typically 'dat_agent_framework')
      → signal: 'delegation_execution_success' | 'delegation_judgment_good' | etc.
      → weight: +0.5 (success) or -0.6 (failure)
```

### Signal Metadata

Each trust signal carries structured metadata for audit trail:

```json
{
  "source": "dat_agent_framework",
  "action": "delegation_completed",
  "taskId": "task_abc123",
  "type": "delegation_execution",
  "delegatorDid": "did:dat:testnet:agent_1fb5...",
  "effectiveTrust": 57.2,
  "stepsUsed": 5
}
```

For judgment signals, `type` is `delegation_judgment` and `action` is `delegation_judgment_good` or `delegation_judgment_bad`.

### Files Modified

| File | Change |
|------|--------|
| `dat-agent/src/services/trustGate.ts` | Added `reportDelegationOutcome()` method (~30 lines) |
| `dat-agent/src/services/delegationService.ts` | Wired signal emission in `delegateTask()` after poll result (~10 lines), accepts `TrustGate` in constructor |
| `dat-agent/src/services/orchestrator.ts` | Passes `TrustGate` when constructing `DelegationService` (1 line) |
| `dat-agent/src/services/datAgentIdentity.ts` | Added `'delegation_success' \| 'delegation_failure'` to event type union |
| `reputation/src/services/reputationService.ts` | Added `delegation_success` and `delegation_failure` cases in `calculateAdjustments()` switch block (~40 lines), expanded `TrustSignalInput` category/source types |
| `reputation/src/routes/signals.ts` | Added `'delegation'` to Zod category validation enum |

### Dashboard Integration

Delegation signals appear on the Audit Logs page:

- Filter dropdown options: "Delegation Success", "Delegation Failure"
- Signal names in `auditSignals` array: `delegation_execution_success`, `delegation_execution_failure`, `delegation_judgment_good`, `delegation_judgment_bad`

Files: `website/js/dashboard-audit.js`, `website/pages/dashboard-audit.html`

---

## Feature 2: Cross-Service Delegation Hardening

### Problem

External delegation (via gateway A2A proxy to agents on other hosts) uses a single `fetch()` call. If that call fails due to a transient network issue, the entire delegation fails immediately. There's no health check to detect unreachable agents before wasting time, no retry mechanism, and no mandatory signature enforcement for external agents.

### Solution

Three hardening mechanisms added to `DelegationService`:

### 2a. Health Check

Before external delegation, check if the target agent is reachable:

```typescript
private async checkAgentHealth(endpoint: string): Promise<boolean> {
  try {
    const res = await fetch(`${endpoint}/health`, {
      signal: AbortSignal.timeout(DELEGATION_HEALTH_TIMEOUT_MS), // 3s
    });
    return res.ok;
  } catch {
    return false;
  }
}
```

The health check runs against the target agent's endpoint (from their agent card) before the A2A delegation call. If the agent is unreachable, the delegation fails fast with a clear error instead of timing out during the actual task submission.

### 2b. Retry with Exponential Backoff

All external delegation HTTP calls use `fetchWithRetry()`:

```
Attempt 1: fetch(url) → failure → wait 1s
Attempt 2: fetch(url) → failure → wait 2s
Attempt 3: fetch(url) → failure → throw last error
```

Configuration constants (in `types/index.ts`):

| Constant | Value | Purpose |
|----------|-------|---------|
| `DELEGATION_HEALTH_TIMEOUT_MS` | 3000 | Health check timeout |
| `DELEGATION_MAX_RETRIES` | 2 | Max retry attempts for delegation calls |
| `DELEGATION_RETRY_BASE_MS` | 1000 | Base delay for exponential backoff (1s, 2s, 4s) |

Applied to:
- A2A task submission (`POST /gateway/a2a/v1/tasks`)
- Delegation result polling (uses `maxRetries: 1` for polling calls — they repeat anyway)

### 2c. Mandatory Ed25519 Signatures for External Agents

The A2A receiver (`routes/a2a.ts`) now enforces signature verification:

```
Incoming delegation request:
  → Has X-DAT-Signature + X-DAT-Timestamp + X-DAT-Nonce headers?
    → YES: Verify Ed25519 signature via DID Document resolution
      → Valid: Accept
      → Invalid: 401 INVALID_SIGNATURE
    → NO: Check X-DAT-Fleet-Internal header
      → 'true': Accept (fleet-internal, same Docker network)
      → absent: 401 SIGNATURE_REQUIRED
```

**Fleet-internal agents** (same Docker network, same org) skip signature for backward compatibility — they communicate over trusted private networks. **External agents** MUST provide Ed25519 signatures.

### Files Modified

| File | Change |
|------|--------|
| `dat-agent/src/services/delegationService.ts` | Added `checkAgentHealth()` and `fetchWithRetry()` methods (~45 lines), wired into external delegation path |
| `dat-agent/src/types/index.ts` | Added 3 delegation hardening constants |
| `dat-agent/src/routes/a2a.ts` | Mandatory Ed25519 check for external agents (~15 lines), fleet-internal bypass via header |

---

## Feature 3: WebSocket Streaming

### Problem

SSE (Server-Sent Events) is unidirectional — the server pushes step/completion events to the client, but the client can only send commands via separate HTTP requests. This creates three UX gaps:

1. Canceling a task requires a separate `PUT /:taskId/cancel` HTTP call
2. Approving/rejecting HITL actions requires a separate `POST /:taskId/approvals/:approvalId/respond` call
3. No efficient way to manage multiple task subscriptions from a single connection

### Solution: Bidirectional WebSocket

A WebSocket endpoint at `/api/v1/agent/ws` supports both server→client streaming and client→server commands through a single persistent connection. SSE remains as a fallback for environments that don't support WebSocket.

### Architecture

```
Browser                           dat-agent-service
  │                                      │
  ├──── HTTP Upgrade ──────────────────► │
  │     Cookie: dat_api_key=xxx          │
  │                                      ├─── authenticateUpgrade()
  │                                      │    cookie → SHA256 → Redis session
  │ ◄──── 101 Switching Protocols ──────┤
  │                                      │
  ├──── { type: 'subscribe',     ──────► │ ── Redis SUBSCRIBE dat:agent:stream:{taskId}
  │       taskId: 'abc' }                │
  │                                      │
  │ ◄──── { type: 'step', ... }  ───────┤ ◄── Redis Pub/Sub event
  │ ◄──── { type: 'step', ... }  ───────┤
  │ ◄──── { type: 'approval_requested' }┤
  │                                      │
  ├──── { type: 'approve',       ──────► │ ── POST /tasks/:id/approvals/:id/respond
  │       taskId, approvalId }           │    (internal, same process)
  │                                      │
  │ ◄──── { type: 'approval_resolved' }─┤
  │ ◄──── { type: 'complete', ... } ────┤
  │                                      │
  ├──── { type: 'unsubscribe',   ──────► │ ── Redis UNSUBSCRIBE
  │       taskId: 'abc' }               │
  │                                      │
  │ ◄──── { type: 'heartbeat' }  ───────┤ (every 30s)
```

### Authentication

WebSocket upgrade requests are authenticated using the same session mechanism as REST endpoints:

1. **Cookie-based session**: Read `dat_api_key` cookie from upgrade request → SHA-256 hash → Redis session lookup → validate expiry → extract userId, role, organizationDid, approvalRoles
2. **Admin-secret header**: `X-Admin-Secret` header (for service-to-service — Telegram/Slack/Teams bots)

Unauthenticated upgrade requests receive `HTTP/1.1 401 Unauthorized` and the socket is destroyed.

### Client Message Protocol

| Message Type | Fields | Description | Auth Check |
|-------------|--------|-------------|------------|
| `subscribe` | `taskId` | Subscribe to real-time task events | Ownership check (admin sees all, non-admin sees own tasks only) |
| `unsubscribe` | `taskId` | Stop receiving events for a task | None (cleanup only) |
| `cancel` | `taskId` | Cancel a running task | Ownership check + status check (only running/pending) |
| `approve` | `taskId`, `approvalId`, `comment?` | Approve a HITL action | Ownership check + role validation + multi-sig resolution |
| `reject` | `taskId`, `approvalId`, `comment?` | Reject a HITL action | Same as approve |
| `ping` | — | Keepalive | None |

### Server Message Protocol

| Message Type | Fields | Description |
|-------------|--------|-------------|
| `subscribed` | `taskId` | Confirmation of subscription |
| `unsubscribed` | `taskId` | Confirmation of unsubscription |
| `step` | `taskId`, step data | ReAct loop iteration (thought, action, observation) |
| `complete` | `taskId`, `status`, `result` | Task completed |
| `failed` | `taskId`, `status`, `error` | Task failed |
| `cancelled` | `taskId` | Task cancelled |
| `approval_requested` | `taskId`, `approvalId`, approval data | HITL action pending approval |
| `approval_resolved` | `taskId`, `approvalId`, `decision` | Approval decision rendered |
| `cancel_confirmed` | `taskId` | Cancel request acknowledged |
| `approval_response` | `taskId`, `approvalId`, `status` | Approval vote recorded |
| `heartbeat` | `timestamp` | Server keepalive (every 30s) |
| `pong` | `timestamp` | Response to client ping |
| `error` | `message`, `taskId?` | Error (invalid JSON, auth failure, not found, etc.) |

### Subscription Lifecycle

Each WebSocket connection maintains a `Map<taskId, RedisSubscriber>`:

1. **Subscribe**: Verify task ownership → create Redis subscriber → subscribe to `dat:agent:stream:{taskId}` → forward events as JSON
2. **Events flow**: Redis Pub/Sub → parse JSON → forward to WebSocket
3. **Unsubscribe**: Unsubscribe Redis channel → disconnect subscriber → remove from map
4. **Connection close**: Clear heartbeat interval → unsubscribe all Redis channels → disconnect all subscribers → clear map

### HITL Approval via WebSocket

The approval flow through WebSocket mirrors the REST endpoint but adds multi-sig threshold validation:

```
Client sends: { type: 'approve', taskId, approvalId }
  → Verify task ownership
  → Load approval record from Prisma
  → Check approval not already resolved
  → Record vote (approved, voter: userId, voterRole)
  → Check multi-sig resolution:
    → Veto: any rejection → resolved as 'rejected'
    → Count met AND roles filled → resolved as 'approved'
    → Admin super-approve: single admin vote resolves regardless of threshold
  → If resolved: update approval status, publish Redis Pub/Sub event
  → Send { type: 'approval_response', status: 'recorded' | 'resolved' }
```

### WebSocket-First Frontend Strategy

The dashboard agent page (`dashboard-agent.js`) implements WebSocket-first with SSE fallback:

```javascript
function openStream(taskId) {
  // Try WebSocket first via api.js connectWebSocket()
  const wsUrl = `wss://${location.host}/api/v1/agent/ws`;
  try {
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'subscribe', taskId }));
    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      handleTaskEvent(data); // Same handler for both WS and SSE
    };
    ws.onerror = () => {
      ws.close();
      connectSSE(taskId); // Fallback to SSE
    };
  } catch {
    connectSSE(taskId); // Fallback
  }
}
```

Cancel and approval actions route through WebSocket when available:

```javascript
function cancelTask(taskId) {
  if (window._taskWs?.readyState === WebSocket.OPEN) {
    window._taskWs.send(JSON.stringify({ type: 'cancel', taskId }));
  } else {
    DAT_API.agent.cancelTask(taskId); // HTTP fallback
  }
}
```

### Files Modified

| File | Change |
|------|--------|
| `dat-agent/src/routes/websocket.ts` | **NEW** (~554 lines) — Full WebSocket server implementation |
| `dat-agent/src/index.ts` | `http.createServer(app)` + `setupWebSocket(server)` + `setWsOrchestrator(orchestrator)` |
| `dat-agent/package.json` | Added `ws@^8.18.0` and `@types/ws@^8.5.13` |
| `website/js/api.js` | Added `connectWebSocket()` method |
| `website/js/dashboard-agent.js` | WebSocket-first `openStream()` with SSE fallback, cancel/approve via WS |
| `website/pages/dashboard-agent.html` | Cache version bumps |

### Infrastructure

- **Nginx**: Already has WebSocket headers (`Upgrade`, `Connection`) on the `/api/v1/agent` location block — no nginx changes needed
- **No new Docker containers**: WebSocket runs inside existing dat-agent-service process
- **No schema migration**: Uses existing AgentTask, TaskApproval, ApprovalVote Prisma models

---

## Configuration

### Environment Variables

No new environment variables. All features use existing configuration:

| Variable | Used By | Purpose |
|----------|---------|---------|
| `REPUTATION_ADMIN_SECRET` | WebSocket auth | Admin-secret authentication for service-to-service WS connections |
| `AGENT_ROLE` | Trust signals | Fleet-internal detection (`orchestrator` skips trust signals for fleet delegation) |
| `CREDENTIAL_ENCRYPTION_KEY` | A2A signatures | Ed25519 key encryption at rest |

### Constants (in `dat-agent/src/types/index.ts`)

```typescript
export const DELEGATION_HEALTH_TIMEOUT_MS = 3000;  // 3s health check timeout
export const DELEGATION_MAX_RETRIES = 2;            // Max retry attempts
export const DELEGATION_RETRY_BASE_MS = 1000;       // Exponential backoff base (1s, 2s, 4s)
```

---

## Verification

### Trust Signal Test

1. Trigger a delegation between two non-fleet agents (different org DIDs):
   - Main agent receives task → delegates to external agent
   - External agent completes task
2. Check reputation service audit logs for both agents:
   - Delegatee should have `delegation_execution_success` signal
   - Delegator should have `delegation_judgment_good` signal
3. Verify anti-gaming: Fleet-internal delegations (orchestrator→specialist) should NOT create trust signals

### Health Check Test

1. Stop a specialist agent container
2. Trigger delegation to that agent
3. Verify: Health check fails with clear error before wasting time on the actual delegation call
4. Verify: Retry mechanism logs retry attempts with exponential backoff delays

### External Signature Enforcement

1. Send unsigned A2A delegation request without `X-DAT-Fleet-Internal` header:
   ```bash
   curl -X POST https://www.datops.ai/api/v1/agent/a2a/tasks/receive \
     -H "Content-Type: application/json" \
     -H "X-DAT-Agent-DID: did:dat:testnet:agent_fake" \
     -d '{"goal":"test","effectiveTrust":50,"delegatorDid":"did:dat:testnet:agent_fake","delegationDepth":1}'
   ```
2. Expected: `401 { error: { code: 'SIGNATURE_REQUIRED' } }`

### WebSocket Test

1. Open dashboard Agent Framework page → create a task
2. Verify WebSocket connection upgrades (browser DevTools → Network → WS)
3. Verify steps stream in real-time via WebSocket
4. Cancel a task via WebSocket message (verify `cancel_confirmed` response)
5. Trigger HITL approval → approve via WebSocket (verify `approval_response`)

### SSE Fallback Test

1. Block WebSocket in browser DevTools (or use a client that doesn't support WS)
2. Verify SSE transport activates automatically
3. Verify all events still flow correctly through SSE

---

## Security Considerations

### Trust Signal Gaming

- **Self-delegation**: Signals skipped when `delegatorDid === delegateeDid`
- **Fleet auto-approve**: Signals skipped when orchestrator delegates to same-org specialist (auto-approved, no judgment demonstrated)
- **Diminishing returns**: Signal adjustments (+3/-4 reliability, +2/-3 performance) go through the existing `adjustScore()` pipeline which applies score-tier diminishing returns (70-84: 0.5x, 85-94: 0.25x, 95+: 0.10x)
- **Velocity cap**: Existing +10/day cap applies to delegation signals
- **Signal adjustment cap**: Existing ±15 cap prevents delegation signal accumulation

### WebSocket Security

- **Session auth**: Same cookie-based session as REST endpoints — no weaker auth path
- **Ownership isolation**: Non-admin users can only subscribe to their own tasks
- **Role-based approval**: WebSocket approval votes validate `voterRole` against approval's `requiredRoles`
- **Connection cleanup**: All Redis subscribers cleaned up on WebSocket close (no orphaned subscriptions)
- **Heartbeat**: 30s server heartbeat detects stale connections

### External Delegation Security

- **Mandatory Ed25519**: External agents must cryptographically prove identity
- **Fleet bypass**: Only agents with `X-DAT-Fleet-Internal: true` (same Docker network) skip signature — this header is not forwarded by the gateway proxy
- **Trust inflation prevention**: Existing `acceptDelegation()` recomputes `effectiveTrust` independently and rejects if claimed value differs by >±2

---

## Appendix: Signal Weight Reference

| Event | Signal Name | Weight | Reliability | Performance |
|-------|------------|--------|-------------|-------------|
| `delegation_success` (execution) | `delegation_execution_success` | +0.5 | +3 | +2 |
| `delegation_success` (judgment) | `delegation_judgment_good` | +0.5 | +3 | +2 |
| `delegation_failure` (execution) | `delegation_execution_failure` | -0.6 | -4 | -3 |
| `delegation_failure` (judgment) | `delegation_judgment_bad` | -0.6 | -4 | -3 |

Asymmetric penalties: failure is penalized more heavily than success is rewarded (+3/-4 reliability, +2/-3 performance). This matches the existing DAT trust system design where recovery from mistakes requires more effort than building trust.
