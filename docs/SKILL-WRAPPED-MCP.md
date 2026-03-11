# Skill-Wrapped MCP Architecture — Decision Document

Version 1.4.0 | March 2026

## Why Skill-Wrapped MCP?

### The Problem: Context Tax and LLM Saturation

The DAT agent framework uses a ReAct (Reason+Act) loop where the LLM orchestrator makes one decision per iteration — choosing a tool, receiving the result, then deciding the next step. For simple tasks (read a file, check trust score), this works perfectly: 2-3 iterations, fast, cheap.

For compound tasks (find apartments, book flights, research topics), ReAct becomes a liability:

**Context Tax**: Each iteration appends the full tool output to the conversation history. By iteration 15, the LLM has accumulated 40KB+ of raw search snippets, scraped HTML text, and intermediate results. This degrades decision quality — the LLM starts making worse choices because its signal-to-noise ratio has collapsed.

**LLM Saturation**: Compound tasks require 10-25 iterations. When delegated to sub-agents running concurrently, this generates bursts of LLM calls (21 Gemini calls in 17 seconds observed). Free-tier LLM providers have strict rate limits (15-30 RPM) that cause silent stalls — tasks hang for minutes with zero log output, then time out.

**Cost Multiplication**: Each ReAct iteration costs one LLM API call. A 15-iteration apartment search costs 15x what it could cost if the search-scrape-extract pipeline were deterministic code.

### The Solution: Compound Skills

A Skill-Wrapped MCP server provides high-level tools that internally chain existing low-level functions (`braveSearch`, `firecrawlScrape`, `safeFetch`) in deterministic TypeScript code. No LLM calls inside the skill.

**Before** (standard MCP):
```
Iteration 1:  LLM -> web_search("apartments Dublin OH") -> 5 results
Iteration 2:  LLM -> browse_url(apartments.com/...) -> raw HTML
Iteration 3:  LLM -> extract_data(selector) -> partial data
Iteration 4:  LLM -> browse_url(zillow.com/...) -> raw HTML
...
Iteration 12: LLM -> "Here are apartments I found..."
Total: 12 LLM calls, 40KB context, 45 seconds
```

**After** (Skill-Wrapped):
```
Iteration 1: LLM -> search_apartments({ location: "Dublin OH", maxRent: 2000 }) -> formatted table
Iteration 2: LLM -> "Here are 9 apartments under $2000..."
Total: 2 LLM calls, 5KB context, 8 seconds
```

## The Three Compromises (and Why They Don't Apply)

### Compromise 1: Auditability — "Opaque Reasoning"

**The Concern**: In standard MCP, the orchestrator sees every atomic step: I searched, I clicked, I extracted. With Skill-Wrapping, the orchestrator sees one black box: `search_apartments -> result`. If a skill fails or behaves unexpectedly, the LLM trace doesn't explain why.

**Why It Doesn't Apply**: Skills implement **Deep Logging** — every internal step is captured in a structured trace embedded directly in the tool output:

```
[SKILL TRACE: search_apartments]
  Step 1: braveSearch("apartments Dublin OH 2BR under $2000") -> 8 results, 340ms
  Step 2: firecrawlScrape(apartments.com/dublin-oh) -> 12KB, 2.1s
  Step 3: firecrawlScrape(zillow.com/dublin-oh) -> 8KB, 1.8s
  Step 4: firecrawlScrape(zumper.com/dublin-oh) -> FAILED (402 credit limit)
  Step 5: Extracted 14 listings, filtered to 9 matching criteria
  Total: 3 searches, 3 scrapes (2 ok, 1 failed), 4.2s
[END TRACE]

Found 9 apartments in Dublin OH under $2000:
1. $1,450 - 2BR/1BA at 123 Main St...
```

This trace serves two purposes:

1. **LLM-visible**: The orchestrator can reason about failures ("Firecrawl hit credit limit, maybe try different URLs")
2. **Service-logged**: Every trace entry is logged at `info` level, appearing in `docker logs dat-agent-service` for operational debugging

The trace is more structured than standard MCP traces (which are just raw tool outputs with no timing or error context). Skill-Wrapped actually *improves* auditability by adding instrumentation that raw MCP tools don't have.

