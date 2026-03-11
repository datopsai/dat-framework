# DAT Agent Framework — Autonomous AI Agent with ReAct + MCP

## Context

DAT has 17 microservices providing identity, trust scoring, authorization/sandboxing, anomaly detection, on-chain reputation, and governance — but no autonomous agent. The user wants to build an agentic AI framework from scratch where **trust is the kernel**: every tool call is authorized by trust score → sandbox level → OPA policy. The agent uses a ReAct (Reason + Act) loop with MCP tool servers, earning trust organically through successful actions.

This is NOT a wrapper around OpenClaw — it's a ground-up design where trust/identity/security are kernel-level, not bolt-on. The agent registers as a DAT agent with a DID, starts at trust 50, and its capabilities expand/shrink based on earned trust.

## Architecture Overview

Single new microservice: **`dat-agent`** on port **3018** (CJS, matching chatbot:3014 and gateway:3004 patterns).

```
User/API → dat-agent:3018 (Orchestrator)
              ↓ ReAct Loop
         LLM (Claude) ←→ Tool Execution
              ↓                ↓
         authorization:3003  MCP Servers (built-in)
              ↓                ↓
         reputation:3006    filesystem / shell / web
              ↓
         anomaly-detection:3008
```

## Phased Build Order

### Phase 1: Core (this plan)
- Service scaffold, agent identity, ReAct orchestrator, built-in MCP tools (filesystem read, shell read-only), REST API, trust integration, task persistence

### Phase 2: Interactive (future)
- WebSocket streaming, human approval flow, dashboard page

### Phase 3: Network MCP Servers ✅ Complete
- 3 network MCP servers (web, http, email) + shared `networkSecurity.ts` module
- SSRF prevention, per-tool rate limiting, `safeFetch()` wrapper, output sanitization
- Egress DLP: per-org PII redaction (7 categories) at tool output + memory storage paths

### Phase 4: Multi-Agent (partially complete)
- Agent-to-agent delegation via A2A protocol (Phase 4A complete)
- Parallel delegation dispatch: LLM returns multiple `delegate_task` tool calls in one response, all dispatched concurrently in same iteration (3 iterations vs N+2 for N delegations). Fleet-only (auto-approvable agents), dedup per action, MAX_CONCURRENT_DELEGATIONS=5 cap
- Still future: Cross-service delegation, trust propagation signals, delegation marketplace

---

## Phase 1 Implementation

### Service Structure

```
src/services/dat-agent/
├── src/
│   ├── index.ts                    # Express app, startup, health
│   ├── lib/
│   │   ├── prisma.ts               # PrismaClient singleton (PrismaPg adapter)
│   │   └── redis.ts                # ioredis connection
│   ├── routes/
│   │   ├── tasks.ts                # Task CRUD endpoints
│   │   ├── agent.ts                # Agent identity + status
│   │   └── tools.ts                # Available tools listing
│   ├── services/
│   │   ├── orchestrator.ts         # ReAct loop engine (CORE)
│   │   ├── mcpClient.ts            # MCP Client — unified tool execution interface
│   │   ├── toolRegistry.ts         # Tool registry with trust-gated filtering
│   │   ├── trustGate.ts            # Authorization + signal reporting + anomaly forwarding
│   │   ├── taskManager.ts          # Task lifecycle (Redis active state + Prisma persistence)
│   │   ├── llmProvider.ts          # Claude API wrapper + ReAct response parsing
│   │   ├── memoryManager.ts        # Conversation context building + tool result caching
│   │   └── datAgentIdentity.ts     # Agent DID registration + trust lifecycle
│   ├── mcp-servers/
│   │   ├── filesystem.ts           # Built-in: read_file, list_directory, search_files
│   │   └── shell.ts                # Built-in: execute_command (read-only allowlist)
│   └── types/
│       └── index.ts                # All TypeScript interfaces
├── prisma/
│   └── schema.prisma               # AgentTask, TaskStep, TaskApproval models
├── prisma.config.ts                # Prisma 7 defineConfig
├── Dockerfile                      # Multi-stage (matching bridge pattern)
├── tsconfig.json                   # CJS: "module": "commonjs"
└── package.json                    # No "type": "module"
```

### Database Schema (`dat_agent`)

