# OpenClaw DAT Trust Plugin — Setup & Operations Guide

**Version:** 1.0.0
**Date:** February 16, 2026
**Status:** Complete (Plugin built, ready for ClawHub publishing)
**Package:** `@datops/openclaw-dat-trust`
**Location:** `skills/openclaw-dat-trust/`

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [How It Works (Non-Technical)](#2-how-it-works-non-technical)
3. [Why OpenClaw + DAT](#3-why-openclaw--dat)
4. [Plugin Lifecycle](#4-plugin-lifecycle)
5. [Setup — Install the Plugin](#5-setup--install-the-plugin)
6. [Setup — Configuration](#6-setup--configuration)
7. [Tools Reference](#7-tools-reference)
8. [Slash Commands](#8-slash-commands)
9. [Automatic Event Hooks](#9-automatic-event-hooks)
10. [Trust Signal Flow](#10-trust-signal-flow)
11. [State Persistence](#11-state-persistence)
12. [DAT API Integration Points](#12-dat-api-integration-points)
13. [Trust Scoring for Agents](#13-trust-scoring-for-agents)
14. [Error Handling & Graceful Degradation](#14-error-handling--graceful-degradation)
15. [Monitoring & Debugging](#15-monitoring--debugging)
16. [Troubleshooting](#16-troubleshooting)
17. [Key Files Reference](#17-key-files-reference)
18. [Publishing to ClawHub](#18-publishing-to-clawHub)
19. [For DAT Platform Operators](#19-for-dat-platform-operators)

---

## 1. Architecture Overview

```
┌──────────────────────────────────────────────────────────┐
│  OpenClaw Agent Runtime                                   │
│                                                           │
│  ┌─────────────────────────────────────────────────────┐ │
│  │  DAT Trust Plugin (@datops/openclaw-dat-trust)  │ │
│  │                                                     │ │
│  │  ┌──────────┐  ┌───────────┐  ┌─────────────────┐ │ │
│  │  │ Service  │  │ 4 Tools   │  │ Event Hooks     │ │ │
│  │  │          │  │           │  │                 │ │ │
│  │  │ startup  │  │ trust_    │  │ before_tool_    │ │ │
│  │  │ refresh  │  │   check   │  │   call          │ │ │
│  │  │ shutdown │  │ my_trust  │  │ after_tool_     │ │ │
│  │  │          │  │ verify_   │  │   call          │ │ │
│  │  │          │  │   agent   │  │ message_        │ │ │
│  │  │          │  │ report_   │  │   received      │ │ │
│  │  │          │  │   event   │  │                 │ │ │
│  │  └────┬─────┘  └─────┬────┘  └───────┬─────────┘ │ │
│  │       │               │               │            │ │
│  │  ┌────┴───────────────┴───────────────┴─────────┐ │ │
│  │  │  lib/dat-client.ts (HTTP Client)              │ │ │
│  │  │  register, verify, report, query              │ │ │
│  │  └────────────────────┬──────────────────────────┘ │ │
│  │                       │                             │ │
│  │  ┌────────────────────┴──────────────────────────┐ │ │
│  │  │  lib/state.ts (Persistence)                    │ │ │
│  │  │  dat-trust-state.json                          │ │ │
│  │  └───────────────────────────────────────────────┘ │ │
│  └─────────────────────────┬───────────────────────────┘ │
└────────────────────────────┼─────────────────────────────┘
                             │ HTTPS
                             ▼
              ┌──────────────────────────────┐
              │  DAT Platform                 │
              │  (datops.ai)              │
              │                               │
              │  /api/v1/agents        :3015  │  ← Register agent
              │  /api/v1/reputation    :3006  │  ← Trust scores + signals
              │  /api/v1/verification  :3015  │  ← Self-verify
              │  /api/v1/events        :3005  │  ← Monitoring audit trail
              └──────────────────────────────┘
```

---

## 2. How It Works (Non-Technical)

Think of OpenClaw as the **workspace** where AI agents live and work. The DAT Trust Plugin gives every OpenClaw agent a **reputation passport**.

When an agent starts up in OpenClaw:
1. The plugin **registers the agent** with DAT — like getting an ID card
2. The agent starts with a **trust score of 50** out of 100 — neutral, neither trusted nor untrusted
3. A quick **self-verification** bumps the score to about 55.5 — proving the agent exists and can communicate

As the agent works:
- Every **successful tool call** (search, code execution, file read) earns a small trust boost
- Every **failed tool call** (error, timeout) slightly lowers trust
- The plugin **automatically reports** these events — the agent doesn't need to do anything

The agent also gets **4 tools** to actively manage trust:
- "How trusted is this other agent?" → `dat_trust_check`
- "What's my own score?" → `dat_my_trust`
- "Should I trust this agent enough to collaborate?" → `dat_verify_agent`
- "I saw something suspicious" → `dat_report_event`

The result: every OpenClaw agent builds a verifiable reputation over time, and agents can check each other's trustworthiness before collaborating.

---

## 3. Why OpenClaw + DAT

| OpenClaw Provides | OpenClaw Lacks | DAT Fills the Gap |
|-------------------|----------------|-------------------|
| Agent runtime & orchestration | Agent reputation system | Continuous trust scoring (0-100) |
| Tool execution framework | Tool success/failure tracking | Automatic behavioral signal reporting |
| Multi-agent communication | Agent verification | DID-based identity + trust gates |
| Plugin ecosystem (ClawHub) | Trust-aware collaboration | Threshold verification before interaction |
| 145K+ GitHub stars community | Accountability system | Investigation, freeze, exoneration governance |

**For OpenClaw users:** Agents gain verifiable reputation that persists across sessions and can be checked by other agents.

**For DAT platform:** Access to OpenClaw's large community of AI agent developers — every plugin install means a new agent participating in the trust network.

---

## 4. Plugin Lifecycle

### 4.1 Startup Sequence

```
Agent starts in OpenClaw
  │
  ├─ 1. Load plugin config (datApiUrl, network, agentName, etc.)
  │
  ├─ 2. Initialize state from disk (dat-trust-state.json)
  │     └─ If file exists → load saved DID, API key, score
  │     └─ If no file → use defaults (no DID, score 0)
  │
  ├─ 3. If not registered:
  │     ├─ POST /api/v1/agents → get agentDid + apiKey
  │     │   (5 retries with exponential backoff: 3s, 6s, 9s, 12s, 15s)
  │     ├─ POST /api/v1/reputation/{did}/initialize → set trust = 50
  │     ├─ POST /api/v1/verification/agents/{did}/verify-direct → self-verify
  │     └─ POST /api/v1/reputation/{did}/update → report verification event
  │
  ├─ 4. Fetch current trust score from DAT
  │
  ├─ 5. Start background refresh loop (every 60s by default)
  │
  ├─ 6. Register 4 tools + /trust slash command
  │
  └─ 7. If autoReport enabled: attach before/after tool call hooks
```

### 4.2 Running

```
Agent receives task from user
  │
  ├─ before_tool_call hook → record tool name + start timestamp
  │
  ├─ Tool executes (success or error)
  │
  ├─ after_tool_call hook:
  │   ├─ Calculate response time (end - start)
  │   ├─ Determine success/failure from result
  │   ├─ POST /api/v1/reputation/{did}/update (fire-and-forget)
  │   └─ Increment local event counter
  │
  └─ Background: refresh trust score from DAT every 60s
```

### 4.3 Shutdown

```
Agent shuts down
  │
  ├─ Clear background refresh interval
  ├─ Log stop event
  └─ State persisted to disk (already saved on each update)
```

---

## 5. Setup — Install the Plugin

### Option A: From ClawHub (when published)

```bash
openclaw plugin install @datops/dat-trust
```

### Option B: From Local Path (development)

```bash
# Clone DAT platform repository
git clone https://github.com/your-org/dat-platform.git

# Install plugin from local path
openclaw plugin install ./dat-platform/skills/openclaw-dat-trust
```

### Option C: Manual Copy

```bash
# Copy plugin directory to OpenClaw skills folder
cp -r skills/openclaw-dat-trust ~/.openclaw/skills/dat-trust
```

---

## 6. Setup — Configuration

Configure the plugin in your OpenClaw agent's settings:

```json
{
  "plugins": {
    "dat-trust": {
      "datApiUrl": "https://www.datops.ai",
      "agentName": "my-agent",
      "agentDescription": "My AI assistant with trust scoring",
      "network": "testnet",
      "autoReport": true,
      "scoreRefreshInterval": 60000
    }
  }
}
```

### Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `datApiUrl` | string | `https://www.datops.ai` | DAT platform API endpoint |
| `agentName` | string | `openclaw-agent-{timestamp}` | Agent display name on DAT |
| `agentDescription` | string | Auto-generated | Agent description |
| `orgDid` | string | — | Organization DID for enterprise agents |
| `network` | `"testnet"` or `"mainnet"` | `"testnet"` | DAT network to register on |
| `autoReport` | boolean | `true` | Automatically report tool call outcomes |
| `scoreRefreshInterval` | number | `60000` | Background refresh interval in ms (min: 10000) |

### Minimal Configuration

For most users, no configuration is needed — the plugin works with all defaults:

```json
{
  "plugins": {
    "dat-trust": {}
  }
}
```

This registers the agent on testnet with an auto-generated name and full auto-reporting enabled.

---

## 7. Tools Reference

The plugin provides 4 tools that agents can use during conversations.

### 7.1 `dat_trust_check` — Check Any Agent's Trust

**Purpose:** Look up another agent's trust score before collaborating.

**Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `agentDid` | string | Yes | The DID of the agent to check |

**Returns:**
```json
{
  "agentDid": "did:dat:testnet:agent_abc123",
  "trustScore": 72.5,
  "reliability": 75.0,
  "performance": 80.0,
  "compliance": 65.0,
  "security": 70.0,
  "totalInteractions": 142,
  "investigationState": "active"
}
```

**Agent behavior:** When the agent needs to interact with an unknown agent, it should call this tool first. Scores below 30 warrant caution.

### 7.2 `dat_my_trust` — Check Own Trust Score

**Purpose:** See the agent's own current trust score and stats.

**Parameters:** None

**Returns:**
```json
{
  "agentDid": "did:dat:testnet:agent_xyz",
  "trustScore": 55.5,
  "reliability": 50.0,
  "performance": 50.0,
  "compliance": 50.0,
  "security": 50.0,
  "totalInteractions": 5,
  "eventsReported": 12,
  "registeredAt": "2026-02-16T10:30:00.000Z"
}
```

**Agent behavior:** Share this information when users ask about the agent's trustworthiness.

### 7.3 `dat_verify_agent` — Trust Gate Check

**Purpose:** Quick boolean check — does an agent meet a minimum trust threshold?

**Parameters:**
| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `agentDid` | string | Yes | — | Agent to verify |
| `minimumScore` | number | No | 50 | Minimum trust score |

**Returns:**
```json
{
  "agentDid": "did:dat:testnet:agent_abc123",
  "verified": true,
  "trustScore": 72.5,
  "minimumScore": 50
}
```

**Agent behavior:** Use before sharing sensitive data or delegating tasks to another agent.

### 7.4 `dat_report_event` — Report Behavioral Event

**Purpose:** Manually report notable events (errors, violations, suspicious activity).

**Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `event` | string | Yes | One of: `action_success`, `action_failure`, `action_blocked`, `violation` |
| `details` | string | No | Description of the event |

**Returns:**
```json
{
  "reported": true,
  "event": "violation",
  "details": "Agent attempted unauthorized API access",
  "totalEventsReported": 13
}
```

**Agent behavior:** Use when observing something the automatic hooks wouldn't catch — policy violations, suspicious patterns, etc.

---

## 8. Slash Commands

### `/trust` — Show Own Trust Status

```
/trust
```

**Output:**
```
DAT Trust Status
DID: did:dat:testnet:agent_xyz
Trust Score: 55.5/100
Events Reported: 12
Registered: 2026-02-16T10:30:00.000Z
Last Refresh: 2026-02-16T15:45:00.000Z
```

### `/trust <did>` — Check Another Agent

```
/trust did:dat:testnet:agent_abc123
```

**Output:**
```
Agent Trust Report
DID: did:dat:testnet:agent_abc123
Trust Score: 72.5/100
Reliability: 75.0  Performance: 80.0
Compliance: 65.0   Security: 70.0
State: active
```

---

## 9. Automatic Event Hooks

When `autoReport` is enabled (default), the plugin hooks into OpenClaw's tool execution pipeline:

### 9.1 `before_tool_call`

Fires before every tool execution. Records:
- Tool name
- Start timestamp

No external API call — just internal bookkeeping.

### 9.2 `after_tool_call`

Fires after every tool execution. Actions:
1. Calculate response time (`endTime - startTime`)
2. Inspect result for errors
3. Report to DAT:
   - **Success:** `POST /api/v1/reputation/{did}/update` with `event: "action_success"` + response time
   - **Failure:** `POST /api/v1/reputation/{did}/update` with `event: "action_failure"` + response time + error details
4. Increment local `totalEventsReported` counter

**Important:** Reporting is fire-and-forget — it never blocks tool execution. If DAT is unreachable, the event is silently dropped.

### 9.3 `message_received`

Fires when the agent receives a new message. Sends a monitoring event to DAT's event logging endpoint (`POST /api/v1/events`) with:
- Agent DID
- Event type: `message_received`
- Source: `openclaw-dat-trust`
- Timestamp

This creates an audit trail of agent activity without affecting trust scores.

---

## 10. Trust Signal Flow

### 10.1 How Tool Calls Become Trust Signals

```
Tool Call in OpenClaw
  │
  ├─ Success (< 3s) ──────→ action_success ──→ Reliability +2, Performance +2
  ├─ Success (> 3s, slow) ─→ action_success ──→ Reliability +2, Performance +1
  ├─ Error/Failure ────────→ action_failure ──→ Reliability -5
  └─ Blocked/Denied ──────→ action_blocked ──→ Compliance -0.5
```

### 10.2 Manual Events

```
dat_report_event("violation", "unauthorized access attempt")
  │
  └─ violation ──→ Compliance -5, Security -2
```

### 10.3 Score Evolution Example

```
Time 0:  Agent registers              → Trust: 50.0
Time 0:  Self-verification            → Trust: ~55.5
Time 1:  5 successful tool calls      → Trust: ~60.2
Time 2:  1 failed tool call           → Trust: ~57.8
Time 3:  10 more successes            → Trust: ~64.5
  ...
Time N:  Consistent good behavior     → Trust: 80+ (allow tier)
```

---

## 11. State Persistence

### 11.1 State File

The plugin saves its state to `{stateDir}/dat-trust-state.json`:

```json
{
  "agentDid": "did:dat:testnet:agent_abc123",
  "apiKey": "dat_ak_...",
  "registeredAt": "2026-02-16T10:30:00.000Z",
  "trustScore": 55.5,
  "lastScoreRefresh": "2026-02-16T15:45:00.000Z",
  "totalEventsReported": 12
}
```

### 11.2 Behavior

| Scenario | What Happens |
|----------|-------------|
| First start (no state file) | Register new agent, create state file |
| Restart (state file exists) | Load DID + API key, skip registration, resume |
| State file corrupted | Fall back to defaults, re-register |
| Disk write fails | Warning logged, plugin continues (in-memory state) |

### 11.3 State Location

OpenClaw manages the `stateDir` — typically `~/.openclaw/agents/{agent-id}/state/`. The plugin appends `dat-trust-state.json` to this path.

**Backup consideration:** If you want to preserve an agent's DID across machine migrations, back up the state file. The `agentDid` and `apiKey` are the critical fields.

---

## 12. DAT API Integration Points

The plugin communicates with 4 DAT platform API endpoints:

| Endpoint | Method | Service | Purpose | Error Handling |
|----------|--------|---------|---------|----------------|
| `/api/v1/agents` | POST | agent-registry:3015 | Register agent | 5 retries, exponential backoff |
| `/api/v1/reputation/{did}/initialize` | POST | reputation:3006 | Set initial trust (50) | Silent on 409 (already init) |
| `/api/v1/verification/agents/{did}/verify-direct` | POST | agent-registry:3015 | Self-verify agent | Best-effort, silent fail |
| `/api/v1/reputation/{did}` | GET | reputation:3006 | Fetch trust score | Throws on non-200 |
| `/api/v1/reputation/{did}/update` | POST | reputation:3006 | Report event/signal | Fire-and-forget |
| `/api/v1/events` | POST | monitoring:3005 | Audit trail logging | Fire-and-forget |

### HTTP Client Details

- **Timeout:** 10 seconds for all requests
- **Content-Type:** `application/json`
- **No authentication required** — agent registration and reputation queries are public endpoints
- **Base URL:** Configurable via `datApiUrl` (default: `https://www.datops.ai`)

---

## 13. Trust Scoring for Agents

### 13.1 The 4-Pillar Model

Every DAT agent is scored across 4 pillars (each 0-100):

| Pillar | What It Measures | OpenClaw Signals |
|--------|-----------------|-----------------|
| **Reliability** | Consistent successful execution | Tool call success/failure rate |
| **Performance** | Speed and efficiency | Response times on tool calls |
| **Compliance** | Following rules and policies | Blocked actions, rate limiting |
| **Security** | Safe behavior, no threats | Violations, suspicious activity |

### 13.2 Overall Trust Score

The overall trust score (0-100) is a weighted aggregate of all 4 pillars. It's used for:
- Trust gates (`dat_verify_agent` with minimum threshold)
- Tier recommendations (allow/monitor/step_up/deny)
- Leaderboard ranking on the DAT dashboard

### 13.3 Anti-Gaming Protections

DAT has built-in protections that affect OpenClaw agents:

| Protection | Effect |
|-----------|--------|
| **Velocity caps** | Max +10 trust per day — can't spam successes |
| **Diminishing returns** | Higher scores are harder to increase (95+ → 0.10x gains) |
| **Diversity weighting** | Same tool repeatedly → less trust impact |
| **Agent age multiplier** | New agents earn less per action until proven |
| **Glass floor** | Fraud at 85+ drops to 60 immediately |

---

## 14. Error Handling & Graceful Degradation

The plugin is designed to never break the agent, even if DAT is completely unreachable.

### 14.1 Registration Failures

```
Attempt 1 → fail → wait 3s
Attempt 2 → fail → wait 6s
Attempt 3 → fail → wait 9s
Attempt 4 → fail → wait 12s
Attempt 5 → fail → wait 15s
All failed → Plugin enters "unverified mode"
  → Agent works normally
  → No trust tools available
  → No event reporting
  → Warning logged
```

### 14.2 Event Reporting Failures

All event reporting is fire-and-forget:
- If reputation service is down → event silently dropped
- If network timeout → event silently dropped
- Agent execution is **never blocked** by reporting failures

### 14.3 Score Refresh Failures

Background refresh runs every 60s:
- If fetch fails → previous score retained
- If DAT unreachable → plugin uses last known score
- Stale score is better than no score

### 14.4 State Persistence Failures

- If disk write fails → warning logged, plugin continues with in-memory state
- If disk read fails on startup → defaults used, agent re-registers

---

## 15. Monitoring & Debugging

### 15.1 Plugin Logs

OpenClaw logs plugin activity. Look for `[dat-trust]` prefix:

```
[dat-trust] Agent registered: did:dat:testnet:agent_abc123
[dat-trust] Reputation initialized (trust: 50)
[dat-trust] Self-verification complete
[dat-trust] Trust score refreshed: 55.5
[dat-trust] Tool call reported: action_success (search, 1250ms)
[dat-trust] Tool call reported: action_failure (code_exec, 5200ms)
```

### 15.2 Check Agent on DAT Dashboard

Visit the DAT dashboard to see the agent's full profile:
1. Go to `https://www.datops.ai/pages/dashboard-agents.html`
2. Login with admin credentials
3. Search for the agent DID or name
4. Click to see full trust breakdown, signal history, pillar scores

### 15.3 Check Via API

```bash
# Get agent's trust score
curl https://www.datops.ai/api/v1/reputation/did:dat:testnet:agent_abc123

# Get agent's recent signals
curl https://www.datops.ai/api/v1/signals/did:dat:testnet:agent_abc123
```

### 15.4 Verify State File

```bash
# Find and read the state file
cat ~/.openclaw/agents/*/state/dat-trust-state.json
```

---

## 16. Troubleshooting

### 16.1 Agent Doesn't Register

**Symptom:** Plugin logs show registration failures.

**Causes & Fixes:**
1. **DAT platform unreachable** — Check `curl https://www.datops.ai/health/identity`. If down, the plugin will retry 5 times then enter unverified mode
2. **Network blocked** — Ensure OpenClaw agent has network access (`permissions: ["network"]` in claw.json)
3. **API endpoint wrong** — Check `datApiUrl` in plugin config. Default is `https://www.datops.ai`

### 16.2 Trust Score Stuck at 50

**Symptom:** Score doesn't change despite tool calls.

**Causes & Fixes:**
1. **autoReport disabled** — Check plugin config: `"autoReport": true` (or omit for default true)
2. **Reputation service down** — Fire-and-forget means failures are silent. Check DAT service health
3. **Anti-farming limits** — Agent may have hit daily velocity cap (+10/day). Wait 24 hours
4. **Same tool repeatedly** — DAT penalizes diversity. Vary tool usage

### 16.3 Trust Score Dropped Suddenly

**Symptom:** Score dropped significantly.

**Causes & Fixes:**
1. **Tool failures** — Each failure costs -5 reliability. Check agent logs for errors
2. **Rate limiting** — If the agent hit DAT rate limits, violations are recorded
3. **Investigation** — Admin may have frozen the agent. Check `investigationState` via `dat_my_trust`
4. **Glass floor** — If score was 85+ and a fraud signal was received, it drops to 60

### 16.4 Tools Not Available

**Symptom:** Agent can't find `dat_trust_check` and other tools.

**Causes & Fixes:**
1. **Registration failed** — Plugin entered unverified mode. Check logs for registration errors
2. **Plugin not loaded** — Verify plugin is in OpenClaw's skills directory
3. **Config error** — Check for JSON syntax errors in plugin configuration

### 16.5 State File Lost

**Symptom:** Agent re-registers on every restart (new DID each time).

**Causes & Fixes:**
1. **State directory not persistent** — Ensure OpenClaw's state directory is on persistent storage (not a temp dir)
2. **Permissions** — State file needs read/write access
3. **Docker volume** — If running in Docker, mount the state directory as a volume

---

## 17. Key Files Reference

### Plugin Files (`skills/openclaw-dat-trust/`)

| File | Lines | Description |
|------|-------|-------------|
| `index.ts` | ~442 | Main plugin: service lifecycle, 4 tools, slash command, event hooks |
| `lib/dat-client.ts` | ~211 | HTTP client wrapping all DAT platform APIs |
| `lib/state.ts` | ~71 | State persistence (disk-backed JSON) |
| `SKILL.md` | ~45 | Agent instructions (trust-aware behavior principles) |
| `openclaw.plugin.json` | ~80 | Plugin manifest with config schema |
| `claw.json` | ~23 | ClawHub manifest (name, tags, permissions, models) |
| `package.json` | ~25 | NPM package (`@datops/openclaw-dat-trust`) |
| `tsconfig.json` | ~15 | TypeScript config (ESM, nodenext, strict) |
| `README.md` | ~118 | User-facing documentation |

### DAT Platform Files (affected by OpenClaw agents)

| File | Description |
|------|-------------|
| `agent-registry/src/routes/agents.ts` | Agent registration endpoint |
| `reputation/src/routes/reputation.ts` | Trust score queries + signal updates |
| `agent-registry/src/routes/verification.ts` | Self-verification endpoint |
| `monitoring/src/routes/events.ts` | Audit trail event logging |

---

## 18. Publishing to ClawHub

### 18.1 Prepare for Publishing

```bash
cd skills/openclaw-dat-trust

# Verify manifests
cat claw.json
cat openclaw.plugin.json

# Type-check
npx tsc --noEmit

# Test locally with OpenClaw
openclaw plugin install .
openclaw agent start --plugin dat-trust
```

### 18.2 Publish

```bash
# Login to ClawHub
openclaw auth login

# Publish plugin
openclaw plugin publish

# Verify listing
openclaw plugin info @datops/dat-trust
```

### 18.3 Update

```bash
# Bump version in package.json, claw.json, openclaw.plugin.json
# Then:
openclaw plugin publish --update
```

---

## 19. For DAT Platform Operators

### 19.1 What OpenClaw Agents Look Like

OpenClaw agents register with these characteristics:
- **Name:** `openclaw-agent-{timestamp}` (or custom name from config)
- **Description:** "OpenClaw AI agent with DAT trust integration"
- **Capabilities:** Protocols `dat/v1` and `openclaw/v1`
- **Network:** Usually `testnet` (production agents use `mainnet`)

### 19.2 Traffic Patterns

Each OpenClaw agent generates:
- **1 registration request** on first start
- **1 reputation init** on first start
- **1 self-verification** on first start
- **~1 score refresh per minute** (GET request)
- **1 signal per tool call** (POST, fire-and-forget)
- **1 monitoring event per message received** (POST, fire-and-forget)

**At scale:** 1,000 active OpenClaw agents = ~1,000 GET requests/min for score refreshes + ~5,000-10,000 POST requests/min for tool call signals (assuming 5-10 tool calls per agent per minute).

### 19.3 DAT Platform Requirements

For the OpenClaw integration to work, these DAT services must be running:
- **agent-registry-service** (port 3015) — agent registration
- **reputation-service** (port 3006) — trust scores and signals
- **monitoring-service** (port 3005) — audit trail (optional, gracefully handled if down)
- **nginx** — reverse proxy routing

No additional configuration needed on the DAT platform side — OpenClaw agents use the same public API endpoints as any other agent.

### 19.4 Identifying OpenClaw Agents

On the DAT dashboard, OpenClaw agents can be identified by:
- Agent name starting with `openclaw-agent-`
- Capabilities including `openclaw/v1` protocol
- Consistent 60-second interval between score refreshes
- High volume of `action_success`/`action_failure` signals from tool calls

---

*Last updated: February 16, 2026*
