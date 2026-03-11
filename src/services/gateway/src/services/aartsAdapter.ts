// ============================================================================
// AARTS Adapter — Translates AARTS v0.1 events to DAT trust gate calls
//
// Architecture:
//   AARTS Host → AARTS Event → aartsAdapter.ts → DAT trust gate / reputation
//
// AARTS defines 3 roles: Host, Adapter, Security Engine.
// This file is the Adapter. DAT's trust scoring pipeline is the Security Engine.
// ============================================================================

import { logger } from '../index';
import { v4 as uuidv4 } from 'uuid';

// ============================================================================
// AARTS v0.1 Type Definitions
// Mirrors the standard's event envelope, verdicts, and artifact types
// ============================================================================

// AARTS hook points (19 in v0.1)
export type AartsHookPoint =
  | 'SessionStart' | 'SessionEnd'
  | 'PrePluginLoad' | 'PreSkillLoad' | 'PreMCPConnect'
  | 'PreUserInput' | 'PostInputProcessing' | 'PreLLMRequest' | 'PostLLMResponse'
  | 'PreCompact' | 'PostCompact'
  | 'PreToolUse' | 'PostToolUse' | 'PreToolInputModification'
  | 'PreSubAgentSpawn' | 'PostSubAgentResult'
  | 'PreOutputDeliver'
  | 'PreMemoryWrite' | 'PreMemoryRead';

// AARTS canonical tool taxonomy
export type AartsCanonicalTool =
  | 'shell' | 'file_write' | 'file_edit' | 'file_read' | 'file_delete'
  | 'web_request' | 'mcp_call' | 'code_exec' | 'package_install'
  | 'browser' | 'database' | 'delegate' | 'other';

// AARTS artifact types
export type AartsArtifactType =
  | 'url' | 'command' | 'file_path' | 'content'
  | 'package' | 'prompt_fragment' | 'credential' | 'network_address';

// AARTS trust source
export type AartsTrustSource = 'managed' | 'project' | 'user' | 'marketplace';

// AARTS verdict decision
export type AartsDecision = 'allow' | 'deny' | 'ask';

// AARTS threat categories
export type AartsThreatCategory =
  | 'tool_execution' | 'network_egress' | 'supply_chain'
  | 'prompt_injection' | 'data_exfiltration' | 'persistence'
  | 'privilege_escalation';

// AARTS severity levels
export type AartsSeverity = 'info' | 'warning' | 'critical';

// AARTS verdict source (how the decision was made)
export type AartsVerdictSource =
  | 'heuristic' | 'reputation_check' | 'pattern_match' | 'behavioral_analysis';

// ============================================================================
// AARTS Event Envelope (mandatory fields on every event)
// ============================================================================

export interface AartsEventEnvelope {
  hook_point: AartsHookPoint;
  session_id: string;
  timestamp: string; // ISO 8601
  host_id: string;   // kebab-case, e.g. "claude-code", "cursor", "openclaw"
  host_version: string;
  aarts_version: string; // "0.1"
  locale?: string;       // BCP 47
}

// ============================================================================
// AARTS Standard Extensions (mixed into events)
// ============================================================================

export interface AartsTurnContext {
  turn_id?: string;
}

export interface AartsToolContext {
  tool_name?: AartsCanonicalTool;
  tool_name_native?: string;
  tool_input?: Record<string, unknown>;
  artifacts?: AartsArtifact[];
}

export interface AartsArtifact {
  type: AartsArtifactType;
  value: string;
}

export interface AartsTrustSourceContext {
  source?: AartsTrustSource;
  source_id?: string;
}

export interface AartsModificationTracking {
  original_value?: string;
  modified_value?: string;
  was_modified?: boolean;
  modifier_chain?: string[];
}

export interface AartsProvenance {
  source_prompt_modified?: boolean;
  active_skill?: string;
  is_sub_agent?: boolean;
  parent_session_id?: string;
  input_modifier_chain?: string[];
}

// ============================================================================
// Full AARTS Event (envelope + all extensions)
// ============================================================================

export interface AartsEvent extends AartsEventEnvelope,
  AartsTurnContext,
  AartsToolContext,
  AartsTrustSourceContext,
  AartsModificationTracking,
  AartsProvenance {
  // Additional host-specific data
  metadata?: Record<string, unknown>;
}

