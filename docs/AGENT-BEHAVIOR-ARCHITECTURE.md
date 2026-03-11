# DAT Agent Behavior Architecture

> **25 files, ~13,300 lines** control how the DAT agent thinks, acts, remembers, and communicates.

This document maps every file that influences agent behavior, organized by responsibility layer.

---

## Architecture Overview

```
User Message (Telegram / Dashboard)
        │
        ▼
┌─────────────────────────────────────────────────┐
│  GATEWAY LAYER (telegramService.ts)             │
│  Goal trimming, voice transcription, streaming  │
└──────────────────┬──────────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────────┐
│  CORE BRAIN                                     │
│  ┌─────────────────────────────────────────┐    │
│  │ orchestrator.ts    — ReAct loop engine  │    │
│  │ memoryManager.ts   — System prompt      │    │
│  │ llmProvider.ts     — Response parser    │    │
│  └─────────────────────────────────────────┘    │
│              │                                   │
│              ▼                                   │
│  ┌─────────────────────────────────────────┐    │
│  │ SECURITY & TRUST                        │    │
│  │ trustGate.ts       — Authorization      │    │
│  │ toolRegistry.ts    — Sandbox filtering  │    │
│  │ networkSecurity.ts — SSRF, rate limits  │    │
│  │ mcpClient.ts       — Tool routing       │    │
│  └─────────────────────────────────────────┘    │
│              │                                   │
│              ▼                                   │
│  ┌─────────────────────────────────────────┐    │
│  │ TOOL EXECUTION (11 MCP Servers)         │    │
│  │ skills.ts, web.ts, browser.ts,          │    │
│  │ filesystem.ts, shell.ts, http.ts,       │    │
│  │ email.ts, delegation.ts, memory.ts,     │    │
│  │ credentials.ts, skillBuilder.ts         │    │
│  └─────────────────────────────────────────┘    │
│              │                                   │
│              ▼                                   │
│  ┌─────────────────────────────────────────┐    │
│  │ STATE & MEMORY                          │    │
│  │ taskManager.ts     — Task queue/state   │    │
│  │ memoryStore.ts     — pgvector memories  │    │
│  │ embeddingService.ts— Vector embeddings  │    │
│  │ delegationService.ts — A2A delegation   │    │
│  └─────────────────────────────────────────┘    │
│              │                                   │
│              ▼                                   │
│  ┌─────────────────────────────────────────┐    │
│  │ BACKGROUND WORKERS                      │    │
│  │ monitoringWorker.ts — 60s check cycle   │    │
│  │ monitoringChecks.ts — Check executors   │    │
│  │ telegramNotifier.ts — Push alerts       │    │
│  └─────────────────────────────────────────┘    │
└─────────────────────────────────────────────────┘
```

---

## Layer 1: Core Brain (How the Agent Thinks)

These 3 files define the agent's reasoning, personality, and response parsing. Any change to these files directly changes how the agent behaves.

### `orchestrator.ts` — ReAct Loop Engine (1,787 lines)

**Path**: `src/services/dat-agent/src/services/orchestrator.ts`

The central execution engine. Controls the Reason-Act loop that drives every task.

**Key behaviors controlled:**
- **ReAct loop** (10-step algorithm): receive task → fetch trust → determine sandbox → filter tools → build prompt → call LLM → parse response → authorize tool → execute → report signal → repeat
- **Anti-hallucination guard**: Rejects `Answer` on first iteration when goal contains action verbs (find, search, send, etc.) — forces tool usage
- **Echo-back detection**: Recognizes when user pastes a previous agent response as a new message (starts with "I attempted", "Here are", etc.) — allows direct answer instead of forcing tool calls
- **Trust re-fetch per iteration**: If trust score drops mid-task (e.g., failed tool call), available tools shrink immediately
- **Semantic loop detector**: `attemptedActions` Set prevents duplicate tool calls. `toolUsageCounts` warns after 3 calls to same tool. 3 consecutive authorization denials → fail task early
- **Parallel delegation dispatch**: When the LLM returns multiple `delegate_task` tool calls in one response (via native tool calling), all are dispatched concurrently in the same iteration instead of processing only the first. Conditions: all calls must be `delegate_task`, all must be fleet-auto-approvable (same-org, verified), count ≤ `MAX_CONCURRENT_DELEGATIONS` (5). Non-fleet delegations are skipped with a message. Non-delegation parallel calls fall through to single-action processing. Saves N-1 iterations for N delegations (3 iterations total vs N+2 sequential)
- **Delegation collection**: Waits for all parallel specialist results before allowing final answer
- **Parse failure handling**: 3 consecutive LLM parse failures → fail task
- **Signal reporting**: One `action_success`/`action_failure` per completed/failed task