**Implementation**: Each skill builds a `SkillTrace` array of `{ step, action, result, durationMs }` entries. The `formatTrace(skillName, trace)` helper prepends the header. The trace is included in the `ToolResult.output` field, so it flows through the existing `TaskStep.observation` persistence path and appears in the task trace API (`GET /api/v1/agent/tasks/:taskId`).

### Compromise 2: Confused Deputy — "Escalation of Privilege"

**The Concern**: Standard MCP tools have narrow schemas (read-only browser, validated URL input). Skill-Wrapped tools accept flexible string parameters (location, query, topic) that could be exploited via prompt injection — e.g., an attacker tricks the LLM into passing `"; rm -rf /; #"` as a city parameter, and the skill executes it.

**Why It Doesn't Apply**: DAT skills have **zero shell execution surface**. The concern assumes skills wrap bash scripts or CLI tools. DAT skills chain HTTP-only functions:

| Function | Transport | Injection Risk |
|----------|-----------|---------------|
| `braveSearch(query)` | HTTPS to api.search.brave.com | Query is URL-encoded via `encodeURIComponent()`. Shell metacharacters become `%3B`, `%7C`, etc. Brave treats them as literal search terms |
| `firecrawlScrape(url)` | HTTPS POST to api.firecrawl.dev | URL validated by Firecrawl's own URL parser. No shell involved |
| `safeFetch(url)` | HTTPS GET/POST | URL validated by `validateUrl()` in networkSecurity.ts (DNS resolution, IP blocklist, hostname blocklist). No shell involved |
| `callEmailMcp(tool, args)` | HTTP POST to email-mcp-service:3019 | JSON body. No shell, no SQL. email-mcp validates args against its own Zod schemas |

There is no `exec()`, no `child_process`, no `spawn()`, no `eval()` anywhere in the skill execution path. The only external calls are HTTP requests through `safeFetch()` (which has SSRF protection) and direct API calls.

**Defense-in-depth**: Even though command injection is architecturally impossible, skills apply `sanitizeSkillInput()` to all user-provided string parameters before interpolating them into search queries:

```typescript
function sanitizeSkillInput(input: string, maxLength: number = 200): string {
  return input
    .replace(/[;&|`$(){}[\]\\<>!#]/g, '')  // Strip shell metacharacters
    .replace(/https?:\/\//gi, '')            // Strip URL scheme injection
    .replace(/\n|\r/g, ' ')                  // Strip newline injection
    .trim()
    .slice(0, maxLength);                    // Length cap
}
```

This prevents:
- **Search query pollution**: Attacker can't inject `site:malicious.com` or redirect search results
- **URL injection**: Attacker can't inject URLs into string parameters (URL params go through `validateUrl()` separately)
- **Excessive input**: 200-char cap prevents context flooding via skill parameters

### Compromise 3: Generic Autonomy — "Specialist vs. Generalist"

**The Concern**: Skills turn the agent into a specialist that can only do what's explicitly scripted. The agent loses emergent problem-solving — the ability to creatively combine small tools to solve novel problems.

**Why It Doesn't Apply**: Skills are **additive, not replacing**. All 8 existing MCP servers remain fully registered and available at the same sandbox levels:

| Server | Tools | Still Available? |
|--------|-------|-----------------|
| filesystem | read_file, list_directory, search_files | Yes |
| shell | execute_command | Yes |
| web | web_search, fetch_url | Yes |
| http | http_get, http_request | Yes |
| email | send_email, read_inbox | Yes |
| delegation | discover_agents, delegate_task | Yes |
| browser | browse_url, screenshot, extract_data, click, fill_form | Yes |
| memory | recall, remember, list_memories, forget | Yes |
| **skills** | **33 compound tools** | **NEW (9th server)** |

The system prompt guides tool selection with clear priority:

```
## Compound Skills (Preferred for Common Tasks)
Use these high-level tools when the task matches their purpose — they complete
in 1 tool call what would take 10-15 iterations with low-level tools:
- skills/search_apartments: For apartment/rental searches
- skills/search_flights: For flight comparisons
- skills/search_products: For product/price comparisons
...