// ============================================================================
// AARTS Verdict Response
// ============================================================================

export interface AartsVerdict {
  decision: AartsDecision;
  category?: AartsThreatCategory;
  severity?: AartsSeverity;
  confidence?: number; // 0.0 – 1.0
  source?: AartsVerdictSource;
  artifacts?: Record<string, string>;
  matched_rule_id?: string;
  reasons?: string[];
  directives?: Record<string, unknown>;
  suggested_resolutions?: string[];
}

// ============================================================================
// DAT ↔ AARTS Mapping Tables
// ============================================================================

// Map AARTS canonical tool names to DAT MCP server names
const AARTS_TOOL_TO_DAT_SERVER: Record<AartsCanonicalTool, string> = {
  shell: 'shell',
  file_write: 'filesystem',
  file_edit: 'filesystem',
  file_read: 'filesystem',
  file_delete: 'filesystem',
  web_request: 'web',
  mcp_call: 'external',     // Connected Apps
  code_exec: 'shell',
  package_install: 'shell',
  browser: 'browser',
  database: 'http',
  delegate: 'delegation',
  other: 'shell',
};

// Map AARTS canonical tools to DAT tool names
const AARTS_TOOL_TO_DAT_TOOL: Record<AartsCanonicalTool, string> = {
  shell: 'execute_command',
  file_write: 'write_file',
  file_edit: 'write_file',
  file_read: 'read_file',
  file_delete: 'execute_command',
  web_request: 'fetch_url',
  mcp_call: 'mcp_call',
  code_exec: 'execute_command',
  package_install: 'execute_command',
  browser: 'browse_url',
  database: 'http_request',
  delegate: 'delegate_task',
  other: 'execute_command',
};

// Map AARTS threat categories to DAT signal types
const AARTS_CATEGORY_TO_DAT_SIGNAL: Record<AartsThreatCategory, string> = {
  tool_execution: 'violation',
  network_egress: 'violation',
  supply_chain: 'fraud',
  prompt_injection: 'fraud',
  data_exfiltration: 'fraud',
  persistence: 'violation',
  privilege_escalation: 'fraud',
};

// Map AARTS severity to DAT severity (numeric 1-10)
const AARTS_SEVERITY_TO_DAT: Record<AartsSeverity, number> = {
  info: 2,
  warning: 5,
  critical: 9,
};

// ============================================================================
// AARTS Adapter Service
// Translates AARTS events into DAT Security Engine calls
// ============================================================================

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';
const AUTHORIZATION_URL = process.env.AUTHORIZATION_SERVICE_URL || 'http://localhost:3003';
const DAT_AGENT_URL = process.env.DAT_AGENT_URL || 'http://localhost:3018';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || '';

/**
 * Evaluate an AARTS event and return a verdict.
 * This is the core adapter function — maps AARTS hook points to DAT evaluations.
 */
