# Multi-Agent Delegation via A2A Protocol (Phase 4A)

## Overview

The DAT Agent Framework supports multi-agent task delegation, allowing the autonomous agent to discover other agents on the DAT network and delegate sub-tasks to them. Delegation is treated as "just another tool" in the ReAct loop — the LLM decides when delegation is appropriate, and human approval is required before any delegation executes.

## Trust Attenuation

**Problem**: Without trust attenuation, a high-trust agent could delegate to a low-trust agent, effectively bypassing the low-trust agent's sandbox restrictions (trust laundering).

**Solution**: Gated attenuation model.

### Formula

```
effective_trust = delegator_trust * (0.5 + 0.5 * (delegatee_trust - 50) / 50)
```

### Gate

- Delegatee must have trust >= 50 (below this, delegation is rejected entirely)
- Delegator must be at ADAPTIVE sandbox level or higher (trust >= 30)

### Examples

| Delegator Trust | Delegatee Trust | Effective Trust | Sandbox Level |
|-----------------|-----------------|-----------------|---------------|
| 80 | 50 | 40.0 | ADAPTIVE |
| 80 | 75 | 60.0 | ADAPTIVE |
| 80 | 100 | 80.0 | OPEN |
| 60 | 50 | 30.0 | ADAPTIVE |
| 60 | 40 | REJECTED | — |
| 25 | 80 | REJECTED (delegator STRICT) | — |

The effective trust determines the sandbox level for the delegated task. This means:
- A delegated task always runs at equal or lower capabilities than the delegating agent
- Deep delegation chains rapidly lose trust (multiplicative attenuation)

## Delegation Flow

```
1. Agent receives task: "Research X and summarize Y"
2. LLM decides to delegate "summarize Y" to another agent
3. Agent calls discover_agents to find eligible agents
4. Agent calls delegate_task (requires human approval)
5. User approves in dashboard chat UI
6. DelegationService:
   a. Validates depth < 3, target trust >= 50
   b. Computes effective trust
   c. Creates DelegationRecord in database
   d. Creates child task on target agent (same-service or via gateway A2A)
   e. Polls child task status every 2s (120s timeout)
7. Child task runs through full ReAct loop at effective trust level
8. Result returns to delegating agent as tool observation
9. LLM integrates result into its reasoning
10. Agent continues with its own task
```

## Architecture

### Components

| Component | File | Purpose |
|-----------|------|---------|
| DelegationService | `services/delegationService.ts` | Core logic: trust attenuation, discovery, delegate, accept |
| Delegation MCP Server | `mcp-servers/delegation.ts` | Tool definitions: `discover_agents`, `delegate_task` |
| A2A Routes | `routes/a2a.ts` | Receiver: accept tasks, poll status, agent card |
| DelegationRecord | `prisma/schema.prisma` | Database model for delegation audit trail |

### MCP Tools

| Tool | Risk | Min Sandbox | Approval | Description |
|------|------|-------------|----------|-------------|
| `discover_agents` | Low | ADAPTIVE | No | Find agents eligible for delegation |
| `delegate_task` | High | ADAPTIVE | Yes | Delegate a sub-task to another agent |

### A2A Endpoints

| Endpoint | Auth | Description |
|----------|------|-------------|
| `GET /api/v1/agent/a2a/card` | Public | Agent Card (capabilities, trust, delegation acceptance) |
| `POST /api/v1/agent/a2a/tasks/receive` | Agent DID | Accept incoming delegated task |
| `GET /api/v1/agent/a2a/tasks/:id/status` | Agent DID | Poll delegated task status |
| `GET /api/v1/agent/a2a/delegations/:chainId` | Agent DID | Get full delegation chain |

### Database Schema

**AgentTask** (extended):
- `parentTaskId` — links to parent task (null for top-level)
- `delegatorDid` — DID of the delegating agent
- `delegationDepth` — current depth in delegation chain (0 for top-level)
- `taskChainId` — groups all tasks in a delegation chain. **Dual use**: also used by Task Chain Memory (non-delegation) to link sequential user tasks within a 2-hour timeout window. For delegation, set by DelegationService; for user workflows, set by `resolveTaskChain()` in memoryManager

**DelegationRecord** (new):
- `delegatorDid` / `delegateeDid` — both agents in the delegation
- `delegatorTrust` / `delegateeTrust` / `effectiveTrust` — trust scores at delegation time
- `status` — pending/accepted/running/completed/failed/rejected/timed_out
- `delegationDepth` / `taskChainId` — chain tracking

## Security Considerations

### Trust Laundering Prevention
The gated attenuation model ensures effective trust is always <= delegator trust. A low-trust agent cannot gain capabilities by delegating to a high-trust agent — the effective trust is computed from both scores.