## Low-Level Tools (For Novel or Custom Tasks)
Use these when no compound skill matches, or when you need fine-grained control:
- web/web_search + web/fetch_url: General web research
- browser/browse_url + browser/extract_data: JS-rendered pages, interactive sites
- http/http_get + http/http_request: Direct API calls
...
```

The agent has **more capability** after skills, not less. It gains a fast path for the 90% of tasks that match known patterns, while retaining full generalist capability for the 10% that don't.

## Architecture

```
                    +------------------------------------+
                    |         ReAct Orchestrator          |
                    |    (LLM decides which tool to use)  |
                    +-----------+------------------------+
                                |
           +--------------------+--------------------+
           |                    |                    |
    +------v------+   +---------v--------+   +------v------+
    |  Low-Level  |   |  Compound Skills |   |  External   |
    |  MCP Tools  |   |   (skills.ts)    |   |  Connected  |
    |(10 servers) |   |  (9th server)    |   |    Apps     |
    +------+------+   +--------+---------+   +------+------+
           |                   |                    |
           |           +-------+-------+            |
           |           | Chains existing|            |
           |           | low-level fns  |            |
           |           | (no LLM calls) |            |
           |           +-------+--------+            |
           |                   |                     |
    +------v-------------------v---------------------v------+
    |                  Network Security Layer                |
    |  safeFetch() . validateUrl() . SSRF blocklist          |
    |  Rate limits . sanitizeOutput() . truncateOutput()     |
    +-------------------------------------------------------+
```

Skills sit between the orchestrator and the network security layer. They call the same functions that low-level tools call — `braveSearch()`, `firecrawlScrape()`, `safeFetch()` — so all SSRF protection, rate limiting, and output sanitization applies identically. Skills add no new network surface; they just compose existing surfaces more efficiently.

### How Skills Chain Existing Functions

Each skill is a deterministic TypeScript function that internally calls:

| Existing Function | Source File | Purpose in Skills |
|------------------|-------------|-------------------|
| `braveSearch(query, count)` | `mcp-servers/web.ts` | Search queries (Brave Search API with DuckDuckGo fallback) |
| `firecrawlScrape(url, options)` | `lib/firecrawl.ts` | Scrape JS-rendered or bot-protected pages |
| `safeFetch(url, options)` | `lib/networkSecurity.ts` | Direct HTTP fetch with SSRF protection |
| `stripHtml(html)` | `mcp-servers/web.ts` | Extract text from HTML responses |
| `truncateOutput(text, max)` | `lib/networkSecurity.ts` | Cap output size to prevent context flooding |
| `validateUrl(url)` | `lib/networkSecurity.ts` | SSRF validation (DNS resolve, IP blocklist) |
| `callEmailMcp(tool, args)` | `mcp-servers/skills.ts` (new) | Proxy to email-mcp service for email/calendar tools |

No new external dependencies. No new network surfaces. No shell access.

### Shared Helpers

Two internal helpers power most skills:

```typescript
// 1. Search + scrape pipeline (used by search_apartments, search_flights, etc.)
async function searchAndScrape(
  query: string,
  maxResults: number,
  maxScrapes: number,
): Promise<Array<{ url: string; title: string; content: string }>>