**AgentTask** — Top-level task record
| Column | Type | Notes |
|--------|------|-------|
| id | UUID PK | |
| goal | TEXT | Natural language goal |
| status | STRING | pending/running/waiting_approval/completed/failed/cancelled |
| sandbox_level | STRING | STRICT/ADAPTIVE/OPEN (set at task start from trust score) |
| trust_score_at_start | DECIMAL(5,2) | Snapshot at creation |
| max_iterations | INT | 3 (STRICT), 10 (ADAPTIVE), 25 (OPEN) |
| current_iteration | INT | |
| result | TEXT? | Final answer |
| error | TEXT? | Failure reason |
| created_by | STRING | DID of requester |
| metadata | JSON | |
| created_at, updated_at, completed_at | DATETIME | |

**TaskStep** — Individual ReAct iteration
| Column | Type | Notes |
|--------|------|-------|
| id | UUID PK | |
| task_id | FK → AgentTask | |
| iteration | INT | |
| thought | TEXT | LLM reasoning |
| action_server | STRING? | MCP server name |
| action_tool | STRING? | Tool name |
| action_args | JSON? | Tool arguments |
| action_risk_level | STRING? | low/medium/high/critical |
| observation | TEXT? | Tool result |
| is_complete | BOOLEAN | LLM signaled done |
| answer | TEXT? | Final answer if complete |
| auth_allowed | BOOLEAN? | Authorization result |
| auth_reason | STRING? | |
| trust_signal | STRING? | Signal reported |
| duration_ms | INT | |
| created_at | DATETIME | |

**TaskApproval** — Human approval requests (Phase 2, schema created now)
| Column | Type | Notes |
|--------|------|-------|
| id | UUID PK | |
| task_id | FK → AgentTask | |
| step_iteration | INT | |
| action_server, action_tool | STRING | |
| action_args | JSON | |
| reason | TEXT | Why approval needed |
| status | STRING | pending/approved/rejected |
| responded_at | DATETIME? | |
| responded_by | STRING? | DID of approver |

### ReAct Orchestrator (orchestrator.ts) — Core Algorithm

```
1. Receive task (goal string, createdBy DID)
2. Fetch current trust score from reputation:3006
3. Determine sandbox level: 0-30→STRICT, 30-70→ADAPTIVE, 70-100→OPEN
4. Set maxIterations: STRICT=3, ADAPTIVE=10, OPEN=25
5. Get available tools filtered by sandbox level
6. Build system prompt with tools + trust context + ReAct format instructions
7. LOOP (up to maxIterations):
   a. Call LLM (Claude) with system + conversation history
   b. Parse response → { thought, action?, answer? }
   c. If parse fails 3x consecutive: fail task
   d. If answer: task complete, persist result, break
   e. If action:
      i.   RE-FETCH trust score (may have changed from prior step failures)
      ii.  Re-check sandbox level, re-filter available tools
      iii. Call authorization:3003 → POST /api/v1/authorize
      iv.  If denied: feed "Action denied: {reason}" as observation, continue
      v.   If requires approval: pause task (Phase 2, for now treat as denied)
      vi.  If allowed: execute tool via MCP Client
      vii. Report trust signal to reputation:3006:
           - Success → action_success (with responseTime)
           - Failure → action_failure
      viii. Forward event to anomaly-detection:3008 (fire-and-forget, 2s timeout)
      ix.  Apply DLP scan (if org policy enabled): redact PII or block tool output
      x.   Feed tool result as observation, continue loop
8. If maxIterations reached without answer: fail task with "Iteration limit"
9. Persist all steps to PostgreSQL
10. Report final task-level signal:
    - Completed → action_success
    - Failed → action_failure
```

**System Prompt Template (Claude-parity design, Mar 2026):**

The system prompt uses a Claude-parity personality (helpful, honest, harmless) with task-specific context injection. Native tool calling replaces the old text-based `Thought:/Action:/Answer:` format — the LLM uses structured `tool_use` blocks instead.

```
You are an intelligent, capable AI agent...
[Claude-parity personality traits]

## Task Context
- Agent DID: {agentDid}
- Trust Score: {trustScore}/100 | Sandbox: {sandboxLevel}
- Iterations: {remaining}/{max}

## Task Chain Context (if continuing chain)
[Step 1] "find apartments in Dublin" → ✅ COMPLETED
  Result: Found 5 listings...
[Step 2 — CURRENT]

## Long-Term Memory (top 3 relevant pgvector results)
...

## Recent Conversation History (last 5 task summaries)
...

## User Context (if resolved)
Name: {firstName} | Org: {orgName} | Timezone: {timezone}

## Rules
- Always use tools for actions — never fabricate results
- If denied, try a different approach
- Carry forward context (location, dates, preferences) from conversation history
- When delegating, provide COMPLETE self-contained goals
```

