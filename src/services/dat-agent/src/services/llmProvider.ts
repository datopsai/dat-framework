// ============================================================================
// LLM Provider — Provider-agnostic wrapper + ReAct response parser
// Supports BYOK via withConfig() — creates per-task provider instances
// ============================================================================

import { LLMMessage, LLMGenerateResult, ParsedLLMResponse, LLMProviderAdapter, LLMProviderConfig, LLMProviderType, LLMToolDefinition } from '../types';
import { createLLMProvider, createDefaultProvider, getDefaultProviderType, getDefaultModelName } from './llmProviders';
import { logger } from '../index';

/** Maps bare tool names to their server prefix (e.g. "web_search" → "web"). */
// Also used to validate server names — if a parsed server isn't a known value, it's a hallucination
export const KNOWN_SERVERS: Record<string, string> = {
  web_search: 'web', fetch_url: 'web',
  browse_url: 'browser', screenshot_page: 'browser', extract_data: 'browser',
  get_page_info: 'browser', click_element: 'browser', fill_form: 'browser',
  http_get: 'http', http_request: 'http',
  send_email: 'email', read_inbox: 'email',
  read_file: 'filesystem', list_directory: 'filesystem', search_files: 'filesystem',
  execute_command: 'shell',
  list_messages: 'email', read_message: 'email', send_message: 'email',
  search_messages: 'email', list_folders: 'email', get_profile: 'email',
  connection_status: 'email',
  recall: 'memory', remember: 'memory', list_memories: 'memory', forget: 'memory',
  discover_agents: 'delegation', delegate_task: 'delegation', check_delegation: 'delegation',
  browse_marketplace: 'delegation', get_agent_profile: 'delegation', register_service: 'delegation',
  negotiate_task: 'delegation', check_negotiation: 'delegation',
  respond_to_offer: 'delegation', delegate_with_agreement: 'delegation',
  check_balance: 'delegation', list_payments: 'delegation',
  // Compound skills
  search_apartments: 'skills', search_flights: 'skills', search_products: 'skills',
  send_formatted_email: 'skills', search_restaurants: 'skills', schedule_event: 'skills',
  summarize_webpage: 'skills', track_price: 'skills', get_weather: 'skills', analyze_stocks: 'skills', analyze_chart: 'skills', compare_options: 'skills',
  research_topic: 'skills', check_inbox: 'skills',
  // Phase 2 skills
  ingest_document: 'skills', query_documents: 'skills', draft_message: 'skills',
  prepare_meeting_summary: 'skills', organize_event: 'skills',
  // Phase 2 full upgrades
  search_hotels: 'skills', find_free_slots: 'skills',
  triage_inbox: 'skills', watch_price: 'skills', plan_meals: 'skills',
  // Image generation + social media skills
  generate_image: 'skills', draft_social_post: 'skills', analyze_social_trend: 'skills',
  // Personal productivity skills
  track_expense: 'skills', create_todo: 'skills', summarize_contacts: 'skills',
  // Verifiable Credentials
  list_credentials: 'credentials', verify_credential: 'credentials',
  request_credential: 'credentials', present_credential: 'credentials',
  // Skill Builder (dynamic skill management)
  build_skill: 'skillBuilder', test_skill: 'skillBuilder',
  list_dynamic_skills: 'skillBuilder', remove_skill: 'skillBuilder',
};

/**
 * Registry of actual external Connected App server names (e.g. "dat-desktop", "email-microsoft").
 * Populated per-task by the orchestrator so the parser doesn't remap them to built-in servers.
 */
const registeredExternalNames: Set<string> = new Set();

/** Update the set of registered external server names. Called by the orchestrator per-task. */
export function setRegisteredExternalNames(names: string[]): void {
  registeredExternalNames.clear();
  for (const n of names) registeredExternalNames.add(n);
}

/**
 * Models where native functionDeclarations should be limited to built-in tools only.
 * These lightweight models get overwhelmed by 100+ tool schemas ("schema shock").
 * Full-capability models (Gemini Pro, GPT-4o, Claude Sonnet/Opus) handle large schemas fine.
 */