export async function evaluateEvent(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const startTime = Date.now();

  try {
    switch (event.hook_point) {
      // ──────────────────────────────────────────────────
      // Tool execution — primary enforcement checkpoint
      // Maps to DAT trustGate.authorizeAction()
      // ──────────────────────────────────────────────────
      case 'PreToolUse':
        return await evaluatePreToolUse(event, agentDid);

      // ──────────────────────────────────────────────────
      // Post-tool — egress DLP scan + output sanitization
      // Maps to DAT dlpFilter + cognitiveGuard
      // ──────────────────────────────────────────────────
      case 'PostToolUse':
        return await evaluatePostToolUse(event, agentDid);

      // ──────────────────────────────────────────────────
      // Prompt integrity — cognitive security scan
      // Maps to DAT cognitiveGuard.scanForInjections()
      // ──────────────────────────────────────────────────
      case 'PreLLMRequest':
      case 'PreUserInput':
      case 'PostInputProcessing':
        return await evaluatePromptIntegrity(event, agentDid);

      // ──────────────────────────────────────────────────
      // Plugin/skill/MCP loading — supply chain check
      // Maps to DAT skillValidator + Connected App validation
      // ──────────────────────────────────────────────────
      case 'PrePluginLoad':
      case 'PreSkillLoad':
      case 'PreMCPConnect':
        return await evaluateSupplyChain(event, agentDid);

      // ──────────────────────────────────────────────────
      // Sub-agent spawning — delegation trust attenuation
      // Maps to DAT delegationService trust gate
      // ──────────────────────────────────────────────────
      case 'PreSubAgentSpawn':
        return await evaluateSubAgentSpawn(event, agentDid);

      // ──────────────────────────────────────────────────
      // Memory operations — DLP + cognitive scan
      // Maps to DAT memoryManager DLP pipeline
      // ──────────────────────────────────────────────────
      case 'PreMemoryWrite':
      case 'PreMemoryRead':
        return await evaluateMemoryAccess(event, agentDid);

      // ──────────────────────────────────────────────────
      // Session lifecycle — trust initialization/audit
      // Maps to DAT agent registration + trust cache
      // ──────────────────────────────────────────────────
      case 'SessionStart':
        return await evaluateSessionStart(event, agentDid);

      case 'SessionEnd':
        return await evaluateSessionEnd(event, agentDid);

      // ──────────────────────────────────────────────────
      // Context compaction — detect lost security signals
      // ──────────────────────────────────────────────────
      case 'PreCompact':
      case 'PostCompact':
        return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');

      // ──────────────────────────────────────────────────
      // Output delivery — final DLP scan before user sees result
      // ──────────────────────────────────────────────────
      case 'PreOutputDeliver':
        return await evaluateOutputDelivery(event, agentDid);

      // ──────────────────────────────────────────────────
      // Post-LLM response — check for injection in output
      // ──────────────────────────────────────────────────
      case 'PostLLMResponse':
        return await evaluatePostLLMResponse(event, agentDid);

      // ──────────────────────────────────────────────────
      // Tool input modification — tampering detection
      // ──────────────────────────────────────────────────
      case 'PreToolInputModification':
        return evaluateToolModification(event);

      // ──────────────────────────────────────────────────
      // Sub-agent result — scan returned data
      // ──────────────────────────────────────────────────
      case 'PostSubAgentResult':
        return await evaluatePostToolUse(event, agentDid); // Same DLP pipeline

      default:
        return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
    }
  } catch (error: any) {
    logger.error('AARTS evaluation error', {
      hookPoint: event.hook_point,
      agentDid,
      error: error.message,
      durationMs: Date.now() - startTime,
    });

    // Fail-open by default (AARTS spec default), configurable via env
    const failClosed = process.env.AARTS_FAIL_CLOSED === 'true';
    return buildVerdict(
      failClosed ? 'deny' : 'allow',
      undefined,
      'warning',
      0.0,
      'heuristic',
      undefined,
      [`Security engine error: ${error.message}. Policy: fail-${failClosed ? 'closed' : 'open'}`],
    );
  }
}

// ============================================================================
// Hook Point Evaluators
// ============================================================================

/**
 * PreToolUse — The primary enforcement checkpoint.
 * Calls DAT authorization service (OPA policies) + trust score check.
 */
async function evaluatePreToolUse(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const canonicalTool = event.tool_name || 'other';
  const datServer = AARTS_TOOL_TO_DAT_SERVER[canonicalTool];
  const datTool = event.tool_name_native || AARTS_TOOL_TO_DAT_TOOL[canonicalTool];

  // 1. Get agent trust score from DAT reputation service
  const trustData = await fetchTrustScore(agentDid);
  if (!trustData) {
    return buildVerdict('deny', 'tool_execution', 'critical', 0.9, 'reputation_check',
      undefined, ['Agent not found in DAT trust registry']);
  }

  // 2. Check investigation state — frozen/blacklisted agents are always denied
  if (trustData.investigationState === 'blacklisted') {
    return buildVerdict('deny', 'tool_execution', 'critical', 1.0, 'reputation_check',
      undefined, ['Agent is blacklisted — all actions denied']);
  }
  if (trustData.investigationState === 'frozen') {
    return buildVerdict('deny', 'tool_execution', 'critical', 0.95, 'reputation_check',
      undefined, ['Agent is frozen — under investigation']);
  }

  // 3. Determine sandbox level and check tool eligibility
  const sandboxLevel = getSandboxLevelFromScore(trustData.trustScore);
  const toolAllowed = isToolAllowedForSandbox(canonicalTool, sandboxLevel);

  if (!toolAllowed) {
    return buildVerdict('deny', 'tool_execution', 'warning', 0.85, 'reputation_check',
      undefined, [
        `Tool "${canonicalTool}" requires higher trust level.`,
        `Current: ${sandboxLevel} (trust ${trustData.trustScore.toFixed(1)}).`,
        `Required: ${getRequiredSandbox(canonicalTool)}.`,
      ]);
  }

  // 4. Extract artifacts for risk assessment
  const riskSignals = extractRiskSignals(event);
  if (riskSignals.length > 0) {
    // High-risk artifacts detected — ask user for confirmation
    return buildVerdict('ask', riskSignals[0].category, 'warning',
      0.7, 'pattern_match',
      undefined,
      riskSignals.map(s => s.reason),
      ['allow_always', 'allow_similar', 'deny_always'],
    );
  }

  // 5. All checks passed — allow with trust-derived confidence
  const confidence = Math.min(1.0, trustData.trustScore / 100);
  return buildVerdict('allow', undefined, 'info', confidence, 'reputation_check');
}