**When to modify**: Change iteration limits, add new guards, modify tool execution flow, adjust delegation behavior, change parallel dispatch constraints.

---

### `memoryManager.ts` — System Prompt & Context (639 lines)

**Path**: `src/services/dat-agent/src/services/memoryManager.ts`

Builds the system prompt that defines the agent's personality, rules, and behavior instructions. Also manages context injection (conversation history, long-term memories).

**Key behaviors controlled:**
- **Agent personality**: "You are a DAT-secured autonomous agent. Solve tasks by reasoning step-by-step."
- **Operational model rules**: Bias to action, never list limitations, handle booking requests, search before answering
- **Tool selection strategy**: web_search first, browse_url fallback, news-specific guidance, bot-detection avoidance
- **News quality check**: Detect site taglines vs real headlines, mandate follow-up searches
- **Direct-action-first rule**: Discourages unnecessary delegation for simple tasks
- **First step rule**: Forces tool usage on iteration 1 (with echo-back exception)
- **Anti-hallucination rules**: Never claim actions without tool calls
- **Follow-up resolution**: "send that", "email those" → auto-resolve from conversation history
- **Response format**: FORMAT 1 (Action) and FORMAT 2 (Answer) templates
- **Sliding summarization**: Last 3 steps verbatim, older steps compressed to one-line summaries. Parallel delegation steps rendered with `+` joined tool names (summarized) and multi-action blocks (verbatim)
- **Context injection**: Long-term memories, conversation history, delegation context
- **Week calendar**: Injects upcoming 7 days with exact dates for scheduling

**When to modify**: Change agent personality, add/modify rules, adjust tool selection guidance, update response format instructions.

---

### `llmProvider.ts` — Response Parser (238 lines)

**Path**: `src/services/dat-agent/src/services/llmProvider.ts`

Parses LLM output into structured actions or answers. Also handles provider-specific quirks.

**Key behaviors controlled:**
- **Native tool calling (primary path)**: `parseNativeResponse()` reads structured `toolCalls` array from LLM response. Resolves ALL tool calls (not just the first) — returns `action` (first call, backward-compatible) and `actions` (all calls, only when 2+). Server resolution: toolDefinitions lookup → `KNOWN_SERVERS` fallback → external server name parsing
- **Multi-tool-call support**: When LLM returns 2+ tool_use blocks, `actions` array is populated alongside `action`. Enables parallel delegation dispatch in orchestrator
- **ReAct format parsing (fallback)**: Extracts `Thought:`, `Action:`, `Action Input:`, `Answer:` from raw text
- **Backtick/quote stripping**: Removes `` ` `` `'` `"` `*` `_` from Action line — prevents `unknown/\`` errors
- **Tool name resolution**: Maps bare tool names to servers via `KNOWN_SERVERS` lookup (e.g., `web_search` → `web/web_search`)
- **External app detection**: Recognizes Connected App server names (e.g., `email-microsoft/list_messages`)
- **None-action guard**: Treats `Action: None`, `Action: ...`, `Action: wait` as non-actions
- **XML fallback**: Detects Claude's native `<function_calls>` XML format when LLM ignores ReAct format
- **Balanced JSON extraction**: Parses Action Input JSON by counting braces — handles multi-line, strings with braces
- **BYOK support**: `withConfig()` creates per-task provider instances for org-specific LLM keys

**When to modify**: Fix LLM parsing bugs, add new response format support, handle new LLM providers, adjust multi-tool-call behavior.

---

## Layer 2: Security & Trust (What the Agent Is Allowed to Do)