**Note:** The "Response Format" section (Thought/Action/Answer instructions) was removed in the native tool calling migration (Mar 2026). It is only included as a fallback for Google provider's lightweight models that may ignore `functionDeclarations`.

**Trust score re-fetch at every iteration** is the key "trust as kernel" design: if the agent's score drops mid-task (e.g., failed tool call reduces reliability pillar), available tools shrink immediately.

### LLM Provider (llmProvider.ts)

Follows chatbot pattern (`src/services/chatbot/src/services/llm.ts`):
- `fetch('https://api.anthropic.com/v1/messages', ...)` with `x-api-key` + `anthropic-version: 2023-06-01`
- Default model: `claude-haiku-4-5-20251001` (configurable via `AGENT_DEFAULT_MODEL` env var)
- Multi-provider support via BYOK: Anthropic (native), OpenAI, Gemini
- Max tokens: 4096 per iteration
- **Native tool calling** (migrated from text-based ReAct parsing): passes `LLMToolDefinition[]` to provider, receives structured `toolCalls: LLMToolCall[]` with id/name/arguments
- Lightweight model detection (`isLightweightModel()`): flash-lite, flash-8b, gpt-4o-mini, haiku → max 15 tool defs + text-based fallback format
- Prompt caching: Anthropic `anthropic-beta: prompt-caching-2024-07-31`, system message as array with `cache_control`
- Returns `{ content, responseTimeMs, failed, failureReason, toolCalls, stopReason, contentBlocks }`

### Trust Gate (trustGate.ts)

**Authorization call** (matching authorization service schema):
```typescript
POST http://authorization-service:3003/api/v1/authorize
{
  agentDid: agentDid,
  action: {
    type: 'tool_call',
    name: `${serverName}/${toolName}`,
    target: toolName,
    parameters: args,
  },
  context: {
    sessionId: taskId,
    humanDid: task.createdBy,
  },
  agent: {
    verificationStatus: 'verified',
    trustScore: currentTrustScore,
  },
}
→ { allowed, reason, requiresStepUp }
```

**Signal reporting** (matching chatbot pattern in `chat.ts`):
```typescript
POST http://reputation-service:3006/api/v1/reputation/{agentDid}/score
{ event: 'action_success'|'action_failure', responseTime: durationMs }
```

**Anomaly forwarding** (fire-and-forget, 2s timeout):
```typescript
POST http://anomaly-detection-service:3008/api/v1/webhook/events
{ events: [{ eventId, agentDid, timestamp, actionType: 'tool_call', actionName, status, responseTime }] }
```

### Built-in MCP Servers

**filesystem.ts** — 3 tools:
| Tool | Risk | Min Sandbox | Description |
|------|------|-------------|-------------|
| `read_file` | low | STRICT | Read file contents (path arg) |
| `list_directory` | low | STRICT | List files in directory (path arg) |
| `search_files` | low | STRICT | Search file contents (pattern, path args) |

**shell.ts** — 1 tool:
| Tool | Risk | Min Sandbox | Description |
|------|------|-------------|-------------|
| `execute_command` | medium | ADAPTIVE | Execute shell command. Read-only allowlist: `ls`, `cat`, `head`, `tail`, `find`, `grep`, `wc`, `du`, `df`, `ps`, `whoami`, `pwd`, `date`, `echo` |

All tools return `{ success: boolean; output: string; error?: string }`. Output truncated to 10KB max per tool call to manage LLM context window.

### Agent Identity (datAgentIdentity.ts)

Singleton following chatbot's `DATAgentManager` pattern:
- `initialize()`: Register with agent-registry:3015, init reputation at 50, self-verify
- Capabilities: `protocols: ['dat/v1', 'mcp/v1'], actions: ['tool_call', 'task_execution', 'data_access']`
- Retry: 5 attempts, exponential backoff (3s, 6s, 9s, 12s, 15s)
- Offline fallback with synthetic DID
- `reportReputationEvent()`: Best-effort POST to reputation:3006
- `refreshTrustScore()`: GET from reputation:3006, updates local state

### Cryptographic Identity Layer (didResolver.ts)