// 2. Email-MCP service proxy (used by send_formatted_email, schedule_event, check_inbox)
async function callEmailMcp(
  toolName: string,
  args: Record<string, unknown>,
  organizationDid?: string,
  provider?: string,
): Promise<ToolResult>
```

## Skills Catalog (11 Tools, 3 Tiers)

### Tier 1 — Core Personal Assistant (Build First)

| Skill | Risk | Sandbox | Approval | Use Case |
|-------|------|---------|----------|----------|
| `search_apartments` | medium | ADAPTIVE+ | No | Apartment/rental search with filters |
| `search_flights` | medium | ADAPTIVE+ | No | Flight search and comparison |
| `search_products` | medium | ADAPTIVE+ | No | Product search and price comparison |
| `send_formatted_email` | high | OPEN+ | Yes (HITL) | Send email via connected provider |

### Tier 2 — High Value (Build Next)

| Skill | Risk | Sandbox | Approval | Use Case |
|-------|------|---------|----------|----------|
| `search_restaurants` | medium | ADAPTIVE+ | No | Restaurant discovery with ratings |
| `schedule_event` | high | OPEN+ | Yes (HITL) | Create calendar event via connected provider |
| `summarize_webpage` | medium | ADAPTIVE+ | No | Extract and clean text from any URL |
| `track_price` | medium | ADAPTIVE+ | No | Current price lookup for products/services |

### Tier 3 — Power User (Build Last)

| Skill | Risk | Sandbox | Approval | Use Case |
|-------|------|---------|----------|----------|
| `compare_options` | medium | ADAPTIVE+ | No | Side-by-side comparison of multiple items |
| `research_topic` | medium | ADAPTIVE+ | No | Multi-source research compilation |
| `check_inbox` | medium | ADAPTIVE+ | No | Email inbox listing via connected provider |

## Trust-Gated Execution

Skills go through the same trust gate as every other tool in the DAT framework:

1. **Sandbox Level Filter**: `ADAPTIVE` sandbox (trust 30-70) gets search/read skills. `OPEN` sandbox (trust 70+) gets email send and calendar write skills
2. **Per-Tool Rate Limits**: Each skill has per-minute rate limits by sandbox level (e.g., `search_apartments`: 3/min ADAPTIVE, 10/min OPEN)
3. **Authorization Service**: The orchestrator calls `authorization:3003` before executing any skill, same as all other tools
4. **HITL Approval**: `send_formatted_email` and `schedule_event` have `requiresApproval: true` — the user must explicitly approve via dashboard or Telegram inline keyboard before execution
5. **Trust Signal Reporting**: Skill success/failure is reported as a trust signal to the reputation service, same as all other tool executions

The trust kernel is fully preserved. Skills are not a privilege escalation — they are a composition optimization.

## Skill Tree Roadmap

To evolve from a task-specific tool into a true Digital Twin, the DAT agent's skills are organized into a **Skill Tree** — 15 skills across 5 functional domains, implemented in 3 phases based on infrastructure readiness.

### The 5 Functional Domains

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         DAT Agent Skill Tree                            │
├──────────────────┬──────────────────┬───────────────────────────────────┤
│                  │                  │                                   │
│  Research &      │  Logistics &     │  Financial                       │
│  Intelligence    │  Orchestration   │  Guardianship                    │
│  ─────────────   │  ──────────────  │  ────────────                    │
│  Deep_Researcher │  Travel_Architect│  Transaction_Verifier            │
│  Document_Oracle │  Temporal_Planner│  Budget_Optimizer                │
│  Trend_Analyst   │  Event_Concierge │  Insurance_Clerk                 │
│                  │                  │                                   │
├──────────────────┼──────────────────┤                                   │
│                  │                  │                                   │
│  Communication & │  Security &      │                                   │
│  Persona         │  Infrastructure  │                                   │
│  ──────────────  │  ──────────────  │                                   │
│  Inbox_Gatekeeper│  Privacy_Shield  │                                   │
│  Persona_Writer  │  Identity_Manager│                                   │
│  Meeting_Summ.   │  Network_Sec_Aud.│                                   │
│                  │                  │                                   │
└──────────────────┴──────────────────┴───────────────────────────────────┘
```

### Domain Definitions

#### 1. Research & Intelligence
Skills that find, synthesize, and track information across the web and internal documents.

| Skill | Purpose | Trigger Example |
|-------|---------|----------------|
| **Deep_Researcher** | Multi-source research with synthesis — searches, scrapes, compares, and compiles findings into structured output | "Research the best neighborhoods in Dublin OH for families" |
| **Document_Oracle** | Ingest PDFs, docs, and web pages into long-term memory. Answer questions against the ingested corpus | "Read this lease agreement and tell me about the cancellation policy" |
| **Trend_Analyst** | Continuous monitoring of web sources, APIs, and inboxes. Pushes alerts when conditions change | "Alert me when apartments under $1800 appear on Zillow in Dublin OH" |