### `trustGate.ts` — Authorization (264 lines)

**Path**: `src/services/dat-agent/src/services/trustGate.ts`

Checks authorization before every tool call and reports trust signals after execution.

**Key behaviors controlled:**
- **Authorization check**: Calls authorization service (port 3003) before each tool execution
- **Network tool deny-on-auth-failure**: If authorization service is unavailable, network tools (web, http, email, delegation, browser) are DENIED. Filesystem and shell tools are ALLOWED (have local sandbox jail as safety net)
- **Trust signal reporting**: Reports `action_success`, `action_failure`, `action_blocked` to reputation service after each tool call
- **Anomaly forwarding**: Forwards events to anomaly-detection service for ML analysis

**When to modify**: Change authorization logic, modify signal reporting, adjust fail-open/fail-closed behavior.

---

### `toolRegistry.ts` — Sandbox-Based Tool Filtering (231 lines)

**Path**: `src/services/dat-agent/src/services/toolRegistry.ts`

Registers all 11 MCP servers and filters available tools based on the agent's sandbox level.

**Key behaviors controlled:**
- **Tool registration**: Registers filesystem, shell, web, http, email, delegation, browser, memory, skills, credentials, skillBuilder servers
- **Sandbox filtering**: Returns only tools allowed at current trust level:
  - **STRICT** (trust 0-30): filesystem tools only (read_file, list_directory, search_files)
  - **ADAPTIVE** (30-70): +shell, web, http_get, delegation/discover, browser read-only, memory, most skills
  - **OPEN** (70-100): +email/send, http_request, browser interactive, delegation/delegate, write skills
- **Tool prompt generation**: Builds the "Available Tools" section of the system prompt
- **`requiresApproval` flag**: Marks tools that need human-in-the-loop approval (send_email, delegate_task, click_element, fill_form)

**When to modify**: Add new MCP servers, change sandbox level assignments, adjust which tools require approval.

---

### `networkSecurity.ts` — SSRF Prevention & Rate Limiting (510 lines)

**Path**: `src/services/dat-agent/src/lib/networkSecurity.ts`

Shared security module used by all network-facing MCP servers.

**Key behaviors controlled:**
- **SSRF prevention**: DNS resolve → IP blacklist (RFC 1918, loopback, link-local, Docker-internal, cloud metadata 169.254.169.254, platform ports 3001-3019/5432/6379)
- **`safeFetch()` wrapper**: 10s timeout, 50KB streaming limit, AbortSignal, URL validation
- **Per-tool rate limiting**: Redis-based per-minute limits per sandbox level (e.g., web_search: 5/min ADAPTIVE, 20/min OPEN; send_email: 0/min ADAPTIVE, 3/min OPEN)
- **`sanitizeOutput()`**: Strips private IPs, Docker container names, JWT tokens, sensitive headers from tool output
- **`truncateOutput()`**: Limits all network tool output to 20KB (`MAX_NETWORK_OUTPUT_SIZE`)
- **Outgoing header filtering**: Blocks Authorization, Cookie, Host, X-Admin-Secret, X-TaaS-API-Key from external requests

**When to modify**: Adjust rate limits, change output size limits, add blocked IP ranges, modify header filtering.

---

### `mcpClient.ts` — Tool Execution Router (267 lines)

**Path**: `src/services/dat-agent/src/services/mcpClient.ts`

Routes tool calls to the correct MCP server and handles external app execution.

**Key behaviors controlled:**
- **Server routing**: Maps server names (filesystem, shell, web, etc.) to their executor functions
- **External app execution**: Routes `email-microsoft/list_messages` → Connected App HTTP call
- **Per-task isolation**: Maintains per-task external app snapshots to prevent race conditions
- **Rate limiting**: Applies network rate limits before execution
- **Audit logging**: Tracks which tools were called with what arguments
- **TaskContext threading**: Passes task metadata through to delegation tools

**When to modify**: Add new MCP server routing, change external app execution, modify rate limiting.

---

## Layer 3: Tool Execution (11 MCP Servers)

### `skills.ts` — 20 Compound Skills (2,672 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/skills.ts`