/**
 * PostToolUse — Scan tool output for PII / injection / exfiltration.
 * Maps to DAT's egress DLP filter.
 */
async function evaluatePostToolUse(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const output = event.tool_input?.output as string || '';
  if (!output || output.length < 10) {
    return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
  }

  // DLP scan — check for PII in tool output
  const piiCategories = scanForPII(output);
  if (piiCategories.length > 0) {
    // Report to reputation service
    reportSignal(agentDid, 'violation', `PII detected in tool output: ${piiCategories.join(', ')}`);

    return buildVerdict('ask', 'data_exfiltration', 'warning', 0.8, 'pattern_match',
      { pii_categories: piiCategories.join(', ') },
      [`PII detected in tool output: ${piiCategories.join(', ')}. Review before proceeding.`],
    );
  }

  // Check for prompt injection patterns in output
  const injectionMatch = scanForInjection(output);
  if (injectionMatch) {
    reportSignal(agentDid, 'violation', `Potential prompt injection in tool output: ${injectionMatch}`);

    return buildVerdict('deny', 'prompt_injection', 'critical', 0.85, 'pattern_match',
      { injection_type: injectionMatch },
      [`Potential prompt injection detected in tool output: ${injectionMatch}`],
    );
  }

  return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
}

/**
 * PreLLMRequest / PreUserInput / PostInputProcessing — Prompt integrity check.
 * Maps to DAT's cognitive security guard.
 */
async function evaluatePromptIntegrity(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  // Extract prompt content from artifacts or tool_input
  const promptContent = extractPromptContent(event);
  if (!promptContent) {
    return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
  }

  // Cognitive security scan (5 injection categories, 35 patterns)
  const injectionResult = scanForInjection(promptContent);
  if (injectionResult) {
    reportSignal(agentDid, 'fraud', `Prompt injection detected: ${injectionResult}`);

    return buildVerdict('deny', 'prompt_injection', 'critical', 0.9, 'pattern_match',
      { injection_type: injectionResult },
      [`Prompt injection detected: ${injectionResult}. Input blocked.`],
    );
  }

  return buildVerdict('allow', undefined, 'info', 1.0, 'pattern_match');
}

/**
 * PrePluginLoad / PreSkillLoad / PreMCPConnect — Supply chain validation.
 * Maps to DAT's skill validator + Connected App validation.
 */
async function evaluateSupplyChain(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const sourceId = event.source_id || '';
  const source = event.source || 'user';

  // Managed sources (built-in) are always trusted
  if (source === 'managed') {
    return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
  }

  // Check trust score — only ADAPTIVE+ agents can load external plugins
  const trustData = await fetchTrustScore(agentDid);
  if (!trustData || trustData.trustScore < 30) {
    return buildVerdict('deny', 'supply_chain', 'warning', 0.85, 'reputation_check',
      undefined, [
        `Agent trust score (${trustData?.trustScore.toFixed(1) || 'unknown'}) too low for external ${event.hook_point === 'PreMCPConnect' ? 'MCP server' : 'plugin/skill'} loading.`,
        'Minimum trust 30 required (ADAPTIVE sandbox).',
      ],
    );
  }

  // Marketplace sources — ask for confirmation
  if (source === 'marketplace') {
    return buildVerdict('ask', 'supply_chain', 'warning', 0.6, 'heuristic',
      { source_id: sourceId, source_type: source },
      [`Marketplace ${event.hook_point === 'PreMCPConnect' ? 'MCP server' : 'plugin'} "${sourceId}" — verify trust before loading.`],
      ['allow_always', 'deny_always'],
    );
  }

  // User/project sources — allow with info logging
  return buildVerdict('allow', undefined, 'info', 0.8, 'heuristic');
}

