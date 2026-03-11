// ============================================================================
// Monitoring Check Executors
// Cheap, lightweight checks that do NOT call Claude API.
// Only trigger the expensive ReAct loop when a change is detected.
//
// Types:
//   - health_check: HTTP ping, status code, response time, body text match
//   - web_scrape: Headless browser page text, SHA-256 diff detection
//   - api_poll: JSON API poll with simple jsonPath condition evaluation
//   - email_check: Email inbox poll via email-mcp service, seen_message_ids diff
// ============================================================================

import { createHash } from 'crypto';
import { safeFetch } from '../lib/networkSecurity';
import { logger } from '../index';

// ============================================================================
// Types
// ============================================================================

export interface CheckResult {
  success: boolean;
  data?: any;
  hash?: string;
  changed?: boolean;
  error?: string;
  responseTimeMs?: number;
  conditionMet?: boolean;
}

export interface HealthCheckConditions {
  statusCode?: number;
  containsText?: string;
  maxResponseTimeMs?: number;
}

export interface WebScrapeConditions {
  selector?: string;        // CSS selector to extract (default: full page text)
  containsText?: string;    // Alert if text appears or disappears
  notContainsText?: string; // Alert if this text appears
}

export interface ApiPollConditions {
  jsonPath?: string;        // Dot-notation path (e.g. "data.count" or "items.length")
  operator?: 'eq' | 'ne' | 'gt' | 'lt' | 'gte' | 'lte' | 'contains';
  value?: any;
  statusCode?: number;
}

export interface EmailCheckConditions {
  provider: string;         // 'microsoft' | 'google' | 'imap' — REQUIRED
  from?: string;            // Filter by sender (e.g., 'john@example.com' or '@company.com')
  subject?: string;         // Filter by subject containing text
  unreadOnly?: boolean;     // Only alert on unread messages (default: true)
  folder?: string;          // Folder to check (default: 'Inbox')
  query?: string;           // Raw search query (uses search_messages tool)
  maxCount?: number;        // Messages per check (default: 10)
}

// ============================================================================
// Health Check Executor
// ============================================================================

/**
 * Execute a health check — HTTP GET with status code, response time, and text matching.
 * Uses safeFetch() for SSRF protection.
 */
export async function executeHealthCheck(
  target: string,
  conditions?: HealthCheckConditions,
): Promise<CheckResult> {
  const startTime = Date.now();

  try {
    const result = await safeFetch(target, {
      timeoutMs: 15000,
      maxResponseBytes: 50 * 1024, // 50KB
    });

    const responseTimeMs = Date.now() - startTime;

    if (result.error) {
      return {
        success: false,
        error: result.error,
        responseTimeMs,
        data: { statusCode: result.status },
      };
    }

    // Evaluate conditions
    let conditionMet = result.ok; // Default: success if HTTP 2xx

    if (conditions) {
      conditionMet = true;

      if (conditions.statusCode !== undefined) {
        conditionMet = conditionMet && (result.status === conditions.statusCode);
      }

      if (conditions.containsText) {
        conditionMet = conditionMet && result.body.includes(conditions.containsText);
      }

      if (conditions.maxResponseTimeMs) {
        conditionMet = conditionMet && (responseTimeMs <= conditions.maxResponseTimeMs);
      }
    }

    // Hash for diff detection
    const hash = createHash('sha256')
      .update(`${result.status}:${result.body.slice(0, 5000)}`)
      .digest('hex');

    return {
      success: true,
      data: {
        statusCode: result.status,
        statusText: result.statusText,
        bodyPreview: result.body.slice(0, 500),
      },
      hash,
      responseTimeMs,
      conditionMet,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Health check failed',
      responseTimeMs: Date.now() - startTime,
    };
  }
}

// ============================================================================
// Web Scrape Executor
// ============================================================================

/**
 * Execute a web scrape — fetch page text (or selector content) via browser or HTTP.
 * Uses safeFetch with HTML text extraction for lightweight scraping.
 * SHA-256 hash of result for diff detection.
 */
export async function executeWebScrape(
  target: string,
  conditions?: WebScrapeConditions,
): Promise<CheckResult> {
  const startTime = Date.now();

  try {
    // Use safeFetch for lightweight scraping (no Playwright dependency for monitoring)
    // This strips HTML and returns text content
    const result = await safeFetch(target, {
      timeoutMs: 20000,
      maxResponseBytes: 100 * 1024, // 100KB — web pages are larger
    });

    const responseTimeMs = Date.now() - startTime;

    if (result.error) {
      return {
        success: false,
        error: result.error,
        responseTimeMs,
      };
    }

    // Extract relevant content
    let extractedText = result.body;

    // Simple HTML tag stripping for text extraction
    extractedText = extractedText
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // If a selector-based condition is specified, we work with the full text
    // (CSS selectors would need Playwright — for MVP, text matching suffices)
    const data = extractedText.slice(0, 5000); // Keep manageable

    // Hash for diff detection
    const hash = createHash('sha256').update(data).digest('hex');

    // Evaluate text conditions
    let conditionMet = true;
    if (conditions?.containsText) {
      conditionMet = data.toLowerCase().includes(conditions.containsText.toLowerCase());
    }
    if (conditions?.notContainsText) {
      conditionMet = conditionMet && !data.toLowerCase().includes(conditions.notContainsText.toLowerCase());
    }

    return {
      success: true,
      data: {
        textPreview: data.slice(0, 1000),
        textLength: data.length,
      },
      hash,
      responseTimeMs,
      conditionMet,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Web scrape failed',
      responseTimeMs: Date.now() - startTime,
    };
  }
}

