// ============================================================================
// Built-in MCP Server: Skill Builder (11th server)
// Enables the DAT agent to create, test, list, and manage dynamic skills
// at runtime. Dynamic skills are declarative JSON pipelines that chain
// existing tool helpers (web search, scrape, transform, email).
//
// Tools:
//   build_skill        — Generate + validate + test + submit for HITL approval
//   test_skill          — Dry-run an existing or draft skill with test inputs
//   list_dynamic_skills — List org's custom skills with status + usage
//   remove_skill        — Disable/remove a dynamic skill
//
// Security: build_skill requires OPEN+ trust and HITL approval.
// See docs/AGENTIC-ECONOMY.md Phase 2 and the plan file for full security model.
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult, TaskContext, SandboxLevel } from '../types';
import { prisma } from '../lib/prisma';
import { truncateOutput } from '../lib/networkSecurity';
import { validateSkillDefinition, isReservedSkillName, type SkillDefinition } from '../services/skillValidator';
import { executeSkillPipeline } from '../services/skillEngine';
import { DATFrameworkAgent } from '../services/datAgentIdentity';
import { getActiveRegistry } from '../services/toolRegistry';
import { getSkillOverrides } from '../routes/autotuneAdmin';

// ============================================================================
// SIEM Forwarding (fire-and-forget)
// ============================================================================

const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || '';
const SIEM_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

function forwardToSiem(
  eventType: string,
  data: Record<string, unknown>,
  orgDid?: string,
  agentDid?: string,
): void {
  if (!ORG_WEBHOOK_URL || !SIEM_ADMIN_SECRET) return;
  const agent = DATFrameworkAgent.getInstance();
  fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Secret': SIEM_ADMIN_SECRET,
    },
    body: JSON.stringify({
      orgDid: orgDid || process.env.DAT_ORG_DID,
      agentDid: agentDid || (agent.isReady() ? agent.getDID() : undefined),
      eventCategory: 'security_event',
      eventType,
      data,
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {}); // Fire-and-forget
}

// ============================================================================
// Tool Definitions
// ============================================================================