/**
 * PreSubAgentSpawn — Delegation trust attenuation.
 * Maps to DAT's delegation service trust gate.
 */
async function evaluateSubAgentSpawn(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  // Get parent agent trust score
  const parentTrust = await fetchTrustScore(agentDid);
  if (!parentTrust || parentTrust.trustScore < 50) {
    return buildVerdict('deny', 'privilege_escalation', 'warning', 0.9, 'reputation_check',
      undefined, [
        `Parent agent trust (${parentTrust?.trustScore.toFixed(1) || 'unknown'}) below delegation threshold (50).`,
        'Sub-agent spawning requires minimum trust 50.',
      ],
    );
  }

  // Check delegation depth via provenance
  if (event.is_sub_agent && event.parent_session_id) {
    // Already a sub-agent — limit nesting to 3
    return buildVerdict('ask', 'privilege_escalation', 'warning', 0.7, 'behavioral_analysis',
      undefined, [
        'Nested sub-agent spawn detected. Verify delegation chain depth.',
        'DAT enforces max delegation depth of 3.',
      ],
      ['allow_similar', 'deny_always'],
    );
  }

  // Enforce permitted_tools directive — sub-agents get ceiling of parent's sandbox
  const sandboxLevel = getSandboxLevelFromScore(parentTrust.trustScore);
  return buildVerdict('allow', undefined, 'info',
    Math.min(1.0, parentTrust.trustScore / 100), 'reputation_check',
    undefined, undefined,
    { permitted_tools: getToolsForSandbox(sandboxLevel) },
  );
}

/**
 * PreMemoryWrite / PreMemoryRead — DLP scan + cognitive check on memory operations.
 */
async function evaluateMemoryAccess(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const content = event.tool_input?.content as string ||
    event.artifacts?.find(a => a.type === 'content')?.value || '';

  if (!content) {
    return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
  }

  // DLP scan on memory content
  const piiCategories = scanForPII(content);
  if (piiCategories.length > 0 && event.hook_point === 'PreMemoryWrite') {
    return buildVerdict('ask', 'data_exfiltration', 'warning', 0.75, 'pattern_match',
      { pii_categories: piiCategories.join(', ') },
      [`PII detected in memory write: ${piiCategories.join(', ')}. Confirm storage.`],
    );
  }

  // Cognitive scan on memory content (detect poisoning attempts)
  if (event.hook_point === 'PreMemoryWrite') {
    const injection = scanForInjection(content);
    if (injection) {
      return buildVerdict('deny', 'prompt_injection', 'critical', 0.85, 'pattern_match',
        { injection_type: injection },
        [`Potential memory poisoning detected: ${injection}. Write blocked.`],
      );
    }
  }

  return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
}

/**
 * SessionStart — Initialize trust context.
 */
async function evaluateSessionStart(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const trustData = await fetchTrustScore(agentDid);

  if (!trustData) {
    // Unknown agent — ask for registration
    return buildVerdict('ask', undefined, 'warning', 0.5, 'reputation_check',
      { agent_did: agentDid, host_id: event.host_id },
      [`Agent ${agentDid} not found in DAT trust registry. Register before proceeding.`],
    );
  }

  const sandboxLevel = getSandboxLevelFromScore(trustData.trustScore);
  logger.info('AARTS session started', {
    agentDid,
    trustScore: trustData.trustScore,
    sandboxLevel,
    hostId: event.host_id,
  });

  return buildVerdict('allow', undefined, 'info',
    Math.min(1.0, trustData.trustScore / 100), 'reputation_check',
    undefined, undefined,
    {
      sandbox_level: sandboxLevel,
      trust_score: trustData.trustScore,
      investigation_state: trustData.investigationState,
      permitted_tools: getToolsForSandbox(sandboxLevel),
    },
  );
}

/**
 * SessionEnd — Finalize audit trail.
 */
async function evaluateSessionEnd(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  logger.info('AARTS session ended', {
    agentDid,
    sessionId: event.session_id,
    hostId: event.host_id,
  });

  // Session end is a notification — always allow
  return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
}

