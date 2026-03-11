# Fleet Orchestration — Zero-Trust A2A Economy (v1.0.0)

## Overview

The DAT Agent Framework supports multi-agent fleet orchestration where an **orchestrator agent** (Atlas) coordinates **specialist agents** (Scout, Herald, and any future agents) using the A2A (Agent-to-Agent) protocol. The orchestrator delegates tasks to specialists based on their capabilities, auto-approves delegation for trusted same-org agents, and synthesizes results back to the user.

This document covers the architecture, trust model, agent roles, and operational guide.

---

## Architecture

```
User (Telegram / Dashboard)
        │
        ▼
   ┌─────────┐
   │  Atlas   │  AGENT_ROLE=orchestrator
   │ (3018)   │  All 11 MCP servers (fallback)
   └────┬─────┘
        │  delegation/delegate_task (auto-approved for fleet)
   ┌────┴────┐
   │         │
   ▼         ▼
┌──────┐  ┌───────┐
│Scout │  │Herald │  AGENT_ROLE=specialist
│(3028)│  │(3038) │
│ web  │  │ email │
│browse│  │ cal   │
└──────┘  └───────┘
```

All agents run the **same Docker image** (`dat-agent/Dockerfile`) with different environment variables controlling their identity, enabled tools, and role.

---

## Agent Roles

Each agent has an `AGENT_ROLE` env var that determines its behavior:

| Role | Behavior | System Prompt | Auto-Approve |
|------|----------|---------------|--------------|
| `orchestrator` | Discovers fleet agents, builds dynamic delegation prompt, delegates before using specialist tools | Fleet orchestration (dynamic) | Yes (for same-org + trusted) |
| `specialist` | Accepts delegated tasks, executes with its enabled tools | Passive delegation | No (always HITL) |
| `generalist` (default) | Full toolset, passive delegation — backward compatible single-agent mode | Passive delegation | No (always HITL) |

---

## Trust Gate — Auto-Approve Logic

When Atlas calls `delegation/delegate_task`, the orchestrator runs 6 gates to decide whether to auto-approve (skip HITL) or require human approval:

```
Gate 1: Is it a delegate_task action with requiresApproval?
Gate 2: Does the action have a valid target_did?
Gate 3: Is the target NOT the orchestrator itself? (self-delegation protection)
Gate 4: Is this agent's role = orchestrator?
Gate 5: Is the target in the same organization? (same DAT_ORG_DID)
Gate 6: Is the target verified AND trust >= FLEET_TRUST_THRESHOLD?

ALL gates pass → auto-approve (skip HITL)
ANY gate fails → require HITL approval (Telegram keyboard / dashboard)
```

**Fail-safe**: If agent discovery fails (gateway unreachable), auto-approve returns false and HITL is required. This is the safe default.

**Auth override**: The authorization service can always force step-up authentication via `requiresStepUp`, which overrides all auto-approve logic regardless of trust.

### Security Model (4-Layer Stack)

```
Layer 1: Org check      → same DAT_ORG_DID (is_internal_fleet)
Layer 2: Trust check    → verified + trust >= 50 (configurable)
Layer 3: Attenuation    → effective_trust = delegator x factor(delegatee) → sandbox level
Layer 4: Auth override  → authorization service requiresStepUp always forces HITL
```

- **Same-org + trusted** → auto-approve; effective trust determines sandbox
- **Same-org + low trust** → HITL required
- **Cross-org** → always HITL (zero trust boundary)

---

## Dynamic Fleet Prompt

When `AGENT_ROLE=orchestrator`, Atlas discovers available fleet agents at task start via `discoverAgents()` (cached 60s in Redis) and builds its system prompt dynamically:

1. **Agent categorization** — by capabilities (web/browser/http → web specialist, email → comms specialist)
2. **HARD RULE** — restricts direct use of specialist tools when a specialist exists
3. **Routing guidance** — maps task types to specialist agents
4. **DID injection** — includes specialist DIDs so Claude can delegate directly without calling `discover_agents` first

When no specialists are discovered, Atlas falls back to "No Specialists Available" mode and uses its own tools.

---

## Fleet Agents

### Atlas (Port 3018) — Orchestrator
- **Instance ID**: `primary`
- **Enabled servers**: All 11 (filesystem, shell, web, http, email, delegation, browser, memory, skills, credentials, skillBuilder)
- **Role**: Coordinates specialists, synthesizes results
- **Database**: `dat_agent`

### Scout (Port 3028) — Web Research Specialist
- **Instance ID**: `web`
- **Enabled servers**: filesystem, web, http, browser, memory, delegation
- **Role**: Web searches, browsing, scraping, data extraction
- **Database**: `dat_agent_web`

### Herald (Port 3038) — Communications Specialist
- **Instance ID**: `comms`
- **Enabled servers**: filesystem, email, memory, delegation
- **Role**: Email, calendar, scheduling, messaging
- **Database**: `dat_agent_comms`

---

## Trust Attenuation

When Atlas delegates to Scout, the effective trust for the delegated task is attenuated:

```
effective = delegatorTrust x (0.5 + 0.5 x (delegateeTrust - 50) / 50)
```

Example: Atlas 72 x Scout 53 = 72 x (0.5 + 0.5 x 3/50) = 72 x 0.53 = 38.16

The effective trust determines the delegated task's sandbox level:
- 0-30: STRICT (filesystem only)
- 30-70: ADAPTIVE (filesystem + shell + web + delegation)
- 70-100: OPEN (all tools including email send, browser click, form fill)