// ============================================================================
// API Poll Executor
// ============================================================================

/**
 * Execute an API poll — HTTP GET with JSON parsing and jsonPath condition evaluation.
 * Uses safeFetch() for SSRF protection.
 */
export async function executeApiPoll(
  target: string,
  conditions?: ApiPollConditions,
): Promise<CheckResult> {
  const startTime = Date.now();

  try {
    const result = await safeFetch(target, {
      timeoutMs: 15000,
      maxResponseBytes: 50 * 1024, // 50KB
      headers: { 'Accept': 'application/json' },
    });

    const responseTimeMs = Date.now() - startTime;

    if (result.error) {
      return {
        success: false,
        error: result.error,
        responseTimeMs,
      };
    }

    // Parse JSON
    let jsonData: any;
    try {
      jsonData = JSON.parse(result.body);
    } catch {
      return {
        success: false,
        error: 'Response is not valid JSON',
        responseTimeMs,
        data: { bodyPreview: result.body.slice(0, 200) },
      };
    }

    // Status code check
    if (conditions?.statusCode !== undefined && result.status !== conditions.statusCode) {
      return {
        success: true,
        data: jsonData,
        responseTimeMs,
        conditionMet: false,
        hash: createHash('sha256').update(result.body).digest('hex'),
      };
    }

    // Evaluate jsonPath condition
    let conditionMet = true;
    if (conditions?.jsonPath) {
      const value = getJsonPathValue(jsonData, conditions.jsonPath);
      conditionMet = evaluateCondition(value, conditions.operator || 'eq', conditions.value);
    }

    // Hash for diff detection
    const hash = createHash('sha256').update(result.body).digest('hex');

    return {
      success: true,
      data: jsonData,
      hash,
      responseTimeMs,
      conditionMet,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'API poll failed',
      responseTimeMs: Date.now() - startTime,
    };
  }
}

// ============================================================================
// Email Check Executor
// ============================================================================

const EMAIL_MCP_URL = (process.env.EMAIL_MCP_URL || '') + '/tools/execute';
const EMAIL_MCP_SECRET = process.env.EMAIL_MCP_SERVICE_SECRET || '';

/**
 * Execute an email check — poll inbox via email-mcp service.
 * Calls list_messages or search_messages tool directly (no Claude API).
 * Returns message IDs for seen-set diff detection in the worker.
 */