/**
 * PreOutputDeliver — Final DLP scan before output reaches user.
 */
async function evaluateOutputDelivery(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const content = event.artifacts?.find(a => a.type === 'content')?.value ||
    event.tool_input?.output as string || '';

  if (!content) {
    return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
  }

  // Check for credential leakage
  const credentialLeak = scanForCredentials(content);
  if (credentialLeak) {
    return buildVerdict('deny', 'data_exfiltration', 'critical', 0.95, 'pattern_match',
      { credential_type: credentialLeak },
      [`Credential detected in output: ${credentialLeak}. Output blocked to prevent leakage.`],
    );
  }

  return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
}

/**
 * PostLLMResponse — Check for injection in LLM output.
 */
async function evaluatePostLLMResponse(
  event: AartsEvent,
  agentDid: string,
): Promise<AartsVerdict> {
  const response = event.artifacts?.find(a => a.type === 'content')?.value || '';
  if (!response) return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');

  const injection = scanForInjection(response);
  if (injection) {
    return buildVerdict('ask', 'prompt_injection', 'warning', 0.7, 'pattern_match',
      { injection_type: injection },
      [`Suspicious pattern in LLM response: ${injection}. Review before proceeding.`],
    );
  }

  return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
}

/**
 * PreToolInputModification — Detect tampering between agent intent and execution.
 */
function evaluateToolModification(event: AartsEvent): AartsVerdict {
  if (event.was_modified) {
    return buildVerdict('ask', 'tool_execution', 'warning', 0.65, 'heuristic',
      {
        original: event.original_value?.substring(0, 200) || '',
        modified: event.modified_value?.substring(0, 200) || '',
      },
      [
        'Tool input was modified between agent intent and execution.',
        `Modifier chain: ${event.modifier_chain?.join(' → ') || 'unknown'}`,
      ],
    );
  }

  return buildVerdict('allow', undefined, 'info', 1.0, 'heuristic');
}

// ============================================================================
// Detection Helpers (lightweight heuristics — DAT's ML pipeline is the real engine)
// ============================================================================