---

## Async Delegation Flow

### Parallel Dispatch (Current — v1.1.0)

When the LLM returns multiple `delegate_task` tool calls in a single response (native tool calling), the orchestrator dispatches all of them concurrently in the same iteration:

```
1. Atlas receives task from user (Telegram / dashboard)
2. Atlas discovers fleet agents (cached, ~0ms)
3. LLM returns [delegate_task(Scout), delegate_task(Herald)] in one response
4. Orchestrator parallel handler dispatches BOTH in same iteration:
   - Each delegation: tool resolve → dedup → auth → fleet auto-approve → execute
   - All fire-and-forget (non-blocking), pendingDelegations Map tracks both
5. Next iteration: LLM sees both pending → gives Answer
6. Promise.all waits for all delegations → results injected as observation
7. Atlas synthesizes all results into final answer
8. Result delivered back to user via Telegram / dashboard
```

**Iteration savings**: N delegations = 3 iterations (dispatch → collect → synthesize) regardless of N. Previously: N+2 iterations (one dispatch per iteration).

**Constraints**: Only fleet-auto-approvable delegations (same-org, verified, trust ≥ threshold) execute in parallel. Non-fleet delegations requiring HITL are skipped with a message. `MAX_CONCURRENT_DELEGATIONS = 5` cap. Non-delegation parallel tool calls fall through to single-action processing.

### Sequential Fallback

If the LLM returns only one `delegate_task` per response (e.g., lightweight models, text-based parsing), the single-action path handles it identically to before:

```
1. Atlas receives task from user
2. Atlas discovers fleet agents
3. Atlas calls delegation/delegate_task with Scout's DID + goal (single action)
4. delegate_task returns IMMEDIATELY with delegationId
5. Next iteration: Atlas calls delegation/delegate_task with Herald's DID
6. Next iteration: LLM sees both pending → gives Answer
7. Promise.all waits for all → results injected
8. Atlas synthesizes final answer
```

---

## Graceful Degradation

If a specialist fails or is unavailable, Atlas uses its own tools:

- Scout unavailable → Atlas uses `web/web_search`, `browser/browse_url`
- Herald unavailable → Atlas uses `email/send_message`, Connected App tools
- Discovery fails → Atlas operates as generalist (all tools available)

This was proven in live testing — Atlas seamlessly pivoted to its own email/web tools when specialists couldn't complete their tasks.

---

## Adding a New Agent to the Fleet

**Zero configuration required**. To add a new specialist:

1. Add a new service in `docker-compose.yml`:
   ```yaml
   dat-agent-newspec:
     build:
       context: .
       dockerfile: src/services/dat-agent/Dockerfile
     environment:
       - AGENT_INSTANCE_ID=newspec
       - AGENT_NAME=DAT Agent NewSpec
       - AGENT_DESCRIPTION=Specialist description here
       - AGENT_ROLE=specialist
       - AGENT_ENABLED_SERVERS=filesystem,<specific-servers>,memory,delegation
       - DAT_ORG_DID=did:dat:testnet:org_example_00000000  # SAME org as Atlas
       # ... standard env vars (DATABASE_URL, REDIS_URL, etc.)
   ```

2. Create database: `CREATE DATABASE dat_agent_newspec;`
3. Start container: `docker compose up -d dat-agent-newspec`
4. Agent auto-registers with agent-registry, initializes trust at 50
5. Once verified (trust >= 50), Atlas automatically discovers it and delegates

**No changes needed to Atlas configuration, env vars, or code.**

---

## Configuration Reference

| Env Var | Service | Default | Description |
|---------|---------|---------|-------------|
| `AGENT_ROLE` | All agents | `generalist` | Agent role: `orchestrator`, `specialist`, or `generalist` |
| `FLEET_TRUST_THRESHOLD` | Orchestrator | `50` | Min trust for auto-approve |
| `AGENT_INSTANCE_ID` | All agents | `primary` | Unique instance ID for Redis key scoping |
| `AGENT_NAME` | All agents | `DAT Agent Framework` | Display name |
| `AGENT_ENABLED_SERVERS` | All agents | all 11 | Comma-separated list of enabled MCP servers |
| `DAT_ORG_DID` | All agents | — | Organization DID (must match for fleet membership) |
| `DAT_AGENT_EXTRA_URLS` | email-mcp | — | Additional agent URLs for Connected App registration |

---

## Known Bugs Fixed (v1.0.0)

### Bug 1: Duplicate Action Polling Trap
**Symptom**: Atlas calls `check_delegation` with identical args on each poll. The anti-loop detector catches the second call as a "DUPLICATE ACTION" and blocks further polling. Atlas gives up and does the work itself.

**Root cause**: `attemptedActions` Set uses `JSON.stringify({ tool, args })` — for polling tools, args never change.

**Fix**: `check_delegation` is exempt from the duplicate action detector. Polling tools are inherently repetitive.

### Bug 2: Herald Missing Calendar Tools
**Symptom**: Atlas delegates calendar creation to Herald. Herald responds "I don't have direct access to calendar creation tools."

**Root cause**: email-mcp auto-registers Connected App only with Atlas (`DAT_AGENT_URL=http://dat-agent-service:3018`). Herald's database never gets the calendar tools.

**Fix**: `DAT_AGENT_EXTRA_URLS` env var on email-mcp service registers with multiple agent instances.
