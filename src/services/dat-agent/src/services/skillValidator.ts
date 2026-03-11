// ============================================================================
// Skill Validator — Zod DSL schema + security validation
// Validates dynamic skill pipeline definitions before persistence/execution.
//
// 9 step types: web_search, fetch_url, extract, transform, filter, format, email, inbox, when
// The `when` step evaluates a condition (QuickJS sandbox) and conditionally executes
// an inner `then` step (conditional skip, not full if/else).
//
// Security layers enforced here (Layer 1 of 6 — defense in depth):
//   - No raw code execution outside sandboxed transform/filter/when steps
//   - URL scheme enforcement (https:// only for fetch_url)
//   - SSRF blocklist for internal hostnames
//   - Code string blocklist for transform/filter/when (no eval/Function/import/etc.)
//   - Step count limits (max 10 per pipeline)
//   - Skill name regex validation
//   - Org capacity enforcement (max 20 dynamic skills)
//   - Reserved name protection (cannot shadow built-in skills)
// ============================================================================

import { z } from 'zod';

// ============================================================================
// Reserved Names — Cannot be used for dynamic skills
// ============================================================================

/** All built-in tool names across all MCP servers */
const RESERVED_TOOL_NAMES = new Set([
  // filesystem
  'read_file', 'list_directory', 'search_files',
  // shell
  'execute_command',
  // web
  'web_search', 'fetch_url',
  // http
  'http_get', 'http_request',
  // email
  'send_email', 'read_inbox',
  // delegation + marketplace + negotiation
  'discover_agents', 'delegate_task',
  'browse_marketplace', 'get_agent_profile', 'register_service',
  'negotiate_task', 'check_negotiation', 'respond_to_offer', 'delegate_with_agreement',
  // browser
  'browse_url', 'screenshot_page', 'extract_data', 'get_page_info', 'click_element', 'fill_form',
  // memory
  'recall', 'remember', 'list_memories', 'forget',
  // skills — built-in compound skills (33 total)
  'search_apartments', 'search_flights', 'search_products', 'send_formatted_email',
  'search_restaurants', 'schedule_event', 'summarize_webpage', 'track_price',
  'compare_options', 'research_topic', 'check_inbox', 'ingest_document',
  'query_documents', 'draft_message', 'prepare_meeting_summary', 'organize_event',
  'search_hotels', 'find_free_slots', 'triage_inbox', 'watch_price', 'plan_meals',
  'summarize_meeting', 'plan_trip', 'brief_me', 'deep_research',
  // Image generation + social media
  'generate_image', 'draft_social_post', 'analyze_social_trend',
  // Personal productivity
  'track_expense', 'create_todo', 'summarize_contacts',
  // Phase 3 security/finance
  'privacy_audit', 'security_scan', 'check_insurance', 'optimize_budget', 'verify_transaction',
  // credentials
  'list_credentials', 'verify_credential', 'request_credential', 'present_credential',
  // skillBuilder (the builder tools themselves)
  'build_skill', 'test_skill', 'list_dynamic_skills', 'remove_skill',
]);

/** Built-in compound skills — subset of RESERVED_TOOL_NAMES for clearer error messages.
 *  When the LLM tries to build a skill with a name that matches a built-in compound skill,
 *  we tell it to use the existing one directly instead of a generic "reserved name" error. */
const BUILT_IN_COMPOUND_SKILLS = new Set([
  'search_apartments', 'search_flights', 'search_products', 'send_formatted_email',
  'search_restaurants', 'schedule_event', 'summarize_webpage', 'track_price',
  'compare_options', 'research_topic', 'check_inbox', 'ingest_document',
  'query_documents', 'draft_message', 'prepare_meeting_summary', 'organize_event',
  'search_hotels', 'find_free_slots', 'triage_inbox', 'watch_price', 'plan_meals',
  'summarize_meeting', 'plan_trip', 'brief_me', 'deep_research',
  'generate_image', 'draft_social_post', 'analyze_social_trend',
  'track_expense', 'create_todo', 'summarize_contacts',
  'privacy_audit', 'security_scan', 'check_insurance', 'optimize_budget', 'verify_transaction',
]);

/** Built-in MCP server names */
const RESERVED_SERVER_NAMES = new Set([
  'filesystem', 'shell', 'web', 'http', 'email', 'delegation',
  'browser', 'memory', 'skills', 'credentials', 'skillBuilder',
]);

/** Check if a name collides with built-in tools or servers */
export function isReservedSkillName(name: string): boolean {
  return RESERVED_TOOL_NAMES.has(name) || RESERVED_SERVER_NAMES.has(name);
}

// ============================================================================
// Security Blocklists
// ============================================================================