export async function executeEmailCheck(
  target: string,
  conditions?: EmailCheckConditions,
  organizationDid?: string,
): Promise<CheckResult> {
  const startTime = Date.now();

  // Validate provider
  const provider = target;
  if (!['microsoft', 'google', 'imap'].includes(provider)) {
    return {
      success: false,
      error: `Invalid email provider: ${provider}. Must be microsoft, google, or imap.`,
      responseTimeMs: Date.now() - startTime,
    };
  }

  // Validate auth configuration
  if (!EMAIL_MCP_SECRET) {
    return {
      success: false,
      error: 'EMAIL_MCP_SERVICE_SECRET not configured',
      responseTimeMs: Date.now() - startTime,
    };
  }

  if (!organizationDid) {
    return {
      success: false,
      error: 'organizationDid not available — cannot authenticate with email-mcp',
      responseTimeMs: Date.now() - startTime,
    };
  }

  // Build service-to-service auth header
  const authHeader = `Bearer email-mcp:${organizationDid}:${provider}:${EMAIL_MCP_SECRET}`;

  // Determine which tool and arguments to use
  let tool: string;
  let toolArgs: Record<string, any>;
  const maxCount = conditions?.maxCount || 10;

  if (conditions?.query) {
    // Explicit search query provided
    tool = 'search_messages';
    toolArgs = { query: conditions.query, count: maxCount };
  } else if (conditions?.from || conditions?.subject) {
    // Build a search query from structured conditions
    const queryParts: string[] = [];
    if (conditions.from) queryParts.push(`from:${conditions.from}`);
    if (conditions.subject) queryParts.push(`subject:${conditions.subject}`);
    tool = 'search_messages';
    toolArgs = { query: queryParts.join(' '), count: maxCount };
  } else {
    // No filter — list recent messages
    tool = 'list_messages';
    toolArgs = { count: maxCount, folder: conditions?.folder || 'Inbox' };
  }

  try {
    const result = await safeFetch(EMAIL_MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader,
      },
      body: JSON.stringify({ tool, arguments: toolArgs }),
      timeoutMs: 15000,
      maxResponseBytes: 50 * 1024, // 50KB
      allowInternalHosts: true, // Docker-internal URL + passes Authorization header
    });

    const responseTimeMs = Date.now() - startTime;

    if (result.error) {
      return {
        success: false,
        error: result.error,
        responseTimeMs,
      };
    }

    // Parse JSON response from email-mcp
    let emailResult: { success: boolean; output?: string; error?: string };
    try {
      emailResult = JSON.parse(result.body);
    } catch {
      return {
        success: false,
        error: 'Invalid JSON response from email-mcp',
        responseTimeMs,
        data: { bodyPreview: result.body.slice(0, 200) },
      };
    }

    if (!emailResult.success) {
      return {
        success: false,
        error: emailResult.error || 'Email check failed',
        responseTimeMs,
      };
    }

    const output = emailResult.output || '';

    // Check for "No messages found" — no alert needed
    if (output === 'No messages found.' || output.trim() === '') {
      return {
        success: true,
        data: { outputPreview: output, messageIds: [], messageCount: 0 },
        responseTimeMs,
        conditionMet: false, // No matching messages
      };
    }

    // Apply unreadOnly filter (default: true)
    const unreadOnly = conditions?.unreadOnly !== false;
    if (unreadOnly && !output.includes('[UNREAD]')) {
      // All messages are read — no alert needed
      return {
        success: true,
        data: { outputPreview: output.slice(0, 500), messageIds: [], messageCount: 0 },
        responseTimeMs,
        conditionMet: false,
      };
    }

    // Extract message IDs from output (added by formatMessageList: "    ID: <value>")
    const messageIds = extractMessageIds(output, unreadOnly);

    // Hash for lastResultHash field (for consistency with other check types)
    const hash = createHash('sha256').update(output).digest('hex');

    return {
      success: true,
      data: {
        outputPreview: output.slice(0, 1000),
        messageIds,
        messageCount: messageIds.length,
        tool,
        provider,
      },
      hash,
      responseTimeMs,
      conditionMet: messageIds.length > 0,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Email check failed',
      responseTimeMs: Date.now() - startTime,
    };
  }
}

/**
 * Extract message IDs from formatted email-mcp output.
 * Format: "    ID: <messageId>" lines.
 * If unreadOnly is true, only extract IDs from entries that contain [UNREAD].
 */
function extractMessageIds(output: string, unreadOnly: boolean): string[] {
  const ids: string[] = [];
  // Split into message blocks (separated by double newline)
  const blocks = output.split('\n\n');

  for (const block of blocks) {
    // Check if this block is an unread message (when unreadOnly filter is on)
    if (unreadOnly && !block.includes('[UNREAD]')) {
      continue;
    }

    // Extract ID from the block
    const idMatch = block.match(/\s+ID:\s+(.+)$/m);
    if (idMatch) {
      ids.push(idMatch[1].trim());
    }
  }

  return ids;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Traverse a JSON object using dot-notation path.
 * Supports array access via "items.length" (special case) and "items.0.name".
 */
function getJsonPathValue(obj: any, path: string): any {
  const parts = path.split('.');
  let current = obj;

  for (const part of parts) {
    if (current === null || current === undefined) return undefined;

    // Special case: "length" on arrays
    if (part === 'length' && Array.isArray(current)) {
      return current.length;
    }

    // Numeric index for arrays
    if (/^\d+$/.test(part) && Array.isArray(current)) {
      current = current[parseInt(part)];
    } else {
      current = current[part];
    }
  }

  return current;
}

/**
 * Evaluate a condition: value <operator> target.
 */
function evaluateCondition(value: any, operator: string, target: any): boolean {
  if (value === undefined || value === null) return false;

  switch (operator) {
    case 'eq':
      return value == target;
    case 'ne':
      return value != target;
    case 'gt':
      return Number(value) > Number(target);
    case 'lt':
      return Number(value) < Number(target);
    case 'gte':
      return Number(value) >= Number(target);
    case 'lte':
      return Number(value) <= Number(target);
    case 'contains':
      return String(value).toLowerCase().includes(String(target).toLowerCase());
    default:
      return value == target;
  }
}

// ============================================================================
// Dispatcher — route by check type
// ============================================================================

/**
 * Execute the appropriate check based on monitor type.
 * @param organizationDid — needed for email_check auth (optional for other types)
 */
export async function executeCheck(
  type: string,
  target: string,
  conditions?: any,
  organizationDid?: string,
): Promise<CheckResult> {
  switch (type) {
    case 'health_check':
      return executeHealthCheck(target, conditions);
    case 'web_scrape':
      return executeWebScrape(target, conditions);
    case 'api_poll':
      return executeApiPoll(target, conditions);
    case 'email_check':
      return executeEmailCheck(target, conditions, organizationDid);
    default:
      return {
        success: false,
        error: `Unknown check type: ${type}`,
      };
  }
}