const LIGHTWEIGHT_MODEL_PATTERNS = [
  /flash-lite/i,      // gemini-2.5-flash-lite, gemini-2.0-flash-lite
  /flash-8b/i,        // gemini-1.5-flash-8b
  /gpt-4o-mini/i,     // gpt-4o-mini
  /haiku/i,           // claude-haiku-4-5, claude-3-haiku
];

/** Check if a model is lightweight and should receive reduced tool definitions. */
export function isLightweightModel(modelName: string): boolean {
  return LIGHTWEIGHT_MODEL_PATTERNS.some(p => p.test(modelName));
}

// ============================================================================
// Gemini tool_code Parsing Helpers
// Gemini 2.5 (especially flash-lite) sometimes ignores native function calling
// and outputs Python-style "tool_code print(default_api.tool_name(key='''value'''))"
// text instead. These helpers robustly parse that format, handling nested parens
// and triple-quoted strings (essential for build_skill's JSON definitions).
// ============================================================================

/**
 * Extract content between balanced parentheses, starting after an opening paren.
 * Handles nested parens, single/double/triple-quoted strings.
 */
function extractBalancedParenContent(text: string, startIdx: number): string {
  let depth = 1;
  let i = startIdx;
  let inTripleSingle = false;
  let inTripleDouble = false;
  let inSingle = false;
  let inDouble = false;

  while (i < text.length && depth > 0) {
    // Check triple quotes first (3-char lookahead)
    if (i + 2 <= text.length) {
      const three = text.slice(i, i + 3);
      if (three === "'''" && !inDouble && !inTripleDouble && !inSingle) {
        inTripleSingle = !inTripleSingle;
        i += 3;
        continue;
      }
      if (three === '"""' && !inSingle && !inTripleSingle && !inDouble) {
        inTripleDouble = !inTripleDouble;
        i += 3;
        continue;
      }
    }

    // Inside triple quotes — skip everything
    if (inTripleSingle || inTripleDouble) {
      i++;
      continue;
    }

    const ch = text[i];
    // Handle regular quotes
    if (ch === "'" && !inDouble) { inSingle = !inSingle; }
    else if (ch === '"' && !inSingle) { inDouble = !inDouble; }
    else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) break;
      }
    }

    i++;
  }

  return text.slice(startIdx, i);
}

/**
 * Parse Python-style keyword arguments: key='value', key="value", key='''triple'''.
 * Triple-quoted strings can contain quotes, parens, and newlines.
 * String values that look like JSON are auto-parsed into objects/arrays.
 */