/** Blocked URL patterns for fetch_url steps (SSRF prevention) */
const BLOCKED_HOSTNAME_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,            // Cloud metadata
  /^0\./,                   // Unspecified
  /\.internal$/i,           // Docker internal
  /-service$/i,             // Docker service names
  /^host\.docker\.internal$/i,
  /^metadata\./i,
  /^kubernetes/i,
];

/** Blocked code patterns for transform/filter steps */
const BLOCKED_CODE_PATTERNS = [
  /\beval\b/,
  /\bFunction\b/,
  /\bimport\b/,
  /\brequire\b/,
  /\bglobalThis\b/,
  /\bprocess\b/,
  /\bDeno\b/,
  /\bBun\b/,
  /\b__proto__\b/,
  /constructor\.constructor/,
  /\bWebAssembly\b/,
  /\bProxy\b/,
  /\bReflect\b/,
  /\bfetch\s*\(/,           // No network from sandbox (match calls, not string literals)
  /\bXMLHttpRequest\b/,
  /\bsetTimeout\b/,
  /\bsetInterval\b/,
];

// ============================================================================
// Pipeline Step Schemas
// ============================================================================

const WebSearchStepSchema = z.object({
  type: z.literal('web_search'),
  query: z.string().min(1).max(500),
  count: z.number().int().min(1).max(10).optional().default(5),
});

const FetchUrlStepSchema = z.object({
  type: z.literal('fetch_url'),
  url: z.string().min(1).max(2048),
});

const ExtractStepSchema = z.object({
  type: z.literal('extract'),
  pattern: z.string().min(1).max(500),
  from: z.string().regex(/^steps\[\d+\](?:\.output)?$/),
  flags: z.string().max(10).optional(),
});

const TransformStepSchema = z.object({
  type: z.literal('transform'),
  code: z.string().min(1).max(1000),
});

const FilterStepSchema = z.object({
  type: z.literal('filter'),
  code: z.string().min(1).max(1000),
});

const FormatStepSchema = z.object({
  type: z.literal('format'),
  template: z.string().min(1).max(5000),
});

const EmailStepSchema = z.object({
  type: z.literal('email'),
  to: z.union([z.string().email(), z.array(z.string().email()).min(1).max(10)]),
  subject: z.string().min(1).max(500),
  body: z.string().min(1).max(10000),
});

const InboxStepSchema = z.object({
  type: z.literal('inbox'),
  tool: z.enum(['list_messages', 'search_messages']).default('list_messages'),
  provider: z.enum(['microsoft', 'google', 'imap']).optional(),
  count: z.number().int().min(1).max(50).optional().default(20),
  folder: z.string().max(100).optional(),
  query: z.string().max(500).optional(),
  unreadOnly: z.boolean().optional().default(true),
});

/** Union of base step types (non-recursive) */
const BasePipelineStepSchema = z.discriminatedUnion('type', [
  WebSearchStepSchema,
  FetchUrlStepSchema,
  ExtractStepSchema,
  TransformStepSchema,
  FilterStepSchema,
  FormatStepSchema,
  EmailStepSchema,
  InboxStepSchema,
]);

const WhenStepSchema = z.object({
  type: z.literal('when'),
  condition: z.string().min(1).max(500),  // JS expression evaluated in QuickJS sandbox
  then: BasePipelineStepSchema,           // Step to execute if condition is truthy
});

/** Union of all step types including conditional */
const PipelineStepSchema = z.union([BasePipelineStepSchema, WhenStepSchema]);

/** Concrete step types */
export type BasePipelineStep = z.infer<typeof BasePipelineStepSchema>;
export type WhenStep = z.infer<typeof WhenStepSchema>;
export type PipelineStep = z.infer<typeof PipelineStepSchema>;

// ============================================================================
// Skill Definition Schema
// ============================================================================

const SkillNameSchema = z.string()
  .regex(/^[a-z][a-z0-9_]{2,39}$/, 'Skill name must be 3-40 lowercase alphanumeric/underscore chars, starting with a letter');

const InputPropertySchema = z.object({
  type: z.enum(['string', 'number', 'boolean']),
  description: z.string().min(1).max(500),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

const SkillInputSchema = z.object({
  type: z.literal('object'),
  properties: z.record(z.string(), InputPropertySchema),
  required: z.array(z.string()).optional(),
});

export const SkillDefinitionSchema = z.object({
  name: SkillNameSchema,
  displayName: z.string().min(1).max(100),
  description: z.string().min(10).max(1000),
  domain: z.string().min(1).max(50).default('Custom'),
  inputSchema: SkillInputSchema,
  steps: z.array(PipelineStepSchema).min(1).max(10),
  riskLevel: z.enum(['low', 'medium', 'high']).default('medium'),
  minSandboxLevel: z.enum(['ADAPTIVE', 'OPEN']).default('ADAPTIVE'),
});

export type SkillDefinition = z.infer<typeof SkillDefinitionSchema>;

// ============================================================================
// Validation Result
// ============================================================================

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  /** Sanitized definition (after defaults applied) — only set if valid */
  definition?: SkillDefinition;
}

// ============================================================================
// Validation Functions
// ============================================================================

/**
 * Validate a skill pipeline definition.
 * Runs both Zod schema validation and security checks.
 */
export function validateSkillDefinition(
  input: unknown,
  existingSkillCount: number = 0,
  limits?: { skillMaxPerOrg?: number; skillMaxSteps?: number; skillCodeMaxChars?: number },
): ValidationResult {
  const errors: string[] = [];

  // Phase 1: Zod schema validation
  const parsed = SkillDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    const issues = (parsed as any).error?.issues || [];
    for (const issue of issues) {
      errors.push(`${issue.path.join('.')}: ${issue.message}`);
    }
    return { valid: false, errors };
  }

  const definition = parsed.data;

  // Phase 2: Reserved name check
  if (RESERVED_TOOL_NAMES.has(definition.name)) {
    if (BUILT_IN_COMPOUND_SKILLS.has(definition.name)) {
      errors.push(`"${definition.name}" already exists as a built-in compound skill. Use it directly — no need to build a custom version. Just call ${definition.name} as a tool.`);
    } else {
      errors.push(`Skill name "${definition.name}" is reserved (shadows a built-in tool)`);
    }
  }
  if (RESERVED_SERVER_NAMES.has(definition.name)) {
    errors.push(`Skill name "${definition.name}" is reserved (shadows a built-in server)`);
  }

  // Phase 3: Org capacity check
  const maxPerOrg = limits?.skillMaxPerOrg ?? 20;
  if (existingSkillCount >= maxPerOrg) {
    errors.push(`Organization has reached the maximum of ${maxPerOrg} dynamic skills. Remove or disable existing skills first.`);
  }

  // Phase 3b: Total step count including inner `when.then` steps
  const maxSteps = limits?.skillMaxSteps ?? 10;
  const totalStepCount = definition.steps.reduce((count, step) => {
    return count + 1 + (step.type === 'when' ? 1 : 0);
  }, 0);
  if (totalStepCount > maxSteps) {
    errors.push(`Pipeline has ${totalStepCount} total steps (including when.then inner steps). Maximum is ${maxSteps}.`);
  }

  // Phase 4: Security checks per step
  const codeMaxChars = limits?.skillCodeMaxChars ?? 1000;
  for (let i = 0; i < definition.steps.length; i++) {
    const step = definition.steps[i];
    const stepErrors = validateStep(step, i, definition.steps.length, codeMaxChars);
    errors.push(...stepErrors);
  }

  // Phase 5: Step reference validation (checks both top-level and when.then steps)
  for (let i = 0; i < definition.steps.length; i++) {
    const stepsToCheck: PipelineStep[] = [definition.steps[i]];
    if (definition.steps[i].type === 'when') {
      stepsToCheck.push((definition.steps[i] as WhenStep).then);
    }
    for (const step of stepsToCheck) {
      if (step.type === 'extract') {
        const refMatch = step.from.match(/^steps\[(\d+)\]/);
        if (refMatch) {
          const refIndex = parseInt(refMatch[1]);
          if (refIndex >= i) {
            errors.push(`Step ${i}: extract references steps[${refIndex}] which hasn't executed yet (forward reference)`);
          }
        }
      }
    }
  }

  // Phase 6: Template reference validation in all string fields (checks both top-level and when.then steps)
  for (let i = 0; i < definition.steps.length; i++) {
    const stepsToCheck: PipelineStep[] = [definition.steps[i]];
    if (definition.steps[i].type === 'when') {
      stepsToCheck.push((definition.steps[i] as WhenStep).then);
    }
    for (const step of stepsToCheck) {
      const templates = extractTemplateRefs(step);
      for (const tmpl of templates) {
        const refMatch = tmpl.match(/^steps\[(\d+)\]/);
        if (refMatch) {
          const refIndex = parseInt(refMatch[1]);
          if (refIndex >= i) {
            errors.push(`Step ${i}: template "{{${tmpl}}}" references a future step`);
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, errors: [], definition };
}

/**
 * Validate a single pipeline step for security issues.
 */
function validateStep(step: PipelineStep, index: number, totalSteps: number, codeMaxChars: number = 1000): string[] {
  const errors: string[] = [];
  const prefix = `Step ${index}`;

  switch (step.type) {
    case 'fetch_url': {
      // URL scheme enforcement
      const url = resolveStaticUrl(step.url);
      if (url) {
        if (!url.startsWith('https://')) {
          errors.push(`${prefix}: fetch_url requires https:// scheme (got: ${url.slice(0, 30)}...)`);
        }
        // Check for blocked hostnames
        try {
          const hostname = new URL(url).hostname;
          for (const pattern of BLOCKED_HOSTNAME_PATTERNS) {
            if (pattern.test(hostname)) {
              errors.push(`${prefix}: fetch_url blocks internal hostname "${hostname}"`);
              break;
            }
          }
        } catch {
          // URL with templates — validated at runtime
        }
      }
      break;
    }

    case 'transform':
    case 'filter': {
      // Code string security validation
      for (const pattern of BLOCKED_CODE_PATTERNS) {
        if (pattern.test(step.code)) {
          const match = step.code.match(pattern);
          errors.push(`${prefix}: ${step.type} code contains blocked pattern: "${match?.[0]}"`);
        }
      }

      // Code length double-check (Zod enforces max 1000 base, autotune may override)
      if (step.code.length > codeMaxChars) {
        errors.push(`${prefix}: ${step.type} code exceeds ${codeMaxChars} character limit`);
      }
      break;
    }

    case 'email': {
      // Email step should be last or near-last (after data gathering)
      if (index < totalSteps - 2) {
        // Just a warning — not a hard error
      }
      break;
    }

    case 'when': {
      // Condition string security validation (same rules as transform/filter code)
      for (const pattern of BLOCKED_CODE_PATTERNS) {
        if (pattern.test(step.condition)) {
          const match = step.condition.match(pattern);
          errors.push(`${prefix}: when condition contains blocked pattern: "${match?.[0]}"`);
        }
      }

      if (step.condition.length > 500) {
        errors.push(`${prefix}: when condition exceeds 500 character limit`);
      }

      // Recursively validate the inner `then` step
      const thenErrors = validateStep(step.then, index, totalSteps);
      errors.push(...thenErrors.map(e => e.replace(prefix, `${prefix} (then)`)));
      break;
    }
  }

  return errors;
}

/**
 * If a URL has no template interpolation, return it as-is for static validation.
 * If it contains {{...}}, return null (dynamic — validated at runtime).
 */
function resolveStaticUrl(url: string): string | null {
  if (url.includes('{{')) return null;
  return url;
}

/**
 * Extract all template references ({{...}}) from a pipeline step's string fields.
 * For `when` steps, also extracts from the `condition` and the inner `then` step.
 */
function extractTemplateRefs(step: PipelineStep): string[] {
  const refs: string[] = [];
  const templateRegex = /\{\{([^}]+)\}\}/g;

  // Check all string fields
  for (const [key, value] of Object.entries(step)) {
    if (typeof value === 'string') {
      let match;
      while ((match = templateRegex.exec(value)) !== null) {
        refs.push(match[1].trim());
      }
    }
    // Recurse into `then` step for `when` type
    if (key === 'then' && typeof value === 'object' && value !== null) {
      refs.push(...extractTemplateRefs(value as PipelineStep));
    }
  }

  return refs;
}

// ============================================================================
// Template Interpolation
// ============================================================================

/**
 * Resolve template variables in a string.
 * Supports: {{input.fieldName}}, {{steps[N].output}}, {{steps[N].output.field}}
 */
export function interpolateTemplate(
  template: string,
  input: Record<string, unknown>,
  stepResults: Array<{ output: unknown }>,
): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (_, expr: string) => {
    const trimmed = expr.trim();

    // {{input.fieldName}}
    if (trimmed.startsWith('input.')) {
      const field = trimmed.slice(6);
      const value = input[field];
      return value !== undefined ? String(value) : '';
    }

    // {{steps[N].output}} or {{steps[N].output.field}}
    const stepMatch = trimmed.match(/^steps\[(\d+)\]\.output(?:\.(.+))?$/);
    if (stepMatch) {
      const stepIndex = parseInt(stepMatch[1]);
      const subField = stepMatch[2];

      if (stepIndex >= stepResults.length) return '';

      const output = stepResults[stepIndex].output;
      if (subField && typeof output === 'object' && output !== null) {
        // Dot-notation field access (one level deep for safety)
        const val = (output as Record<string, unknown>)[subField];
        return val !== undefined ? String(val) : '';
      }

      return typeof output === 'string' ? output : JSON.stringify(output ?? '');
    }

    // Unknown template — return empty
    return '';
  });
}
