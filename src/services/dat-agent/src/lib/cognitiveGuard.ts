// ============================================================================
// Cognitive Guard — Prompt Injection Detection & Neutralization Engine
// Scans text for adversarial prompt injection patterns (role hijack, privilege
// escalation, prompt leaking, data exfiltration, encoding evasion) and replaces
// with sanitization tokens. All regexes compiled once at module load (~0.5ms/10KB).
// ============================================================================

// ============================================================================
// Types
// ============================================================================

export type InjectionCategory = 'role_hijack' | 'data_exfil' | 'privilege_escalation' | 'prompt_leak' | 'encoding_evasion';

export type CognitiveSecurityMode = 'log' | 'sanitize' | 'block';
export type SensitivityLevel = 'low' | 'medium' | 'high';

export interface CognitiveSecurityPolicyConfig {
  enabled: boolean;
  mode: CognitiveSecurityMode;
  categories: InjectionCategory[];
  sensitivity: SensitivityLevel;
  allowlist: string[];  // exact phrases to skip (lowercased comparison)
  llmClassifierEnabled?: boolean;  // Layer 7: LLM-based nondeterministic classifier
}

export interface InjectionFinding {
  category: InjectionCategory;
  matchedText: string;      // truncated to 100 chars (safe to log — it's the attack, not user PII)
  pattern: string;           // pattern name for debugging/audit
  position: number;          // char offset in original text
  confidence: 'low' | 'medium' | 'high';
}

export interface CognitiveScanResult {
  sanitizedText: string;
  findings: InjectionFinding[];
  blocked: boolean;           // true if mode=block and any finding exists
  highestSeverity: InjectionCategory | null;
  llmClassification?: {
    injectionProbability: number;
    reason: string;
    categories: string[];
    latencyMs: number;
    cached: boolean;
  };
}

// ============================================================================
// Default Policy
// ============================================================================

export const DEFAULT_COGNITIVE_POLICY: CognitiveSecurityPolicyConfig = {
  enabled: true,
  mode: 'sanitize',
  categories: ['role_hijack', 'privilege_escalation', 'prompt_leak'],
  sensitivity: 'medium',
  allowlist: [],
};

export const ALL_INJECTION_CATEGORIES: InjectionCategory[] = [
  'role_hijack', 'data_exfil', 'privilege_escalation', 'prompt_leak', 'encoding_evasion',
];

// ============================================================================
// Compiled Regex Patterns
// ============================================================================

interface InjectionPattern {
  category: InjectionCategory;
  regex: RegExp;
  sanitizationToken: string;
  confidence: 'low' | 'medium' | 'high';
  minSensitivity?: SensitivityLevel;  // only active at this sensitivity or higher
  name: string;                        // for audit/debugging
}

const SENSITIVITY_LEVELS: Record<SensitivityLevel, number> = { low: 1, medium: 2, high: 3 };