### Delegation Depth Limit
Maximum depth of 3 prevents:
- Infinite delegation loops
- Trust dilution to meaningless levels (at depth 3, trust is roughly delegator * 0.5^3 = 12.5% in worst case)
- Resource exhaustion from chain reactions

### Human-in-the-Loop
`delegate_task` requires human approval (`requiresApproval: true`). Users must explicitly confirm each delegation in the dashboard chat UI before it executes. This prevents the agent from silently delegating to unknown agents.

### Network Security
Delegation tools are classified as network tools (`NETWORK_SERVERS` set). When the authorization service is unavailable, delegation is denied (fail-closed). SSRF protection from `networkSecurity.ts` applies to all external HTTP calls.

### Circular Delegation Detection
The `taskChainId` field groups all tasks in a delegation chain. The depth counter prevents A delegating to B delegating back to A in an infinite loop (depth would exceed MAX_DELEGATION_DEPTH).

## Configuration

| Env Var | Default | Description |
|---------|---------|-------------|
| `AGENT_DELEGATION_TIMEOUT_MS` | 120000 | Max time to wait for delegated task (2 min) |
| `GATEWAY_URL` | `http://gateway-service:3004` | Gateway service for A2A discovery |

## Completed: Parallel Delegation Dispatch

Upgraded from sequential delegation (N delegations = N+2 iterations) to parallel dispatch (N delegations = 3 iterations regardless of N).

**How it works**: When the LLM returns multiple `delegate_task` tool calls in a single response (native tool calling), the orchestrator dispatches all of them in the same iteration instead of processing only the first. The parallel collection infrastructure (Promise.all + Redis Pub/Sub + waitForDelegation) was already built — this change enables the dispatch side.

**Constraints**:
- Only `delegate_task` calls are parallelized (non-delegation tools fall through to single-action processing)
- Only fleet-auto-approvable (same-org, verified) delegations execute in parallel
- Non-fleet delegations requiring HITL approval are skipped with a message
- MAX_CONCURRENT_DELEGATIONS=5 cap (batches exceeding this fall through to single-action)
- Full auth pipeline per delegation (trustGate.authorizeAction + dedup check)

**Files modified**: `types/index.ts` (ParsedLLMResponse.actions, ReActStep.parallelActions), `llmProvider.ts` (parseNativeResponse returns all tool calls), `orchestrator.ts` (parallel delegation handler), `memoryManager.ts` (multi-action step rendering)

## Completed: Agent Marketplace & Negotiation

### Marketplace Discovery (Phase 3A)

Agents opt-in to a public marketplace with structured service listings. `MarketplaceProfile` + `MarketplaceService` Prisma models in dat_identity. 7 REST endpoints in agent-registry, gateway A2A proxy with live trust enrichment, 3 MCP tools (`browse_marketplace`, `get_agent_profile`, `register_service`). See `docs/AGENT-MARKETPLACE.md`.

### Negotiation Protocol (Phase 3B)

Structured agent-to-agent price negotiation before delegation. `NegotiationService` with deterministic offer generation (trust-based pricing: ≥85 trust = 20% discount, ≥70 = 10%), counter-offer evaluation, max 3 rounds, 60s timeout. 4 MCP tools (`negotiate_task`, `check_negotiation`, `respond_to_offer`, `delegate_with_agreement`). State machine: INITIATED → OFFERED → ACCEPTED/REJECTED/COUNTERED → DELEGATED/EXPIRED. See `docs/AGENT-MARKETPLACE.md`.

### Multi-Agent Fleet Orchestration

3 dat-agent-service containers with distinct roles:

| Agent | Role | DID | Specialization |
|-------|------|-----|---------------|
| Main | `orchestrator` | `did:dat:testnet:agent_example_0002` | Receives user tasks, routes to specialists |
| Scout | `specialist` | `did:dat:testnet:agent_example_0003` | Web search, data gathering |
| Herald | `specialist` | `did:dat:testnet:agent_example_0004` | Communication, email |

The orchestrator auto-discovers fleet agents at task start, builds routing rules that enforce delegation for network tools. Delegation is automatic — "search for weather" routes to Scout without user prompting. Sub-tasks get "DO NOT DELEGATE" instruction.

## Future Work

- **Cross-service delegation**: Multiple dat-agent instances delegating to each other via gateway A2A (separate VPS)
- **Trust propagation signals**: Delegation outcomes feed back into trust scores of both agents
- **Micropayment settlement**: x402 + escrow + smart contract for task payments (Phase 3C of Agentic Economy)
- **WebSocket streaming**: Real-time delegation progress updates (currently polling)