Singleton providing Ed25519 cryptographic identity for the agent. Proves the agent owns its DID when making API calls and accepting delegations.

**Why it exists:** Before this layer, the agent identified itself via unsigned `X-DAT-Agent-DID` headers — anyone who knew a DID string could impersonate an agent. The `@dat/crypto` library had full signing infrastructure (`signMessage`, `verifySignature`, `generateKeyPair`) but the agent never called it. The gateway middleware (`identity.ts`) was ready to verify signatures, but nobody was sending them.

**Key management:**
- On first startup: generates Ed25519 key pair via `@dat/crypto.generateKeyPair()`
- Private key encrypted at rest via AES-256-GCM (HKDF-SHA256, `CREDENTIAL_ENCRYPTION_KEY` env var, same pattern as `email-mcp/src/lib/encryption.ts`)
- Redis keys: `dat:agent:framework:privateKey` (AES-256-GCM encrypted), `dat:agent:framework:publicKey` (plain hex)
- On subsequent startups: loads existing key pair from Redis (matches DID/apikey persistence pattern)
- Public key registered with agent-registry via `PUT /api/v1/agents/:did` → appears in DID Document `verificationMethod`

**Request signing:**
- `signRequest(payload)` → returns `{ signature, timestamp, nonce }` matching gateway header format
- All outgoing requests signed: authorization (trustGate.ts), A2A delegation (delegationService.ts), Connected Apps (external-http.ts), agent discovery
- Headers: `X-DAT-Signature` (hex), `X-DAT-Timestamp` (epoch ms), `X-DAT-Nonce` (hex)
- Graceful degradation: returns null if signing unavailable (degraded mode)

**Signature verification:**
- `verifyRequestSignature(signerDid, payload, signature, timestamp, nonce)` → boolean
- Resolves signer's public key via `resolveDID()` (DID Document cache, 5-min Redis TTL)
- Validates timestamp freshness (5-minute window)
- Used in `a2a.ts` `POST /tasks/receive` — backward-compatible (optional, unsigned accepted)

**Trust inflation prevention:**
- `acceptDelegation()` in delegationService.ts now recomputes `effectiveTrust` independently
- Fetches delegator's actual trust from reputation service
- Rejects if claimed `effectiveTrust` differs from computed value by more than ±2 points
- Prevents malicious agents from claiming inflated trust scores

**Redis keys:**
- `dat:agent:framework:privateKey` — AES-256-GCM encrypted Ed25519 private key (persistent)
- `dat:agent:framework:publicKey` — Ed25519 public key hex (persistent)
- `dat:agent:did-doc:{did}` — Cached DID Document (TTL 300s)

### Task Manager (taskManager.ts)

**Redis keys:**
- `dat:agent:task:{taskId}` — Active task JSON (TTL 24h)
- `dat:agent:queue` — Pending task list (LPUSH/RPOP)
- `dat:agent:running:{agentDid}` — Set of running task IDs
- `dat:agent:lock:{taskId}` — Distributed execution lock (EX 300, NX)
- `dat:agent:cache:{sha256(server+tool+args)}` — Tool result cache (TTL 300s, read-only tools only)
- `dat:agent:trust:{agentDid}` — Locally cached trust score (TTL 60s, invalidated by Pub/Sub)

**Flow:**
1. `createTask()` → Prisma insert + LPUSH to queue + return task
2. Background worker (setInterval 1s) → RPOP from queue → acquire lock → run orchestrator
3. `completeTask()` / `failTask()` → Prisma update + remove Redis state
4. Concurrent limit: Check `SCARD dat:agent:running:{agentDid}` before starting

### REST API Routes

**tasks.ts** (mounted at `/api/v1/agent/tasks`):
| Method | Path | Description |
|--------|------|-------------|
| POST | `/` | Create task `{ goal, createdBy, metadata? }` → returns `{ taskId, status }` |
| GET | `/` | List tasks `?status=&createdBy=&limit=20&offset=0` |
| GET | `/:taskId` | Get task with full step trace |
| PUT | `/:taskId/cancel` | Cancel running/pending task |

**agent.ts** (mounted at `/api/v1/agent`):
| Method | Path | Description |
|--------|------|-------------|
| GET | `/identity` | Agent DID, trust score, sandbox level, ready status |
| GET | `/capabilities` | Available tools at current trust level |