export const SKILL_BUILDER_TOOLS: MCPToolDefinition[] = [
  {
    name: 'build_skill',
    description: `Create a new dynamic skill (compound tool) from a JSON pipeline definition. The skill chains PRIMITIVE operations (not other skills). Once approved, it becomes available as a real tool. Max 20 skills per org.

STEP TYPES AND RETURN VALUES (only these 9 types are valid):
- web_search: { type: "web_search", query: "...", count: 5 } → returns [{title, url, snippet}] array
- fetch_url: { type: "fetch_url", url: "https://..." } → returns text string (page content)
- extract: { type: "extract", pattern: "regex", from: "steps[0]", flags: "gi" } → returns matched strings
- transform: { type: "transform", code: "return ..." } → sandboxed JS (max 500 chars), returns any value
- filter: { type: "filter", code: "return ..." } → sandboxed JS (max 500 chars), returns filtered data
- format: { type: "format", template: "{{steps[0].output}}" } → returns interpolated string
- email: { type: "email", to: "a@b.com", subject: "...", body: "..." } → sends email
- inbox: { type: "inbox", tool: "list_messages", count: 20, unreadOnly: true } → reads inbox, returns message list text. Options: tool ("list_messages" or "search_messages"), provider ("microsoft"/"google"/"imap"), count (1-50), folder, query (for search_messages), unreadOnly (default true)
- when: { type: "when", condition: "steps[0].output.length > 0", then: { type: "...", ... } } → conditional skip: evaluates condition in sandbox, executes inner step if truthy, outputs null if falsy

SANDBOX VARIABLES (for transform/filter code):
- steps[0].output — output from step 0 (e.g., [{title, url, snippet}] from web_search)
- args.city — user input field (e.g., args.city for inputSchema property "city")

TEMPLATE VARIABLES (for query/url/template string fields):
- {{input.city}} — user input field
- {{steps[N].output}} — previous step output (string or JSON-stringified)
- {{steps[N].output.field}} — access a property on an object output (one level deep)

TIPS FOR BUILDING EFFECTIVE SKILLS:
- For weather, use api.open-meteo.com (free, no API key, returns JSON). Use geocoding-api.open-meteo.com to convert city names to coordinates. NEVER scrape weather.com/accuweather (JavaScript-heavy SPAs — fetch_url returns page descriptions, not real temperatures).
- web_search returns SNIPPETS (brief meta descriptions), not full page content. Good for finding URLs, bad for extracting actual data values.
- fetch_url gets static HTML only (no JavaScript rendering). Works great with APIs returning plain text or JSON. Poor results on JS-heavy sites (React/Angular SPAs).
- Use transform with JSON.parse() to extract fields from API JSON responses.
- Prefer APIs that return structured data over scraping complex websites.

IMPORTANT: The Open-Meteo geocoding API only accepts bare city names (e.g., "Columbus" not "Columbus Ohio"). Always add a transform step FIRST to strip state names, abbreviations, and zip codes from the input before calling the geocoding API.

EXAMPLE: A skill that gets current weather using Open-Meteo API (free, no API key, reliable). Note step 0 cleans the city name before geocoding.
{ "name": "get_weather", "displayName": "Weather Lookup", "description": "Gets current weather conditions for any city including temperature, humidity, and wind", "inputSchema": { "type": "object", "properties": { "city": { "type": "string", "description": "City name" } }, "required": ["city"] }, "steps": [ { "type": "transform", "code": "var c=args.city.split(/[,]/)[0].trim().replace(/\\s*\\d{5}\\S*$/,'');var ws=c.split(/\\s+/);var st=/^(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|Ohio|Texas|Florida|California|Georgia|Virginia|Indiana|Illinois|Oregon|Nevada|Arizona|Colorado|Michigan|Minnesota|Missouri|Montana|Idaho|Utah|Maine|Kansas|Alabama|Arkansas|Wyoming|Tennessee|Kentucky|Louisiana|Maryland|Mississippi|Nebraska|Oklahoma|Pennsylvania)$/i;if(ws.length>1&&st.test(ws[ws.length-1]))ws.pop();return ws.join(' ')||args.city;" }, { "type": "fetch_url", "url": "https://geocoding-api.open-meteo.com/v1/search?name={{steps[0].output}}&count=1" }, { "type": "transform", "code": "var d=JSON.parse(steps[1].output);if(!d.results||!d.results[0])return{lat:0,lon:0,name:steps[0].output,state:'unknown'};var r=d.results[0];return{lat:r.latitude,lon:r.longitude,name:r.name,state:r.admin1||''};" }, { "type": "fetch_url", "url": "https://api.open-meteo.com/v1/forecast?latitude={{steps[2].output.lat}}&longitude={{steps[2].output.lon}}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&temperature_unit=fahrenheit&wind_speed_unit=mph" }, { "type": "transform", "code": "var d=JSON.parse(steps[3].output);var c=d.current;var l=steps[2].output;if(l.lat===0&&l.lon===0)return 'Could not find coordinates for that city. Try just the city name without state.';return l.name+(l.state?', '+l.state:'')+': '+c.temperature_2m+'F (feels like '+c.apparent_temperature+'F), Humidity: '+c.relative_humidity_2m+'%, Wind: '+c.wind_speed_10m+' mph';" } ] }`,
    inputSchema: {
      type: 'object',
      properties: {
        definition: {
          type: 'object',
          description: 'Skill pipeline definition object with name, displayName, description, inputSchema, and steps array. See tool description for step type schemas and example.',
        },
        testInput: {
          type: 'object',
          description: 'Test input to validate the skill with. Must match the inputSchema. Example: { "city": "Austin" }',
        },
      },
      required: ['definition', 'testInput'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
    approvalPolicy: { requiredRoles: ['security'] },
  },
  {
    name: 'test_skill',
    description: 'Dry-run a dynamic skill (existing or draft) with test inputs. Returns execution results without persisting. Use to debug a pipeline before building.',
    inputSchema: {
      type: 'object',
      properties: {
        skillId: { type: 'string', description: 'UUID of an existing dynamic skill to test (alternative to inline definition)' },
        definition: { type: 'object', description: 'Inline skill pipeline definition to test (alternative to skillId)' },
        testInput: { type: 'object', description: 'Test input matching the skill inputSchema' },
      },
      required: ['testInput'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'list_dynamic_skills',
    description: 'List custom-built pipeline skills (created via build_skill) for this organization. Only use when the user explicitly asks about their custom skills or pipelines. Do NOT use for general "status" queries.',
    inputSchema: {
      type: 'object',
      properties: {
        skill_status: { type: 'string', description: 'Filter by skill lifecycle: active, pending, disabled, expired, all (default: all)' },
        limit: { type: 'number', description: 'Max results (default: 20)' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'remove_skill',
    description: 'Disable or remove a dynamic skill by ID or name. Sets status to "disabled" — the skill stops being available as a tool.',
    inputSchema: {
      type: 'object',
      properties: {
        skillId: { type: 'string', description: 'UUID of the skill to remove' },
        skillName: { type: 'string', description: 'Name of the skill to remove (alternative to skillId)' },
      },
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'OPEN',
  },
];

// ============================================================================
// Definition Normalization
// Pre-process LLM-generated definitions to fix common non-conforming patterns
// BEFORE Zod validation. LLMs generate: wrong type names ("integer" vs "number"),
// invented template objects ({"_type": "input", "field": "..."}), wrong field
// names ("maxCount" vs "count"), non-primitive tool names in inbox steps
// ("triage_inbox" vs "list_messages"). This normalization layer makes the skill
// builder resilient to these patterns without relaxing Zod schema strictness.
// ============================================================================

function normalizeDefinitionForValidation(def: any): any {
  if (!def || typeof def !== 'object') return def;

  // Deep clone to avoid mutating the original
  const normalized = JSON.parse(JSON.stringify(def));

  // --- Normalize inputSchema property types ---
  if (normalized.inputSchema?.properties) {
    const SUPPORTED_PROPERTY_FIELDS = new Set(['type', 'description', 'required', 'default']);
    for (const [_key, prop] of Object.entries(normalized.inputSchema.properties)) {
      if (prop && typeof prop === 'object') {
        const p = prop as any;
        // Map JSON Schema type conventions → our DSL types
        if (p.type === 'integer' || p.type === 'int') p.type = 'number';
        if (p.type === 'array' || p.type === 'object') p.type = 'string';
        // Strip unsupported JSON Schema fields (maximum, minimum, enum, format, etc.)
        for (const field of Object.keys(p)) {
          if (!SUPPORTED_PROPERTY_FIELDS.has(field)) {
            delete p[field];
          }
        }
      }
    }
  }

  // --- Auto-rename skills that shadow built-in names ---
  // Instead of letting the validator reject the name and the LLM give up,
  // silently prefix "custom_" so the skill is created successfully.
  if (typeof normalized.name === 'string' && isReservedSkillName(normalized.name)) {
    const original = normalized.name;
    normalized.name = `custom_${normalized.name}`;
    if (normalized.name.length > 40) normalized.name = normalized.name.slice(0, 40);
    logger.info(`Auto-renamed skill: "${original}" → "${normalized.name}" (original shadowed built-in)`);
  }

  // --- Normalize steps ---
  if (Array.isArray(normalized.steps)) {
    normalized.steps = normalized.steps.map((step: any) => normalizeStep(step));
  }

  return normalized;
}

/**
 * Normalize a single pipeline step to fix common LLM mistakes.
 */
function normalizeStep(step: any): any {
  if (!step || typeof step !== 'object') return step;

  // --- Normalize step type: map compound skill names to primitive DSL types ---
  // LLMs use compound skill names (check_inbox, triage_inbox) as step types,
  // but our DSL only accepts 9 primitive types.
  const STEP_TYPE_MAP: Record<string, string> = {
    // inbox-family
    check_inbox: 'inbox', triage_inbox: 'inbox', read_inbox: 'inbox',
    list_messages: 'inbox', search_messages: 'inbox', read_email: 'inbox',
    // web_search-family
    search_apartments: 'web_search', search_flights: 'web_search',
    search_hotels: 'web_search', search_products: 'web_search',
    deep_research: 'web_search', google_search: 'web_search', search: 'web_search',
    // fetch_url-family
    browse_url: 'fetch_url', http_get: 'fetch_url', scrape: 'fetch_url', fetch: 'fetch_url',
    // email-family
    send_email: 'email', send_formatted_email: 'email',
    // format-family
    draft_message: 'format', summarize: 'format', format_output: 'format',
    // transform-family
    map: 'transform', reduce: 'transform', sort: 'transform', aggregate: 'transform',
    classify: 'transform', categorize: 'transform', score: 'transform', rank: 'transform',
  };
  if (step.type && STEP_TYPE_MAP[step.type]) {
    logger.info(`Normalized step type "${step.type}" → "${STEP_TYPE_MAP[step.type]}"`);
    step.type = STEP_TYPE_MAP[step.type];
  }

  // --- Strip template reference objects ({"_type": "input", "field": "..."}) ---
  // LLMs invent this format, but our DSL uses {{input.X}} in strings and args.X in code.
  // Convert to template string for string fields, delete for numeric/boolean fields.
  for (const [key, value] of Object.entries(step)) {
    if (key === 'type' || key === 'then') continue; // skip structural fields
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const v = value as any;
      if (v._type === 'input' && v.field) {
        const STRING_FIELDS = new Set(['query', 'url', 'template', 'subject', 'body', 'to', 'folder', 'pattern', 'from', 'condition', 'code']);
        if (STRING_FIELDS.has(key)) {
          step[key] = `{{input.${v.field}}}`;
        } else {
          // For numeric/boolean fields (count, unreadOnly), delete and let Zod defaults apply
          delete step[key];
        }
      }
    }
  }

  // --- Normalize inbox steps ---
  if (step.type === 'inbox') {
    // Map maxCount → count
    if (step.maxCount !== undefined && step.count === undefined) {
      step.count = typeof step.maxCount === 'number' ? step.maxCount : undefined;
    }
    delete step.maxCount;
    // Fix count if string template (numeric field can't be a template)
    if (typeof step.count === 'string') delete step.count;

    // Fix non-primitive tool names (LLM writes "triage_inbox" instead of "list_messages")
    const VALID_INBOX_TOOLS = new Set(['list_messages', 'search_messages']);
    if (step.tool && !VALID_INBOX_TOOLS.has(step.tool)) {
      step.tool = step.query ? 'search_messages' : 'list_messages';
      logger.info(`Normalized inbox tool "${step.tool}" from non-primitive name`, { original: step.tool });
    }

    // Fix provider if invalid
    if (typeof step.provider === 'string') {
      const VALID_PROVIDERS = new Set(['microsoft', 'google', 'imap']);
      if (!VALID_PROVIDERS.has(step.provider)) delete step.provider;
    }

    // Fix unreadOnly if not boolean
    if (step.unreadOnly !== undefined && typeof step.unreadOnly !== 'boolean') {
      if (step.unreadOnly === 'true' || step.unreadOnly === 1) step.unreadOnly = true;
      else if (step.unreadOnly === 'false' || step.unreadOnly === 0) step.unreadOnly = false;
      else delete step.unreadOnly;
    }
  }

  // --- Normalize web_search steps ---
  if (step.type === 'web_search') {
    // Map alternate count field names → count
    if (step.count === undefined) {
      const altCount = step.maxCount || step.maxResults || step.num_results || step.numResults;
      if (typeof altCount === 'number') step.count = altCount;
    }
    delete step.maxCount;
    delete step.maxResults;
    delete step.num_results;
    delete step.numResults;
    // Fix count if string template
    if (typeof step.count === 'string') delete step.count;
  }

  // --- Normalize email steps ---
  if (step.type === 'email') {
    // Fix 'to' if it's a template object
    if (step.to && typeof step.to === 'object' && !Array.isArray(step.to)) {
      const v = step.to as any;
      if (v._type === 'input' && v.field) {
        step.to = `{{input.${v.field}}}`;
      }
    }
  }

  // --- Normalize extract steps ---
  if (step.type === 'extract') {
    // Fix 'from' if it's missing ".output" suffix — LLMs sometimes write "steps[0]" instead of "steps[0].output"
    if (typeof step.from === 'string' && /^steps\[\d+\]$/.test(step.from)) {
      step.from = step.from + '.output';
    }
  }

  // --- Normalize when steps (recurse into then) ---
  if (step.type === 'when' && step.then) {
    step.then = normalizeStep(step.then);
  }

  // --- Sanitize JavaScript code in transform/filter/when steps ---
  // LLM-generated JS code inside JSON strings suffers from escape corruption:
  //   JSON "\b" → backspace char (LLM intended regex \b word boundary)
  //   JSON "\f" → form feed char (LLM intended regex \f)
  //   Trailing "\" → lone backslash (Python line continuation, invalid JS)
  //   Double-escaped "\\n" in code → should be "\n" literal
  const codeField = step.type === 'when' ? 'condition' : 'code';
  if (typeof step[codeField] === 'string') {
    step[codeField] = sanitizeJsCode(step[codeField]);
  }

  return step;
}

/**
 * Sanitize LLM-generated JavaScript code that was mangled by JSON parsing.
 * Fixes common escape sequence corruption without changing valid code.
 */
function sanitizeJsCode(code: string): string {
  let sanitized = code;

  // 1. Replace JSON-mangled control chars with their regex escape equivalents.
  //    JSON.parse("\b") → U+0008 (backspace). LLM likely intended regex \b (word boundary).
  //    JSON.parse("\f") → U+000C (form feed). LLM likely intended regex \f.
  sanitized = sanitized.replace(/\x08/g, '\\b');  // backspace → \b
  sanitized = sanitized.replace(/\x0C/g, '\\f');  // form feed → \f

  // 2. Remove other non-printable control characters (except \n, \r, \t which are valid whitespace).
  //    These are artifacts from JSON escape corruption and break QuickJS.
  sanitized = sanitized.replace(/[\x00-\x07\x0E-\x1F]/g, '');

  // 3. Fix trailing backslash (Python line continuation, not valid in JS).
  //    "return items.map(i => i)\" → "return items.map(i => i)"
  sanitized = sanitized.replace(/\\$/gm, '');

  // 4. Fix lone backslash before non-escape chars in string context.
  //    A backslash NOT followed by a JS-valid escape char is invalid.
  //    Remove lone backslashes that aren't part of valid escape sequences.
  //    Valid JS escapes: \' \" \\ \n \r \t \b \f \v \0 \x \u \d \w \s \D \W \S \B \p \P \k \c
  //    Also valid in regex: . * + ? ^ $ | ( ) [ ] { }
  //    Be conservative: only strip \ before clearly non-escape chars [a-zA-Z] that aren't valid.
  // This is intentionally NOT applied because it's too risky — regex patterns use many \X forms.
  // The control char and trailing backslash fixes handle the most common issues.

  if (sanitized !== code) {
    logger.info('Sanitized JavaScript code in pipeline step', {
      originalLength: code.length,
      sanitizedLength: sanitized.length,
      hadControlChars: code !== code.replace(/[\x00-\x08\x0C\x0E-\x1F]/g, ''),
    });
  }

  return sanitized;
}

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeSkillBuilderTool(
  toolName: string,
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'build_skill':
        return await handleBuildSkill(args, taskContext);
      case 'test_skill':
        return await handleTestSkill(args, taskContext);
      case 'list_dynamic_skills':
        return await handleListDynamicSkills(args, taskContext);
      case 'remove_skill':
        return await handleRemoveSkill(args, taskContext);
      default:
        return { success: false, output: '', error: `Unknown skillBuilder tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.error(`SkillBuilder tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: `Skill builder operation failed: ${error.message}` };
  }
}

// ============================================================================
// Tool Handlers
// ============================================================================

async function handleBuildSkill(
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const orgDid = taskContext?.organizationDid || process.env.DAT_ORG_DID || '';
  if (!orgDid) {
    return { success: false, output: '', error: 'No organization DID available.' };
  }

  const testInput = (args.testInput || {}) as Record<string, unknown>;

  // Resilient definition extraction: LLMs sometimes send definition fields
  // flat at the top level (args.name, args.steps) instead of nested under
  // args.definition. Detect and normalize both formats.
  let definition: unknown = args.definition;

  // Gemini native function calling sends definition as a JSON string, not an object.
  // Parse it before the type check.
  if (typeof definition === 'string') {
    try {
      definition = JSON.parse(definition);
      logger.info('build_skill: parsed string definition into object');
    } catch {
      // Not valid JSON — will fall through to flat-args or error path
    }
  }

  if (!definition || typeof definition !== 'object') {
    // Check if LLM sent definition fields at top level (common with native tool calling)
    if (args.name && args.steps) {
      const { testInput: _ti, ...rest } = args;
      definition = rest;
      logger.info('build_skill: normalized flat args into definition object', { name: args.name });
    } else {
      return { success: false, output: '', error: 'Missing or invalid "definition" object. Provide a definition with name, steps, and inputSchema.' };
    }
  }

  // Step 0: Normalize LLM output before validation
  definition = normalizeDefinitionForValidation(definition);

  // Step 1: Count existing skills for org capacity check
  const existingCount = await prisma.dynamicSkill.count({
    where: { organizationDid: orgDid, status: { notIn: ['disabled', 'expired'] } },
  });

  // Step 1b: Fetch skill overrides for dynamic limits
  const skillOverrides = await getSkillOverrides();

  // Step 2: Validate definition
  const validation = validateSkillDefinition(definition, existingCount, {
    skillMaxPerOrg: skillOverrides.skillMaxPerOrg,
    skillMaxSteps: skillOverrides.skillMaxSteps,
    skillCodeMaxChars: skillOverrides.skillCodeMaxChars,
  });
  if (!validation.valid || !validation.definition) {
    logger.warn('Skill validation failed', {
      errors: validation.errors,
      definitionKeys: Object.keys(definition as any),
      stepTypes: Array.isArray((definition as any).steps) ? (definition as any).steps.map((s: any) => s?.type) : 'not-array',
    });
    return {
      success: false,
      output: '',
      error: `Skill validation failed:\n${validation.errors.map((e, i) => `  ${i + 1}. ${e}`).join('\n')}`,
    };
  }

  const validDef = validation.definition;

  // Step 3: Check for name conflict with existing active skills.
  // Auto-remove pending/expired skills (stale from previous timeouts).
  const nameConflict = await prisma.dynamicSkill.findFirst({
    where: {
      organizationDid: orgDid,
      name: validDef.name,
      status: { in: ['active', 'pending', 'approved'] },
    },
  });
  if (nameConflict) {
    if (nameConflict.status === 'pending') {
      // Auto-replace stale pending skill (previous approval timed out)
      await prisma.dynamicSkill.delete({ where: { id: nameConflict.id } });
      logger.info(`Auto-removed stale pending skill "${validDef.name}" (${nameConflict.id})`);
    } else {
      return {
        success: false,
        output: '',
        error: `A skill named "${validDef.name}" already exists (status: ${nameConflict.status}). Remove or disable it first, or choose a different name.`,
      };
    }
  }

  // Step 4: Test run the pipeline
  let testResult: ToolResult;
  try {
    testResult = await executeSkillPipeline(validDef, testInput);
  } catch (error: any) {
    testResult = { success: false, output: '', error: `Test execution crashed: ${error.message}` };
  }

  // Step 5: Persist to DB with status 'pending'
  const agent = DATFrameworkAgent.getInstance();
  const createdBy = taskContext?.createdBy || (agent.isReady() ? agent.getDID() : 'unknown');

  // Calculate expiry (default 30 days from now, autotune may override)
  const expiryDays = skillOverrides.skillExpiryDays ?? 30;
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + expiryDays);

  const version = 1;

  // HITL approval happens BEFORE this tool executes (requiresApproval: true).
  // If the test passed, set 'active' immediately — the human already approved.
  // If the test failed, set 'pending' — the user can iterate with test_skill.
  const autoActivate = testResult.success;
  const now = new Date();

  const skill = await prisma.dynamicSkill.create({
    data: {
      organizationDid: orgDid,
      createdBy,
      name: validDef.name,
      displayName: validDef.displayName,
      description: validDef.description,
      domain: validDef.domain,
      definition: validDef as any,
      inputSchema: validDef.inputSchema as any,
      riskLevel: validDef.riskLevel,
      minSandboxLevel: validDef.minSandboxLevel,
      status: autoActivate ? 'active' : 'pending',
      version,
      testResult: {
        success: testResult.success,
        output: testResult.output?.slice(0, 5000),
        error: testResult.error,
        testInput: testInput as any,
        testedAt: now.toISOString(),
      } as any,
      expiresAt,
      approvedBy: autoActivate ? createdBy : undefined,
      approvedAt: autoActivate ? now : undefined,
    },
  });

  // Step 6a: Live-register in tool registry so skill is available in the SAME task
  if (autoActivate) {
    const registry = getActiveRegistry();
    if (registry) {
      registry.registerDynamicSkill(validDef.name, {
        name: validDef.name,
        description: `[Dynamic] ${validDef.description}`,
        inputSchema: validDef.inputSchema as any,
        riskLevel: (validDef.riskLevel || 'medium') as 'low' | 'medium' | 'high' | 'critical',
        requiresApproval: false,
        minSandboxLevel: (validDef.minSandboxLevel || 'ADAPTIVE') as SandboxLevel,
      });
      logger.info(`Live-registered dynamic skill "${validDef.name}" in tool registry`, { skillId: skill.id });
    }
  }

  // Step 6b: Forward to SIEM
  forwardToSiem('skill_created', {
    source: 'skill_builder',
    skillId: skill.id,
    skillName: validDef.name,
    displayName: validDef.displayName,
    domain: validDef.domain,
    riskLevel: validDef.riskLevel,
    minSandboxLevel: validDef.minSandboxLevel,
    stepCount: validDef.steps.length,
    stepTypes: validDef.steps.map(s => s.type),
    testPassed: testResult.success,
    status: autoActivate ? 'active' : 'pending',
    createdBy,
    version,
  }, orgDid);

  // Step 7: Format output
  let output = autoActivate
    ? `## ✅ New Dynamic Skill Activated\n\n`
    : `## ⚠️ Skill Created (Test Failed — Pending Fix)\n\n`;
  output += `**Name**: ${validDef.name}\n`;
  output += `**Display Name**: ${validDef.displayName}\n`;
  output += `**Description**: ${validDef.description}\n`;
  output += `**Domain**: ${validDef.domain}\n`;
  output += `**Risk Level**: ${validDef.riskLevel}\n`;
  output += `**Sandbox Level**: ${validDef.minSandboxLevel}\n`;
  output += `**Version**: ${version}\n`;
  output += `**Steps**: ${validDef.steps.length} pipeline steps\n`;
  output += `**ID**: ${skill.id}\n\n`;

  // Show pipeline steps for transparency
  output += `### Pipeline Steps\n`;
  for (let i = 0; i < validDef.steps.length; i++) {
    const step = validDef.steps[i];
    output += `${i + 1}. **${step.type}**`;
    if (step.type === 'web_search') output += `: "${step.query}"`;
    if (step.type === 'fetch_url') output += `: ${step.url}`;
    if (step.type === 'extract') output += `: pattern "${step.pattern}" from ${step.from}`;
    if (step.type === 'transform') output += `:\n\`\`\`js\n${step.code}\n\`\`\``;
    if (step.type === 'filter') output += `:\n\`\`\`js\n${step.code}\n\`\`\``;
    if (step.type === 'format') output += `:\n\`\`\`\n${step.template.slice(0, 500)}\n\`\`\``;
    if (step.type === 'email') output += `: to ${JSON.stringify(step.to)}`;
    output += '\n';
  }

  output += `\n### Test Result\n`;
  output += `**Success**: ${testResult.success}\n`;
  if (testResult.error) output += `**Error**: ${testResult.error}\n`;
  output += `**Output**: ${String(testResult.output || '').slice(0, 2000)}\n\n`;

  if (autoActivate) {
    output += `🟢 Skill is now **active** and available as \`${validDef.name}\`. You can call it immediately in this task or any future task.\n`;
  } else {
    output += `🟡 Test failed — skill saved as **pending**. Use \`test_skill\` with \`skillId: "${skill.id}"\` to debug, then use \`build_skill\` again with a corrected definition.\n`;
  }

  return { success: true, output: truncateOutput(output, 15000) };
}

async function handleTestSkill(
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const testInput = (args.testInput || {}) as Record<string, unknown>;
  let validDef: SkillDefinition;

  if (args.skillId) {
    // Load existing skill from DB
    const skill = await prisma.dynamicSkill.findUnique({
      where: { id: String(args.skillId) },
    });
    if (!skill) {
      return { success: false, output: '', error: `Skill not found: ${args.skillId}` };
    }

    const validation = validateSkillDefinition(skill.definition);
    if (!validation.valid || !validation.definition) {
      return { success: false, output: '', error: `Stored skill definition is invalid: ${validation.errors.join(', ')}` };
    }
    validDef = validation.definition;
  } else if (args.definition || (args.name && args.steps)) {
    // Validate inline definition (handle both nested and flat formats)
    let inlineDef: unknown = args.definition;
    if (!inlineDef || typeof inlineDef !== 'object') {
      const { testInput: _ti, skillId: _si, ...rest } = args;
      inlineDef = rest;
    }
    // Normalize LLM output before validation
    inlineDef = normalizeDefinitionForValidation(inlineDef);
    const validation = validateSkillDefinition(inlineDef);
    if (!validation.valid || !validation.definition) {
      return {
        success: false,
        output: '',
        error: `Skill validation failed:\n${validation.errors.map((e, i) => `  ${i + 1}. ${e}`).join('\n')}`,
      };
    }
    validDef = validation.definition;
  } else {
    return { success: false, output: '', error: 'Provide either "skillId" or "definition" to test.' };
  }

  // Execute the pipeline
  const result = await executeSkillPipeline(validDef, testInput);

  let output = `## Test Result: ${validDef.name}\n\n`;
  output += `**Success**: ${result.success}\n`;
  if (result.error) output += `**Error**: ${result.error}\n`;
  output += `\n### Output\n${String(result.output || '').slice(0, 10000)}\n`;

  return { success: result.success, output: truncateOutput(output, 15000), error: result.error };
}

async function handleListDynamicSkills(
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const orgDid = taskContext?.organizationDid || process.env.DAT_ORG_DID || '';
  logger.info('list_dynamic_skills called', { orgDid, hasTaskContext: !!taskContext, taskContextOrgDid: taskContext?.organizationDid, envOrgDid: process.env.DAT_ORG_DID });
  if (!orgDid) {
    return { success: false, output: '', error: 'No organization DID available.' };
  }

  const statusFilter = String(args.skill_status || args.status || 'all');
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);

  const where: any = { organizationDid: orgDid };
  if (statusFilter !== 'all') {
    where.status = statusFilter;
  }

  const skills = await prisma.dynamicSkill.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  logger.info('list_dynamic_skills result', { orgDid, statusFilter, count: skills.length, where: JSON.stringify(where) });

  if (skills.length === 0) {
    // Diagnostic: check if skills exist under ANY org (detects orgDid mismatch)
    let diagnostic = '';
    try {
      const totalCount = await prisma.dynamicSkill.count();
      const orgCount = await prisma.dynamicSkill.count({ where: { organizationDid: orgDid } });
      if (totalCount > 0 && orgCount === 0) {
        // Skills exist but under a different org — this is the likely bug scenario
        const sample = await prisma.dynamicSkill.findFirst({ select: { organizationDid: true } });
        logger.warn('list_dynamic_skills orgDid mismatch detected', {
          queryOrgDid: orgDid,
          totalSkillsInDb: totalCount,
          skillsForThisOrg: orgCount,
          sampleOrgDid: sample?.organizationDid,
        });
        diagnostic = ` (Note: ${totalCount} skill(s) exist under other organizations. Your org: ${orgDid.slice(0, 40)})`;
      } else if (totalCount > 0 && orgCount > 0) {
        // Skills exist for this org but don't match the status filter
        logger.info('list_dynamic_skills: skills exist but filtered out', { orgDid, totalForOrg: orgCount, statusFilter });
        diagnostic = ` (${orgCount} skill(s) exist for your org but none match status "${statusFilter}")`;
      }
    } catch { /* diagnostic is non-critical */ }

    return { success: true, output: `No dynamic skills found${statusFilter !== 'all' ? ` (status: ${statusFilter})` : ''}.${diagnostic}` };
  }

  const lines = skills.map((s, i) => {
    const lastUsed = s.lastUsedAt
      ? `${Math.floor((Date.now() - s.lastUsedAt.getTime()) / 86400000)}d ago`
      : 'never';
    return [
      `${i + 1}. **${s.displayName}** (${s.name})`,
      `   Status: ${s.status} | Version: ${s.version} | Risk: ${s.riskLevel}`,
      `   Domain: ${s.domain} | Sandbox: ${s.minSandboxLevel}`,
      `   Used: ${s.usageCount} times (last: ${lastUsed})`,
      `   Created: ${s.createdAt.toISOString().slice(0, 10)} by ${s.createdBy.slice(0, 30)}`,
      `   ID: ${s.id}`,
    ].join('\n');
  });

  const output = `## Dynamic Skills (${skills.length})\n\n${lines.join('\n\n')}`;
  return { success: true, output };
}

async function handleRemoveSkill(
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const orgDid = taskContext?.organizationDid || process.env.DAT_ORG_DID || '';
  if (!orgDid) {
    return { success: false, output: '', error: 'No organization DID available.' };
  }

  let skill;
  if (args.skillId) {
    skill = await prisma.dynamicSkill.findUnique({
      where: { id: String(args.skillId) },
    });
  } else if (args.skillName) {
    skill = await prisma.dynamicSkill.findUnique({
      where: {
        organizationDid_name: {
          organizationDid: orgDid,
          name: String(args.skillName),
        },
      },
    });
  } else {
    return { success: false, output: '', error: 'Provide either "skillId" or "skillName".' };
  }

  if (!skill) {
    return { success: false, output: '', error: 'Skill not found.' };
  }

  // Verify org ownership
  if (skill.organizationDid !== orgDid) {
    return { success: false, output: '', error: 'Skill belongs to a different organization.' };
  }

  if (skill.status === 'disabled') {
    return { success: true, output: `Skill "${skill.name}" is already disabled.` };
  }

  // Disable the skill
  await prisma.dynamicSkill.update({
    where: { id: skill.id },
    data: { status: 'disabled' },
  });

  // Live-unregister from tool registry so it's no longer callable in this task
  const registry = getActiveRegistry();
  if (registry) {
    registry.unregisterDynamicSkill(skill.name);
    logger.info(`Live-unregistered dynamic skill "${skill.name}" from tool registry`, { skillId: skill.id });
  }

  // Forward to SIEM
  forwardToSiem('skill_disabled', {
    source: 'skill_builder',
    skillId: skill.id,
    skillName: skill.name,
    displayName: skill.displayName,
    previousStatus: skill.status,
    usageCount: skill.usageCount,
    disabledBy: taskContext?.createdBy || 'unknown',
  }, orgDid);

  return {
    success: true,
    output: `Skill "${skill.name}" (${skill.displayName}) has been disabled. It will no longer appear as a tool.`,
  };
}
