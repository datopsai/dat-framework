# Recursive Skill Builder — Complete Architecture & Security Assessment

**Version**: 1.0.0 (Phase 2 of Agentic Economy)
**Date**: February 2026
**Status**: Deployed (Feb 24, 2026)
**Prerequisite**: Phase 1 (Verifiable Credentials + ZKP) — complete

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [The Problem](#2-the-problem)
3. [Architecture Overview](#3-architecture-overview)
4. [The Pipeline DSL](#4-the-pipeline-dsl)
5. [Component Deep Dive](#5-component-deep-dive)
6. [Security Model (6-Layer Defense-in-Depth)](#6-security-model-6-layer-defense-in-depth)
7. [Data Model](#7-data-model)
8. [Lifecycle Flow](#8-lifecycle-flow)
9. [Integration Points](#9-integration-points)
10. [External Review & Rebuttal](#10-external-review--rebuttal)
11. [Honest Assessment — What's Strong & What's Not](#11-honest-assessment--whats-strong--whats-not)
12. [The "GitOps Compromise" — Why We Rejected It](#12-the-gitops-compromise--why-we-rejected-it)
13. [Operational Considerations](#13-operational-considerations)
14. [Future Work & Known Limitations](#14-future-work--known-limitations)
15. [File Inventory](#15-file-inventory)

---

## 1. Executive Summary

The Recursive Skill Builder enables the DAT agent to **create its own tools at runtime**. When the agent encounters a task with no matching skill (e.g., scraping a new real estate site), instead of fumbling through 10-25 raw ReAct iterations, it:

1. Discovers the target (browsing, searching)
2. Generates a **declarative JSON pipeline definition** (not TypeScript, not arbitrary code)
3. Tests it in an isolated sandbox
4. Submits it for **human approval** via Telegram/dashboard
5. On approval, the skill becomes a real tool — immediately available

**Key architectural decision**: We chose a **closed declarative DSL** over runtime code generation. The agent writes JSON pipeline definitions with 7 fixed step types, not arbitrary TypeScript. The only "code" (transform/filter steps) runs in a QuickJS WASM sandbox with zero host access.

This is **not** the LLM writing TypeScript that gets compiled into your runtime. It's the LLM writing a `curl | jq | template` pipeline in JSON.

---

## 2. The Problem

### Before: The 25-Iteration Problem

The DAT agent has 20 hardcoded compound skills (Phase 1+2 of `docs/SKILL-WRAPPED-MCP.md`). When a task matches a built-in skill, execution is fast (1-2 iterations). But when the agent hits an unknown task:

```
User: "Find apartments on daft.ie under €2000"

→ Agent has no daft.ie skill
→ Iteration 1: web_search("daft.ie apartments Dublin")
→ Iteration 2: fetch_url("https://daft.ie/...")
→ Iteration 3: fetch_url (different page, wrong results)
→ Iteration 4: browse_url (tries headless browser)
→ Iteration 5-8: extract_data with various CSS selectors
→ Iteration 9-12: transform results, format output
→ ... 15-25 iterations, $0.50+ in API costs, 2+ minutes
```

Each iteration costs an LLM API call (~$0.02-0.05 with Haiku). The agent re-discovers the same site structure every time.

### After: Build Once, Use Forever

```
First time:
→ Agent browses daft.ie, understands structure
→ Calls build_skill with JSON pipeline definition
→ Human approves via Telegram (sees every step, every URL, every line of code)
→ Skill registered as "scrape_daft_ie" tool

Every subsequent time:
→ Agent calls scrape_daft_ie(location: "Dublin", maxRent: 2000)
→ 1 iteration, ~$0.01, <5 seconds
```

### Why Not Just Add More Hardcoded Skills?

Because the long tail is infinite. You can hardcode `search_apartments` for Zillow, but you can't hardcode skills for every niche real estate site in every country, every job board, every local directory. The agent needs to **learn new data sources** without a developer shipping code.

---

## 3. Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    DAT Agent (ReAct Loop)                    │
│                                                             │
│  LLM decides to call:                                       │
│  ┌──────────────────┐  ┌──────────────────┐                │
│  │  build_skill      │  │  test_skill       │  (11th MCP    │
│  │  (OPEN + approval)│  │  (ADAPTIVE)       │   server:     │
│  ├──────────────────┤  ├──────────────────┤   skillBuilder) │
│  │  list_dynamic_    │  │  remove_skill     │                │
│  │  skills (ADAPTIVE)│  │  (OPEN)           │                │
│  └──────────────────┘  └──────────────────┘                │
│           │                     │                           │
│           ▼                     ▼                           │
│  ┌─────────────────────────────────────────┐               │
│  │         Skill Validator (Zod DSL)        │  ← Layer 1    │
│  │  Schema validation, security blocklists  │               │
│  └─────────────────┬───────────────────────┘               │
│                    │                                        │
│           ┌────────▼────────┐                               │
│           │  Skill Engine   │  Pipeline executor             │
│           │  (step dispatch)│                                │
│           └───┬────┬────┬──┘                                │
│               │    │    │                                    │
│    ┌──────┐ ┌┴──┐ ┌┴──────┐                                │
│    │Search│ │URL│ │Sandbox │  ← Layer 2                     │
│    │ API  │ │   │ │QuickJS │  (WASM, 50MB, 5s)              │
│    └──────┘ └┬──┘ │ WASM   │                                │
│              │    └────────┘                                 │
│              ▼                                               │
│    ┌──────────────┐                                         │
│    │  safeFetch()  │  ← Layer 3 (SSRF prevention)           │
│    │  DNS resolve  │                                         │
│    │  IP blocklist │                                         │
│    └──────────────┘                                         │
│                                                             │
│  ┌────────────────────────────────────┐                     │
│  │  HITL Approval (Telegram/Dashboard) │  ← Layer 4         │
│  │  Human sees: every step, URL, code  │                     │
│  └────────────────────────────────────┘                     │
│                                                             │
│  ┌────────────────────────────────────┐                     │
│  │  Trust Gate (OPEN+ required)        │  ← Layer 5         │
│  │  Rate limits per tool               │                     │
│  └────────────────────────────────────┘                     │
│                                                             │
│  ┌────────────────────────────────────┐                     │
│  │  SkillTrace + PostgreSQL persistence│  ← Layer 6         │
│  │  (full audit trail)                 │                     │
│  └────────────────────────────────────┘                     │
└─────────────────────────────────────────────────────────────┘
```

### Component Map

| Component | File | Purpose |
|-----------|------|---------|
| **Skill Validator** | `src/services/skillValidator.ts` | Zod DSL schema, security validation, template parsing |
| **Skill Sandbox** | `src/services/skillSandbox.ts` | QuickJS WASM isolated execution for transform/filter |
| **Skill Engine** | `src/services/skillEngine.ts` | Pipeline step dispatch, template resolution, tracing |
| **Skill Builder** | `src/mcp-servers/skillBuilder.ts` | 11th MCP server (4 tools: build, test, list, remove) |
| **Skill Helpers** | `src/mcp-servers/skillHelpers.ts` | Shared helpers (doSearch, scrapeUrl, callEmailMcp) |
| **Tool Registry** | `src/services/toolRegistry.ts` | Dynamic skill registration/clearing per task |
| **MCP Client** | `src/services/mcpClient.ts` | Dynamic skill routing + execution |
| **Orchestrator** | `src/services/orchestrator.ts` | Per-task skill loading from DB |
| **LLM Provider** | `src/services/llmProvider.ts` | KNOWN_SERVERS entries for tool name resolution |
| **Network Security** | `src/lib/networkSecurity.ts` | Rate limits for skillBuilder tools |

---

## 4. The Pipeline DSL

### Design Philosophy

The DSL is intentionally **boring**. It's a linear pipeline of 7 fixed step types — the same operations that `curl | jq | sed | mail` would do. No loops, no conditionals, no function definitions, no recursion. Each step type maps to a single, battle-tested helper function.

### Step Types

| Step | Description | Executor | Can Execute Code? |
|------|-------------|----------|-------------------|
| `web_search` | Search the web (DuckDuckGo/Brave) | `doSearch()` | No |
| `fetch_url` | Fetch a URL and extract text | `scrapeUrl()` → `safeFetch()` | No |
| `extract` | Regex extraction from previous step | `RegExp.exec()` | No (pattern only) |
| `transform` | Transform data with JS expression | `executeSandboxed()` (QuickJS WASM) | **Yes** (sandboxed) |
| `filter` | Filter data with JS expression | `executeSandboxed()` (QuickJS WASM) | **Yes** (sandboxed) |
| `format` | Mustache-style template interpolation | String replacement | No |
| `email` | Send email via email-mcp | `callEmailMcp()` | No |

### Template System

All string fields support template interpolation:
- `{{input.location}}` — references task input arguments
- `{{steps[0].output}}` — references output from step 0
- `{{steps[1].output.price}}` — dot-notation field access (one level deep)

Templates are resolved **before** step dispatch. Forward references are blocked at validation time (Phase 5 of validator).

### Example Pipeline Definition

```json
{
  "name": "scrape_daft_ie",
  "displayName": "Daft.ie Apartment Search",
  "description": "Search daft.ie for rental apartments by location and max price",
  "domain": "Custom",
  "inputSchema": {
    "type": "object",
    "properties": {
      "location": { "type": "string", "description": "City or area to search" },
      "maxRent": { "type": "number", "description": "Maximum monthly rent in EUR" }
    },
    "required": ["location"]
  },
  "steps": [
    {
      "type": "web_search",
      "query": "site:daft.ie {{input.location}} rent apartments"
    },
    {
      "type": "fetch_url",
      "url": "https://www.daft.ie/property-for-rent/{{input.location}}"
    },
    {
      "type": "extract",
      "pattern": "€[\\d,]+(?:\\.\\d{2})?\\s*(?:per month|/month|pcm)",
      "from": "steps[1].output"
    },
    {
      "type": "transform",
      "code": "var items = input.steps[1].output; var prices = input.steps[2].output; return JSON.stringify({listings: items.length, prices: prices});"
    },
    {
      "type": "format",
      "template": "## Apartments in {{input.location}}\n\nSearch results:\n{{steps[0].output}}\n\nPrices found: {{steps[2].output}}\n\nProcessed: {{steps[3].output}}"
    }
  ],
  "riskLevel": "medium",
  "minSandboxLevel": "ADAPTIVE"
}
```

### What the DSL Cannot Do

- **No loops**: Steps execute linearly, 1 through N. No `while`, `for`, `goto`.
- **No conditionals**: No `if step[2] failed then skip to step[5]`. Step failure halts the pipeline.
- **No function definitions**: No `define myHelper()`. Each step is self-contained.
- **No skill-to-skill invocation**: No `call_skill("other_skill")` step type. Dynamic skills can only call built-in helpers.
- **No state between executions**: Each pipeline run starts fresh. No persistent variables.
- **No file I/O**: No step type for reading/writing local files.
- **No arbitrary network**: Only `web_search` (via Brave/DuckDuckGo API) and `fetch_url` (via `safeFetch()` with SSRF protection).

---

## 5. Component Deep Dive

### 5.1 Skill Validator (`skillValidator.ts`, ~415 lines)

The first line of defense. Runs 6 validation phases on every definition before it touches the database or the sandbox.

**Phase 1 — Zod Schema Parsing**: Validates the entire definition against a `SkillDefinitionSchema` built from `z.discriminatedUnion('type', [...])`. The union is **closed** — only the 7 declared step types are accepted. An LLM trying to inject `{ "type": "shell_exec", "command": "rm -rf /" }` gets `Unrecognized discriminator value. Expected 'web_search' | 'fetch_url' | 'extract' | 'transform' | 'filter' | 'format' | 'email'`.

**Phase 2 — Reserved Name Check**: Validates against 49 reserved names (all built-in tool names + all server names). The agent cannot create a skill called `web_search` or `send_email` that shadows a built-in.

**Phase 3 — Org Capacity Check**: Max 20 dynamic skills per organization. Prevents skill accumulation.

**Phase 4 — Per-Step Security Validation**:
- `fetch_url`: Must be `https://` scheme. Hostname checked against 12 SSRF patterns (localhost, 10.x, 172.16-31.x, 192.168.x, 169.254.x, *.internal, *-service, host.docker.internal, metadata.*, kubernetes*).
- `transform`/`filter`: Code string checked against 17 blocked patterns:
  ```
  eval, Function, import, require, globalThis, process, Deno, Bun,
  __proto__, constructor.constructor, WebAssembly, Proxy, Reflect,
  fetch, XMLHttpRequest, setTimeout, setInterval
  ```
  Max 500 characters per code block.

**Phase 5 — Step Reference Validation**: `extract` steps reference previous step outputs via `steps[N]`. Forward references (referencing step 3 from step 2) are rejected.

**Phase 6 — Template Reference Validation**: All `{{steps[N].output}}` templates across all string fields are checked for forward references.

**Exports**: `SkillDefinition` type, `PipelineStep` type, `validateSkillDefinition()`, `interpolateTemplate()`.

### 5.2 Skill Sandbox (`skillSandbox.ts`, ~187 lines)

The second layer. Provides **hardware-level isolation** for the only two step types that execute code (`transform` and `filter`).

**Technology**: QuickJS WASM (`quickjs-emscripten`). QuickJS is a lightweight JavaScript engine compiled to WebAssembly. It runs inside the V8 WASM sandbox — a completely separate execution environment with:
- **Zero access to Node.js APIs** (no `fs`, no `http`, no `child_process`, no `Buffer`)
- **Zero access to the filesystem** (no `readFileSync`, no `__dirname`)
- **Zero access to the network** (no `fetch`, no `XMLHttpRequest`, no TCP sockets)
- **Zero access to environment variables** (no `process.env`)
- **Zero access to the host process** (no `process.exit`, no `require`)

**Resource Limits**:
- **Memory**: 50MB via `runtime.setMemoryLimit()` — exceeding kills the runtime
- **CPU**: 5s via `runtime.setInterruptHandler()` with a deadline — infinite loops are interrupted
- **Output**: 100KB max via `sanitizeOutput()` — prevents memory bombs from output alone

**Data Flow**:
```
Input (Record<string, unknown>)
    → JSON.stringify (sanitizeInput — strips functions, Buffers, Promises)
    → Injected as `var input = {...};` global
    → User code wrapped in IIFE: `(function() { <code> })()`
    → context.evalCode()
    → context.dump() extracts result
    → JSON.parse(JSON.stringify(result)) (sanitizeOutput — strips prototypes, circular refs)
    → Return to pipeline
```

**Fresh context per execution**: A new QuickJS runtime + context is created for each code execution and disposed immediately after. No state leaks between transform/filter invocations.

### 5.3 Skill Engine (`skillEngine.ts`, ~362 lines)

The pipeline executor. Receives a validated `SkillDefinition` + input args, runs each step sequentially.

**Recursion Guard**: Tracks `_currentNestingDepth` (module-level counter). If depth exceeds `MAX_SKILL_NESTING_DEPTH = 3`, the pipeline is rejected immediately. This is a defensive measure — the current DSL has no skill-to-skill invocation step type, but if one were ever added, this prevents infinite recursion.

**Step Dispatch**: Each step type maps to exactly one executor function:
- `web_search` → `doSearch()` from skillHelpers
- `fetch_url` → `scrapeUrl()` from skillHelpers (which internally uses `safeFetch()` — SSRF safe)
- `extract` → `RegExp.exec()` with 100-match safety cap
- `transform` → `executeSandboxed()` from skillSandbox
- `filter` → `executeSandboxed()` from skillSandbox
- `format` → Template already resolved by `resolveStepTemplates()`
- `email` → `callEmailMcp()` from skillHelpers

**Template Resolution**: Before dispatching each step, all string fields containing `{{...}}` are resolved via `interpolateTemplate()`. This creates a new step object with concrete values.

**Error Handling**: If any step fails, the pipeline stops immediately. The partial `SkillTrace` (all successful steps + the failed one) is returned as output. No retry logic.

**Output**: `{ success, output: trace.format() + formattedResult }`.

### 5.4 Skill Builder MCP Server (`skillBuilder.ts`, ~401 lines)

The 11th built-in MCP server. Provides 4 tools for the agent to manage dynamic skills:

| Tool | Risk | Sandbox | HITL Required | Rate Limit (ADAPTIVE/OPEN per-min) |
|------|------|---------|---------------|------|
| `build_skill` | high | OPEN | **Yes** | 0 / 3 |
| `test_skill` | medium | ADAPTIVE | No | 5 / 10 |
| `list_dynamic_skills` | low | ADAPTIVE | No | 10 / 20 |
| `remove_skill` | medium | OPEN | No | 0 / 5 |

**`build_skill` flow**:
1. Count existing skills (org capacity check)
2. Validate definition via `skillValidator.ts` (6-phase validation)
3. Check for name conflicts with existing active/pending skills
4. Test-run the pipeline with provided test inputs
5. Persist to PostgreSQL with `status: 'pending'`
6. Format detailed output for HITL approval showing:
   - Full skill metadata (name, description, domain, risk level, sandbox level)
   - Every pipeline step with details:
     - `web_search`: the search query
     - `fetch_url`: the URL
     - `extract`: the regex pattern and source reference
     - `transform`/`filter`: **the actual code** (full content in markdown code block)
     - `format`: the template content (first 500 chars)
     - `email`: the recipient(s)
   - Test result (success/failure, first 2000 chars of output)
7. Return output — the existing HITL approval flow (`requiresApproval: true`) sends this to Telegram inline keyboard or dashboard modal

**`test_skill` flow**: Accepts either a `skillId` (existing skill from DB) or inline `definition` (draft). Validates, executes via `executeSkillPipeline()`, returns results without persisting. Used for debugging before building.

**`remove_skill` flow**: Verifies org ownership, sets `status: 'disabled'`. The skill immediately stops appearing in the tool registry.

### 5.5 Tool Registry Integration

The `ToolRegistry` class gains 4 new methods:

```typescript
registerDynamicSkill(name, tool)   // Registers as "dynamicSkill:{name}" server
clearDynamicSkills()                // Removes all dynamic skills (called per-task)
isDynamicSkill(serverName)          // Checks if server is a dynamic skill
getDynamicSkillName(serverKey)      // "dynamicSkill:scrape_daft_ie" → "scrape_daft_ie"
```

Dynamic skills appear in `getAvailableTools()` and `buildToolPrompt()` with a `[Dynamic]` badge, alongside `[External]` for Connected Apps.

### 5.6 MCP Client Routing

In the `executeTool()` switch-case, a new routing block handles dynamic skills:

```
if (registry.isDynamicSkill(serverName)):
  → Load skill definition from DB (by org + name + status='active')
  → Re-validate with skillValidator (defense against DB tampering)
  → Execute via executeSkillPipeline()
  → Fire-and-forget: increment usageCount, update lastUsedAt, reset 30-day expiry
```

### 5.7 Orchestrator Per-Task Loading

Before each task, after loading Connected Apps:

```typescript
this.toolRegistry.clearDynamicSkills();
await this.loadOrgDynamicSkills(orgDid);
```

`loadOrgDynamicSkills()`:
1. Queries `DynamicSkill` where `organizationDid = org AND status = 'active'`
2. Auto-expires skills past their `expiresAt` date (sets `status: 'expired'`, skips registration)
3. Registers each active skill via `toolRegistry.registerDynamicSkill()`

Cleanup in `finally` block: `toolRegistry.clearDynamicSkills()`.

---

## 6. Security Model (6-Layer Defense-in-Depth)

### Layer 1: DSL Validation (skillValidator.ts — at definition time)

**What it prevents**: Malformed definitions, reserved name shadowing, SSRF via fetch_url, code injection via transform/filter.

| Check | Details |
|-------|---------|
| Closed type union | Only 7 step types accepted. `{ type: "shell_exec" }` fails Zod parsing. |
| Reserved names | 49 names blocked (all built-in tools + servers). Cannot shadow `web_search`, `send_email`, etc. |
| Org capacity | Max 20 skills per org. |
| URL scheme | `fetch_url` requires `https://`. `http://`, `file://`, `data://`, `javascript:` all rejected. |
| SSRF hostnames | 12 patterns: localhost, RFC 1918, link-local, Docker internal, cloud metadata. |
| Code blocklist | 17 patterns: eval, Function, import, require, process, fetch, setTimeout, etc. |
| Code size | Max 500 chars per transform/filter step. |
| Step count | Max 10 steps per pipeline. |
| Skill name | Regex `^[a-z][a-z0-9_]{2,39}$`. Prevents injection via names. |
| Forward refs | `steps[3]` referenced from step 2 is rejected. Templates checked too. |

### Layer 2: Sandbox Isolation (skillSandbox.ts — at runtime)

**What it prevents**: Code escape from transform/filter steps.

| Isolation | Mechanism |
|-----------|-----------|
| Execution environment | QuickJS WASM — entirely separate VM from Node.js |
| Filesystem access | Zero. QuickJS has no `fs` module. |
| Network access | Zero. QuickJS has no `fetch`, `http`, TCP sockets. |
| Node.js APIs | Zero. No `process`, `require`, `Buffer`, `child_process`. |
| Environment variables | Zero. No `process.env`. |
| Memory | 50MB cap via `setMemoryLimit()`. Exceeding kills the runtime. |
| CPU | 5s cap via interrupt handler. Infinite loops are terminated. |
| Input isolation | JSON.stringify roundtrip strips non-serializable values. |
| Output isolation | JSON.parse(JSON.stringify()) strips prototypes, functions, circular refs. |
| State isolation | Fresh runtime + context created per execution, disposed immediately after. |
| Output size | 100KB max. |

### Layer 3: Network Security (safeFetch — at runtime)

**What it prevents**: SSRF attacks where DNS changes between validation (Layer 1) and execution.

- `fetch_url` steps route through `scrapeUrl()` → `safeFetch()` → `validateUrl()`
- `validateUrl()` DNS-resolves the hostname to IP addresses and checks against RFC 1918, loopback, link-local, Docker-internal, cloud metadata (169.254.169.254)
- This is a **TOCTOU prevention** — even if a hostname was "safe" at definition time, it's re-checked at execution time
- 10s timeout, 50KB response limit, output sanitization (strips private IPs, Docker names, JWTs)

### Layer 4: Human-in-the-Loop (HITL Approval)

**What it prevents**: Malicious or poorly-designed skills being activated without human review.

- `build_skill` has `requiresApproval: true` — the existing HITL flow (Telegram inline keyboard / dashboard modal) is used
- **What the human reviewer sees**:
  - Full skill metadata (name, description, domain, risk level, sandbox level)
  - **Every pipeline step** with complete details:
    - Web search queries
    - Fetch URLs
    - Regex patterns with source references
    - **Full transform/filter code** (shown in markdown code blocks — not just char count)
    - Format templates (first 500 chars)
    - Email recipients
  - Test execution results (success/failure, output preview)
- **Immutability after approval**: The `definition` JSON cannot be modified. Changing a skill requires creating a new version (new `build_skill` call + new approval)

### Layer 5: Trust + Access Control

**What it prevents**: Untrusted agents from creating tools, and abuse via rate limiting.

| Control | Details |
|---------|---------|
| Trust gate | `build_skill` and `remove_skill` require OPEN sandbox (trust >= 70). `test_skill` and `list_dynamic_skills` require ADAPTIVE (trust >= 30). |
| Rate limits | `build_skill`: 0/min ADAPTIVE, 3/min OPEN. `test_skill`: 5/10. `list_dynamic_skills`: 10/20. `remove_skill`: 0/5. |
| Recursive skill prevention | Dynamic skills cannot invoke other dynamic skills. No `call_skill` step type exists. Recursion depth guard (`MAX_SKILL_NESTING_DEPTH = 3`) prevents future regressions. |
| Auto-expiry | Skills unused for 30 days auto-expire. Checked during per-task loading. |
| Org-scoped isolation | Skills are per-organization. Org A cannot see or execute Org B's skills. |

### Layer 6: Audit Trail

**What it provides**: Full traceability for every skill creation, execution, and lifecycle event.

- **SkillTrace logging**: Every pipeline step logged (action name, result summary, duration in ms)
- **DB persistence**: `DynamicSkill` record stores: creator DID, approver, full definition JSON, test results, version, usage count, timestamps
- **Per-execution trace**: Each `executeSkillPipeline()` call produces a formatted trace included in the output

---

## 7. Data Model

### DynamicSkill (Prisma)

```prisma
model DynamicSkill {
  id               String    @id @default(uuid())
  organizationDid  String    @map("organization_did")
  createdBy        String    @map("created_by")       // Agent DID or user ID
  name             String                              // e.g., "scrape_daft_ie"
  displayName      String    @map("display_name")
  description      String    @db.Text
  domain           String    @default("Custom")        // AI persona domain
  definition       Json                                 // Full pipeline DSL
  inputSchema      Json      @map("input_schema")      // { type: "object", properties: ... }
  riskLevel        String    @default("medium")
  minSandboxLevel  String    @default("ADAPTIVE")
  status           String    @default("pending")        // pending → active → disabled/expired
  version          Int       @default(1)
  testResult       Json?     @map("test_result")        // Last test execution result
  usageCount       Int       @default(0)
  lastUsedAt       DateTime? @map("last_used_at")
  expiresAt        DateTime? @map("expires_at")         // 30-day rolling expiry
  approvedBy       String?   @map("approved_by")
  approvedAt       DateTime? @map("approved_at")
  createdAt        DateTime  @default(now())
  updatedAt        DateTime  @updatedAt

  @@unique([organizationDid, name])
  @@index([organizationDid, status])
  @@index([createdBy])
  @@map("dynamic_skills")
}
```

### Status Lifecycle

```
                  ┌──────────┐
                  │  pending  │  (after build_skill)
                  └─────┬────┘
                        │ HITL approve
                        ▼
                  ┌──────────┐
                  │  active   │  (registered as tool)
                  └──┬────┬──┘
                     │    │
        remove_skill │    │ 30 days unused
                     ▼    ▼
               ┌─────────┐  ┌─────────┐
               │ disabled │  │ expired │
               └─────────┘  └─────────┘
```

---

## 8. Lifecycle Flow

### Full Build → Approve → Use → Expire Cycle

```
1. Agent encounters unknown task
   └─→ LLM reasoning: "No built-in skill for daft.ie. I should build one."

2. Agent calls build_skill with JSON pipeline definition
   └─→ skillBuilder.ts → handleBuildSkill()
       ├─→ Count existing skills (org capacity check ≤ 20)
       ├─→ validateSkillDefinition() (6-phase validation)
       ├─→ Check name conflicts (active/pending)
       ├─→ executeSkillPipeline() with test inputs
       ├─→ prisma.dynamicSkill.create({ status: 'pending' })
       └─→ Return formatted approval output

3. HITL approval sent to human
   └─→ Telegram inline keyboard: ✅ Approve / ❌ Deny
       Human sees: full pipeline steps, ALL code content, test results

4. Human approves
   └─→ Status updated to 'active'
       └─→ On next task, orchestrator calls loadOrgDynamicSkills()
           └─→ Skill registered in toolRegistry as "dynamicSkill:scrape_daft_ie"

5. Agent uses the skill
   └─→ LLM outputs: Action: dynamicSkill:scrape_daft_ie/scrape_daft_ie
       └─→ mcpClient routes to dynamic skill handler
           ├─→ Load definition from DB
           ├─→ Re-validate with skillValidator
           ├─→ executeSkillPipeline()
           └─→ Fire-and-forget: usageCount++, lastUsedAt = now, expiresAt = now + 30d

6. Skill expires after 30 days of non-use
   └─→ loadOrgDynamicSkills() detects expiresAt < now
       └─→ Status set to 'expired', skill not registered
```

---

## 9. Integration Points

### With Existing DAT Architecture

| System | Integration |
|--------|-------------|
| **Tool Registry** | Dynamic skills registered alongside built-in + external servers. `[Dynamic]` badge in tool prompt. |
| **MCP Client** | New routing case in `executeTool()` switch for `dynamicSkill:*` servers. |
| **Orchestrator** | Per-task loading via `loadOrgDynamicSkills()` after Connected Apps. Cleanup in finally block. |
| **LLM Provider** | `KNOWN_SERVERS` entries for 4 skillBuilder tools (maps to 'skillBuilder' server). |
| **Network Security** | Rate limits for 4 skillBuilder tools. Existing safeFetch/SSRF protection for pipeline execution. |
| **HITL Approval** | Reuses existing `requiresApproval: true` flow (Telegram inline keyboard / dashboard). |
| **Trust Gate** | build_skill/remove_skill require OPEN (trust ≥ 70). test_skill/list require ADAPTIVE (trust ≥ 30). |
| **Skill Helpers** | Pipeline steps use existing battle-tested helpers (doSearch, scrapeUrl, callEmailMcp). Extracted to skillHelpers.ts for reuse by both built-in skills and dynamic skills. |

### With External Systems

| External System | How Dynamic Skills Use It |
|-----------------|---------------------------|
| **DuckDuckGo/Brave** | `web_search` step → `doSearch()` |
| **Any HTTPS URL** | `fetch_url` step → `scrapeUrl()` → `safeFetch()` |
| **Email MCP** | `email` step → `callEmailMcp()` → email-mcp:3019 |
| **Telegram** | HITL approval via inline keyboard, result delivery |

---

## 10. External Review & Rebuttal

### The Reviewer's 5 Concerns

An external review raised 5 concerns about the Recursive Skill Builder concept. Here is each concern, whether it applies to our implementation, and our honest assessment.

---

### Concern 1: Debugging Chaos

> **Reviewer**: "When a dynamically generated, ephemeral TypeScript skill fails inside an agent loop, the code often evaporates before you can inspect it."

**Does this apply to us?** **No.**

The reviewer assumes runtime TypeScript generation where generated code is ephemeral. Our implementation:

1. **Uses a declarative JSON DSL, not generated TypeScript.** The pipeline definition is a JSON object with 7 fixed step types. It's persisted in PostgreSQL (`DynamicSkill.definition` JSON column) — it never evaporates.

2. **Every execution is fully traced.** `SkillTrace` records every step: action name, result summary, duration in milliseconds. The trace is included in the tool output and persisted in task steps.

3. **Failed steps produce detailed error output.** When a step fails, the output includes the full trace up to the failure point + the specific error message. Example:
   ```
   ## Skill Trace: dynamic:scrape_daft_ie
   step0:web_search — 1245 chars (234ms)
   step1:fetch_url — 8923 chars (1502ms)
   step2:extract — FAILED: Regex error: Invalid regular expression (45ms)

   ## Pipeline Failed at Step 2 (extract)
   Error: Regex error: Invalid regular expression: /[invalid/: Unterminated character class
   ```

4. **Test before build.** The `test_skill` tool lets the agent dry-run a pipeline before submitting it for approval. The human reviewer sees test results.

**Assessment: This concern is fully addressed.**

---

### Concern 2: Dependency Hell

> **Reviewer**: "Skills that build skills that depend on other skills... gets tangled fast."

**Does this apply to us?** **No.**

1. **No cross-skill invocation exists.** The Zod `discriminatedUnion` schema is closed — only 7 step types are valid. There is no `call_skill`, `invoke_pipeline`, or `delegate_to_skill` step type. An LLM trying to inject one gets a schema validation error.

2. **Pipeline steps only call built-in helpers.** `doSearch()`, `scrapeUrl()`, `callEmailMcp()`, `executeSandboxed()` — all are functions in the DAT codebase, not dynamic skills.

3. **Recursion depth guard.** Even though no recursion path currently exists, `executeSkillPipeline()` tracks nesting depth with `MAX_SKILL_NESTING_DEPTH = 3`. If a future step type ever allows skill-to-skill invocation, this prevents infinite recursion.

4. **No shared state between skills.** Each pipeline execution starts fresh with the input arguments. No global variables, no persistent state, no skill-to-skill data passing.

**Assessment: This concern is structurally impossible in the current architecture.**

---

### Concern 3: Over-Engineering (YAGNI)

> **Reviewer**: "95% of what a Digital Twin does is fetch data, filter JSON, and format strings. A battle-tested curl | jq wrapper handles this flawlessly."

**Does this apply to us?** **The DSL IS that curl | jq wrapper.**

The 7 step types are literally:
- `web_search` = curl a search API
- `fetch_url` = curl a URL + strip HTML
- `extract` = grep/regex
- `transform` = jq (but in QuickJS sandbox)
- `filter` = jq filter (but in QuickJS sandbox)
- `format` = template/printf
- `email` = sendmail

The LLM doesn't write TypeScript or generate AST parsers. It writes a JSON config for a `curl | jq | printf | sendmail` pipeline. The "Recursive Skill Builder" name is admittedly more dramatic than the reality.

**Assessment: The reviewer's prescription ("battle-tested curl | jq wrapper") is exactly what we built. The name oversells the complexity.**

---

### Concern 4: Security & RCE

> **Reviewer**: "If the agent writes its own execution layer at runtime, you are letting the LLM inject raw code into your local-bridge. That is a massive RCE vulnerability that destroys your Trust/Sandbox model."

**Does this apply to us?** **Partially. This is the most nuanced concern.**

**What the reviewer got right**: The concept of "agent writes code that executes in the runtime" is inherently risky. Any code execution surface is an attack vector.

**Where our implementation diverges from the reviewer's assumption**:

The reviewer assumes the LLM writes arbitrary TypeScript that gets compiled into Node.js. Our implementation is fundamentally different:

| Reviewer's Assumption | Our Reality |
|----------------------|-------------|
| LLM writes TypeScript | LLM writes JSON pipeline definitions |
| Code compiled into Node.js runtime | Code runs in QuickJS WASM sandbox |
| Full filesystem/network access | Zero filesystem, zero network, zero Node.js APIs |
| Arbitrary code length | Max 500 chars per code block |
| No pattern blocking | 17 blocked patterns (eval, Function, import, etc.) |
| No human review | HITL approval required, reviewer sees full code content |
| Persistent in runtime | Fresh WASM context per execution, disposed after |

**The actual attack surface**: An attacker would need to:
1. Craft a transform/filter code block that passes all 17 blocked patterns
2. That is under 500 characters
3. That exploits a QuickJS WASM vulnerability to escape the sandbox
4. That survives JSON.parse(JSON.stringify()) output sanitization
5. AND get a human to approve it via Telegram/dashboard

This is multiple layers deep. The weakest link is arguably the **human reviewer** — if they rubber-stamp approvals without reading the code, the HITL layer becomes theater. But the code IS shown (full content, not just char count), so a diligent reviewer can catch issues.

**Honest gap**: The QuickJS WASM sandbox is the trust boundary. If `quickjs-emscripten` has a WASM escape vulnerability, the sandbox breaks. This is mitigated by:
- QuickJS is a well-tested engine (used by Figma, Notion, others)
- WASM sandboxing is enforced by the V8 engine itself (Chrome's sandbox)
- Even if sandbox escapes, the code runs inside a Docker container with no special privileges

**Assessment: The concern is valid in principle but mitigated by 6 defense layers. The real risk is WASM sandbox escape, which is a V8-level vulnerability — not specific to our implementation.**

---

### Concern 5: Maintenance Burden

> **Reviewer**: "If your agent wrote a Zillow RapidAPI wrapper today, and the API schema updates next month, the generated code breaks. Who maintains it?"

**Does this apply to us?** **Yes, but it's managed.**

Dynamic skills WILL break when APIs change. Our mitigations:

1. **30-day auto-expiry.** Skills unused for 30 days are automatically expired. Each usage resets the clock. This naturally garbage-collects stale skills.

2. **Max 20 per org.** Prevents unbounded accumulation.

3. **Graceful failure.** When a pipeline step fails (e.g., `fetch_url` returns 404 because the site redesigned), the skill returns an error. The agent falls back to raw tools.

4. **Rebuild is cheap.** The agent can call `build_skill` again with an updated definition. The old skill is disabled, the new one goes through HITL approval.

**What's NOT addressed**: There's no automated testing of existing skills to detect breakage before a user hits it. A future enhancement could add periodic health checks (similar to the monitoring worker for `health_check` jobs).

**Assessment: Valid concern, partially addressed by auto-expiry and capacity limits. No proactive breakage detection yet.**

---

## 11. Honest Assessment — What's Strong & What's Not

### What's Strong

1. **The DSL is the right abstraction.** It's constrained enough to be secure but expressive enough to cover the "fetch → transform → format" pattern that handles 90%+ of long-tail tasks. The 7 step types map exactly to what the existing 20 built-in skills do manually.

2. **The sandbox is real isolation.** QuickJS WASM is not a "soft" sandbox like `vm2` (which has been broken repeatedly). It's a WebAssembly virtual machine running inside V8's own sandbox. The attack surface is V8's WASM implementation, which is one of the most hardened pieces of software in existence.

3. **HITL approval preserves trust.** The human reviewer sees every URL, every regex pattern, and every line of code. This is not a rubber-stamp — the full pipeline is visible. The agent cannot activate a skill without human consent.

4. **Per-task isolation is clean.** Dynamic skills are loaded fresh from DB per task, registered per task, and cleaned up per task. No cross-task contamination. Same pattern as Connected Apps (proven in production).

5. **The recursion prevention is structural, not just a depth counter.** The Zod discriminated union is closed — there is literally no step type for skill-to-skill invocation. The depth counter is a belt-and-suspenders defense.

### What's Not Strong

1. **The `_currentNestingDepth` counter is module-level, not per-task.** If two concurrent tasks both execute dynamic skills, the counter is shared. In practice, this is unlikely to cause issues (depth 3 is generous), but it's technically a race condition for concurrent async executions. A proper fix would use `AsyncLocalStorage` to track depth per async context.

2. **No proactive skill health monitoring.** Skills break silently when APIs change. Users discover breakage at task time. A monitoring job that periodically test-runs active skills would catch this earlier.

3. **The regex in `extract` steps runs in the Node.js runtime, not the QuickJS sandbox.** A malicious regex pattern could cause ReDoS (Regular Expression Denial of Service). The 100-match safety cap helps, but a catastrophic backtracking regex could still hang the event loop. Consider running regex extraction in the QuickJS sandbox too, or adding a regex complexity check.

4. **Template interpolation has no escaping.** If `{{input.location}}` contains SQL injection or XSS payload, it gets interpolated directly into `web_search` queries and `fetch_url` URLs. For web_search this is mostly harmless (the search API handles it), but for fetch_url it could construct malicious URLs. The safeFetch SSRF check catches private IPs but not all injection vectors.

5. **The human reviewer is the weakest link.** If someone auto-approves all HITL requests (e.g., because they get approval fatigue from too many requests), the entire Layer 4 collapses. The rate limit of 3 build_skill calls per minute at OPEN helps prevent spam, but doesn't prevent a single well-crafted malicious skill from being approved.

6. **No versioning for approved skills.** When a skill is rebuilt (new `build_skill` call), the old version must be manually disabled first. There's no automatic version chain where v2 replaces v1 upon approval. The `version` field exists in the schema but isn't fully utilized.

---

## 12. The "GitOps Compromise" — Why We Rejected It

### The Reviewer's Suggestion

> "Instead of runtime execution, shift the recursive generation from Runtime to Build-Time. Atlas uses a `draft_skill` tool to write TypeScript code. It CANNOT execute this code. Instead, it opens a Pull Request in your DAT repository or sends the .ts file to you via Telegram. You read the code, approve, and CI/CD compiles it."

### Why This Is Actually MORE Dangerous

| Aspect | GitOps Approach | Our DSL Approach |
|--------|----------------|------------------|
| **Code type** | Full TypeScript | JSON pipeline (7 fixed step types) |
| **Execution environment** | Compiled into Node.js runtime | QuickJS WASM sandbox (transform/filter only) |
| **Host access** | Full (fs, net, process, env) | Zero |
| **Code size** | Unlimited | Max 500 chars per code block |
| **Attack surface** | Entire Node.js API surface | 7 step types + WASM sandbox |
| **Human review difficulty** | Audit arbitrary TypeScript | Audit a short JSON pipeline |
| **Time to deployment** | PR → CI → deploy (hours/days) | HITL approve → immediate (seconds) |

The GitOps approach asks a human to audit **arbitrary TypeScript** before merging it into the production runtime. Our approach asks a human to audit a **short JSON pipeline** where the only "code" is ≤500 chars of sandboxed transform expressions.

### What the GitOps Approach Gets Right

The instinct is correct: **a wall between generation and execution**. We have that wall — it's called HITL approval. The difference is:

- GitOps wall: LLM writes TypeScript → PR → human reviews TypeScript → merge → compile → deploy
- Our wall: LLM writes JSON DSL → validate → test → human reviews pipeline → approve → activate

Both have a human gate. Ours is faster (seconds vs hours), more constrained (JSON DSL vs TypeScript), and more isolated (WASM sandbox vs Node.js runtime).

### When GitOps WOULD Be the Right Choice

If the DAT agent needed to create **complex, stateful, multi-file TypeScript services** (not pipelines), then yes — a PR-based workflow with CI/CD testing would be appropriate. But that's not what the Recursive Skill Builder does. It creates data pipelines, not services.

---

## 13. Operational Considerations

### Deployment

```bash
# Schema migration (one-time)
cd src/services/dat-agent && npx prisma db push

# Rebuild service
docker compose build dat-agent-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d dat-agent-service

# Restart nginx (always after container recreation)
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### Dependencies

- `quickjs-emscripten` — QuickJS WASM engine. ~2MB added to node_modules. No native binaries (pure WASM).
- `zod` — Already a dependency (used elsewhere in the codebase).

### Environment Variables

No new environment variables required. Uses existing:
- `DAT_ORG_DID` — For org-scoped skill storage
- `ANTHROPIC_API_KEY` — For LLM (agent decides when to build skills)
- `TELEGRAM_BOT_TOKEN` — For HITL approval delivery

### Monitoring

- **Skill creation**: Logged via `logger.info` in skillBuilder.ts
- **Skill execution**: Logged via `logger.debug` in mcpClient.ts (tool name, duration, success)
- **Auto-expiry**: Logged via `logger.info` in orchestrator.ts
- **Sandbox errors**: Logged via `logger.error` in skillSandbox.ts

---

## 14. Future Work & Known Limitations

### Known Limitations

1. **Module-level nesting depth counter** — should use `AsyncLocalStorage` for proper per-async-context tracking
2. **No proactive skill health checks** — broken skills discovered at task time, not earlier
3. **ReDoS risk in extract steps** — regex runs in Node.js, not sandbox. Consider sandbox execution or complexity check
4. **No automatic version replacement** — rebuilding a skill requires manual disable of old version first
5. **Template injection** — `{{input.X}}` values not escaped before URL/query interpolation. Relies on downstream validation (safeFetch for URLs, search API for queries)

### Potential Enhancements

1. **Skill health monitoring**: Periodic test-run of active skills to detect API breakage before users hit it
2. **Version chains**: Automatic replacement of v1 with v2 upon approval, with rollback capability
3. **Skill marketplace**: Cross-org skill sharing (Org A publishes a skill, Org B can install it)
4. **Conditional steps**: `if` step type for branching pipelines (with depth limits)
5. **Parallel steps**: Execute independent steps concurrently for faster pipelines
6. **Skill templates**: Pre-built pipeline skeletons for common patterns (search+extract, scrape+format, etc.)

---

## 15. File Inventory

### New Files (5)

| File | Lines | Purpose |
|------|-------|---------|
| `src/services/skillValidator.ts` | ~416 | Zod DSL schema, 6-phase security validation, template interpolation |
| `src/services/skillSandbox.ts` | ~187 | QuickJS WASM sandbox with memory/CPU limits |
| `src/services/skillEngine.ts` | ~362 | Pipeline executor with recursion guard, step dispatch, tracing |
| `src/mcp-servers/skillBuilder.ts` | ~401 | 11th MCP server (4 tools: build, test, list, remove) |
| `src/mcp-servers/skillHelpers.ts` | ~340 | Shared helpers extracted from skills.ts (SkillTrace, doSearch, scrapeUrl, etc.) |

### Modified Files (7)

| File | Changes |
|------|---------|
| `prisma/schema.prisma` | Added DynamicSkill model (28 lines) |
| `src/mcp-servers/skills.ts` | Imports from skillHelpers.ts (removed ~270 lines of duplicates) |
| `src/services/toolRegistry.ts` | 4 new methods: registerDynamicSkill, clearDynamicSkills, isDynamicSkill, getDynamicSkillName + [Dynamic] badge |
| `src/services/mcpClient.ts` | skillBuilder case + dynamic skill routing in default case |
| `src/services/orchestrator.ts` | loadOrgDynamicSkills() per-task loading + cleanup |
| `src/services/llmProvider.ts` | 4 KNOWN_SERVERS entries for skillBuilder tools |
| `src/lib/networkSecurity.ts` | Rate limits for 4 skillBuilder tools |

### TypeScript Compilation

```bash
cd src/services/dat-agent && npx tsc --noEmit
# ✅ 0 errors
```