**tools.ts** (mounted at `/api/v1/agent/tools`):
| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | All tools filtered by sandbox level |
| GET | `/:serverName` | Tools from specific server |

### Express App (index.ts)

Following chatbot pattern — CJS, Express 5, no Prisma-based auth (the agent service is accessed via API, not user sessions):

```typescript
// Middleware: helmet → cors → compression → express.json(10mb) → rateLimit
// Routes: /health, /api/v1/agent/tasks, /api/v1/agent, /api/v1/agent/tools
// Startup: prisma.$connect() → DATFrameworkAgent.initialize() → app.listen(3018)
```

Auth: Phase 1 uses no auth on task endpoints (internal service). Phase 2 adds session-based auth matching dashboard pattern.

---

## Infrastructure Changes

### PostgreSQL init.sql — Add:
```sql
SELECT 'CREATE DATABASE dat_agent' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_agent')\gexec
GRANT ALL PRIVILEGES ON DATABASE dat_agent TO postgres;
ALTER DATABASE dat_agent CONNECTION LIMIT 15;
```

### PgBouncer pgbouncer.ini — Add to [databases]:
```
dat_agent = host=postgres port=5432 dbname=dat_agent pool_size=5
```

### Nginx — Add to BOTH server blocks (port 443 and port 8080):
```nginx
location /api/v1/agent {
    limit_req zone=api_limit burst=30 nodelay;
    set $upstream_agent dat-agent-service:3018;
    proxy_pass http://$upstream_agent;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_connect_timeout 30s;
    proxy_send_timeout 300s;
    proxy_read_timeout 300s;
}
```

300s timeout to accommodate long-running ReAct loops. WebSocket headers included for Phase 2.

### Docker Compose (docker-compose.yml) — Add:
```yaml
dat-agent-service:
  build:
    context: .
    dockerfile: src/services/dat-agent/Dockerfile
  container_name: dat-agent-service
  ports:
    - "3018:3018"
  environment:
    - NODE_ENV=development
    - PORT=3018
    - DATABASE_URL=postgresql://postgres:${POSTGRES_PASSWORD:-postgres}@postgres:5432/dat_agent
    - REDIS_URL=redis://redis:6379
    - AGENT_REGISTRY_URL=http://agent-registry-service:3015
    - AUTHORIZATION_SERVICE_URL=http://authorization-service:3003
    - REPUTATION_SERVICE_URL=http://reputation-service:3006
    - MONITORING_SERVICE_URL=http://monitoring-service:3005
    - ANOMALY_DETECTION_URL=http://anomaly-detection-service:3008
    - DAT_ORG_DID=did:dat:testnet:org_example_00000000
    - ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY:-}
    - REPUTATION_ADMIN_SECRET=${REPUTATION_ADMIN_SECRET:-}
    - AGENT_WORKSPACE=/app/agent-workspace
  volumes:
    - agent-workspace:/app/agent-workspace
  depends_on:
    postgres:
      condition: service_healthy
    redis:
      condition: service_healthy
  networks:
    - dat-network
  restart: unless-stopped
```

### Docker Compose (docker-compose.prod.yml) — Add:
```yaml
dat-agent-service:
  environment:
    - NODE_ENV=production
    - DATABASE_URL=postgresql://postgres:${POSTGRES_PASSWORD}@pgbouncer:6432/dat_agent
    - REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379
    - LOG_LEVEL=warn
  deploy:
    resources:
      limits:
        memory: 512M
        cpus: '1.0'
```

---

## Files Summary

