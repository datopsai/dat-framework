/**
 * DLP Lite — SDK-Side PII Scanner
 *
 * Detects and redacts PII before data leaves the developer's infrastructure.
 * Ported from the platform's dlpFilter.ts with the 5 default categories.
 * Email and phone excluded from defaults (developer contact info false positives).
 */

// ─── Types ──────────────────────────────────────────────────────────────────

export type DlpCategory = 'ssn' | 'creditCard' | 'apiKey' | 'ipAddress' | 'passport';

export interface DlpFinding {
  category: DlpCategory;
  originalLength: number;
  position: number;
}

export interface DlpScanResult {
  redactedText: string;
  findings: DlpFinding[];
}

// ─── Patterns ───────────────────────────────────────────────────────────────

interface PiiPattern {
  category: DlpCategory;
  regex: RegExp;
  redactionToken: string;
  validate?: (match: string) => boolean;
}

const PII_PATTERNS: PiiPattern[] = [
  // SSN: 123-45-6789 (dashes required to reduce false positives)
  {
    category: 'ssn',
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
    redactionToken: '[SSN_REDACTED]',
    validate: (match: string) => {
      const area = parseInt(match.slice(0, 3), 10);
      if (area === 0) return false;
      const group = parseInt(match.slice(4, 6), 10);
      const serial = parseInt(match.slice(7), 10);
      return group !== 0 && serial !== 0;
    },
  },

  // Credit Card: 13-19 digit sequences with Luhn checksum
  {
    category: 'creditCard',
    regex: /\b(?:\d[ -]*?){13,19}\b/g,
    redactionToken: '[CC_REDACTED]',
    validate: luhnCheck,
  },

  // API Keys: sk-xxx, pk_live_xxx, api_key_xxx, bearer_xxx, token-xxx, secret_xxx
  {
    category: 'apiKey',
    regex: /\b(?:sk|pk|api|key|token|secret|bearer)[-_][A-Za-z0-9][-A-Za-z0-9_]{18,}\b/gi,
    redactionToken: '[API_KEY_REDACTED]',
  },

  // Public IP Addresses (skip private ranges)
  {
    category: 'ipAddress',
    regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    redactionToken: '[IP_REDACTED]',
    validate: (match: string) => {
      const parts = match.split('.').map(Number);
      if (parts[0] === 10) return false;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false;
      if (parts[0] === 192 && parts[1] === 168) return false;
      if (parts[0] === 127) return false;
      return parts.every((p) => p >= 0 && p <= 255);
    },
  },

  // Passport: 1-2 uppercase letters followed by 6-9 digits
  {
    category: 'passport',
    regex: /\b[A-Z]{1,2}\d{6,9}\b/g,
    redactionToken: '[PASSPORT_REDACTED]',
  },
];

// ─── Luhn Checksum (ISO/IEC 7812-1) ────────────────────────────────────────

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

// ─── Scanner ────────────────────────────────────────────────────────────────

const ALL_DEFAULT_CATEGORIES: DlpCategory[] = [
  'ssn',
  'creditCard',
  'apiKey',
  'ipAddress',
  'passport',
];

/**
 * Scan text for PII and redact matches.
 *
 * @param text - Text to scan
 * @param categories - Categories to scan for (defaults to all 5)
 * @returns Scan result with redacted text and findings
 */
export function scanForPII(
  text: string,
  categories?: DlpCategory[]
): DlpScanResult {
  if (!text || text.length === 0) {
    return { redactedText: text, findings: [] };
  }

  const activeCategories = new Set(categories || ALL_DEFAULT_CATEGORIES);
  const findings: DlpFinding[] = [];
  const allMatches: Array<{
    start: number;
    end: number;
    category: DlpCategory;
    token: string;
  }> = [];

  for (const pattern of PII_PATTERNS) {
    if (!activeCategories.has(pattern.category)) continue;

    pattern.regex.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(text)) !== null) {
      const matchedText = match[0];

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

  if (findings.length === 0) {
    return { redactedText: text, findings: [] };
  }

  // Sort descending by position, then by length (for overlaps)
  allMatches.sort(
    (a, b) => b.start - a.start || b.end - b.start - (a.end - a.start)
  );

  // Remove overlapping matches
  const deduped: typeof allMatches = [];
  let lastStart = Infinity;
  for (const m of allMatches) {
    if (m.end <= lastStart) {
      deduped.push(m);
      lastStart = m.start;
    }
  }

  // Apply redactions in reverse order
  let redacted = text;
  for (const m of deduped) {
    redacted = redacted.slice(0, m.start) + m.token + redacted.slice(m.end);
  }

  return { redactedText: redacted, findings };
}
