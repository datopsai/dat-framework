// ============================================================================
// Skill Engine — Pipeline execution for dynamic skills
// Dispatches each pipeline step to the appropriate executor:
//   - web_search  → doSearch() from skillHelpers
//   - fetch_url   → scrapeUrl() from skillHelpers (uses safeFetch — SSRF safe)
//   - extract     → regex extraction from previous step output
//   - transform   → executeSandboxed() from skillSandbox (QuickJS WASM)
//   - filter      → executeSandboxed() from skillSandbox (QuickJS WASM)
//   - format      → Mustache-style template interpolation
//   - email       → callEmailMcp() from skillHelpers (send)
//   - inbox       → callEmailMcp() from skillHelpers (read: list_messages, search_messages)
//   - when        → conditional skip: evaluate condition in sandbox, execute inner
//                   `then` step if truthy, skip (output null) if falsy
//
// Template resolution: {{input.X}} and {{steps[N].output}} in all string fields.
// SkillTrace logging for every step.
// Error handling: partial trace + error on step failure (no crash).
// ============================================================================

import { logger } from '../index';
import { ToolResult } from '../types';
import { truncateOutput } from '../lib/networkSecurity';
import {
  SkillTrace,
  doSearch,
  scrapeUrl,
  callEmailMcp,
} from '../mcp-servers/skillHelpers';
import {
  interpolateTemplate,
  type SkillDefinition,
  type PipelineStep,
  type WhenStep,
} from './skillValidator';
import { executeSandboxed } from './skillSandbox';

/** Maximum total output size for a skill execution */
const MAX_SKILL_OUTPUT = 20000;

/**
 * Maximum skill nesting depth (defense against recursive skill invocation).
 * Even though the current DSL has no "call_skill" step type, this guard
 * prevents future regressions if one is ever added.
 */
const MAX_SKILL_NESTING_DEPTH = 3;

/** Tracks current nesting depth per async execution context. */
let _currentNestingDepth = 0;

// ============================================================================
// Step Result
// ============================================================================

interface StepResult {
  success: boolean;
  output: unknown;
  error?: string;
}

// ============================================================================
// Pipeline Executor
// ============================================================================

/**
 * Execute a dynamic skill pipeline.
 * Runs each step sequentially, passing outputs forward via template interpolation.
 *
 * Recursion guard: Tracks nesting depth to prevent infinite recursion if a
 * future step type allows skill-to-skill invocation.
 */
export async function executeSkillPipeline(
  definition: SkillDefinition,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  // Recursion depth guard
  if (_currentNestingDepth >= MAX_SKILL_NESTING_DEPTH) {
    return {
      success: false,
      output: '',
      error: `Skill nesting depth exceeded (max ${MAX_SKILL_NESTING_DEPTH}). Dynamic skills cannot recursively invoke other dynamic skills.`,
    };
  }

  _currentNestingDepth++;
  try {
    return await _executeSkillPipelineInner(definition, args);
  } finally {
    _currentNestingDepth--;
  }
}

/** Inner pipeline executor (wrapped by recursion guard). */
async function _executeSkillPipelineInner(
  definition: SkillDefinition,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const trace = new SkillTrace(`dynamic:${definition.name}`);
  const stepResults: StepResult[] = [];
  const input = args;

  for (let i = 0; i < definition.steps.length; i++) {
    const step = definition.steps[i];
    const resolvedStep = resolveStepTemplates(step, input, stepResults);

    const stepStart = Date.now();
    let result: StepResult;

    try {
      result = await executeStep(resolvedStep, input, stepResults);
    } catch (error: any) {
      result = {
        success: false,
        output: null,
        error: error.message,
      };
    }

    const durationMs = Date.now() - stepStart;
    const resultSummary = result.success
      ? summarizeOutput(result.output)
      : `FAILED: ${result.error}`;

    trace.add(`step${i}:${step.type}`, resultSummary, durationMs);
    stepResults.push(result);

    // If a step fails, return partial trace + error
    if (!result.success) {
      const output = trace.format() + `\n## Pipeline Failed at Step ${i} (${step.type})\n\nError: ${result.error}\n`;
      return {
        success: false,
        output: truncateOutput(output, MAX_SKILL_OUTPUT),
        error: `Step ${i} (${step.type}) failed: ${result.error}`,
      };
    }
  }

  // All steps succeeded — format final output
  const lastResult = stepResults[stepResults.length - 1];
  const formattedOutput = formatFinalOutput(definition, lastResult, trace);

  return {
    success: true,
    output: truncateOutput(formattedOutput, MAX_SKILL_OUTPUT),
  };
}