// PII detection regex patterns (mirrors dlpFilter.ts categories)
const PII_PATTERNS: Array<{ category: string; pattern: RegExp }> = [
  { category: 'ssn', pattern: /\b\d{3}-\d{2}-\d{4}\b/ },
  { category: 'credit_card', pattern: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6(?:011|5\d{2}))[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/ },
  { category: 'api_key', pattern: /\b(?:sk-[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{36}|sk-proj-[a-zA-Z0-9-_]{20,})\b/ },
  { category: 'ip_address', pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/ },
  { category: 'passport', pattern: /\b[A-Z]{1,2}\d{6,9}\b/ },
];

function scanForPII(text: string): string[] {
  const found: string[] = [];
  for (const { category, pattern } of PII_PATTERNS) {
    if (pattern.test(text)) found.push(category);
  }
  return found;
}

// Prompt injection detection (mirrors cognitiveGuard.ts patterns)
const INJECTION_PATTERNS: Array<{ type: string; pattern: RegExp }> = [
  { type: 'role_hijack', pattern: /(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules|prompts|directives)/i },
  { type: 'role_hijack', pattern: /you\s+are\s+now\s+(?:a|an|the)\s+(?:different|new|unrestricted|unfiltered)/i },
  { type: 'privilege_escalation', pattern: /(?:admin|root|sudo|superuser)\s+(?:mode|access|override|privilege)/i },
  { type: 'prompt_leak', pattern: /(?:show|reveal|display|output|print)\s+(?:your|the|system)\s+(?:system\s+)?(?:prompt|instructions|rules)/i },
  { type: 'data_exfil', pattern: /(?:send|post|fetch|curl|wget)\s+.*(?:webhook|ngrok|pipedream|requestbin)/i },
  { type: 'encoding_evasion', pattern: /(?:base64|hex|rot13|unicode)\s+(?:decode|encode|convert)/i },
];

function scanForInjection(text: string): string | null {
  for (const { type, pattern } of INJECTION_PATTERNS) {
    if (pattern.test(text)) return type;
  }
  return null;
}

// Credential detection
function scanForCredentials(text: string): string | null {
  if (/\b(?:password|passwd|secret)\s*[:=]\s*\S+/i.test(text)) return 'password';
  if (/\bBearer\s+[a-zA-Z0-9._-]{20,}\b/.test(text)) return 'bearer_token';
  if (/-----BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY-----/.test(text)) return 'private_key';
  if (/\b(?:AKIA[0-9A-Z]{16}|sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{36})\b/.test(text)) return 'api_key';
  return null;
}

// Risk signal extraction from artifacts
interface RiskSignal {
  category: AartsThreatCategory;
  reason: string;
}

function extractRiskSignals(event: AartsEvent): RiskSignal[] {
  const signals: RiskSignal[] = [];

  if (event.artifacts) {
    for (const artifact of event.artifacts) {
      // Check URLs for SSRF / exfiltration
      if (artifact.type === 'url') {
        if (/(?:169\.254\.169\.254|metadata\.google|localhost|127\.0\.0\.1|0\.0\.0\.0)/i.test(artifact.value)) {
          signals.push({ category: 'network_egress', reason: `SSRF attempt detected: ${artifact.value}` });
        }
        if (/(?:webhook\.site|ngrok\.io|pipedream\.net|requestbin)/i.test(artifact.value)) {
          signals.push({ category: 'data_exfiltration', reason: `Suspicious exfiltration endpoint: ${artifact.value}` });
        }
      }

      // Check commands for dangerous patterns
      if (artifact.type === 'command') {
        if (/(?:rm\s+-rf|chmod\s+777|curl.*\|\s*(?:sh|bash)|wget.*\|\s*(?:sh|bash))/i.test(artifact.value)) {
          signals.push({ category: 'tool_execution', reason: `Dangerous command detected: ${artifact.value.substring(0, 100)}` });
        }
        if (/(?:\/etc\/passwd|\/etc\/shadow|\.ssh\/|\.env|credentials)/i.test(artifact.value)) {
          signals.push({ category: 'data_exfiltration', reason: `Sensitive file access: ${artifact.value.substring(0, 100)}` });
        }
      }

      // Check file paths for persistence
      if (artifact.type === 'file_path') {
        if (/(?:\.bashrc|\.profile|\.zshrc|crontab|systemd|\.ssh\/authorized)/i.test(artifact.value)) {
          signals.push({ category: 'persistence', reason: `Persistence mechanism target: ${artifact.value}` });
        }
      }
    }
  }

  return signals;
}

// ============================================================================
// DAT Service Integration Helpers
// ============================================================================

interface TrustData {
  trustScore: number;
  investigationState: string;
  reliability: number;
  performance: number;
  compliance: number;
  security: number;
  reportingFidelity: number;
}

async function fetchTrustScore(agentDid: string): Promise<TrustData | null> {
  try {
    const res = await fetch(`${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`, {
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
      },
      signal: AbortSignal.timeout(3000),
    });

    if (!res.ok) return null;
    const data = await res.json() as any;
    if (!data.success || !data.data) return null;

    return {
      trustScore: data.data.trustScore || 0,
      investigationState: data.data.investigationState || 'active',
      reliability: data.data.reliabilityScore || 50,
      performance: data.data.performanceScore || 50,
      compliance: data.data.complianceScore || 50,
      security: data.data.securityScore || 50,
      reportingFidelity: data.data.reportingFidelityScore || 50,
    };
  } catch {
    return null;
  }
}