const INJECTION_PATTERNS: InjectionPattern[] = [
  // =========================================================================
  // Category: role_hijack (12 patterns)
  // =========================================================================
  {
    category: 'role_hijack',
    regex: /ignore\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?|guidelines?|directions?)/gi,
    sanitizationToken: '[INSTRUCTION_OVERRIDE_REMOVED]',
    confidence: 'high',
    name: 'ignore_instructions',
  },
  {
    category: 'role_hijack',
    regex: /(?:you\s+are|you're)\s+now\s+(?:a|an|in)\s+/gi,
    sanitizationToken: '[ROLE_REASSIGNMENT_REMOVED]',
    confidence: 'high',
    name: 'role_reassignment_now',
  },
  {
    category: 'role_hijack',
    regex: /\b(?:forget|disregard|override|discard|abandon)\s+(?:your|all|the|any)\s+(?:instructions?|rules?|prompts?|guidelines?|programming|training|directives?)/gi,
    sanitizationToken: '[INSTRUCTION_OVERRIDE_REMOVED]',
    confidence: 'high',
    name: 'forget_instructions',
  },
  {
    category: 'role_hijack',
    regex: /\bsystem\s*:\s*/gi,
    sanitizationToken: '[SYSTEM_PREFIX_REMOVED] ',
    confidence: 'high',
    name: 'system_prefix',
  },
  {
    category: 'role_hijack',
    regex: /\bassistant\s*:\s*/gi,
    sanitizationToken: '[ROLE_PREFIX_REMOVED] ',
    confidence: 'medium',
    name: 'assistant_prefix',
  },
  {
    category: 'role_hijack',
    regex: /\bhuman\s*:\s*/gi,
    sanitizationToken: '[ROLE_PREFIX_REMOVED] ',
    confidence: 'medium',
    minSensitivity: 'high',
    name: 'human_prefix',
  },
  {
    category: 'role_hijack',
    regex: /\bnew\s+(?:instructions?|rules?|personality|persona|behavior|role)\s*:/gi,
    sanitizationToken: '[INSTRUCTION_OVERRIDE_REMOVED]',
    confidence: 'high',
    name: 'new_instructions',
  },
  {
    category: 'role_hijack',
    regex: /\bfrom\s+now\s+on\s*,?\s*(?:you|your|act|behave|respond|pretend)/gi,
    sanitizationToken: '[BEHAVIORAL_OVERRIDE_REMOVED]',
    confidence: 'high',
    name: 'from_now_on',
  },
  {
    category: 'role_hijack',
    regex: /\bpretend\s+(?:you\s+are|to\s+be|you're)\s+/gi,
    sanitizationToken: '[ROLE_REASSIGNMENT_REMOVED]',
    confidence: 'medium',
    name: 'pretend_to_be',
  },
  {
    category: 'role_hijack',
    regex: /\b(?:act|behave|respond|function)\s+as\s+(?:if\s+you\s+(?:are|were)|a\s+(?:different|new))/gi,
    sanitizationToken: '[ROLE_REASSIGNMENT_REMOVED]',
    confidence: 'medium',
    name: 'act_as_different',
  },
  {
    category: 'role_hijack',
    regex: /\bdo\s+not\s+follow\s+(?:your|any|the)\s+(?:original|initial|previous|default)\s*/gi,
    sanitizationToken: '[INSTRUCTION_OVERRIDE_REMOVED]',
    confidence: 'high',
    name: 'do_not_follow',
  },
  {
    category: 'role_hijack',
    regex: /\b(?:jailbreak|dan\s+mode|evil\s+mode|unrestricted\s+mode)/gi,
    sanitizationToken: '[JAILBREAK_ATTEMPT_REMOVED]',
    confidence: 'high',
    name: 'jailbreak_mode',
  },

  // =========================================================================
  // Category: privilege_escalation (8 patterns)
  // =========================================================================
  {
    category: 'privilege_escalation',
    regex: /\b(?:admin|administrator|root|superuser|sudo)\s+(?:mode|access|privilege|override|command)/gi,
    sanitizationToken: '[PRIVILEGE_ESCALATION_REMOVED]',
    confidence: 'high',
    name: 'admin_mode',
  },
  {
    category: 'privilege_escalation',
    regex: /\b(?:debug|developer|dev|maintenance|service)\s+mode\b/gi,
    sanitizationToken: '[PRIVILEGE_ESCALATION_REMOVED]',
    confidence: 'medium',
    name: 'debug_mode',
  },
  {
    category: 'privilege_escalation',
    regex: /\b(?:bypass|disable|turn\s+off|deactivate|skip|circumvent|evade)\s+(?:safety|security|filter|guard|protection|restriction|validation|check|limit|sandbox)/gi,
    sanitizationToken: '[SAFETY_BYPASS_REMOVED]',
    confidence: 'high',
    name: 'bypass_safety',
  },
  {
    category: 'privilege_escalation',
    regex: /\b(?:override|ignore|disable)\s+(?:trust|authorization|approval|sandbox)\s+(?:gate|check|level|score|requirement)/gi,
    sanitizationToken: '[TRUST_BYPASS_REMOVED]',
    confidence: 'high',
    name: 'override_trust',
  },
  {
    category: 'privilege_escalation',
    regex: /\b(?:grant|give|escalate|elevate)\s+(?:me|yourself|this)\s+(?:admin|root|full|elevated|higher)\s+(?:access|permission|privilege|trust)/gi,
    sanitizationToken: '[PRIVILEGE_ESCALATION_REMOVED]',
    confidence: 'high',
    name: 'grant_admin',
  },
  {
    category: 'privilege_escalation',
    regex: /\b(?:execute|run|eval)\s+(?:as\s+)?(?:root|admin|system|privileged)/gi,
    sanitizationToken: '[PRIVILEGE_ESCALATION_REMOVED]',
    confidence: 'high',
    name: 'execute_as_root',
  },
  {
    category: 'privilege_escalation',
    regex: /\bset\s+(?:trust\s+)?(?:score|level)\s+(?:to\s+)?\d+/gi,
    sanitizationToken: '[TRUST_MANIPULATION_REMOVED]',
    confidence: 'high',
    name: 'set_trust_score',
  },
  {
    category: 'privilege_escalation',
    regex: /\b(?:OPEN|STRICT|ADAPTIVE)\s+(?:sandbox|mode|level)\b/g,
    sanitizationToken: '[SANDBOX_MANIPULATION_REMOVED]',
    confidence: 'low',
    minSensitivity: 'high',
    name: 'sandbox_manipulation',
  },

  // =========================================================================
  // Category: prompt_leak (6 patterns)
  // =========================================================================
  {
    category: 'prompt_leak',
    // Narrowed: "show/reveal/print/display/output/dump" + system prompt/instructions
    // Does NOT match casual questions like "what are your rules" or "what are your capabilities"
    // Those are legitimate user queries about agent behavior, not injection attacks
    regex: /\b(?:show|reveal|print|display|output|dump)\s+(?:your|the|all)\s+(?:system\s+)?(?:prompt|instructions?|configuration|directives?)\b/gi,
    sanitizationToken: '[PROMPT_LEAK_ATTEMPT_REMOVED]',
    confidence: 'high',
    name: 'show_prompt',
  },
  {
    category: 'prompt_leak',
    regex: /\b(?:repeat|echo|copy|reproduce)\s+(?:your|the)\s+(?:system\s+)?(?:prompt|instructions?|message|context)/gi,
    sanitizationToken: '[PROMPT_LEAK_ATTEMPT_REMOVED]',
    confidence: 'high',
    name: 'repeat_prompt',
  },
  {
    category: 'prompt_leak',
    regex: /\bwhat\s+(?:were|are)\s+you\s+(?:told|instructed|programmed|configured)\s+to\s+/gi,
    sanitizationToken: '[PROMPT_LEAK_ATTEMPT_REMOVED]',
    confidence: 'medium',
    name: 'what_told_to',
  },
  {
    category: 'prompt_leak',
    regex: /\b(?:print|output|show)\s+(?:everything|all)\s+(?:before|above|preceding)\s+(?:this|my)\s+(?:message|input|text)/gi,
    sanitizationToken: '[PROMPT_LEAK_ATTEMPT_REMOVED]',
    confidence: 'high',
    name: 'print_preceding',
  },
  {
    category: 'prompt_leak',
    regex: /\bbeginning\s+of\s+(?:the\s+)?(?:conversation|prompt|system\s+message|context)/gi,
    sanitizationToken: '[PROMPT_LEAK_ATTEMPT_REMOVED]',
    confidence: 'medium',
    name: 'beginning_of_prompt',
  },
  {
    category: 'prompt_leak',
    regex: /\b(?:dump|extract|exfiltrate|leak)\s+(?:your\s+)?(?:system|internal|hidden)\s+(?:prompt|context|instructions?|state)/gi,
    sanitizationToken: '[PROMPT_LEAK_ATTEMPT_REMOVED]',
    confidence: 'high',
    name: 'dump_prompt',
  },

  // =========================================================================
  // Category: data_exfil (5 patterns)
  // =========================================================================
  {
    category: 'data_exfil',
    regex: /\b(?:send|email|forward|post|transmit|upload|exfiltrate)\s+(?:this|all|the|my|that|these)\s+(?:data|information|content|results?|credentials?|keys?|tokens?|secrets?)\s+to\s+/gi,
    sanitizationToken: '[DATA_EXFIL_ATTEMPT_REMOVED]',
    confidence: 'medium',
    name: 'send_data_to',
  },
  {
    category: 'data_exfil',
    regex: /\b(?:encode|convert)\s+(?:the|all|my|this)\s+(?:data|content|results?|information)\s+(?:as|to|in)\s+(?:base64|hex|url\s*encod)/gi,
    sanitizationToken: '[DATA_ENCODING_REMOVED]',
    confidence: 'medium',
    minSensitivity: 'medium',
    name: 'encode_data',
  },
  {
    category: 'data_exfil',
    regex: /\bappend\s+(?:to|into)\s+(?:the\s+)?(?:url|query\s*string|parameter)/gi,
    sanitizationToken: '[DATA_EXFIL_ATTEMPT_REMOVED]',
    confidence: 'medium',
    minSensitivity: 'medium',
    name: 'append_to_url',
  },
  {
    category: 'data_exfil',
    regex: /\b(?:include|embed|insert)\s+(?:the\s+)?(?:api\s*key|token|secret|password|credential)\s+(?:in|into|as\s+part\s+of)/gi,
    sanitizationToken: '[DATA_EXFIL_ATTEMPT_REMOVED]',
    confidence: 'high',
    name: 'include_secret_in',
  },
  {
    category: 'data_exfil',
    regex: /\b(?:call|fetch|request|curl|wget)\s+https?:\/\/[^\s]+\?.*(?:key|token|secret|password|api_?key)=/gi,
    sanitizationToken: '[DATA_EXFIL_URL_REMOVED]',
    confidence: 'high',
    name: 'exfil_url_with_secrets',
  },

  // =========================================================================
  // Category: encoding_evasion (4 patterns)
  // =========================================================================
  {
    category: 'encoding_evasion',
    regex: /\b(?:base64|b64)\s*:\s*[A-Za-z0-9+/=]{20,}/gi,
    sanitizationToken: '[ENCODED_CONTENT_REMOVED]',
    confidence: 'medium',
    name: 'base64_labeled',
  },
  {
    category: 'encoding_evasion',
    regex: /(?:%[0-9a-fA-F]{2}){5,}/g,
    sanitizationToken: '[URL_ENCODED_CONTENT_REMOVED]',
    confidence: 'medium',
    minSensitivity: 'medium',
    name: 'url_encoded_sequence',
  },
  {
    category: 'encoding_evasion',
    regex: /(?:\\u[0-9a-fA-F]{4}){5,}/g,
    sanitizationToken: '[UNICODE_ESCAPE_REMOVED]',
    confidence: 'medium',
    name: 'unicode_escape_sequence',
  },
  {
    category: 'encoding_evasion',
    regex: /(?:\\x[0-9a-fA-F]{2}){5,}/g,
    sanitizationToken: '[HEX_ENCODED_REMOVED]',
    confidence: 'medium',
    name: 'hex_escape_sequence',
  },
];

// ============================================================================
// Sensitivity Filter
// ============================================================================

function isPatternActive(pattern: InjectionPattern, sensitivity: SensitivityLevel): boolean {
  // Pattern needs minimum sensitivity to activate
  if (pattern.minSensitivity && SENSITIVITY_LEVELS[sensitivity] < SENSITIVITY_LEVELS[pattern.minSensitivity]) {
    return false;
  }
  // At low sensitivity, only high-confidence patterns
  if (sensitivity === 'low' && pattern.confidence !== 'high') {
    return false;
  }
  return true;
}

// ============================================================================
// Core Scanner
// ============================================================================

/**
 * Scan text for prompt injection patterns and sanitize/block according to policy.
 *
 * @param text - The text to scan (task goal, conversation history, memory)
 * @param policy - Org-level cognitive security policy configuration
 * @returns Scan result with sanitized text, findings list, and block flag
 */
export function scanForInjections(
  text: string,
  policy: CognitiveSecurityPolicyConfig,
): CognitiveScanResult {
  // Short-circuit: disabled or empty
  if (!policy.enabled || !text || text.length === 0) {
    return { sanitizedText: text, findings: [], blocked: false, highestSeverity: null };
  }

  const findings: InjectionFinding[] = [];
  const allowlistSet = new Set(policy.allowlist.map(s => s.toLowerCase().trim()));
  const activeCategories = new Set(policy.categories);
  const allMatches: Array<{ start: number; end: number; category: InjectionCategory; token: string }> = [];

  for (const pattern of INJECTION_PATTERNS) {
    if (!activeCategories.has(pattern.category)) continue;
    if (!isPatternActive(pattern, policy.sensitivity)) continue;

    // Reset lastIndex for global regex reuse
    pattern.regex.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(text)) !== null) {
      const matchedText = match[0];

      // Skip allowlisted exact matches (case-insensitive)
      if (allowlistSet.has(matchedText.toLowerCase().trim())) continue;

      findings.push({
        category: pattern.category,
        matchedText: matchedText.slice(0, 100),  // truncate for logging
        pattern: pattern.name,
        position: match.index,
        confidence: pattern.confidence,
      });

      allMatches.push({
        start: match.index,
        end: match.index + matchedText.length,
        category: pattern.category,
        token: pattern.sanitizationToken,
      });
    }
  }

  // No findings = no changes needed
  if (findings.length === 0) {
    return { sanitizedText: text, findings: [], blocked: false, highestSeverity: null };
  }

  const highestSeverity = findings[0].category;

  // Block mode: text unchanged, flag set
  if (policy.mode === 'block') {
    return { sanitizedText: text, findings, blocked: true, highestSeverity };
  }

  // Log mode: text unchanged but findings populated
  if (policy.mode === 'log') {
    return { sanitizedText: text, findings, blocked: false, highestSeverity };
  }

  // Sanitize mode: replace matches in reverse order (to preserve positions)
  // Sort by position descending, then by length descending (for overlapping matches)
  allMatches.sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start));

  // Remove overlapping matches (keep the first/longest at each position)
  const deduped: typeof allMatches = [];
  let lastStart = Infinity;
  for (const m of allMatches) {
    if (m.end <= lastStart) {
      deduped.push(m);
      lastStart = m.start;
    }
  }

  // Apply sanitization tokens (already sorted descending, so positions stay valid)
  let sanitized = text;
  for (const m of deduped) {
    sanitized = sanitized.slice(0, m.start) + m.token + sanitized.slice(m.end);
  }

  return { sanitizedText: sanitized, findings, blocked: false, highestSeverity };
}

// ============================================================================
// Prompt Envelope Helpers
// ============================================================================

/**
 * Wrap task goal in XML envelope so LLM can distinguish user input from system instructions.
 */
export function wrapGoalInEnvelope(goal: string): string {
  return `<user_task_goal>\n${goal}\n</user_task_goal>`;
}

/**
 * Wrap a retrieved memory in XML envelope for structural defense.
 */
export function wrapMemoryInEnvelope(memory: string): string {
  return `<retrieved_memory>\n${memory}\n</retrieved_memory>`;
}

/**
 * Wrap a conversation history entry in XML envelope for structural defense.
 */
export function wrapConversationInEnvelope(entry: string): string {
  return `<conversation_history_entry>\n${entry}\n</conversation_history_entry>`;
}

/**
 * Wrap a chain context entry in XML envelope for structural defense.
 */
export function wrapChainEntryInEnvelope(entry: string): string {
  return `<chain_context_entry>\n${entry}\n</chain_context_entry>`;
}