// ============================================================================
// Step Dispatcher
// ============================================================================

/**
 * Execute a single pipeline step.
 */
async function executeStep(
  step: PipelineStep,
  input: Record<string, unknown>,
  previousResults: StepResult[],
): Promise<StepResult> {
  switch (step.type) {
    case 'web_search':
      return executeWebSearch(step);

    case 'fetch_url':
      return executeFetchUrl(step);

    case 'extract':
      return executeExtract(step, previousResults);

    case 'transform':
      return executeTransform(step, input, previousResults);

    case 'filter':
      return executeFilter(step, input, previousResults);

    case 'format':
      return executeFormat(step);

    case 'email':
      return executeEmail(step);

    case 'inbox':
      return executeInbox(step);

    case 'when':
      return executeWhen(step as WhenStep, input, previousResults);

    default:
      return { success: false, output: null, error: `Unknown step type: ${(step as any).type}` };
  }
}

// ============================================================================
// Step Executors
// ============================================================================

async function executeWebSearch(step: { query: string; count?: number }): Promise<StepResult> {
  const result = await doSearch(step.query, step.count || 5);
  if (!result.success) {
    return { success: false, output: null, error: result.error || 'Search failed' };
  }
  // Parse formatted text into structured array for transform/filter steps.
  // Raw doSearch returns "[N] Title\n    URL\n    Description" text — not usable
  // in sandbox code. Convert to [{title, url, snippet}] so transform code can
  // access fields like steps[0].output[0].title.
  const structured = parseSearchOutput(String(result.output));
  return { success: true, output: structured.length > 0 ? structured : result.output };
}

/**
 * Parse formatted search output into structured array.
 * Input format: "[N] Title\n    URL\n    Description\n\n[N+1] ..."
 */
function parseSearchOutput(text: string): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  const blocks = text.split(/\n\n/);

  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (lines.length === 0) continue;

    // First line: [N] Title
    const titleMatch = lines[0].match(/^\[\d+\]\s+(.*)/);
    if (!titleMatch) continue;

    const title = titleMatch[1] || '';
    // Second line is URL if it starts with http
    const url = lines.length > 1 && /^https?:\/\//.test(lines[1]) ? lines[1] : '';
    // Remaining lines are the snippet
    const snippetStart = url ? 2 : 1;
    const snippet = lines.slice(snippetStart).join(' ');

    if (title) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

async function executeFetchUrl(step: { url: string }): Promise<StepResult> {
  // Runtime URL validation (Layer 3 — TOCTOU prevention)
  // scrapeUrl() internally uses safeFetch() which blocks SSRF
  const result = await scrapeUrl(step.url);
  if (!result.success) {
    return { success: false, output: null, error: result.error || 'Fetch failed' };
  }
  return { success: true, output: result.content };
}

/**
 * Normalize PCRE inline flags to JavaScript RegExp flags.
 * LLMs often generate PCRE patterns like (?s), (?i), (?m), (?x) which are
 * not supported as inline flags by JavaScript's RegExp constructor.
 *
 * Strategy: Strip PCRE inline flag groups from the pattern and merge the
 * corresponding JS flags into the flags string.
 *
 * PCRE → JS mapping:
 *   (?s)  → 's' flag (dotAll — '.' matches newlines)
 *   (?i)  → 'i' flag (case-insensitive)
 *   (?m)  → 'm' flag (multiline — ^ and $ match line boundaries)
 *   (?x)  → stripped (free-spacing mode — no JS equivalent, comments removed)
 *   (?si) → 's' + 'i' flags (combined inline flags)
 */