Deterministic TypeScript pipelines that chain existing MCP tools — no LLM calls inside skills. Reduces 10-25 ReAct iterations to 1-2.

**Skills provided:**
| Phase | Skills | Description |
|-------|--------|-------------|
| Phase 1 | `search_apartments`, `search_flights`, `track_price`, `search_products`, `compare_options`, `check_inbox`, `send_formatted_email`, `draft_message`, `schedule_event`, `organize_event`, `prepare_meeting_summary` | Search/extraction, email/calendar, data gathering |
| Phase 2 | `ingest_document`, `summarize_meeting`, `plan_trip`, `brief_me`, `deep_research`, `search_hotels`, `find_free_slots`, `triage_inbox`, `watch_price` | Document ingestion, trip planning, inbox triage, price monitoring |

**Key helpers**: `searchAndScrape()`, `doSearch()`, `callEmailMcp()`, `extractApartmentListings()`, `extractProductListings()`, `extractPrices()`, `sanitizeSkillInput()`, `SkillTrace` latency tracker.

**When to modify**: Add new compound skills, improve extraction regex, add new API integrations.

---

### `web.ts` — Web Search & Fetch (361 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/web.ts`

**Tools**: `web_search` (DuckDuckGo HTML + Brave JSON), `fetch_url` (HTTP + HTML stripping)

**Key behaviors:**
- DuckDuckGo HTML parsing: `parseDuckDuckGoHtml()` extracts title, URL, snippet from `result__a` and `result__snippet` classes
- Brave Search API: Structured JSON results (when `AGENT_BRAVE_SEARCH_API_KEY` is set)
- HTML stripping: `stripHtml()` removes script/style/noscript, preserves block structure, decodes entities
- Firecrawl fallback: Tier 2 for bot-protected pages (when `FIRECRAWL_API_KEY` is set)

**When to modify**: Fix DuckDuckGo parsing for new page structure, add search providers, improve HTML extraction.

---

### `browser.ts` — Headless Chromium (603 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/browser.ts`

**Tools**: `browse_url`, `screenshot_page`, `extract_data`, `get_page_info`, `click_element` (OPEN+, approval), `fill_form` (OPEN+, approval)

**Key behaviors:**
- Lazy-loaded singleton browser via Playwright
- Resource blocking (media/font/image) for speed
- SSRF protection via `validateUrl()` before navigation
- Browser closed after each task via `closeBrowser()` in orchestrator
- 30s page load timeout, 1280x720 viewport, JPEG screenshots quality 50

---

### `filesystem.ts` — File Operations (245 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/filesystem.ts`

**Tools**: `read_file`, `list_directory`, `search_files` — all STRICT+ (available at any trust level)

**Key behaviors:**
- Sandbox jailed to `AGENT_WORKSPACE` (`/app/agent-workspace`)
- Path traversal protection: `path.resolve()` + `startsWith()` check
- Blocked patterns: `..`, `.env`, `credentials`, `*.pem`, `*.key`, `/etc/`, `/proc/`, `/sys/`

---

### `shell.ts` — Read-Only Commands (141 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/shell.ts`

**Tools**: `execute_command` — ADAPTIVE+ (trust 30+)