function parsePythonKwargs(raw: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  let i = 0;

  while (i < raw.length) {
    // Skip whitespace and commas
    while (i < raw.length && /[\s,]/.test(raw[i])) i++;
    if (i >= raw.length) break;

    // Match key name
    const keyMatch = raw.slice(i).match(/^(\w+)\s*=\s*/);
    if (!keyMatch) { i++; continue; }
    const key = keyMatch[1];
    i += keyMatch[0].length;

    let value: string;

    // Determine quote type (if any)
    let quoteChar: string | null = null;
    if (raw.slice(i, i + 3) === "'''" || raw.slice(i, i + 3) === '"""') {
      quoteChar = raw.slice(i, i + 3);
      i += 3;
    } else if (raw[i] === "'" || raw[i] === '"') {
      quoteChar = raw[i];
      i += 1;
    }

    // Check if value starts with { or [ (JSON object/array).
    // Use balanced brace matching which correctly handles unescaped quotes
    // inside JSON strings (e.g., JavaScript code with single quotes inside
    // a JSON "code" field that is itself inside a single-quoted Python kwarg).
    if (raw[i] === '{' || raw[i] === '[') {
      const openChar = raw[i];
      const closeChar = openChar === '{' ? '}' : ']';
      let depth = 0;
      let j = i;
      let inJsonStr = false;

      while (j < raw.length) {
        const ch = raw[j];
        if (inJsonStr) {
          // Inside a JSON double-quoted string — skip escapes, wait for closing "
          if (ch === '\\') { j += 2; continue; }
          if (ch === '"') inJsonStr = false;
        } else {
          if (ch === '"') inJsonStr = true;
          else if (ch === '{' || ch === '[') depth++;
          else if (ch === '}' || ch === ']') {
            depth--;
            if (depth === 0) { j++; break; }
          }
        }
        j++;
      }
      value = raw.slice(i, j);
      i = j;
      // Skip closing quote(s) if present
      if (quoteChar && raw.slice(i, i + quoteChar.length) === quoteChar) {
        i += quoteChar.length;
      }
    }
    // Triple-quoted string (no JSON structure) — find matching triple quote
    else if (quoteChar && quoteChar.length === 3) {
      const end = raw.indexOf(quoteChar, i);
      value = end >= 0 ? raw.slice(i, end) : raw.slice(i);
      i = end >= 0 ? end + 3 : raw.length;
    }
    // Single/double quoted string (no JSON structure) — escape-aware scan
    else if (quoteChar) {
      let end = i;
      while (end < raw.length) {
        if (raw[end] === '\\') { end += 2; continue; }
        if (raw[end] === quoteChar) break;
        end++;
      }
      value = raw.slice(i, end);
      i = end < raw.length ? end + 1 : raw.length;
    }
    // Unquoted value (until comma, whitespace, or end)
    else {
      const valMatch = raw.slice(i).match(/^([^,\s]+)/);
      value = valMatch ? valMatch[1] : '';
      i += value.length;
    }

    // Try to parse as JSON (for objects, arrays, numbers, booleans).
    // LLM-generated JSON often contains invalid escape sequences in code fields
    // (e.g., \d, \w, \s for regex patterns — valid in JS but not in JSON).
    // Strategy: try strict parse → lenient parse (fix escapes) → raw string fallback.
    try {
      args[key] = JSON.parse(value);
    } catch {
      // Attempt lenient parse: fix invalid JSON escape sequences.
      // JSON only allows: \" \\ \/ \b \f \n \r \t \uXXXX
      // LLMs write regex escapes: \d \w \s \D \W \S \B \p etc. — invalid in JSON.
      // Fix: double-escape invalid sequences so they survive JSON.parse.
      try {
        const fixed = value.replace(/\\([^"\\/bfnrtu])/g, '\\\\$1');
        args[key] = JSON.parse(fixed);
      } catch {
        args[key] = value;
      }
    }
  }

  return args;
}

export class LLMProvider {
  private adapter: LLMProviderAdapter;
  /** Provider type for model-aware behavior (tool limiting, response parsing). */
  readonly providerType: LLMProviderType;
  /** Model name for fine-grained behavior (lightweight model detection). */
  readonly modelName: string;

  constructor(adapter?: LLMProviderAdapter, providerType?: LLMProviderType, modelName?: string) {
    this.adapter = adapter || createDefaultProvider();
    this.providerType = providerType || getDefaultProviderType();
    this.modelName = modelName || getDefaultModelName();
  }

  /**
   * Create a new LLMProvider instance with a different adapter config.
   * Does NOT mutate this instance — returns a new one for per-task usage.
   */
  withConfig(config: LLMProviderConfig): LLMProvider {
    return new LLMProvider(createLLMProvider(config), config.provider, config.model);
  }

  /**
   * Call the LLM API via the current adapter.
   * When tools are provided, they're passed to the adapter for native tool calling.
   */
  async generate(messages: LLMMessage[], maxTokens: number = 4096, tools?: LLMToolDefinition[]): Promise<LLMGenerateResult> {
    return this.adapter.generate(messages, maxTokens, tools);
  }

  // ========================================================================
  // Native-First Response Parsing
  // ========================================================================

  /**
   * Parse LLM response — native tool calls first, text ReAct fallback second.
   *
   * Path 1: Native tool calls (preferred) — llmResult.toolCalls populated by adapter
   * Path 2: No tool calls, terminal stop reason — final answer
   * Path 3: Text fallback — Gemini flash-lite may ignore tools and output text ReAct
   */
  parseNativeResponse(llmResult: LLMGenerateResult, toolDefinitions?: LLMToolDefinition[]): ParsedLLMResponse {
    // Path 1: Native tool calls (structured, reliable)
    if (llmResult.toolCalls?.length) {
      // Resolve ALL tool calls — supports parallel delegation dispatch
      const resolvedCalls = llmResult.toolCalls.map(tc => {
        let server = 'unknown';
        let toolName = tc.name;  // Default to the name the LLM used

        // Resolve server name from tool definitions first (authoritative).
        // Tool names may be prefixed for deduplication (e.g., "dat_desktop__read_file").
        if (toolDefinitions) {
          const def = toolDefinitions.find(d => d.name === tc.name);
          if (def) {
            server = def.serverName;
            const dblUnderscoreIdx = tc.name.indexOf('__');
            if (dblUnderscoreIdx > 0) {
              toolName = tc.name.slice(dblUnderscoreIdx + 2);
            }
          } else {
            // Fallback: Gemini may call bare tool name (e.g., "system_info") when the
            // definition was prefixed (e.g., "dat_desktop__system_info"). Match by suffix.
            const suffixDef = toolDefinitions.find(d => d.name.endsWith('__' + tc.name));
            if (suffixDef) {
              server = suffixDef.serverName;
              toolName = tc.name;
            }
          }
        }

        // Fallback: KNOWN_SERVERS map (bare tool names only)
        if (server === 'unknown' && KNOWN_SERVERS[tc.name]) {
          server = KNOWN_SERVERS[tc.name];
        }

        // Fallback: check external server names
        if (server === 'unknown') {
          const parts = tc.name.split('/');
          if (parts.length > 1) {
            const candidate = parts[0].replace(/_/g, '-');
            if (this.isExternalServerName(candidate) || this.isValidServer(candidate)) {
              server = candidate;
              toolName = parts.slice(1).join('/');
            }
          }
        }

        // Fallback: dynamic skill name resolution
        // LLMs may hallucinate names like "call_dynamic_skill", "dynamicSkill:name/name",
        // or use the internal server key from the system prompt. Search tool definitions
        // for any dynamic skill (serverName starts with "dynamicSkill:") and match.
        if (server === 'unknown' && toolDefinitions) {
          // Strategy 1: LLM used "dynamicSkill:name" or "dynamicSkill:name/name" format
          const dynamicPrefix = 'dynamicSkill:';
          if (tc.name.startsWith(dynamicPrefix)) {
            const stripped = tc.name.slice(dynamicPrefix.length).split('/')[0];
            const def = toolDefinitions.find(d =>
              d.serverName.startsWith(dynamicPrefix) && d.name === stripped
            );
            if (def) {
              server = def.serverName;
              toolName = stripped;
            }
          }

          // Strategy 2: LLM hallucinated a generic name (e.g., "call_dynamic_skill").
          // If there's exactly one dynamic skill registered, route to it.
          if (server === 'unknown') {
            const dynamicDefs = toolDefinitions.filter(d => d.serverName.startsWith(dynamicPrefix));
            if (dynamicDefs.length === 1) {
              logger.info('Routing hallucinated tool name to sole dynamic skill', {
                hallucinated: tc.name,
                actual: dynamicDefs[0].name,
              });
              server = dynamicDefs[0].serverName;
              toolName = dynamicDefs[0].name;
            }
          }
        }

        if (server === 'unknown') {
          logger.warn('Native tool call with unknown server', { tool: tc.name, id: tc.id });
        }

        return { server, tool: toolName, args: tc.arguments, toolCallId: tc.id };
      });

      logger.info('Native tool call(s) parsed', {
        count: resolvedCalls.length,
        tools: resolvedCalls.map(c => `${c.server}/${c.tool}`),
        ids: resolvedCalls.map(c => c.toolCallId),
      });

      return {
        thought: llmResult.content || `Using ${resolvedCalls.map(c => c.tool).join(', ')}`,
        action: resolvedCalls[0],
        // Parallel calls: only set when LLM returns 2+ tool_use blocks
        actions: resolvedCalls.length > 1 ? resolvedCalls : undefined,
        isComplete: false,
      };
    }

    // Path 2: No tool calls — check if it's a final answer
    if (llmResult.stopReason === 'end_turn' || llmResult.stopReason === 'stop') {
      const content = llmResult.content || '';

      // Guard: Gemini sometimes ignores functionDeclarations and outputs
      // text-based tool calls with finishReason: STOP.
      // Pattern 1: "Action: default_api.web_search" (flash-lite)
      // Pattern 2: "tool_code print(default_api.execute_command(...))" (Gemini 2.5)
      if (content.match(/Action:\s*\S+/i) && !content.match(/Action:\s*(none|wait|\.{2,}|…)/i)) {
        logger.info('Detected text-based tool call in end_turn response, routing to text parser', {
          contentLength: content.length,
          stopReason: llmResult.stopReason,
        });
        return this.parseTextResponse(content);
      }

      // Guard: Gemini 2.5 outputs "tool_code print(default_api.tool_name(arg='val'))"
      // instead of using native function calling. Convert to a proper tool call.
      // Uses balanced-paren parser + triple-quote-aware kwargs to handle nested JSON
      // in build_skill definitions without truncation.
      const toolCodeNameMatch = content.match(/tool_code\s+(?:print\s*\(\s*)?(?:default_api|functions)\.(\w+)\s*\(/i);
      if (toolCodeNameMatch) {
        const toolName = toolCodeNameMatch[1];
        const argsStart = (toolCodeNameMatch.index || 0) + toolCodeNameMatch[0].length;
        const rawArgs = extractBalancedParenContent(content, argsStart);
        logger.info('Detected Gemini tool_code pattern, converting to tool call', {
          toolName,
          rawArgsLength: rawArgs.length,
          rawArgsPreview: rawArgs.slice(0, 200),
        });

        const args = parsePythonKwargs(rawArgs);

        const server = KNOWN_SERVERS[toolName] || 'unknown';
        if (server !== 'unknown') {
          return {
            thought: '',
            action: { server, tool: toolName, args },
            isComplete: false,
          };
        }
        // If tool not recognized, fall through to answer processing
      }

      // Clean answer: strip internal reasoning markers that leak into the response.
      // Models (especially Gemini flash-lite) often include meta-reasoning like:
      //   "Thought: The user is asking..."     (explicit Thought: prefix)
      //   "The user wants to combine..."       (3rd-person meta-reasoning, no prefix)
      //   "I will ask clarifying questions..."  (1st-person planning)
      let answer = content;
      let thought = '';

      // Detect meta-reasoning: starts with "Thought" (with or without colon) OR 3rd-person/planning patterns
      const hasThoughtPrefix = /^Thought\b:?\s/i.test(answer);
      const hasMetaReasoning = /^(The user\b|I (will|need to|should|have to|can|must)|To (help|answer|address|assist|respond)|Let me (think|check|look|analyze)|It seems)/im.test(answer);

      if (hasThoughtPrefix || hasMetaReasoning) {
        // Case 1: Has explicit "Answer:" marker — use everything after it
        const answerMarkerMatch = answer.match(/\nAnswer:\s*/i);
        if (answerMarkerMatch?.index !== undefined) {
          thought = answer.slice(0, answerMarkerMatch.index).replace(/^Thought\b:?\s*/i, '').trim();
          answer = answer.slice(answerMarkerMatch.index + answerMarkerMatch[0].length).trim();
        } else {
          // Case 2: No "Answer:" marker — find the boundary between meta-reasoning and answer.
          // Strategy: scan line-by-line, find where meta-reasoning ends and user-facing content begins.
          // Meta-reasoning lines: start with "The user", "I will/need/should", "To help", "Let me",
          //   "If they", "This is", or continuation of those thoughts.
          // User-facing lines: questions, formatted content, greetings, actionable info.
          const lines = answer.split('\n');
          let splitIdx = -1;

          for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (!trimmed) continue; // Skip blank lines

            // Check if this line looks like meta-reasoning
            const isMeta = /^(Thought\b:?\s*|The user |I (will|need to|should|have to|can|must) |To (help|answer|address|assist|respond) |Let me |If (they|the user|this) |This (is|means|indicates|seems) |However,? I |Since |Based on |Looking at |From (the|my) |It seems |Let's re-?evaluate|\* |Given )/i.test(trimmed);

            if (!isMeta && i > 0) {
              // Found a non-meta line after at least one meta line — this is the split point
              splitIdx = answer.indexOf(lines[i]);
              break;
            }
          }

          if (splitIdx > 0 && answer.slice(splitIdx).trim().length > 20) {
            thought = answer.slice(0, splitIdx).replace(/^Thought\b:?\s*/i, '').trim();
            answer = answer.slice(splitIdx).trim();
          } else if (hasThoughtPrefix) {
            // Fallback for Thought: prefix: strip first line
            const firstNl = answer.indexOf('\n');
            if (firstNl > 0 && answer.slice(firstNl + 1).trim().length > 50) {
              thought = answer.slice(0, firstNl).replace(/^Thought\b:?\s*/i, '').trim();
              answer = answer.slice(firstNl + 1).trim();
            } else {
              thought = answer.replace(/^Thought\b:?\s*/i, '').trim();
              answer = thought;
            }
          }
          // If hasMetaReasoning but couldn't split, keep full content (better than losing data)
        }

        if (thought) {
          logger.info('Stripped meta-reasoning from response', {
            thoughtLength: thought.length,
            answerLength: answer.length,
            hadThoughtPrefix: hasThoughtPrefix,
          });
        }
      } else {
        // No meta-reasoning — strip standalone "Answer:" prefix if present
        answer = answer.replace(/^Answer:\s*/i, '').trim();
      }

      // Strip leaked ReAct format markers: "Action: None.", "Action: none", "Action Input: {}"
      // Gemini flash-lite outputs these even when not using tools.
      answer = answer.replace(/^Action:\s*(none|wait)\.?\s*/gim, '').trim();
      answer = answer.replace(/^Action Input:\s*\{?\}?\s*/gim, '').trim();

      // Strip fabricated tool code that LLMs (especially Gemini) leak into responses.
      // Patterns: "tool_code print(default_api.xyz(...))", "tool_code default_api.xyz(...)"
      // These are not real code — the LLM invents them to describe what it did.
      answer = answer.replace(/\n*tool_code\s+(?:print\()?default_api\.\w+\([^)]*\)\)?/gi, '').trim();
      // Also strip standalone "default_api.xyz(...)" or "functions.xyz(...)" lines
      answer = answer.replace(/\n*(?:default_api|functions)\.\w+\([^)]*\)\s*/gi, '').trim();
      // Strip bare Gemini artifacts: "call print()", "print()", "call xyz()"
      answer = answer.replace(/^\s*(?:call\s+)?print\(\)\s*$/gim, '').trim();

      // If stripping artifacts left an empty answer, treat as non-answer (force retry)
      if (!answer) {
        logger.info('Answer empty after stripping artifacts, treating as incomplete', {
          originalLength: (llmResult.content || '').length,
        });
        return { thought: llmResult.content || '', isComplete: false };
      }

      return {
        thought,
        answer,
        isComplete: true,
      };
    }

    // Path 3: Text fallback — response has content but no tool calls and no terminal stop
    // This handles Gemini flash-lite which may ignore functionDeclarations and output text ReAct
    if (llmResult.content) {
      logger.info('Falling back to text-based ReAct parsing', {
        stopReason: llmResult.stopReason,
        contentLength: llmResult.content.length,
      });
      return this.parseTextResponse(llmResult.content);
    }

    // Empty response — parse failure
    return {
      thought: '',
      isComplete: false,
    };
  }

  // ========================================================================
  // Text-Based ReAct Parser (Fallback — Gemini flash-lite, edge cases)
  // ========================================================================

  /**
   * Parse the LLM's text-based ReAct response.
   * KEPT INTACT as fallback for Gemini flash-lite which may ignore native tools.
   *
   * Expected formats:
   *
   * FORMAT 1 (action):
   *   Thought: <reasoning>
   *   Action: <server_name/tool_name>
   *   Action Input: <JSON args>
   *
   * FORMAT 2 (answer):
   *   Thought: <reasoning>
   *   Answer: <final result>
   */
  /** Check if a server name is one of the valid built-in MCP servers. */
  private isValidServer(name: string): boolean {
    const validServers = new Set(Object.values(KNOWN_SERVERS));
    return validServers.has(name);
  }

  /**
   * Check if a server name is a valid external Connected App.
   * First checks against the actual registered external server names (populated per-task).
   * Falls back to heuristic prefix matching for backward compat.
   */
  private isExternalServerName(name: string): boolean {
    // Check the ACTUAL registered external app names (authoritative)
    if (registeredExternalNames.has(name)) return true;
    // Also check with underscore→hyphen normalization (LLMs use dat_desktop for dat-desktop)
    const normalized = name.replace(/_/g, '-');
    if (normalized !== name && registeredExternalNames.has(normalized)) return true;

    // Fallback heuristic: known built-in prefix followed by '-' or '_'
    const knownPrefixes = new Set(Object.values(KNOWN_SERVERS));
    for (const prefix of knownPrefixes) {
      if (name.startsWith(prefix + '-') || name.startsWith(prefix + '_')) {
        return true;
      }
    }
    return false;
  }

  parseTextResponse(rawText: string): ParsedLLMResponse {
    const lines = rawText.trim();

    // Extract Thought
    const thoughtMatch = lines.match(/Thought\b:?\s*([\s\S]*?)(?=\n(?:Action|Answer):|\s*$)/i);
    const thought = thoughtMatch ? thoughtMatch[1].trim() : rawText.trim();

    // Check for Action FIRST — if LLM outputs both Action and Answer, action takes priority
    // (the LLM should execute the action before answering)
    const actionMatch = lines.match(/Action:\s*(\S+)/i);

    // Strip backticks, quotes, and markdown formatting from parsed tool name.
    // Haiku and other models often wrap tool names: `delegation/delegate_task` or 'web/web_search'
    // The regex captures backticks as part of \S+ → causes "Tool unknown/` does not exist" errors
    if (actionMatch) {
      actionMatch[1] = actionMatch[1].replace(/^[`'"*_]+|[`'"*_.,;:!]+$/g, '');
    }

    // Guard: LLMs sometimes output non-tool Action values when waiting or stuck.
    // "None", "None.", "...", "…", "wait" — treat these as non-actions (fall through to Answer check)
    // Also catch template placeholders like "[server_name/tool_name]" that LLMs copy from the format spec
    const isNoneAction = actionMatch && /^(none[.`'"]*|\.{2,}|…+|wait(ing)?[.!]*|\[.*\].*)$/i.test(actionMatch[1]);

    if (actionMatch && !isNoneAction) {
      // Normalize Gemini's dot-notation: "default_api.web_search" or "functions.web_search"
      // Strip known prefixes and convert dot separator to bare tool name
      let rawAction = actionMatch[1];
      if (rawAction.match(/^(default_api|functions)\./)) {
        rawAction = rawAction.replace(/^(default_api|functions)\./, '');
      }

      const actionParts = rawAction.split('/');
      let server = actionParts.length > 1 ? actionParts[0].replace(/^[`'"]+|[`'"]+$/g, '') : 'unknown';
      let tool = actionParts.length > 1
        ? actionParts.slice(1).join('/').replace(/^[`'"]+|[`'"]+$/g, '')
        : actionParts[0].replace(/^[`'"]+|[`'"]+$/g, '');

      // Normalize server name: LLMs often use underscores where hyphens are expected
      // e.g. "dat_desktop/list_files" → "dat-desktop/list_files"
      if (server !== 'unknown') {
        const normalized = server.replace(/_/g, '-');
        if (normalized !== server && registeredExternalNames.has(normalized)) {
          server = normalized;
        }
      }

      // Fallback: resolve unqualified or duplicated tool names
      // Gemini Flash Lite often outputs "web_search/web_search" or bare "web_search" instead of "web/web_search"
      // BUT: don't replace external app names like "email-microsoft" — those are valid Connected App servers
      if (KNOWN_SERVERS[tool] && (server === 'unknown' || server === tool
          || (!this.isValidServer(server) && !this.isExternalServerName(server)))) {
        server = KNOWN_SERVERS[tool];
      }

      // Guard: if server is still 'unknown' after all resolution, this isn't a valid action.
      // Prevents infinite loops on conversational questions where LLM outputs
      // "Action: I will provide..." or "Action: the answer is..." instead of a real tool call.
      // Fall through to Answer/XML check below.
      if (server === 'unknown') {
        // Not a valid tool action — treat thought as context and look for Answer below
      } else {
        let args: Record<string, unknown> = {};

        // Extract Action Input with robust JSON parsing
        const actionInputStart = lines.match(/Action Input:\s*/i);
        if (actionInputStart) {
          const afterActionInput = lines.slice(
            (actionInputStart.index || 0) + actionInputStart[0].length,
          );
          // Find the JSON object by matching balanced braces
          const jsonStr = this.extractBalancedJson(afterActionInput.trim());
          if (jsonStr) {
            try {
              args = JSON.parse(jsonStr);
            } catch {
              // If balanced extraction still fails to parse, try the raw capture
              args = { input: jsonStr };
            }
          }
        }

        return {
          thought,
          action: { server, tool, args },
          isComplete: false,
        };
      }
    }

    // Fallback: detect Claude's native <function_calls> XML format
    // Some models (especially Haiku) sometimes ignore ReAct format and use XML tool calling
    const xmlToolMatch = lines.match(/<function_calls>\s*\[\s*\{[^]*?"tool_name"\s*:\s*"([^"]+)"[^]*?"parameters"\s*:\s*(\{[^]*?\})/);
    if (xmlToolMatch) {
      const toolName = xmlToolMatch[1];
      const server = KNOWN_SERVERS[toolName] || 'unknown';
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(xmlToolMatch[2]);
      } catch { /* use empty args */ }

      return {
        thought: thought || `Attempting to use ${toolName}`,
        action: { server, tool: toolName, args },
        isComplete: false,
      };
    }

    // Check for Answer (task complete)
    const answerMatch = lines.match(/Answer:\s*([\s\S]*?)$/i);
    if (answerMatch) {
      return {
        thought,
        answer: answerMatch[1].trim(),
        isComplete: true,
      };
    }

    // No action or answer found — return thought only (parse failure)
    return {
      thought,
      isComplete: false,
    };
  }

  /**
   * Backward-compatible wrapper — delegates to parseTextResponse.
   * Orchestrator should migrate to parseNativeResponse() for structured tool calling.
   */
  parseResponse(rawText: string): ParsedLLMResponse {
    return this.parseTextResponse(rawText);
  }

  /**
   * Extract a balanced JSON object from a string by counting braces.
   * Handles multi-line JSON, strings containing braces, and trailing text.
   */
  private extractBalancedJson(text: string): string | null {
    const start = text.indexOf('{');
    if (start === -1) return null;

    let depth = 0;
    let inString = false;
    let escape = false;

    for (let i = start; i < text.length; i++) {
      const ch = text[i];

      if (escape) {
        escape = false;
        continue;
      }

      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }

      if (ch === '"') {
        inString = !inString;
        continue;
      }

      if (inString) continue;

      if (ch === '{') depth++;
      if (ch === '}') {
        depth--;
        if (depth === 0) {
          return text.slice(start, i + 1);
        }
      }
    }

    // No balanced match found — return everything from `{` to end (let JSON.parse report the error)
    return text.slice(start);
  }
}