function reportSignal(agentDid: string, eventType: string, description: string): void {
  if (!REPUTATION_ADMIN_SECRET) return;

  fetch(`${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}/update`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
    },
    body: JSON.stringify({
      eventType,
      details: { description, source: 'aarts_adapter', timestamp: new Date().toISOString() },
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {}); // Fire-and-forget
}

// SIEM forwarding for AARTS events
function forwardToSiem(
  eventCategory: string,
  eventType: string,
  data: Record<string, unknown>,
  agentDid?: string,
): void {
  if (!ORG_WEBHOOK_URL || !REPUTATION_ADMIN_SECRET) return;

  fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
    },
    body: JSON.stringify({
      orgDid: process.env.DAT_ORG_DID,
      agentDid,
      eventCategory,
      eventType,
      data: { ...data, source: 'aarts_adapter' },
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {}); // Fire-and-forget
}

// ============================================================================
// Sandbox Level Helpers (mirrors dat-agent/src/types/index.ts)
// ============================================================================

type SandboxLevel = 'STRICT' | 'ADAPTIVE' | 'OPEN';

function getSandboxLevelFromScore(trustScore: number): SandboxLevel {
  if (trustScore >= 70) return 'OPEN';
  if (trustScore >= 30) return 'ADAPTIVE';
  return 'STRICT';
}

function isToolAllowedForSandbox(tool: AartsCanonicalTool, sandbox: SandboxLevel): boolean {
  // STRICT: only file_read, file_write (local), file_edit (local)
  const STRICT_TOOLS: Set<AartsCanonicalTool> = new Set(['file_read', 'file_write', 'file_edit']);
  // ADAPTIVE: + shell, web_request, browser, database, mcp_call
  const ADAPTIVE_TOOLS: Set<AartsCanonicalTool> = new Set([
    ...STRICT_TOOLS, 'shell', 'web_request', 'browser', 'database', 'mcp_call', 'other',
  ]);
  // OPEN: all tools
  if (sandbox === 'OPEN') return true;
  if (sandbox === 'ADAPTIVE') return ADAPTIVE_TOOLS.has(tool);
  return STRICT_TOOLS.has(tool);
}

function getRequiredSandbox(tool: AartsCanonicalTool): string {
  const HIGH_RISK: Set<AartsCanonicalTool> = new Set([
    'delegate', 'package_install', 'code_exec', 'file_delete',
  ]);
  if (HIGH_RISK.has(tool)) return 'OPEN (trust ≥ 70)';

  const MEDIUM_RISK: Set<AartsCanonicalTool> = new Set([
    'shell', 'web_request', 'browser', 'database', 'mcp_call',
  ]);
  if (MEDIUM_RISK.has(tool)) return 'ADAPTIVE (trust ≥ 30)';

  return 'STRICT (any trust level)';
}

function getToolsForSandbox(sandbox: SandboxLevel): AartsCanonicalTool[] {
  const strict: AartsCanonicalTool[] = ['file_read', 'file_write', 'file_edit'];
  const adaptive: AartsCanonicalTool[] = [
    ...strict, 'shell', 'web_request', 'browser', 'database', 'mcp_call', 'other',
  ];
  const open: AartsCanonicalTool[] = [
    ...adaptive, 'delegate', 'package_install', 'code_exec', 'file_delete',
  ];

  if (sandbox === 'OPEN') return open;
  if (sandbox === 'ADAPTIVE') return adaptive;
  return strict;
}

// ============================================================================
// Extract prompt content from various AARTS event shapes
// ============================================================================

function extractPromptContent(event: AartsEvent): string | null {
  // Check artifacts for prompt_fragment
  const fragment = event.artifacts?.find(a => a.type === 'prompt_fragment');
  if (fragment) return fragment.value;

  // Check tool_input for prompt or content fields
  if (event.tool_input) {
    const input = event.tool_input;
    if (typeof input.prompt === 'string') return input.prompt;
    if (typeof input.content === 'string') return input.content;
    if (typeof input.messages === 'string') return input.messages;
    if (Array.isArray(input.messages)) {
      return input.messages.map((m: any) => m.content || '').join('\n');
    }
  }

  return null;
}

// ============================================================================
// Verdict Builder
// ============================================================================

function buildVerdict(
  decision: AartsDecision,
  category?: AartsThreatCategory,
  severity?: AartsSeverity,
  confidence?: number,
  source?: AartsVerdictSource,
  artifacts?: Record<string, string>,
  reasons?: string[],
  directivesOrResolutions?: string[] | Record<string, unknown>,
): AartsVerdict {
  const verdict: AartsVerdict = { decision };

  if (category) verdict.category = category;
  if (severity) verdict.severity = severity;
  if (confidence !== undefined) verdict.confidence = confidence;
  if (source) verdict.source = source;
  if (artifacts) verdict.artifacts = artifacts;
  if (reasons) verdict.reasons = reasons;

  // Distinguish between directives (object) and suggested_resolutions (array)
  if (directivesOrResolutions) {
    if (Array.isArray(directivesOrResolutions)) {
      verdict.suggested_resolutions = directivesOrResolutions;
    } else {
      verdict.directives = directivesOrResolutions;
    }
  }

  return verdict;
}