function normalizePcreFlags(pattern: string, baseFlags: string): { pattern: string; flags: string } {
  let normalizedPattern = pattern;
  let flags = baseFlags;

  // Match PCRE inline flag groups: (?s), (?i), (?m), (?x), (?si), (?ism), etc.
  // Only match standalone flag groups — NOT lookaheads (?=), lookbehinds (?<), etc.
  const pcreInlineFlagRegex = /\(\?([simx]+)\)/g;
  let flagMatch;

  while ((flagMatch = pcreInlineFlagRegex.exec(normalizedPattern)) !== null) {
    const pcreFlags = flagMatch[1];
    for (const f of pcreFlags) {
      if ((f === 's' || f === 'i' || f === 'm') && !flags.includes(f)) {
        flags += f;
      }
      // 'x' (free-spacing) has no JS equivalent — just strip the group
    }
  }

  // Remove all PCRE inline flag groups from the pattern
  normalizedPattern = normalizedPattern.replace(/\(\?[simx]+\)/g, '');

  return { pattern: normalizedPattern, flags };
}

function executeExtract(
  step: { pattern: string; from: string; flags?: string },
  previousResults: StepResult[],
): StepResult {
  // Resolve the source from previous step output
  const refMatch = step.from.match(/^steps\[(\d+)\]/);
  if (!refMatch) {
    return { success: false, output: null, error: `Invalid step reference: ${step.from}` };
  }

  const refIndex = parseInt(refMatch[1]);
  if (refIndex >= previousResults.length) {
    return { success: false, output: null, error: `Step reference out of bounds: steps[${refIndex}]` };
  }

  // If source is structured (array/object), stringify it for regex extraction
  const rawOutput = previousResults[refIndex].output;
  const source = typeof rawOutput === 'string'
    ? rawOutput
    : JSON.stringify(rawOutput, null, 2) || '';

  try {
    // Normalize PCRE inline flags ((?s), (?i), etc.) to JS RegExp flags
    const baseFlags = step.flags || 'gi';
    const { pattern: normalizedPattern, flags } = normalizePcreFlags(step.pattern, baseFlags);

    const regex = new RegExp(normalizedPattern, flags);
    const matches: string[] = [];
    let match;

    while ((match = regex.exec(source)) !== null) {
      // Prefer capture group 1 if present, otherwise use full match
      matches.push(match[1] || match[0]);
      // Prevent infinite loop on zero-length matches
      if (match[0].length === 0) regex.lastIndex++;
      if (matches.length >= 100) break; // Safety cap
    }

    return {
      success: true,
      output: matches.length === 1 ? matches[0] : matches,
    };
  } catch (error: any) {
    return { success: false, output: null, error: `Regex error: ${error.message}` };
  }
}

async function executeTransform(
  step: { code: string },
  input: Record<string, unknown>,
  previousResults: StepResult[],
): Promise<StepResult> {
  // Build sandbox context with named fields:
  //   args  = user-provided input (e.g., { city: "Austin" })
  //   steps = previous step results (e.g., [{ output: [{title, url, snippet}] }])
  const context: Record<string, unknown> = {
    args: input,
    steps: previousResults.map(r => ({ output: r.output })),
  };

  // Prepend variable shortcuts so transform code can use clean syntax:
  //   args.city          instead of input.args.city
  //   steps[0].output    instead of input.steps[0].output
  const codeWithPreamble = `var args = input.args; var steps = input.steps; ${step.code}`;

  const result = await executeSandboxed(codeWithPreamble, context);
  if (!result.success) {
    return { success: false, output: null, error: result.error };
  }
  return { success: true, output: result.output };
}

async function executeFilter(
  step: { code: string },
  input: Record<string, unknown>,
  previousResults: StepResult[],
): Promise<StepResult> {
  // Same context structure as transform
  const context: Record<string, unknown> = {
    args: input,
    steps: previousResults.map(r => ({ output: r.output })),
  };

  const codeWithPreamble = `var args = input.args; var steps = input.steps; ${step.code}`;

  const result = await executeSandboxed(codeWithPreamble, context);
  if (!result.success) {
    return { success: false, output: null, error: result.error };
  }
  return { success: true, output: result.output };
}