### New Files (18):
| File | Purpose |
|------|---------|
| `src/services/dat-agent/src/index.ts` | Express app, startup, health endpoint |
| `src/services/dat-agent/src/lib/prisma.ts` | PrismaClient singleton |
| `src/services/dat-agent/src/lib/redis.ts` | ioredis connection |
| `src/services/dat-agent/src/routes/tasks.ts` | Task CRUD endpoints |
| `src/services/dat-agent/src/routes/agent.ts` | Agent identity endpoints |
| `src/services/dat-agent/src/routes/tools.ts` | Tool listing endpoints |
| `src/services/dat-agent/src/services/orchestrator.ts` | **ReAct loop engine** |
| `src/services/dat-agent/src/services/mcpClient.ts` | MCP Client interface |
| `src/services/dat-agent/src/services/toolRegistry.ts` | Trust-gated tool filtering |
| `src/services/dat-agent/src/services/trustGate.ts` | Authorization + signals + anomaly |
| `src/services/dat-agent/src/services/taskManager.ts` | Task lifecycle management |
| `src/services/dat-agent/src/services/llmProvider.ts` | Claude API wrapper + parser |
| `src/services/dat-agent/src/services/memoryManager.ts` | Context building + caching |
| `src/services/dat-agent/src/services/datAgentIdentity.ts` | Agent DID lifecycle |
| `src/services/dat-agent/src/mcp-servers/filesystem.ts` | Built-in filesystem tools |
| `src/services/dat-agent/src/mcp-servers/shell.ts` | Built-in shell tools |
| `src/services/dat-agent/src/types/index.ts` | TypeScript interfaces |
| `src/services/dat-agent/prisma/schema.prisma` | Database schema |
| `src/services/dat-agent/prisma.config.ts` | Prisma 7 config |
| `src/services/dat-agent/Dockerfile` | Multi-stage Docker build |
| `src/services/dat-agent/tsconfig.json` | CJS TypeScript config |
| `src/services/dat-agent/package.json` | Dependencies |

### Documentation:
| File | Purpose |
|------|---------|
| `docs/DATAgentAI.md` | Copy of this plan as permanent project documentation |

### Modified Files (5):
| File | Change |
|------|--------|
| `infrastructure/postgres/init.sql` | Add `dat_agent` database |
| `infrastructure/pgbouncer/pgbouncer.ini` | Add `dat_agent` pool (pool_size=5) |
| `infrastructure/nginx/nginx.conf` | Add `/api/v1/agent` location block (both server blocks) |
| `docker-compose.yml` | Add `dat-agent-service` |
| `docker-compose.prod.yml` | Add `dat-agent-service` prod overrides |

---

## Architectural Fixes (from review)

### Fix 1: Redis Pub/Sub for Trust Score (eliminates chatty HTTP)

Instead of synchronous GET to reputation:3006 on every iteration:

- **Reputation service** publishes `dat:trust:update:{agentDid}` via Redis Pub/Sub when scores change
- **dat-agent** subscribes to `dat:trust:update:{agentDid}` on task start
- Local cache in Redis: `dat:agent:trust:{agentDid}` (TTL 60s, refreshed on Pub/Sub event)
- Orchestrator reads from local cache (sub-ms), not HTTP
- Cache miss fallback: synchronous GET to reputation:3006

**Authorization stays synchronous** — OPA policies must evaluate at the exact moment of the tool call. No caching.

**Anomaly detection stays fire-and-forget** — already non-blocking (2s timeout, catch-and-ignore).

**Impact**: 25-iteration OPEN loop drops from ~25 HTTP round-trips to ~25 Redis reads (sub-ms each) for trust. Authorization remains 25 HTTP calls (required). Net saving: ~500ms-2s per task.

### Fix 2: Sliding Summarization Window (prevents context bloat)

Instead of keeping last 10 steps verbatim (worst case: 10 × 10KB = 100KB):

- **Last 3 steps**: Full verbatim (thought + action + observation)
- **Older steps**: Compressed to single-line summary per step: `"Step {n}: Used {tool} → {success/failure} ({truncated observation first 200 chars})"`
- **memoryManager.ts** `buildContext()` implements this windowing
- Total context stays under ~40KB even at 25 iterations

This avoids prompt attention degradation and keeps API costs reasonable.

### Three-Layer Memory Architecture

The agent uses three complementary memory layers, each serving a different temporal scope:

| Layer | Storage | TTL | Purpose |
|-------|---------|-----|---------|
| **Conversation Memory** | Redis List (`dat:agent:memory:{userKey}`) | 24h | Last 5 flat task summaries for immediate follow-ups ("send that", "email those") |
| **Task Chain Memory** | Redis Hash + List (`dat:agent:chain:*`) | 24h (2h chain timeout) | Structured cross-task context linking sequential user tasks (goal, status, tools, result per step) |
| **Semantic RAG Memory** | pgvector (`agent_memories`) | Permanent (500/user cap) | Long-term recall via cosine similarity search ("What apartments did I look at last week?") |

**Task Chain Memory** (implemented Mar 2026) auto-links sequential tasks within a 2-hour timeout window:

