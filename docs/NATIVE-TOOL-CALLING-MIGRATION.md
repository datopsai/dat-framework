# Native Tool Calling Migration — Detailed Analysis

**Version**: 1.0.0 | **Date**: 2026-03-01 | **Status**: Implementation

## Executive Summary

The DAT agent currently uses **text-based ReAct parsing** — a 2023-era approach where the LLM outputs `Thought:/Action:/Action Input:` as free text, parsed via regex. Every major LLM provider (Anthropic, OpenAI, Google) now offers **native tool calling** that is more reliable, more capable, and eliminates entire categories of bugs.

This document explains the gap, the migration strategy, and the expected improvements.

---

## The Problem: Text-Based ReAct Parsing

### How It Works Today

The agent embeds tool descriptions as text in the system prompt:

```
## Available Tools

### web/web_search
Description: Search the web using DuckDuckGo or Brave Search API
Risk Level: medium
Parameters:
  - query: The search query string
  - maxResults: Maximum results to return

## Response Format

To use a tool:
Thought: [your reasoning about what to do next]
Action: [server_name/tool_name]
Action Input: {"query": "apartments in Columbus OH", "maxResults": 10}

To give your final answer:
Thought: [your reasoning]
Answer: [your complete response to the user]
```

The LLM outputs free text. A regex parser (`llmProvider.ts:parseResponse()`) extracts the action name and JSON arguments:

```typescript
const actionMatch = lines.match(/Action:\s*(\S+)/i);
const actionInputStart = lines.match(/Action Input:\s*/i);
// ... balanced brace extraction for JSON ...
```

### Why This Is Problematic

**1. Parsing fragility (283 lines of workarounds)**

The parser has accumulated workarounds for every failure mode:
- Backtick-wrapped tool names: `` `delegation/delegate_task` `` → strip backticks
- XML format fallback: Some models output `<function_calls>` XML instead of text
- "None" actions: LLMs output `Action: None` when stuck → treated as non-action
- Duplicated names: `web_search/web_search` instead of `web/web_search` → resolution logic
- Template placeholders: `Action: [server_name/tool_name]` copied from prompt → filter
- Unbalanced JSON: Multi-line JSON with nested braces → custom brace-counting parser

Each workaround fixes one symptom but adds complexity. The file is 283 lines of regex and edge-case handling.

**2. No parallel tool execution**

Claude and OpenAI can return multiple tool calls in a single response. For example, when asked "search for apartments and also check my email":

```json
{
  "content": [
    { "type": "tool_use", "name": "search_apartments", "input": {...} },
    { "type": "tool_use", "name": "check_inbox", "input": {...} }
  ]
}
```

Text-based parsing can only extract one `Action:` per response, forcing sequential execution that wastes iterations and increases latency.

**3. No vision support**

The `screenshot_page` tool returns screenshots as text:

```typescript
return { success: true, output: `data:image/jpeg;base64,${base64Data}` };
```

The LLM receives this as a text string — it cannot SEE the image. With native tool calling, Anthropic supports image content blocks in tool results:

```json
{
  "type": "tool_result",
  "content": [
    { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": "..." } },
    { "type": "text", "text": "Screenshot of datops.ai homepage" }
  ]
}
```

This enables the LLM to visually inspect pages, read rendered text, identify UI elements, and describe what it sees — critical for browser automation tasks.

**4. Wasted prompt tokens**

~20 lines of "Response Format" instructions teach the LLM a text format it already knows natively. With native tool calling, the LLM uses its built-in understanding of tool schemas — no format instructions needed. This saves ~500 tokens per request (multiplied by every iteration of every task).

**5. JSON argument reliability**

Text-based parsing requires the LLM to emit valid JSON as free text. Smaller models (Gemini flash-lite, Haiku) frequently produce:
- Trailing commas in JSON objects
- Single quotes instead of double quotes
- Unescaped characters in string values
- Comments inside JSON blocks

Native tool calling validates arguments against the JSON Schema at the API level, returning structured objects.

---

## The Solution: Native Tool Calling

### Anthropic Claude — Tool Use

Request includes `tools` array with JSON Schema definitions:

```json
{
  "model": "claude-haiku-4-5-20251001",
  "tools": [
    {
      "name": "web_search",
      "description": "Search the web",
      "input_schema": { "type": "object", "properties": { "query": { "type": "string" } } }
    }
  ],
  "messages": [{ "role": "user", "content": "Search for apartments in Columbus OH" }]
}
```

Response returns structured content blocks:

```json
{
  "stop_reason": "tool_use",
  "content": [
    { "type": "text", "text": "I'll search for apartments in Columbus OH." },
    { "type": "tool_use", "id": "toolu_01A...", "name": "web_search", "input": { "query": "apartments Columbus OH" } }
  ]
}
```

Tool results sent back as user message with `tool_result` blocks:

```json
{
  "role": "user",
  "content": [{
    "type": "tool_result",
    "tool_use_id": "toolu_01A...",
    "content": [
      { "type": "text", "text": "Found 15 apartments..." },
      { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": "..." } }
    ]
  }]
}
```

### OpenAI — Function Calling

Request includes `tools` array with `function` type:

```json
{
  "model": "gpt-4o",
  "tools": [{ "type": "function", "function": { "name": "web_search", "parameters": { ... } } }],
  "messages": [...]
}
```

Response returns `tool_calls` array:

```json
{
  "choices": [{
    "finish_reason": "tool_calls",
    "message": {
      "tool_calls": [{
        "id": "call_abc123",
        "function": { "name": "web_search", "arguments": "{\"query\": \"apartments\"}" }
      }]
    }
  }]
}
```

Tool results sent as separate `role: "tool"` messages:

```json
{ "role": "tool", "tool_call_id": "call_abc123", "content": "Found 15 apartments..." }
```

### Google Gemini — Function Calling

Request includes `tools` with `functionDeclarations`:

```json
{
  "tools": [{ "functionDeclarations": [{ "name": "web_search", "parameters": { ... } }] }],
  "contents": [...]
}
```

Response returns `functionCall` parts:

```json
{
  "candidates": [{
    "content": {
      "parts": [{ "functionCall": { "name": "web_search", "args": { "query": "apartments" } } }]
    }
  }]
}
```

Tool results sent as `functionResponse` parts in user turns.

---

## Architecture Comparison

### Before (Text-Based ReAct)

```
User Message
    ↓
[System Prompt with ~40 tool descriptions as text + Response Format instructions]
    ↓
LLM outputs free text: "Thought: ... Action: web/web_search Action Input: {...}"
    ↓
Regex parser (283 lines, 15+ workarounds) → ParsedLLMResponse
    ↓
Tool execution → text observation injected into next message
    ↓
Repeat until "Answer:" parsed
```

### After (Native Tool Calling)

```
User Message
    ↓
[System Prompt (no format instructions) + tools[] array with JSON Schema]
    ↓
LLM returns structured content blocks: [{type: "tool_use", name, input}]
    ↓
Direct mapping (10 lines) → ParsedLLMResponse
    ↓
Tool execution → tool_result message with content blocks (text + images)
    ↓
Repeat until stop_reason === 'end_turn'
```

---

## BYOK Impact

With Bring Your Own Key, users can use any of the 3 providers. Each adapter translates between DAT's provider-agnostic `LLMToolDefinition` format and the provider-specific API:

| Feature | Anthropic | OpenAI | Gemini |
|---------|-----------|--------|--------|
| Tool definitions | `input_schema` | `parameters` | `functionDeclarations` |
| Tool response format | Content blocks array | `tool_calls` array | `functionCall` parts |
| Tool result format | `tool_result` in user msg | `role: "tool"` msg | `functionResponse` part |
| Parallel tool calls | ✅ Multiple `tool_use` blocks | ✅ Multiple `tool_calls` | ✅ Multiple `functionCall` |
| Images in results | ✅ `type: "image"` block | ❌ Text only | ❌ Text only |
| Prompt caching on tools | ✅ `cache_control` | ❌ | ❌ |
| JSON validation | ✅ Schema-validated | ✅ Schema-validated | ✅ Schema-validated |

---

## Migration Strategy: Text Fallback

**Critical**: Gemini `gemini-2.5-flash-lite` (the default platform provider on free tier) may not reliably follow `functionDeclarations` for complex schemas. The text-based ReAct parser is **kept intact** as a fallback (`parseTextResponse()`) and used when:

1. `toolCalls` is empty AND `stopReason` is not a terminal state
2. Any response where the provider returns plain text despite receiving tool definitions

This ensures **zero regression** for existing Gemini users while unlocking native capabilities for Anthropic and OpenAI BYOK users.

---

## Expected Improvements

| Metric | Before | After |
|--------|--------|-------|
| Parse reliability | ~92% (regex failures on 8% of responses) | ~99.9% (structured JSON) |
| Parse code complexity | 283 lines, 15+ workarounds | ~30 lines native + 283 lines fallback |
| Prompt token overhead | ~500 tokens/request for format instructions | 0 (native tool calling) |
| Vision capability | None (screenshots as text) | Full (Anthropic) |
| Parallel tool calls | Not possible | Supported ✅ (parallel delegation dispatch — `parseNativeResponse()` returns all tool calls, orchestrator dispatches multiple `delegate_task` calls concurrently) |
| JSON argument validity | Depends on LLM text output | Schema-validated by API |
| Prompt caching scope | System prompt only | System + tool definitions (Anthropic) |

---

## Files Modified

| File | Lines Changed | Purpose |
|------|--------------|---------|
| `types/index.ts` | ~50 added | New interfaces: LLMToolDefinition, LLMContentBlock, LLMToolCall |
| `llmProviders/anthropic.ts` | ~100 rewritten | Native tool_use API integration |
| `llmProviders/openai.ts` | ~80 rewritten | Native function calling integration |
| `llmProviders/gemini.ts` | ~80 rewritten | Native function calling integration |
| `llmProvider.ts` | ~30 added | Native-first parseResponse() + text fallback |
| `toolRegistry.ts` | ~20 added | buildToolDefinitions() method |
| `memoryManager.ts` | ~10 modified | Conditional Response Format removal |
| `orchestrator.ts` | ~40 modified | Tool defs in generate(), tool_result messages |
| `browser.ts` | ~10 modified | Structured image data in screenshot result |

---

## Risk Assessment

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Gemini flash-lite ignores tool definitions | Medium | Text fallback parser preserved intact |
| OpenAI function calling argument parsing | Low | try/catch on JSON.parse with raw fallback |
| Tool name collision (bare names) | Low | KNOWN_SERVERS mapping + serverName on definitions |
| Vision content blocks rejected by API | Low | Only sent for Anthropic; text-only for others |
| Prompt cache invalidation | None | Tools cached separately from system prompt |

---

## References

- [Anthropic Tool Use Documentation](https://docs.anthropic.com/en/docs/build-with-claude/tool-use/overview)
- [OpenAI Function Calling Documentation](https://platform.openai.com/docs/guides/function-calling)
- [Google Gemini Function Calling](https://ai.google.dev/gemini-api/docs/function-calling)
- Internal: `docs/DATAgentAI.md` (agent architecture), `docs/SKILL-WRAPPED-MCP.md` (compound skills)