**Key behaviors:**
- Read-only allowlist: `ls`, `cat`, `head`, `tail`, `find`, `grep`, `wc`, `du`, `df`, `ps`, `whoami`, `pwd`, `date`, `echo`
- Shell metacharacter blocking: `|`, `;`, `&&`, `||`, `` ` ``, `$(`, `>`, `<`
- Sandboxed to `AGENT_WORKSPACE`

---

### `http.ts` — HTTP Requests (199 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/http.ts`

**Tools**: `http_get` (ADAPTIVE+, any https URL), `http_request` (OPEN+, whitelisted domains only)

**Key behaviors:**
- Domain whitelist via `AGENT_HTTP_DOMAIN_WHITELIST` env var
- Outgoing header filtering (blocks Auth, Cookie, etc.)
- SSRF protection via `safeFetch()`

---

### `email.ts` — Email Send/Read (246 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/email.ts`

**Tools**: `send_email` (OPEN+, requires approval), `read_inbox` (ADAPTIVE+)

**Key behaviors:**
- SMTP via nodemailer for sending
- Email header injection prevention
- `requiresApproval: true` on send — blocked until user approves

---

### `delegation.ts` — Multi-Agent Delegation (271 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/delegation.ts`

**Tools**: `discover_agents` (ADAPTIVE+), `delegate_task` (ADAPTIVE+, requires approval)

**Key behaviors:**
- Trust attenuation: `effective = delegatorTrust * (0.5 + 0.5 * (delegateeTrust - 50) / 50)`
- Delegatee must have trust >= 50
- Max delegation depth: 3
- 120s polling timeout for results
- **Parallel dispatch**: When LLM returns multiple `delegate_task` calls in one response, orchestrator dispatches all concurrently (fleet-only). See orchestrator.ts "Parallel delegation dispatch" behavior

---

### `memory.ts` — Semantic RAG Memory (261 lines)

**Path**: `src/services/dat-agent/src/mcp-servers/memory.ts`

**Tools**: `recall` (ADAPTIVE+), `remember` (ADAPTIVE+), `list_memories` (ADAPTIVE+), `forget` (OPEN+)

**Key behaviors:**
- pgvector-backed hybrid search: 70% cosine similarity + 30% recency decay (14-day half-life) + importance boost
- Per-task `setMemoryUserKey()` for Telegram chatId isolation
- ILIKE text fallback when embeddings unavailable
- Auto-prune at 500 memories/user

---

## Layer 4: State & Memory

### `taskManager.ts` — Task Queue & State (413 lines)

**Path**: `src/services/dat-agent/src/services/taskManager.ts`

**Key behaviors:**
- Redis active state: `dat:agent:task:{taskId}` (24h TTL)
- Distributed locking: `dat:agent:lock:{taskId}` (5m TTL, SET NX)
- Task queue: `dat:agent:queue` (LPUSH/RPOP)
- Running set: `dat:agent:running:{agentDid}`
- Concurrent task limit enforcement
- Persistence to PostgreSQL on completion/failure
- Redis Pub/Sub publish on terminal events (`dat:agent:stream:{taskId}`)

---

### `memoryStore.ts` — pgvector Memory Store (415 lines)

**Path**: `src/services/dat-agent/src/services/memoryStore.ts`

**Key behaviors:**
- Store memory → embed (OpenAI) → raw SQL UPDATE with vector
- Hybrid search: cosine similarity + recency decay + importance boost
- Auto-prune oldest when exceeding 500 memories/user
- Category detection: email/web/browser/file/delegation/general
- Importance scoring: 0.0-1.0 based on content analysis

---

### `embeddingService.ts` — Vector Embeddings (125 lines)

**Path**: `src/services/dat-agent/src/services/embeddingService.ts`

**Key behaviors:**
- OpenAI `text-embedding-3-small` (1536 dimensions, $0.02/1M tokens)
- 15s timeout, graceful null return on failure
- Used by memoryStore for semantic search

---

### `delegationService.ts` — A2A Delegation (1,009 lines)

**Path**: `src/services/dat-agent/src/services/delegationService.ts`

**Key behaviors:**
- Trust attenuation formula (gated model)
- Agent discovery via gateway A2A + Redis cache
- Delegate/accept task workflow
- Polling-based result collection (2s interval, 120s timeout)
- DelegationRecord Prisma persistence for audit trail

---

## Layer 5: Background Workers

### `monitoringWorker.ts` — Autonomous Sentinel (475 lines)

**Path**: `src/services/dat-agent/src/services/monitoringWorker.ts`

**Key behaviors:**
- 60s tick interval, 15s startup delay
- Redis distributed lock: `dat:agent:monitor:lock` (EX 120, NX)
- Batch 10 due jobs per cycle
- Evaluates check results against conditions
- Triggers Telegram push alerts on failures/changes
- Spam protection: `maxConsecutiveAlerts` stops alerting after N failures

---

### `monitoringChecks.ts` — Check Executors (574 lines)

**Path**: `src/services/dat-agent/src/services/monitoringChecks.ts`

**Key behaviors:**
- `executeHealthCheck`: HTTP status code, response time, text match
- `executeWebScrape`: HTML stripping, SHA-256 hash diff detection
- `executeApiPoll`: JSON parsing, dot-notation jsonPath, comparison operators (eq/ne/gt/lt/gte/lte/contains)
- `executeEmailCheck`: email-mcp service call, `seen_message_ids` Redis Set diff

---

### `telegramNotifier.ts` — Push Alerts (222 lines)

**Path**: `src/services/dat-agent/src/services/telegramNotifier.ts`

**Key behaviors:**
- Resolves chatId via Redis reverse mapping chain
- Direct Telegram Bot API calls for push alerts
- Alert emojis: 🔴 CHECK FAILED, 🟡 CONDITION NOT MET, 🔵 CHANGE DETECTED, 📧 NEW EMAIL
- `pushAlertWithAction()` creates a diagnosis task alongside the alert

---

## Layer 6: Gateway Interface

### `telegramService.ts` — Telegram Bot (867 lines)

**Path**: `src/services/gateway/src/services/telegramService.ts`

**Key behaviors controlled:**
- **Goal text trimming**: Caps goal at 500 chars to prevent previous output leaking as new goal
- **Buffered step streaming**: `StreamBuffer` accumulates ReAct steps, flushes every 2.5s via `editMessageText`
- **Inline HITL approvals**: Renders ✅ Approve / ❌ Deny buttons, handles callback queries
- **Voice transcription**: Telegram voice messages → OpenAI Whisper → text
- **Email alert rewriting**: "Read it" reply → resolves to email alert context
- **Identity mapping**: `dat:telegram:mapping:{telegramId}` → agent DID + org DID + chat ID
- **Result delivery**: Redis Pub/Sub subscriber, 4096 char Telegram limit, Markdown formatting

---

## Types & Constants

### `types/index.ts` — TypeScript Interfaces (297 lines)

**Path**: `src/services/dat-agent/src/types/index.ts`

Defines all type interfaces: `SandboxLevel` (STRICT/ADAPTIVE/OPEN with iteration limits), `MCPTool`, `ToolResult`, `ReActStep` (includes `parallelActions?` for multi-delegation steps), `TaskContext`, `DelegationRequest`, `DelegationResult`, `AgentCard`, `LLMMessage`, `LLMGenerateResult`, `ParsedLLMResponse` (includes `actions?` array for multi-tool-call support), `MonitoringJob`, `AgentMemory`.

---

## Quick Reference: What to Change for Common Tasks

| I want to... | Change this file |
|--------------|-----------------|
| Change agent personality/rules | `memoryManager.ts` (system prompt) |
| Fix LLM response parsing | `llmProvider.ts` (parseResponse) |
| Change iteration limits | `types/index.ts` (SandboxLevel constants) |
| Add anti-hallucination guard | `orchestrator.ts` (Step 7.d section) |
| Add a new built-in tool | Create `mcp-servers/newtool.ts` + register in `toolRegistry.ts` + route in `mcpClient.ts` + add to `KNOWN_SERVERS` in `llmProvider.ts` |
| Add a compound skill | `skills.ts` (add executor + register in tool list) |
| Change tool sandbox levels | `toolRegistry.ts` (minSandboxLevel per tool) |
| Adjust rate limits | `networkSecurity.ts` (RATE_LIMITS object) |
| Change output size limits | `networkSecurity.ts` (MAX_NETWORK_OUTPUT_SIZE) |
| Modify SSRF blocklist | `networkSecurity.ts` (BLOCKED_IPS, BLOCKED_HOSTNAMES) |
| Change delegation trust formula | `delegationService.ts` (computeEffectiveTrust) |
| Adjust parallel delegation constraints | `orchestrator.ts` (parallel delegation handler: fleet-only check, MAX_CONCURRENT_DELEGATIONS cap) |
| Add monitoring check type | `monitoringChecks.ts` (new executor function) |
| Change Telegram message format | `telegramService.ts` (gateway) |
| Change memory search algorithm | `memoryStore.ts` (hybridSearch) |
| Add new LLM provider | `llmProviders.ts` (new adapter) + `llmProvider.ts` (KNOWN_SERVERS) |
