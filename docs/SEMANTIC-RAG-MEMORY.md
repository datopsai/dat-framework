# Semantic RAG Memory — Long-Term Agent Memory System

**Version:** 1.0.0
**Date:** February 22, 2026
**Status:** Deployed
**Service:** `dat-agent-service` on port 3018 (8th built-in MCP server)

---

## Table of Contents

1. [What Is Semantic Memory? (Non-Technical)](#1-what-is-semantic-memory-non-technical)
2. [Why Does the Agent Need Long-Term Memory?](#2-why-does-the-agent-need-long-term-memory)
3. [How It Works — The Big Picture](#3-how-it-works--the-big-picture)
4. [Real-World Examples](#4-real-world-examples)
5. [Architecture Overview (Technical)](#5-architecture-overview-technical)
6. [How Embeddings Work](#6-how-embeddings-work)
7. [Hybrid Retrieval Strategy](#7-hybrid-retrieval-strategy)
8. [Memory MCP Tools Reference (4 Tools)](#8-memory-mcp-tools-reference-4-tools)
9. [Auto-Indexing Pipeline](#9-auto-indexing-pipeline)
10. [System Prompt Injection](#10-system-prompt-injection)
11. [Database Schema](#11-database-schema)
12. [Data Flow Diagrams](#12-data-flow-diagrams)
13. [Redis vs pgvector — Two Memory Systems](#13-redis-vs-pgvector--two-memory-systems)
14. [Graceful Degradation](#14-graceful-degradation)
15. [Configuration Reference](#15-configuration-reference)
16. [Deployment Guide](#16-deployment-guide)
17. [Key Files Reference](#17-key-files-reference)
18. [Security Considerations](#18-security-considerations)
19. [Performance & Scaling](#19-performance--scaling)
20. [Future Enhancements](#20-future-enhancements)

---

## 1. What Is Semantic Memory? (Non-Technical)

Imagine you have a brilliant assistant who helps you every day — searching for flights, sending emails, checking apartment listings. But every morning, they wake up with amnesia. They don't remember yesterday's flight prices, the apartments you liked, or your wife's name. You'd have to explain everything from scratch every time.

**Semantic memory fixes this.** It gives your assistant a permanent, searchable brain. Every task they complete gets stored as a memory. When you ask "What was that flight price last week?" or "What's my wife's email?", they can instantly recall the answer — not by scrolling through a chat log, but by actually *understanding* what you're asking and finding the most relevant memory.

Think of it like this:

| Without Memory | With Memory |
|---|---|
| "Find flights to London" → results shown | Same results, PLUS stored permanently |
| Next week: "What were those flight prices?" → "I don't know" | Next week: "What were those flight prices?" → "Ryanair €29, EasyJet €45 on Feb 28" |
| "Remember my wife's name is Jane" → acknowledged | Permanently stored |
| "Send that to my wife" → "Who is your wife?" | "Send that to my wife" → sends to Jane automatically |

**Key points for non-technical readers:**
- Every task the agent completes is automatically saved as a memory
- You can ask the agent to remember specific things ("Remember that I prefer window seats")
- The agent can search its memories semantically — it understands *meaning*, not just keywords
- Memories are permanent (until you ask the agent to forget something)
- Each user's memories are completely private and isolated

---

## 2. Why Does the Agent Need Long-Term Memory?

### Current Limitation

Today, the DAT agent has a "conversation memory" that stores the last 5 task results in Redis with a 24-hour expiry. This handles immediate follow-ups like:

> **You:** "Find apartments in Dublin"
> **Agent:** *finds 5 apartments*
> **You:** "Email those to my wife"
> **Agent:** *knows "those" = the apartments from 30 seconds ago* ✅

But it completely fails for anything beyond 24 hours:

> **Monday:** "Search for flights Dublin to London on Saturday"
> **Agent:** *finds Ryanair €29, EasyJet €45*
> **Wednesday:** "What were those flight prices you found?"
> **Agent:** "I don't have any context about flights." ❌

### What Long-Term Memory Enables

1. **Cross-session recall**: Ask about tasks from days, weeks, or months ago
2. **Preference learning**: "Remember I'm vegetarian" → permanently stored, recalled when booking restaurants
3. **Pattern awareness**: Agent sees it searched for apartments 3 times → can proactively offer updates
4. **Context accumulation**: Each conversation builds on all previous ones, not just the last 5

### Business Value

For a personal AI assistant, memory is the difference between a tool you use and an assistant you trust. Users who can say "What was that thing from last week?" and get an instant, accurate answer develop a fundamentally different relationship with the product.

---

## 3. How It Works — The Big Picture

```
User sends task via Telegram/Dashboard
         │
         ▼
    DAT Agent executes task
    (searches, browses, emails, etc.)
         │
         ▼
    Task completes with result
         │
         ├──► Redis: Store in conversation memory (last 5, 24h)
         │    [EXISTING — short-term follow-ups]
         │
         └──► PostgreSQL + pgvector: Store as permanent memory
              [NEW — long-term semantic recall]
              │
              ├── Goal: "Find flights Dublin to London Saturday"
              ├── Result: "Ryanair €29, EasyJet €45, BA €89..."
              ├── Category: "web" (used browser/search tools)
              ├── Tags: ["flights", "dublin", "london", "ryanair"]
              ├── Embedding: [0.023, -0.041, 0.089, ...] (1536 numbers)
              └── Importance: 0.65 (completed, 4 steps)

Later, when user asks: "What flights did I look at?"
         │
         ▼
    Agent converts question to embedding
    [0.019, -0.038, 0.091, ...]
         │
         ▼
    pgvector finds most similar memories
    using cosine similarity (math!)
         │
         ▼
    Top 3 results injected into prompt
         │
         ▼
    Agent answers with specific details:
    "On Feb 22, you searched Dublin to London.
     Ryanair was €29, EasyJet €45..."
```

---

## 4. Real-World Examples

### Example 1: Flight Recall
```
Day 1:  "Find cheap flights Dublin to London next Saturday"
        → Agent searches, finds prices, stores as memory

Day 5:  "What were those flight prices you found?"
        → Agent recalls: "Ryanair €29, EasyJet €45, British Airways £89"
        → Agent adds: "These prices were from 5 days ago — they may have changed"
```

### Example 2: Personal Preferences
```
Day 1:  "Remember that my wife's name is Jane and her email is jane@example.com"
        → Stored as high-importance memory

Day 30: "Email my wife about dinner tonight"
        → Agent recalls Jane's email, sends directly without asking
```

### Example 3: Research Continuity
```
Week 1: "Find 2-bedroom apartments in Dublin under €2000"
        → Agent finds 8 listings

Week 2: "Any new apartments since last time?"
        → Agent recalls the original search parameters
        → Searches again, compares with stored results
        → "3 new listings since your last search"
```

### Example 4: Explicit Forgetting
```
"Forget the memory about my old address"
→ Agent uses forget tool to delete that specific memory
→ Confirms: "I've forgotten your old address"
```

---

## 5. Architecture Overview (Technical)

```
┌─────────────────────────────────────────────────────────────────┐
│  dat-agent-service (port 3018)                                   │
│                                                                   │
│  ┌─────────────┐    ┌──────────────┐    ┌────────────────────┐  │
│  │ Orchestrator │───▶│MemoryManager │───▶│  EmbeddingService  │  │
│  │ (ReAct loop) │    │ (context +   │    │  (OpenAI API)      │  │
│  │              │    │  auto-store)  │    │  text-embedding-   │  │
│  │              │    │              │    │  3-small (1536d)   │  │
│  └──────┬───────┘    └──────┬───────┘    └────────────────────┘  │
│         │                   │                                     │
│         │            ┌──────┴───────┐                             │
│         │            │ MemoryStore  │◄────── Raw SQL for vector   │
│         │            │ (pgvector    │        queries via Prisma   │
│         │            │  CRUD +      │        $queryRawUnsafe()    │
│         │            │  hybrid      │                             │
│         │            │  search)     │                             │
│         │            └──────┬───────┘                             │
│         │                   │                                     │
│  ┌──────┴───────┐    ┌──────┴───────┐                             │
│  │ MCP Servers  │    │  PostgreSQL  │                             │
│  │(11 built-in) │    │  dat_agent   │                             │
│  │              │    │  + pgvector  │                             │
│  │ ┌──────────┐ │    │  extension   │                             │
│  │ │ memory   │ │    └──────────────┘                             │
│  │ │ (recall, │ │                                                 │
│  │ │ remember,│ │    ┌──────────────┐                             │
│  │ │ list,    │ │    │    Redis     │                             │
│  │ │ forget)  │ │    │ Conversation │                             │
│  │ └──────────┘ │    │ Memory (5,   │                             │
│  │ +10 others   │    │ 24h TTL)     │                             │
│  └──────────────┘    └──────────────┘                             │
└─────────────────────────────────────────────────────────────────┘
```

### Component Responsibilities

| Component | Purpose |
|-----------|---------|
| **EmbeddingService** | Calls OpenAI API to convert text → 1536-dimension vector |
| **MemoryStore** | CRUD operations on `agent_memories` table, pgvector similarity queries |
| **MemoryManager** | Orchestrates auto-store, context injection, tag extraction |
| **Memory MCP Server** | 4 tools agents can call: recall, remember, list_memories, forget |
| **pgvector** | PostgreSQL extension for vector similarity search (HNSW index) |

---

## 6. How Embeddings Work

### Non-Technical Explanation

An "embedding" is a way to represent the *meaning* of text as a list of numbers. Two pieces of text with similar meaning will have similar numbers, even if they use completely different words.

```
"Find cheap flights to London"      → [0.023, -0.041, 0.089, ...]
"Book affordable airfare to the UK" → [0.021, -0.039, 0.091, ...]  ← Very similar!
"Order pizza for dinner"            → [-0.082, 0.055, -0.012, ...]  ← Very different!
```

When you ask "What flights did I look at?", the system:
1. Converts your question to numbers
2. Finds which stored memories have the most similar numbers
3. Returns those memories

This is why it works even when you use different words than the original task.

### Technical Details

- **Model**: OpenAI `text-embedding-3-small`
- **Dimensions**: 1536 (configurable via `dimensions` parameter)
- **Cost**: $0.02 per 1 million tokens (~$0.001/month at typical usage)
- **Latency**: ~200ms per embedding call
- **Input limit**: 8,191 tokens (~32,000 characters, truncated automatically)
- **Distance metric**: Cosine similarity via pgvector `<=>` operator
- **API endpoint**: `POST https://api.openai.com/v1/embeddings`

### Embedding Generation Flow

```
Task goal: "Find apartments in Dublin under €2000"
Task result: "Found 5 apartments: 1. Ranelagh 1BR €1,800..."
                    │
                    ▼
         Concatenate: goal + "\n" + result
                    │
                    ▼
         Truncate to 32,000 chars
                    │
                    ▼
         POST to OpenAI embeddings API
         {
           "model": "text-embedding-3-small",
           "input": "Find apartments in Dublin...",
           "dimensions": 1536
         }
                    │
                    ▼
         Response: { embedding: [0.023, -0.041, ...1536 numbers] }
                    │
                    ▼
         UPDATE agent_memories SET embedding = '[0.023, -0.041, ...]'::vector
```

---

## 7. Hybrid Retrieval Strategy

Pure vector similarity can return semantically relevant but outdated memories. A memory from 6 months ago about "flights to London" might be less useful than one from yesterday. Our hybrid retrieval combines two signals:

### Scoring Formula

```
hybridScore = (0.7 × similarity) + (0.3 × recencyScore) × importanceBoost
```

Where:
- **similarity** = `1 - cosine_distance(query_embedding, memory_embedding)` (0 to 1)
- **recencyScore** = `0.5 ^ (days_since_creation / 14)` (14-day half-life decay)
- **importanceBoost** = `1 + (importance - 0.5) × 0.2` (±10% from base 0.5)

### Example Scoring

| Memory | Age | Similarity | Recency | Importance | Hybrid Score |
|--------|-----|-----------|---------|------------|-------------|
| "Flights DUB→LHR €29" | 2 days | 0.92 | 0.91 | 0.65 | **0.93** ← Winner |
| "Flights DUB→CDG €120" | 30 days | 0.88 | 0.23 | 0.60 | 0.68 |
| "Wife's email is jane@" | 45 days | 0.15 | 0.12 | 0.90 | 0.15 |
| "Apartments Dublin" | 1 day | 0.45 | 0.95 | 0.70 | 0.62 |

The 2-day-old London flight memory wins because it's both highly similar AND recent.

### Recency Decay Curve

```
1.0 ┤████████
    │        ████
    │            ███
0.5 ┤               ██
    │                 ██
    │                   ███
    │                      ████
0.0 ┤                          ████████████
    └──┬──┬──┬──┬──┬──┬──┬──┬──┬──┬──┬──┬─
       0  7  14 21 28 35 42 49 56 63 70 days

    Half-life = 14 days
    At 14 days: score = 0.50
    At 28 days: score = 0.25
    At 42 days: score = 0.125
```

---

## 8. Memory MCP Tools Reference (4 Tools)

### `memory/recall` — Search Long-Term Memory

**Risk Level:** Low | **Sandbox:** ADAPTIVE+ | **Approval:** Not required

Semantically search past memories. The agent calls this when users reference past events or ask about previous tasks.

**Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `query` | string | Yes | Natural language search query |
| `limit` | number | No | Max results (default: 3, max: 10) |
| `category` | string | No | Filter: general, web, email, file, browser, delegation |

**Example:**
```json
{
  "query": "flight prices to London",
  "limit": 3
}
```

**Response:**
```
Found 2 relevant memories:

[1] (2 days ago, relevance: 93%)
Goal: "Find cheap flights Dublin to London next Saturday"
Result: Ryanair €29, EasyJet €45, British Airways £89. Departure Feb 28...
Category: web | Tags: flights, dublin, london, ryanair

[2] (15 days ago, relevance: 68%)
Goal: "Book flights to London Gatwick"
Result: Searched Skyscanner. Best price: Ryanair €35 on Mar 15...
Category: web | Tags: flights, london, gatwick, skyscanner
```

---

### `memory/remember` — Manually Store a Memory

**Risk Level:** Medium | **Sandbox:** ADAPTIVE+ | **Approval:** Not required

Store a specific piece of information the user wants remembered. Unlike auto-stored task memories, these are explicit, high-importance entries.

**Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `content` | string | Yes | What to remember |
| `tags` | string[] | No | Categorization tags |
| `importance` | number | No | 0.0-1.0, default: 0.7 |

**Example:**
```json
{
  "content": "User's wife is Jane, email jane@example.com. Prefers window seats on flights. Vegetarian.",
  "tags": ["personal", "preferences", "wife"],
  "importance": 0.9
}
```

---

### `memory/list_memories` — Browse Recent Memories

**Risk Level:** Low | **Sandbox:** ADAPTIVE+ | **Approval:** Not required

List recent memories chronologically. Useful for showing users what the agent remembers.

**Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `limit` | number | No | Number to list (default: 10, max: 25) |
| `category` | string | No | Filter by category |

---

### `memory/forget` — Delete a Memory

**Risk Level:** Medium | **Sandbox:** OPEN+ | **Approval:** Not required

Delete a specific memory by ID. Used when users want to remove outdated or incorrect information.

**Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `memoryId` | string | Yes | UUID of the memory to delete |

---

## 9. Auto-Indexing Pipeline

Every completed (or failed) task is automatically stored as a long-term memory. No user action required.

### Pipeline Steps

```
Task completes/fails
       │
       ▼
1. Extract metadata from task steps
   ├── Category: detect from tools used (web? email? browser?)
   ├── Tags: extract keywords from goal (stop-word filtered)
   └── Importance: compute from status, step count, goal length
       │
       ▼
2. Compose memory content
   content = goal + "\n" + result_summary (truncated to 1000 chars)
       │
       ▼
3. Store in PostgreSQL (Prisma create)
   INSERT INTO agent_memories (user_key, task_id, content, ...)
       │
       ▼
4. Generate embedding (async, fire-and-forget)
   POST to OpenAI embeddings API
       │
       ▼
5. Update memory with embedding
   UPDATE agent_memories SET embedding = $1::vector WHERE id = $2
       │
       ▼
6. Prune old memories if user exceeds 500 limit
   DELETE oldest beyond limit
```

### Category Detection Rules

| Tools Used in Task | Category |
|--------------------|----------|
| email/send_message, email/read_inbox | `email` |
| browser/browse_url, browser/screenshot | `browser` |
| web/web_search, web/fetch_url | `web` |
| filesystem/read_file, shell/execute_command | `file` |
| delegation/delegate_task | `delegation` |
| memory/* or none | `general` |

### Importance Scoring

| Factor | Score Impact |
|--------|-------------|
| Base score | 0.50 |
| Task completed successfully | +0.15 |
| Task used 5+ steps (complex) | +0.10 |
| Goal is detailed (100+ chars) | +0.05 |
| Task failed | -0.20 |
| **Range** | **0.10 - 1.00** |

---

## 10. System Prompt Injection

Both memory systems inject context into the agent's system prompt, in this order:

```
## Long-Term Memory
You have these relevant memories from past tasks (most relevant first):
- [2 days ago] "Find flights DUB→LHR" → Ryanair €29, EasyJet €45, BA £89...
- [5 days ago] "Email wife apartment links" → Sent 3 Dublin listings to jane@example.com
- [12 days ago] "Remember wife's name is Jane" → Stored: wife Jane, email jane@example.com

Use these memories to provide continuity. Do NOT ask the user about things you already remember.
If you need more detail from a past task, use the memory/recall tool.

## Recent Conversation History
The user has recently completed these tasks (most recent first):
- [completed] "Check my emails" → 4 unread messages from john@...
- [completed] "Send report to boss" → Email sent to manager@company.com
```

### When Each System Activates

| Scenario | Redis (Short-Term) | pgvector (Long-Term) |
|----------|-------------------|---------------------|
| "Send that" (immediate follow-up) | ✅ Primary | Not needed |
| "What flights last week?" | ❌ Expired (24h TTL) | ✅ Primary |
| "Remember my wifi password" | ❌ Wrong purpose | ✅ Permanent storage |
| "What's my wife's name?" | ❌ May be expired | ✅ Semantic recall |

---

## 11. Database Schema

### PostgreSQL Table: `agent_memories`

```sql
CREATE TABLE agent_memories (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_key    VARCHAR NOT NULL,               -- "user:{userId}" or "telegram:{chatId}"
  task_id     VARCHAR,                        -- Source task UUID (null for manual)
  content     TEXT NOT NULL,                  -- Combined goal + result for embedding
  goal        TEXT NOT NULL,                  -- Original task goal
  result      TEXT,                           -- Task result summary
  status      VARCHAR DEFAULT 'completed',    -- completed | failed | manual
  category    VARCHAR DEFAULT 'general',      -- general, web, email, file, browser, delegation
  tags        TEXT[] DEFAULT '{}',            -- Auto-extracted keywords
  importance  DECIMAL(3,2) DEFAULT 0.50,      -- 0.00 - 1.00
  metadata    JSONB DEFAULT '{}',             -- Additional context
  embedding   vector(1536),                   -- pgvector embedding (added via raw SQL)
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- Indices
CREATE INDEX idx_agent_memories_user_key ON agent_memories (user_key);
CREATE INDEX idx_agent_memories_user_key_created ON agent_memories (user_key, created_at);
CREATE INDEX idx_agent_memories_task_id ON agent_memories (task_id);

-- HNSW vector index for cosine similarity search
CREATE INDEX idx_agent_memories_embedding
ON agent_memories USING hnsw (embedding vector_cosine_ops)
WITH (m = 16, ef_construction = 64);
```

### Prisma Model (managed fields)

```prisma
model AgentMemory {
  id         String   @id @default(uuid())
  userKey    String   @map("user_key")
  taskId     String?  @map("task_id")
  content    String   @db.Text
  goal       String   @db.Text
  result     String?  @db.Text
  status     String   @default("completed")
  category   String   @default("general")
  tags       String[] @default([])
  importance Decimal  @default(0.5) @db.Decimal(3, 2)
  metadata   Json     @default("{}")
  createdAt  DateTime @default(now()) @map("created_at")
  updatedAt  DateTime @updatedAt @map("updated_at")
  // embedding vector(1536) managed via raw SQL
  @@index([userKey])
  @@index([userKey, createdAt])
  @@index([taskId])
  @@map("agent_memories")
}
```

**Note:** The `embedding` column is not in the Prisma model because Prisma 7 doesn't support pgvector types natively. It's added via raw SQL after `prisma db push` and queried via `prisma.$queryRawUnsafe()`.

---

## 12. Data Flow Diagrams

### Auto-Store Flow (Task Completion)

```
orchestrator.completeTask(result)
       │
       ├──► memoryManager.storeConversationMemory()   [Redis — existing]
       │
       └──► memoryManager.autoStoreMemory()           [pgvector — NEW]
               │
               ├── extractTags(goal, result)
               ├── detectCategory(steps)
               ├── computeImportance(status, steps, goal)
               │
               ▼
            memoryStore.storeMemory({
              userKey, taskId, content, goal, result,
              status, category, tags, importance
            })
               │
               ├── prisma.agentMemory.create(...)
               │
               └── embeddingService.embed(content)
                      │
                      ├── [success] → raw SQL UPDATE embedding
                      └── [failure] → log warning, continue (memory stored without embedding)
```

### Recall Flow (User Query)

```
User: "What flights did I search for?"
       │
       ▼
orchestrator.executeTask()
       │
       ├── memoryManager.loadRelevantMemories(goal, userKey)
       │      │
       │      ▼
       │   memoryStore.getRelevantContext(goal, userKey)
       │      │
       │      ├── embeddingService.embed(goal)
       │      ├── raw SQL: cosine similarity search (top 5)
       │      ├── compute hybrid scores (similarity + recency)
       │      └── return top 3 formatted
       │
       ▼
  buildContext() with relevantMemories injected into system prompt
       │
       ▼
  LLM sees memories in context → answers with specific details
  OR
  LLM calls memory/recall tool for more memories
```

---

## 13. Three Memory Systems

The agent uses three complementary memory layers, each serving a different temporal scope:

| Aspect | Redis Conversation Memory | Redis Task Chain Memory | pgvector Semantic Memory |
|--------|--------------------------|------------------------|-------------------------|
| **What** | Last 5 task summaries (flat text) | Up to 10 structured ChainEntry objects | All past tasks + manual memories |
| **Where** | Redis list (`dat:agent:memory:*`) | Redis hash + list (`dat:agent:chain:*`) | PostgreSQL + pgvector (`agent_memories`) |
| **TTL** | 24 hours | 24h (2h chain timeout between tasks) | Permanent (pruned at 500/user) |
| **Search** | Sequential (most recent) | Sequential (chronological within chain) | Semantic (cosine similarity) |
| **Injection** | Always in system prompt | Active chain entries in system prompt | Top 3 relevant, in system prompt |
| **Purpose** | "Send that" — immediate follow-ups | "Email **those** to my wife" — structured task sequences | "What did I search for last week?" |
| **Structure** | Flat text (goal + truncated result) | Structured (goal, status, toolsUsed, resultSummary, category) | Rich (content, tags, category, importance, embedding) |
| **Cost** | Free (Redis) | Free (Redis) | ~$0.001/month (embedding API) |
| **Latency** | <1ms | <1ms | ~200ms (embedding) + <10ms (pgvector) |

**All three are complementary, not redundant:**
- **Conversation Memory** handles the last 5 minutes (flat context for quick follow-ups)
- **Task Chain Memory** handles the last 2 hours (structured context with tool/result tracking for multi-step workflows)
- **Semantic RAG Memory** handles the last 5 months (permanent recall via vector search)

### Task Chain Memory (added Mar 2026)

Auto-links sequential user tasks within a 2-hour timeout. When a user sends "find apartments", then "email those to my wife", then "block my calendar to visit", the chain memory provides structured context about each prior step — including what tools were used, what the result was, and what the goal was.

**Redis keys:**
| Key | Type | TTL | Purpose |
|-----|------|-----|---------|
| `dat:agent:chain:{userKey}` | Hash | 24h | Chain tracker (chainId, lastTaskId, lastTaskAt, sequence) |
| `dat:agent:chain:ctx:{chainId}` | List | 24h | Chain entries (up to 10 JSON-encoded ChainEntry objects) |

**ChainEntry structure:**
```typescript
interface ChainEntry {
  taskId: string;
  sequence: number;
  goal: string;
  status: 'completed' | 'failed';
  resultSummary: string;
  toolsUsed: string[];
  category: string;
  timestamp: string;
}
```

**Security:** Chain entries are DLP-redacted before storage, cognitively scanned for injection patterns, and XML-envelope wrapped before injection into the system prompt.

---

## 14. Graceful Degradation

The system is designed to work even when components are unavailable:

| Scenario | Behavior |
|----------|----------|
| No OpenAI API key | Memories stored without embeddings. Recall falls back to `ILIKE` text search |
| OpenAI API down | Same as above. Auto-store continues; embedding retried never (fire-and-forget) |
| pgvector extension missing | AgentMemory table works but vector queries fail. Text search fallback |
| PostgreSQL down | Memory features fail gracefully. Agent continues without memory |
| User exceeds 500 memories | Oldest auto-pruned. Most important memories preserved longest |

### Fallback Search (No Embeddings)

When vector search is unavailable, `searchMemories()` falls back to:

```sql
SELECT * FROM agent_memories
WHERE user_key = $1
  AND (content ILIKE '%$2%' OR goal ILIKE '%$2%')
ORDER BY created_at DESC
LIMIT $3
```

This provides keyword-based recall instead of semantic recall — lower quality but functional.

---

## 15. Configuration Reference

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENAI_API_KEY` | (none) | OpenAI API key for embeddings + Whisper |
| `AGENT_EMBEDDING_MODEL` | `text-embedding-3-small` | Embedding model name |

### Constants (in `types/index.ts`)

| Constant | Value | Description |
|----------|-------|-------------|
| `MEMORY_EMBEDDING_DIMENSIONS` | 1536 | Vector dimensions |
| `MEMORY_TOP_K` | 5 | Candidates from vector search |
| `MEMORY_INJECT_COUNT` | 3 | Memories injected into prompt |
| `MEMORY_RECENCY_HALF_LIFE_DAYS` | 14 | Recency decay half-life |
| `MEMORY_SIMILARITY_WEIGHT` | 0.7 | Similarity weight in hybrid score |
| `MEMORY_RECENCY_WEIGHT` | 0.3 | Recency weight in hybrid score |
| `MEMORY_MAX_CONTENT_LENGTH` | 1000 | Max chars per memory content |
| `MEMORY_MAX_PER_USER` | 500 | Auto-prune oldest beyond this |

---

## 16. Deployment Guide

### Prerequisites

1. OpenAI API key (same one used for Whisper voice transcription)
2. VPS with Docker (existing setup)

### Step-by-Step

```bash
# 1. Switch postgres image to pgvector-enabled
# Edit docker-compose.yml: change postgres:16-alpine → pgvector/pgvector:pg16
# Commit and push

# 2. On VPS: pull and recreate postgres (data volume persists)
ssh root@<YOUR_VPS_IP>
cd /path/to/dat-platform && git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --force-recreate postgres
# Wait for postgres to be healthy
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec postgres pg_isready

# 3. Install pgvector extension
docker exec dat-postgres psql -U postgres -d dat_agent -c 'CREATE EXTENSION IF NOT EXISTS vector;'

# 4. Push Prisma schema (creates agent_memories table)
docker exec dat-agent-service npx prisma db push --url "postgresql://postgres:${POSTGRES_PASSWORD}@pgbouncer:6432/dat_agent"

# 5. Add vector column + HNSW index (raw SQL — Prisma can't manage pgvector types)
docker exec dat-postgres psql -U postgres -d dat_agent -c "
  ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS embedding vector(1536);
  CREATE INDEX IF NOT EXISTS idx_agent_memories_embedding
  ON agent_memories USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
"

# 6. Rebuild and restart dat-agent
docker compose -f docker-compose.yml -f docker-compose.prod.yml build dat-agent-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d dat-agent-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx

# 7. Verify
curl -s https://www.datops.ai/api/v1/agent/tools | python3 -m json.tool | grep memory
```

---

## 17. Key Files Reference

| File | Purpose |
|------|---------|
| `dat-agent/src/mcp-servers/memory.ts` | **NEW** — 4 memory tools (recall, remember, list, forget) |
| `dat-agent/src/services/embeddingService.ts` | **NEW** — OpenAI embedding API wrapper |
| `dat-agent/src/services/memoryStore.ts` | **NEW** — pgvector CRUD + hybrid search |
| `dat-agent/src/services/memoryManager.ts` | **MODIFIED** — auto-store, load memories, context injection |
| `dat-agent/src/services/orchestrator.ts` | **MODIFIED** — wire auto-store + memory loading |
| `dat-agent/src/services/toolRegistry.ts` | **MODIFIED** — register 8th MCP server |
| `dat-agent/src/services/mcpClient.ts` | **MODIFIED** — add memory execution case |
| `dat-agent/src/services/llmProvider.ts` | **MODIFIED** — add memory to XML fallback map |
| `dat-agent/src/types/index.ts` | **MODIFIED** — memory types + constants |
| `dat-agent/prisma/schema.prisma` | **MODIFIED** — AgentMemory model |
| `docker-compose.yml` | **MODIFIED** — postgres image, OPENAI_API_KEY |
| `docker-compose.prod.yml` | **MODIFIED** — same |
| `infrastructure/postgres/init.sql` | **MODIFIED** — pgvector extension |

---

## 18. Security Considerations

### User Isolation
- All memories are scoped by `userKey` (`user:{userId}` or `telegram:{chatId}`)
- Every query includes `WHERE user_key = $userKey` — no cross-user leakage
- The `forget` tool checks ownership before deletion

### Data Privacy
- Memories are stored in the same PostgreSQL database as tasks (same encryption at rest)
- Embeddings are generated via OpenAI API — task content is sent to OpenAI
- If privacy is a concern, embeddings can be disabled (set no `OPENAI_API_KEY`) — memories still stored as text, recall uses keyword search
- Future: local embedding model (`@xenova/transformers`) for zero-data-leaving scenarios

### Embedding API Security
- API key stored in `.env` (chmod 600), passed via Docker env vars
- Calls use `AbortSignal.timeout(15000)` to prevent hanging
- No user PII is stored in embeddings — embeddings are abstract number vectors
- However, the text sent to OpenAI for embedding *may contain PII* from task results

### Memory Pruning
- Max 500 memories per user to prevent storage abuse
- Oldest memories pruned first (preserving most recent and most important)
- No automatic expiry — users must explicitly `forget` or rely on pruning

---

## 19. Performance & Scaling

### Current Scale (Personal Assistant)

| Metric | Expected | Capacity |
|--------|----------|----------|
| Memories per user | 5-20/day | 500 max (auto-prune) |
| Embedding API calls | <100/day | Unlimited (API rate limit: 3,000/min) |
| Vector search latency | <10ms | HNSW handles 100K+ vectors efficiently |
| Storage per memory | ~2KB text + 6KB vector | ~8KB average |
| Storage per user (500 memories) | ~4MB | Well within PostgreSQL capacity |

### Scaling Considerations

| Scale | Architecture |
|-------|-------------|
| 1-10 users | Current design works perfectly |
| 10-100 users | Add connection pool tuning, consider embedding batch queue |
| 100-1,000 users | Separate embedding worker (Redis queue → async processing) |
| 1,000+ users | Dedicated vector database (Pinecone, Qdrant, Weaviate) |

### HNSW Index Parameters

| Parameter | Value | Meaning |
|-----------|-------|---------|
| `m` | 16 | Max connections per node (higher = more accurate, more memory) |
| `ef_construction` | 64 | Build-time search breadth (higher = better index, slower build) |
| Distance | `vector_cosine_ops` | Cosine similarity (normalized, direction-based) |

---

## 20. Future Enhancements

### Phase 2: Smart Memory Features
- **Memory summarization**: When memories are similar, auto-merge into summary ("You've searched for Dublin apartments 3 times, here's what you found...")
- **Importance decay**: Memories that haven't been recalled in 90 days get reduced importance
- **Proactive recall**: Agent checks memories *before* starting a task — "Last time you searched for flights, Ryanair was cheapest. Want me to check Ryanair first?"

### Phase 3: Local Embeddings
- Replace OpenAI API with `@xenova/transformers` (ONNX-based, runs in Node.js)
- Zero data leaving the server — important for enterprise privacy
- Trade-off: lower quality (384 dims vs 1536), larger Docker image (+200MB)

### Phase 4: Multi-Modal Memory
- Store screenshots as memories (browser MCP already captures JPEG)
- Image embeddings for visual recall ("Show me that chart I saw last week")
- PDF/document indexing

### Phase 5: Memory Sharing
- Shared team memories (organization-scoped)
- "Everyone on the team should know that our sprint ends Friday"
- Permission model: private (default) vs team-shared
