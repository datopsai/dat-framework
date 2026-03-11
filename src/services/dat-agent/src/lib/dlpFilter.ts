// ============================================================================
// DLP Filter — PII Detection & Redaction Engine
// Scans text for sensitive personal data (SSN, credit cards, emails, phones,
// API keys, IP addresses, passport numbers) and replaces with redaction tokens.
// All regexes are compiled once at module load for performance (~0.5ms/20KB).
// ============================================================================

// ============================================================================
// Types
// ============================================================================

export type DlpCategory = 'ssn' | 'creditCard' | 'email' | 'phone' | 'apiKey' | 'ipAddress' | 'passport';

export interface DlpPolicyConfig {
  enabled: boolean;
  mode: 'redact' | 'block';       // redact = replace matches, block = withhold entire output
  categories: DlpCategory[];       // which categories to scan for
  allowlist: string[];              // exact strings to skip (e.g., "support@company.com")
}

export interface DlpFinding {
  category: DlpCategory;
  originalLength: number;           // length of matched text (never log the actual PII)
  position: number;                 // char offset in original text
}

export interface DlpScanResult {
  redactedText: string;
  findings: DlpFinding[];
  blocked: boolean;                 // true if mode=block and any finding exists
}

// ============================================================================
// Default Policy
// ============================================================================

export const DEFAULT_DLP_POLICY: DlpPolicyConfig = {
  enabled: true,
  mode: 'redact',
  categories: ['ssn', 'creditCard', 'apiKey'],
  allowlist: [],
};

export const ALL_DLP_CATEGORIES: DlpCategory[] = [
  'ssn', 'creditCard', 'email', 'phone', 'apiKey', 'ipAddress', 'passport',
];

// ============================================================================
// Compiled Regex Patterns
// ============================================================================

interface PiiPattern {
  category: DlpCategory;
  regex: RegExp;
  redactionToken: string;
  validate?: (match: string) => boolean;  // Optional post-match validation
}

const PII_PATTERNS: PiiPattern[] = [
  // SSN: 123-45-6789 (with dashes required to reduce false positives)
  {
    category: 'ssn',
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
    redactionToken: '[SSN_REDACTED]',
    validate: (match: string) => {
      // Reject only structurally impossible SSNs (all-zero segments)
      // Note: SSA rules say area != 000/666, area < 900, group != 00, serial != 0000
      // but DLP should catch anything that *looks* like an SSN — attackers use any digits
      const area = parseInt(match.slice(0, 3), 10);
      if (area === 0) return false;  // 000-xx-xxxx is never valid
      const group = parseInt(match.slice(4, 6), 10);
      const serial = parseInt(match.slice(7), 10);
      return group !== 0 && serial !== 0;
    },
  },

  // Credit Card: 13-19 digit sequences (with optional spaces/dashes)
  // Validated with Luhn checksum to eliminate false positives
  {
    category: 'creditCard',
    regex: /\b(?:\d[ -]*?){13,19}\b/g,
    redactionToken: '[CC_REDACTED]',
    validate: luhnCheck,
  },

  // Email: standard email pattern
  {
    category: 'email',
    regex: /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g,
    redactionToken: '[EMAIL_REDACTED]',
  },

  // US Phone: (123) 456-7890, 123-456-7890, +1 123 456 7890, etc.
  {
    category: 'phone',
    regex: /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
    redactionToken: '[PHONE_REDACTED]',
    validate: (match: string) => {
      // Must have at least 10 digits
      const digits = match.replace(/\D/g, '');
      return digits.length >= 10 && digits.length <= 11;
    },
  },

  // API Keys: sk-xxx, pk_live_xxx, api_key_xxx, bearer_xxx, token-xxx, secret_xxx, sk-proj-xxx
  {
    category: 'apiKey',
    regex: /\b(?:sk|pk|api|key|token|secret|bearer)[-_][A-Za-z0-9][-A-Za-z0-9_]{18,}\b/gi,
    redactionToken: '[API_KEY_REDACTED]',
  },

  // Public IP Addresses (skip RFC1918 — already handled by sanitizeOutput)
  {
    category: 'ipAddress',
    regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    redactionToken: '[IP_REDACTED]',
    validate: (match: string) => {
      const parts = match.split('.').map(Number);
      // Skip private/internal ranges (already handled by sanitizeOutput)
      if (parts[0] === 10) return false;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false;
      if (parts[0] === 192 && parts[1] === 168) return false;
      if (parts[0] === 127) return false;
      // Validate range
      return parts.every(p => p >= 0 && p <= 255);
    },
  },

  // Passport: 1-2 uppercase letters followed by 6-9 digits
  {
    category: 'passport',
    regex: /\b[A-Z]{1,2}\d{6,9}\b/g,
    redactionToken: '[PASSPORT_REDACTED]',
  },
];

// ============================================================================
// Luhn Checksum Validator (ISO/IEC 7812-1)
// Prevents false positives from random digit sequences
// ============================================================================

function luhnCheck(input: string): boolean {
  const digits = input.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;

  let sum = 0;
  let alternate = false;

  for (let i = digits.length - 1; i >= 0; i--) {
    let n = parseInt(digits[i], 10);
    if (alternate) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alternate = !alternate;
  }

  return sum % 10 === 0;
}

// ============================================================================
// Core Scanner
// ============================================================================

/**
 * Scan text for PII and redact/block according to policy.
 *
 * @param text - The text to scan (tool output, memory content, etc.)
 * @param policy - Org-level DLP policy configuration
 * @returns Scan result with redacted text, findings list, and block flag
 */
export function scanAndRedact(text: string, policy: DlpPolicyConfig): DlpScanResult {
  if (!policy.enabled || !text || text.length === 0) {
    return { redactedText: text, findings: [], blocked: false };
  }

  const findings: DlpFinding[] = [];
  const allowlistSet = new Set(policy.allowlist);
  const activeCategories = new Set(policy.categories);

  // Collect all matches with their positions (sorted by position, longest first for overlaps)
  const allMatches: Array<{ start: number; end: number; category: DlpCategory; token: string }> = [];

  for (const pattern of PII_PATTERNS) {
    if (!activeCategories.has(pattern.category)) continue;

    // Reset lastIndex for global regex reuse
    pattern.regex.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(text)) !== null) {
      const matchedText = match[0];

      // Skip allowlisted exact matches
      if (allowlistSet.has(matchedText)) continue;

      // Run optional validation (Luhn for CC, SSN area/group, phone digit count, etc.)
      if (pattern.validate && !pattern.validate(matchedText)) continue;

      findings.push({
        category: pattern.category,
        originalLength: matchedText.length,
        position: match.index,
      });

      allMatches.push({
        start: match.index,
        end: match.index + matchedText.length,
        category: pattern.category,
        token: pattern.redactionToken,
      });
    }
  }

  // No findings = no changes needed
  if (findings.length === 0) {
    return { redactedText: text, findings: [], blocked: false };
  }

  // Block mode: withhold entire output
  if (policy.mode === 'block') {
    return { redactedText: text, findings, blocked: true };
  }

  // Redact mode: replace matches in reverse order (to preserve positions)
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

  // Apply redactions (already sorted descending, so positions stay valid)
  let redacted = text;
  for (const m of deduped) {
    redacted = redacted.slice(0, m.start) + m.token + redacted.slice(m.end);
  }

  return { redactedText: redacted, findings, blocked: false };
}