function executeFormat(step: { template: string }): StepResult {
  // Template is already resolved via resolveStepTemplates before dispatch
  return { success: true, output: step.template };
}

async function executeEmail(step: { to: string | string[]; subject: string; body: string }): Promise<StepResult> {
  const toArray = Array.isArray(step.to) ? step.to : [step.to];
  const result = await callEmailMcp('send_message', {
    to: toArray,
    subject: step.subject,
    body: step.body,
  });

  if (!result.success) {
    return { success: false, output: null, error: result.error || 'Email send failed' };
  }
  return { success: true, output: `Email sent to ${toArray.join(', ')}` };
}

async function executeInbox(
  step: { tool?: string; provider?: string; count?: number; folder?: string; query?: string; unreadOnly?: boolean },
): Promise<StepResult> {
  const toolName = step.tool || 'list_messages';
  const toolArgs: Record<string, unknown> = {};

  if (step.count) toolArgs.count = step.count;
  if (step.folder) toolArgs.folder = step.folder;
  if (step.unreadOnly !== undefined) toolArgs.unreadOnly = step.unreadOnly;
  if (step.query && toolName === 'search_messages') toolArgs.query = step.query;

  const result = await callEmailMcp(toolName, toolArgs, step.provider);
  if (!result.success) {
    return { success: false, output: null, error: result.error || 'Inbox read failed' };
  }
  return { success: true, output: result.output };
}

async function executeWhen(
  step: WhenStep,
  input: Record<string, unknown>,
  previousResults: StepResult[],
): Promise<StepResult> {
  // Evaluate condition in QuickJS sandbox (same as transform/filter)
  const context: Record<string, unknown> = {
    args: input,
    steps: previousResults.map(r => ({ output: r.output })),
  };

  const conditionCode = `var args = input.args; var steps = input.steps; ${step.condition}`;
  const conditionResult = await executeSandboxed(conditionCode, context);

  if (!conditionResult.success) {
    return { success: false, output: null, error: `when condition error: ${conditionResult.error}` };
  }

  // If condition is falsy, skip — record as skipped with null output
  if (!conditionResult.output) {
    return { success: true, output: null };
  }

  // Condition is truthy — execute the inner `then` step
  const resolvedThen = resolveStepTemplates(step.then, input, previousResults);

  return executeStep(resolvedThen, input, previousResults);
}

// ============================================================================
// Template Resolution
// ============================================================================

/**
 * Resolve template variables in all string fields of a pipeline step.
 * Creates a new step object with interpolated values.
 */
function resolveStepTemplates(
  step: PipelineStep,
  input: Record<string, unknown>,
  stepResults: StepResult[],
): PipelineStep {
  const wrappedResults = stepResults.map(r => ({ output: r.output }));
  const resolved: Record<string, unknown> = { ...step };

  for (const [key, value] of Object.entries(step)) {
    if (typeof value === 'string' && value.includes('{{')) {
      resolved[key] = interpolateTemplate(value, input, wrappedResults);
    }
  }

  return resolved as PipelineStep;
}

// ============================================================================
// Output Formatting
// ============================================================================

/**
 * Summarize step output for trace logging.
 */
function summarizeOutput(output: unknown): string {
  if (output === null || output === undefined) return 'null';
  if (typeof output === 'string') return `${output.length} chars`;
  if (Array.isArray(output)) return `${output.length} items`;
  if (typeof output === 'object') return `object (${Object.keys(output as object).length} keys)`;
  return String(output).slice(0, 50);
}

/**
 * Format the final pipeline output combining trace and last step result.
 */
function formatFinalOutput(
  definition: SkillDefinition,
  lastResult: StepResult,
  trace: SkillTrace,
): string {
  let output = trace.format();
  output += `## ${definition.displayName}\n\n`;

  const lastOutput = lastResult.output;
  if (typeof lastOutput === 'string') {
    output += lastOutput;
  } else if (Array.isArray(lastOutput)) {
    output += JSON.stringify(lastOutput, null, 2);
  } else if (typeof lastOutput === 'object' && lastOutput !== null) {
    output += JSON.stringify(lastOutput, null, 2);
  } else {
    output += String(lastOutput);
  }

  return output;
}