#### 2. Logistics & Orchestration
Skills that plan, book, coordinate, and schedule real-world actions across multiple services.

| Skill | Purpose | Trigger Example |
|-------|---------|----------------|
| **Travel_Architect** | End-to-end travel planning — flights, hotels, transit, rental cars. Compares options across providers | "Plan a 3-day trip to NYC next month, budget $2000" |
| **Temporal_Planner** | Calendar-aware scheduling — finds open slots, avoids conflicts, manages recurring events | "Schedule a dentist appointment next week, I'm free Tuesday and Thursday afternoon" |
| **Event_Concierge** | Multi-party event coordination — venue search, invitation emails, RSVP tracking, reminder scheduling | "Organize a team dinner for 8 people downtown next Friday" |

#### 3. Financial Guardianship
Skills that monitor spending, verify transactions, and manage financial documents. All require explicit HITL approval for any action that moves money or accesses financial data.

| Skill | Purpose | Trigger Example |
|-------|---------|----------------|
| **Transaction_Verifier** | Monitor connected bank/card accounts for unusual transactions. Cross-reference against known merchants | "Flag any transaction over $500 on my Chase card" |
| **Budget_Optimizer** | Aggregate spending across accounts, categorize expenses, identify savings opportunities | "How much did I spend on dining out last month?" |
| **Insurance_Clerk** | Parse insurance documents, track policy renewals, compare quotes, file claims | "My car insurance renews in 30 days — find 3 competitive quotes" |

#### 4. Communication & Persona
Skills that read, write, and manage communications with consistent voice and style.

| Skill | Purpose | Trigger Example |
|-------|---------|----------------|
| **Inbox_Gatekeeper** | Triage inbox — summarize unread, highlight urgent, draft replies, auto-archive low-priority | "Check my inbox and summarize anything important from today" |
| **Persona_Writer** | Draft emails, messages, and documents in the user's voice. Learns writing style from memory | "Draft a professional reply declining the meeting request" |
| **Meeting_Summarizer** | Summarize meeting notes, extract action items, create follow-up tasks and calendar events | "Summarize today's standup and email the action items to the team" |

#### 5. Security & Infrastructure
Skills that protect digital identity, audit agent behavior, and monitor platform health.

| Skill | Purpose | Trigger Example |
|-------|---------|----------------|
| **Privacy_Shield** | Scan for personal data exposure across data brokers, manage opt-out requests, GDPR compliance | "Check if my email appears on any data broker sites" |
| **Identity_Manager** | Cross-platform credential health — detect reused passwords, expired tokens, compromised accounts | "Audit my connected accounts for security issues" |
| **Network_Security_Audit** | Monitor DAT platform services, scan for vulnerabilities, generate compliance reports | "Run a health check on all 19 microservices" |

### Phase Mapping: What's Built vs. What's Needed