- `resolveTaskChain()` checks Redis hash `dat:agent:chain:{userKey}` — continues existing chain if last task was within `CHAIN_TIMEOUT_SECONDS` (7200), otherwise starts a new chain
- `storeChainEntry()` stores structured `ChainEntry` objects (taskId, sequence, goal, status, resultSummary, toolsUsed, category, timestamp) in Redis list `dat:agent:chain:ctx:{chainId}` (max 10 entries)
- `loadChainContext()` retrieves all entries for the active chain
- `formatChainContextForPrompt()` formats entries as numbered steps with resolution instructions for pronouns ("those", "that", "the results")
- Entries are DLP-redacted via `applyDlp()` before storage and cognitively scanned + XML-envelope wrapped before prompt injection
- Delegation sub-tasks are excluded (`isDelegatedTask` guard) — delegation has its own chain tracking

**System prompt injection order** (in `buildContext()`):
1. Long-Term Memory (pgvector RAG — top 3 relevant memories)
2. **Task Chain Context** (structured sequential task history)
3. Recent Conversation History (Redis — last 5 flat summaries)

### Fix 3: Semantic Loop Detector (prevents hallucination loops)

In `orchestrator.ts`, maintain a **dedup set** per task:

```typescript
const attemptedActions = new Set<string>();

// Before calling authorization or MCP:
const actionKey = JSON.stringify({ tool: action.toolName, args: action.arguments });
if (attemptedActions.has(actionKey)) {
  // Hard-reject at orchestrator level — don't call auth or MCP
  observation = "SYSTEM ERROR: DUPLICATE ACTION DETECTED. This exact tool call was already attempted. You MUST use a different tool or fundamentally different parameters.";
  // Does NOT count as a trust signal (orchestrator-level rejection)
  continue;
}
attemptedActions.add(actionKey);
```

Also track **similar actions** — if the same tool is called 3+ times with different args in one task, inject a warning: `"WARNING: You have called {tool} 3 times. Consider a different approach."`

After 3 consecutive denied actions (by authorization), fail the task early with "Agent is stuck — repeated authorization denials suggest the task exceeds current trust level."

### Fix 4: Filesystem/Shell Sandbox Jail (prevents path traversal)

**Strict BASE_DIR enforcement** in both `filesystem.ts` and `shell.ts`:

```typescript
const AGENT_WORKSPACE = process.env.AGENT_WORKSPACE || '/app/agent-workspace';

function validatePath(inputPath: string): string {
  const resolved = path.resolve(AGENT_WORKSPACE, inputPath);
  if (!resolved.startsWith(AGENT_WORKSPACE)) {
    throw new Error(`ACCESS DENIED: Path traversal detected. All operations must stay within ${AGENT_WORKSPACE}`);
  }
  return resolved;
}
```

**Blocked patterns** (rejected before execution):
- Any path containing `..`
- Any path to sensitive files: `.env`, `credentials`, `private_key`, `*.pem`, `*.key`
- System paths: `/etc/`, `/proc/`, `/sys/`, `/root/`, `/home/`