| # | Skill | Phase | Implemented As | Infrastructure Needed |
|---|-------|-------|---------------|----------------------|
| 1 | **Deep_Researcher** | **Phase 1** | `research_topic` + `compare_options` + `summarize_webpage` | None — built |
| 2 | **Document_Oracle** | **Phase 2** (built) | `ingest_document` + `query_documents` | `browser/browse_url` for content fetching → chunk into paragraphs → batch `memory/remember` for corpus storage. `query_documents` uses `memory/recall` for semantic search with source attribution |
| 3 | **Trend_Analyst** | **Phase 2** (built) | `track_price` + `watch_price` + proactive monitoring (`monitoringWorker.ts`) | `watch_price` creates persistent MonitoringJob for web_scrape hash-diff detection. Background worker checks periodically + Telegram push alerts on content change |
| 4 | **Travel_Architect** | **Phase 2** (built) | `search_flights` + `search_apartments` + `search_hotels` | `search_hotels` adds structured extraction (price/night, rating, amenities) mirroring apartment pattern. Phase 3: transit/rental car, itinerary builder |
| 5 | **Temporal_Planner** | **Phase 2** (built) | `schedule_event` + `find_free_slots` | `find_free_slots` analyzes calendar via email-mcp, computes gaps between events, filters by duration + time-of-day preference. Phase 3: recurring events, multi-attendee conflict detection |
| 6 | **Event_Concierge** | **Phase 2** (built) | `organize_event` | Chains `search_restaurants` (venue) → `email-mcp/list_events` (conflict check) → `email-mcp/create_event` (calendar) → `email-mcp/send_message` (batch invitations). HITL approval required, OPEN sandbox |
| 7 | **Transaction_Verifier** | **Phase 3** (built) | `verify_transaction` | Web search for merchant reputation, BBB rating, scam reports. Risk scoring (LOW/MEDIUM/HIGH/VERY HIGH). HITL approval required, OPEN+ |
| 8 | **Budget_Optimizer** | **Phase 3** (built) | `optimize_budget` | Reads tracked expenses from pgvector memory store, aggregates by category, web search for spending benchmarks, comparison report with suggestions |
| 9 | **Insurance_Clerk** | **Phase 3** (built) | `check_insurance` | Multi-query web search + scrape for insurance comparison data. Extracts provider names, premiums, coverage, ratings |
| 10 | **Inbox_Gatekeeper** | **Phase 2** (built) | `check_inbox` + `send_formatted_email` + `triage_inbox` | `triage_inbox` scores urgency via deterministic keyword rules, categorizes (action_required/conversation/informational/promotional), sorts by priority. Phase 3: auto-archive rules, smart draft replies |
| 11 | **Persona_Writer** | **Phase 2** (built) | `draft_message` | `memory/recall` for writing style patterns + email-mcp for sent email sampling. Data gathering skill — orchestrator LLM drafts message |
| 12 | **Meeting_Summarizer** | **Phase 2** (built) | `prepare_meeting_summary` | `email-mcp/list_events` for meeting details + `browser/browse_url` for notes URL. Data gathering skill — orchestrator LLM summarizes |
| 13 | **Privacy_Shield** | **Phase 3** (built) | `privacy_audit` | HaveIBeenPwned API (with web search fallback), domain exposure search, risk assessment with recommendations |
| 14 | **Identity_Manager** | Phase 4 | — | Cross-platform credential vault integration, token expiry monitoring. Deferred — requires credential vault API access |
| 15 | **Network_Security_Audit** | **Phase 3** (built) | `security_scan` | Platform mode: health check all 19 services via safeFetch(allowInternalHosts). Custom mode: URL security header audit (HSTS, CSP, X-Frame-Options) |

### Phase Summary

```
Phase 1 (Built)                    Phase 2 (Built)                   Phase 3 (Built)
──────────────                     ───────────────                    ───────────────
 11 skills in skills.ts             9 new skills composing             5 new skills using web
 + monitoring worker                existing MCP servers               scrape fallback pattern

 Deep_Researcher        ████████   Document_Oracle         ████████   Transaction_Verifier   ████████
 Travel_Architect       ████████   Persona_Writer          ████████   Budget_Optimizer       ████████
 Temporal_Planner       ████████   Meeting_Summarizer      ████████   Insurance_Clerk        ████████
 Trend_Analyst          ████████   Event_Concierge         ████████   Privacy_Shield         ████████
 Inbox_Gatekeeper       ████████   Travel_Architect (full) ████████   Network_Security_Audit ████████
                                   Temporal_Planner (full) ████████
                                   Inbox_Gatekeeper (full) ████████   Phase 4 (Planned)
                                   Trend_Analyst (full)    ████████   ─────────────────
                                                                       Identity_Manager       ░░░░░░░░

 ████ = built    ░░░░ = planned
```

### Phase 2 Implementation Notes

Phase 2 skills require **no new external connectors** — they compose existing MCP servers in new ways:

| Skill | Chains These Existing Tools |
|-------|-----------------------------|
| Document_Oracle | `browser/browse_url` (PDF/page rendering) → `memory/remember` (store chunks) → `memory/recall` (semantic query) |
| Persona_Writer | `memory/recall` (retrieve writing style samples) → LLM formatting (in orchestrator) → `email-mcp/send_message` |
| Meeting_Summarizer | `email-mcp/list_events` (today's meetings) → `browser/browse_url` (meeting notes URL) → `memory/remember` (action items) → `email-mcp/send_message` (summary email) |
| Event_Concierge | `search_restaurants` (venue) → `schedule_event` (calendar) → `send_formatted_email` (batch invitations) → `check_inbox` (RSVP monitoring) |
| Travel_Architect (full) | `search_flights` + new `search_hotels` + new `search_transit` → comparison → `schedule_event` (itinerary) |

### Phase 3 Implementation Notes

Phase 3 skills use the **web scraping fallback pattern** as primary strategy since external API keys are not yet procured. All 5 skills work without any API keys by using `doSearch()` and `searchAndScrape()` from `skillHelpers.ts`. Optional structured API integration can be added when keys become available (matching the `search_apartments` pattern: RapidAPI Zillow primary, web scrape fallback).

| Skill | Primary Strategy | Optional API Enhancement |
|-------|-----------------|------------------------|
| `privacy_audit` | HaveIBeenPwned v3 API (free, no key for breach search) + web search fallback | HIBP API key for full breach details |
| `security_scan` | `safeFetch(allowInternalHosts: true)` to platform health endpoints + security header checks | Trivy integration for CVE scanning |
| `check_insurance` | Multi-query `searchAndScrape` + `extractInsuranceListings()` regex extraction | Insurance comparison API for structured quotes |
| `optimize_budget` | pgvector memory store recall (`track_expense` data) + web search for spending benchmarks | Financial aggregation API (Plaid) for automatic categorization |
| `verify_transaction` | Multi-query `searchAndScrape` + `extractMerchantReputation()` for BBB/scam analysis | Plaid API for bank transaction verification |

New extraction helpers added to `skillHelpers.ts`:
- `extractInsuranceListings()` — scans scraped pages for 29 known insurance providers, extracts monthly premium, rating, coverage keywords
- `extractMerchantReputation()` — extracts BBB ratings (A+ to F), star ratings, review counts, complaint counts, scam keyword detection

### Phase 4 Connector Requirements

Phase 4 skills need external integrations that don't exist in the DAT platform today:

| Skill | Required Connector | Complexity | Trust Considerations |
|-------|--------------------|-----------|---------------------|
| Identity_Manager | Credential vault APIs (1Password, Bitwarden), HaveIBeenPwned | High — credential access | OPEN+ only, HITL on every action, no credential storage in DAT |

### Design Principles for Future Skills

Every new skill, regardless of phase, must follow these invariants:

1. **No LLM calls inside skills** — Skills are deterministic TypeScript. The orchestrator (ReAct loop) is the only component that calls the LLM
2. **Deep Logging via SkillTrace** — Every internal step logged with action, result, and duration
3. **sanitizeSkillInput() on all string params** — Defense-in-depth even though injection is architecturally impossible
4. **Trust-gated via minSandboxLevel** — Financial skills are OPEN+ with HITL. Research skills are ADAPTIVE+
5. **Rate-limited per tool per sandbox** — Defined in `networkSecurity.ts` RATE_LIMITS map
6. **Additive, not replacing** — Low-level tools remain available for novel tasks that don't match any skill
7. **HTTP-only execution surface** — No `exec()`, no `child_process`, no `eval()`. All external calls through `safeFetch()` or direct API clients

## Conclusion

Skill-Wrapped MCP is the right architecture for DAT because:

1. **Reliability over autonomy**: For a decentralized trust network, predictable behavior matters more than creative improvisation. A skill that reliably finds apartments in 4 seconds is more valuable than a generalist agent that sometimes finds them in 45 seconds and sometimes stalls for 5 minutes.

2. **Economic scalability**: 2 LLM calls vs. 15 LLM calls is a 7.5x cost reduction per compound task. At scale with thousands of concurrent agents, this is the difference between a viable platform and an unsustainable one.

3. **No actual compromise**: The three theoretical compromises (auditability, security, autonomy) are fully mitigated by deep logging, HTTP-only execution, and additive tool registration. The agent gains capability without losing any.

4. **Trust-gated consistency**: Skills flow through the same authorization pipeline, rate limits, HITL approval, and trust signal reporting as every other tool. The trust kernel is preserved without modification.