**Shell command sanitization** in `shell.ts`:
- Parse command args, resolve any file path arguments through `validatePath()`
- Block shell metacharacters in arguments: `|`, `;`, `&&`, `||`, `` ` ``, `$(`, `>`, `<` (prevents command injection)
- Even read-only commands are confined to `AGENT_WORKSPACE`

**Docker volume**: Mount a dedicated workspace volume for the agent:
```yaml
volumes:
  - agent-workspace:/app/agent-workspace
```

`AGENT_WORKSPACE` env var added to docker-compose.

### Fix 5: Egress DLP — PII Redaction (prevents data leakage)

Tool outputs and memory storage paths had zero PII detection — SSNs, credit cards, phone numbers, and API keys in tool results flowed unfiltered into LLM API calls and memory stores.

**Solution**: Regex-based PII scanner (`dlpFilter.ts`) with 7 categories (SSN, credit card with Luhn checksum, email, phone, API key, IP address, passport) applied at 3 integration points:

1. **Tool output → LLM observation** (`orchestrator.ts`): Scans after tool execution, before observation enters LLM context. Uses class fields (`this.currentDlpPolicy`) to thread per-org policy from `executeTask()` to `executeToolAction()`.
2. **Conversation memory** (`memoryManager.ts`): Scans before `redis.lpush()`.
3. **RAG memory** (`memoryManager.ts`): Scans before `memoryStore.storeMemory()`.

**Per-org policies** (`dlpService.ts`): `DlpPolicy` Prisma model with Redis caching. Two modes: `redact` (replace PII with `[SSN_REDACTED]` etc.) or `block` (withhold entire tool output). Per-org allowlist for known-safe patterns. Dashboard configuration in Settings → Governance tab.

**SIEM events**: `pii_redacted` (severity 4) and `pii_blocked` (severity 7) forwarded to org-webhook SIEM intake.

**Performance**: Compiled regexes, ~0.5ms per 20KB text (7 patterns). Policy resolved once per task (5-min Redis cache).

---

## Key Design Decisions

1. **Single service** — Orchestrator, MCP client, task manager all in one service. The ReAct loop is tightly coupled; splitting would add latency per iteration
2. **CJS** — Matches chatbot:3014 and gateway:3004. Anthropic API pattern is CJS-first. `"module": "commonjs"`, `"moduleResolution": "node"`, no `.js` extensions
3. **Built-in MCP servers** (Phase 1) — In-process TypeScript functions behind MCPServer interface. No child processes or containers. Phase 3 adds external server support without changing orchestrator
4. **Redis active + Prisma history** — ReAct loop reads/writes task state every iteration. Redis keeps this <1ms. Completed tasks persist to PostgreSQL for queryable history
5. **Trust re-fetch per iteration** — Core "trust as kernel" principle. If score drops mid-task, tools shrink immediately
6. **Task-level signals** (not per-tool) — Avoid hitting the ±15 signal cap and +10/day velocity cap. One `action_success`/`action_failure` per completed/failed task. Individual tool failures are observations in the loop, not separate reputation events
7. **No auth on Phase 1 endpoints** — Internal service usage only. Phase 2 adds session-based auth when dashboard is wired

## Existing Patterns Reused

| Pattern | Source File | Reuse In |
|---------|------------|----------|
| DATAgentManager singleton | `chatbot/src/services/dat-agent.ts` | `datAgentIdentity.ts` |
| Claude API call format | `chatbot/src/services/llm.ts` | `llmProvider.ts` |
| Authorization call schema | `gateway/src/middleware/identity.ts` | `trustGate.ts` |
| Trust signal reporting | `chatbot/src/routes/chat.ts` (lines 446-460) | `trustGate.ts` |
| Anomaly forwarding | `chatbot/src/routes/chat.ts` (lines 515-579) | `trustGate.ts` |
| Prisma singleton | `erc8004-bridge/src/lib/prisma.ts` | `lib/prisma.ts` |
| Redis connection | `erc8004-bridge/src/lib/redis.ts` | `lib/redis.ts` |
| Dockerfile multi-stage | `erc8004-bridge/Dockerfile` | `Dockerfile` |
| Express 5 middleware stack | `erc8004-bridge/src/index.ts` | `index.ts` |
| Sandbox level mapping | `docs/SANDBOX-ARCHITECTURE.md` | `trustGate.ts` |

## Verification

```bash
# 1. Build and start
docker compose up -d dat-agent-service
docker compose logs dat-agent-service  # Check for "DAT Agent Framework Service running on port 3018"

# 2. Health check (agent registered + trust score)
curl http://localhost:3018/health
# → { status: 'healthy', agent: { did: 'did:dat:...', trustScore: ~55, ready: true } }

# 3. Agent exists in registry
curl http://localhost:3015/api/v1/agents/$(curl -s http://localhost:3018/health | jq -r '.agent.did')
# → Agent record with verified status

# 4. List available tools
curl http://localhost:3018/api/v1/agent/tools
# → filesystem/read_file, filesystem/list_directory, filesystem/search_files, shell/execute_command

# 5. Create a task
curl -X POST http://localhost:3018/api/v1/agent/tasks \
  -H 'Content-Type: application/json' \
  -d '{"goal": "List all TypeScript files in the current directory", "createdBy": "did:dat:testnet:human_test"}'
# → { success: true, data: { id: '...', status: 'pending' } }

# 6. Wait for completion, check task with full trace
curl http://localhost:3018/api/v1/agent/tasks/<taskId>
# → status: 'completed', steps: [{ thought, action, observation }...], result: '...'

# 7. Trust signals were reported
curl http://localhost:3006/api/v1/reputation/<agent-did>
# → trustScore changed, totalInteractions increased

# 8. Type-check
cd src/services/dat-agent && npx tsc --noEmit

# 9. Deploy to VPS
ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && git pull"
# Rebuild dat-agent-service, push schema, restart nginx
```
