// ============================================================================
// Network Security Module — Shared across all network MCP servers
// SSRF prevention, rate limiting, output sanitization, safe fetch wrapper
// ============================================================================

import * as dns from 'dns';
import { redis } from './redis';
import { SandboxLevel, MAX_TOOL_OUTPUT_SIZE } from '../types';

// ============================================================================
// Constants
// ============================================================================

export const MAX_NETWORK_OUTPUT_SIZE = 20 * 1024; // 20KB (~5K tokens) for network responses
export const DEFAULT_NETWORK_TIMEOUT_MS = 10000; // 10s default

/** Per-tool per-minute rate limits by sandbox level. 0 = blocked. */
const RATE_LIMITS: Record<string, Record<SandboxLevel, number>> = {
  web_search:   { STRICT: 0, ADAPTIVE: 15, OPEN: 30 },
  fetch_url:    { STRICT: 0, ADAPTIVE: 15, OPEN: 30 },
  http_get:     { STRICT: 0, ADAPTIVE: 10, OPEN: 30 },
  http_request: { STRICT: 0, ADAPTIVE: 0,  OPEN: 10 },
  read_inbox:   { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  send_email:   { STRICT: 0, ADAPTIVE: 0,  OPEN: 3 },
  // Browser tools
  browse_url:      { STRICT: 0, ADAPTIVE: 15, OPEN: 30 },
  screenshot_page: { STRICT: 0, ADAPTIVE: 5,  OPEN: 15 },
  extract_data:    { STRICT: 0, ADAPTIVE: 15, OPEN: 30 },
  get_page_info:   { STRICT: 0, ADAPTIVE: 15, OPEN: 30 },
  click_element:   { STRICT: 0, ADAPTIVE: 0,  OPEN: 10 },
  fill_form:       { STRICT: 0, ADAPTIVE: 0,  OPEN: 5 },
  // Delegation tools
  discover_agents:    { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  delegate_task:      { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  check_delegation:   { STRICT: 0, ADAPTIVE: 10, OPEN: 30 },
  // Marketplace tools (Phase 3A)
  browse_marketplace: { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  get_agent_profile:  { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  register_service:   { STRICT: 0, ADAPTIVE: 0,  OPEN: 3 },
  // Negotiation tools (Phase 3B)
  negotiate_task:           { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  check_negotiation:        { STRICT: 0, ADAPTIVE: 10, OPEN: 30 },
  respond_to_offer:         { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  delegate_with_agreement:  { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  // Micropayment tools (Phase 3C)
  check_balance:            { STRICT: 0, ADAPTIVE: 10, OPEN: 30 },
  list_payments:            { STRICT: 0, ADAPTIVE: 10, OPEN: 30 },
  // Compound skill tools
  search_apartments:    { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  search_flights:       { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  search_products:      { STRICT: 0, ADAPTIVE: 5,  OPEN: 15 },
  search_restaurants:   { STRICT: 0, ADAPTIVE: 5,  OPEN: 15 },
  send_formatted_email: { STRICT: 0, ADAPTIVE: 0,  OPEN: 3 },
  schedule_event:       { STRICT: 0, ADAPTIVE: 0,  OPEN: 3 },
  summarize_webpage:    { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  track_price:          { STRICT: 0, ADAPTIVE: 5,  OPEN: 15 },
  get_weather:          { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  compare_options:      { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  research_topic:       { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  check_inbox:          { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  // Phase 2 skills
  ingest_document:          { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  query_documents:          { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  draft_message:            { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  prepare_meeting_summary:  { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  organize_event:           { STRICT: 0, ADAPTIVE: 0,  OPEN: 3 },
  // Phase 2 full upgrades
  search_hotels:            { STRICT: 0, ADAPTIVE: 5,  OPEN: 15 },
  find_free_slots:          { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  triage_inbox:             { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  watch_price:              { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  plan_meals:               { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  // Image generation + social media skills
  generate_image:           { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  draft_social_post:        { STRICT: 0, ADAPTIVE: 5,  OPEN: 15 },
  analyze_social_trend:     { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  // Personal productivity skills
  track_expense:            { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  create_todo:              { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  summarize_contacts:       { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  // Credential tools
  list_credentials:         { STRICT: 0, ADAPTIVE: 15, OPEN: 30 },
  verify_credential:        { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  request_credential:       { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  present_credential:       { STRICT: 0, ADAPTIVE: 0,  OPEN: 5 },
  // Skill Builder tools (dynamic skill management)
  build_skill:              { STRICT: 0, ADAPTIVE: 0,  OPEN: 3 },
  test_skill:               { STRICT: 0, ADAPTIVE: 5,  OPEN: 10 },
  list_dynamic_skills:      { STRICT: 0, ADAPTIVE: 10, OPEN: 20 },
  remove_skill:             { STRICT: 0, ADAPTIVE: 0,  OPEN: 5 },
  // Phase 3 skills (security & finance)
  privacy_audit:            { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  security_scan:            { STRICT: 0, ADAPTIVE: 0,  OPEN: 5 },
  check_insurance:          { STRICT: 0, ADAPTIVE: 3,  OPEN: 10 },
  optimize_budget:          { STRICT: 0, ADAPTIVE: 5,  OPEN: 15 },
  verify_transaction:       { STRICT: 0, ADAPTIVE: 0,  OPEN: 3 },
};

// Private/reserved IP ranges (RFC 1918 + loopback + link-local + metadata)
const BLOCKED_IP_PATTERNS = [
  /^10\./,                         // 10.0.0.0/8
  /^172\.(1[6-9]|2\d|3[01])\./,   // 172.16.0.0/12
  /^192\.168\./,                   // 192.168.0.0/16
  /^127\./,                        // 127.0.0.0/8
  /^0\./,                          // 0.0.0.0/8
  /^169\.254\./,                   // link-local
  /^::1$/,                         // IPv6 loopback
  /^fc00:/,                        // IPv6 unique local
  /^fe80:/,                        // IPv6 link-local
];

// Hostnames that must never be reached
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'host.docker.internal',
  'metadata.google.internal',
  'instance-data',
]);

// Hostname patterns for Docker-internal services
const BLOCKED_HOSTNAME_PATTERNS = [
  /-service$/,
  /^postgres/,
  /^redis/,
  /^pgbouncer/,
  /^opa/,
  /^nginx/,
  /^grafana/,
  /^prometheus/,
  /^timescaledb/,
  /^minio/,
];

// Ports that belong to platform infrastructure
const BLOCKED_PORTS = new Set([
  5432, 6432, 6379, 8181, 9090, 9187, 3000, 9000,
  3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008,
  3009, 3010, 3011, 3012, 3013, 3014, 3015, 3016,
  3017, 3018,
]);

// Headers that must never appear in outgoing agent requests
const BLOCKED_OUTGOING_HEADERS = new Set([
  'authorization', 'cookie', 'host',
  'x-admin-secret', 'x-taas-api-key', 'x-okta-api-key',
  'x-forwarded-for', 'x-real-ip',
]);

// Sensitive patterns to redact from response bodies
const SENSITIVE_HEADER_NAMES = ['set-cookie', 'authorization', 'x-api-key', 'x-admin-secret'];

// ============================================================================
// URL Validation (SSRF Prevention)
// ============================================================================

interface ValidateUrlOptions {
  allowedDomains?: string[];
  /** Skip Docker-internal hostname and port checks (for internal Connected Apps) */
  allowInternalHosts?: boolean;
}

interface ValidateUrlResult {
  valid: boolean;
  error?: string;
  hostname?: string;
  port?: number;
}

/**
 * Validate a URL for safety before making a network request.
 * Resolves hostname to IP and checks against all blocklists.
 */
export async function validateUrl(url: string, options?: ValidateUrlOptions): Promise<ValidateUrlResult> {
  // Parse URL
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { valid: false, error: `Invalid URL: ${url}` };
  }

  const hostname = parsed.hostname.toLowerCase();
  const port = parsed.port ? parseInt(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);

  // Block non-HTTP(S) protocols
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { valid: false, error: `Blocked protocol: ${parsed.protocol}. Only http: and https: are allowed.` };
  }

  // Block known dangerous hostnames
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return { valid: false, error: `Blocked hostname: ${hostname} (internal infrastructure)` };
  }

  // Block Docker-internal hostname patterns (skip for internal Connected Apps)
  if (!options?.allowInternalHosts) {
    for (const pattern of BLOCKED_HOSTNAME_PATTERNS) {
      if (pattern.test(hostname)) {
        return { valid: false, error: `Blocked hostname: ${hostname} (matches internal service pattern)` };
      }
    }

    // Block platform infrastructure ports
    if (BLOCKED_PORTS.has(port)) {
      return { valid: false, error: `Blocked port: ${port} (platform infrastructure port)` };
    }
  }

  // Resolve hostname to IP addresses and check for private ranges
  // Skip for internal Connected Apps — they naturally resolve to Docker private IPs
  if (!options?.allowInternalHosts) {
    try {
      // Check if hostname is already an IP address
      if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) {
        if (isBlockedIp(hostname)) {
          return { valid: false, error: `Blocked IP address: ${hostname} (private/reserved range)` };
        }
      } else {
        // DNS resolution to check for private IPs
        const ips = await dns.promises.resolve4(hostname).catch(() => []);
        const ipv6s = await dns.promises.resolve6(hostname).catch(() => []);
        const allIps = [...ips, ...ipv6s];

        for (const ip of allIps) {
          if (isBlockedIp(ip)) {
            return { valid: false, error: `Blocked: ${hostname} resolves to private IP ${ip}` };
          }
        }
      }
    } catch {
      // DNS resolution failed — allow (external hostname that Docker can't resolve)
      // The actual fetch will fail with a network error if it's truly unresolvable
    }
  }

  // Domain whitelist check (for http_request tool)
  if (options?.allowedDomains && options.allowedDomains.length > 0) {
    const isWhitelisted = options.allowedDomains.some(domain =>
      hostname === domain.toLowerCase() || hostname.endsWith('.' + domain.toLowerCase())
    );
    if (!isWhitelisted) {
      return { valid: false, error: `Domain ${hostname} is not in the allowed whitelist: ${options.allowedDomains.join(', ')}` };
    }
  }

  return { valid: true, hostname, port };
}

function isBlockedIp(ip: string): boolean {
  for (const pattern of BLOCKED_IP_PATTERNS) {
    if (pattern.test(ip)) return true;
  }
  return false;
}

// ============================================================================
// Rate Limiting
// ============================================================================

interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetInSeconds: number;
}

/**
 * Check per-tool per-sandbox rate limit via Redis.
 * Returns whether the call is allowed and how many calls remain.
 * Works for both built-in tools (exact match in RATE_LIMITS) and external Connected App tools.
 */
export async function checkToolRateLimit(
  agentDid: string,
  toolName: string,
  sandboxLevel: SandboxLevel,
  externalAppName?: string,
): Promise<RateLimitResult> {
  // Check built-in rate limits first
  const builtInLimit = RATE_LIMITS[toolName]?.[sandboxLevel];
  if (builtInLimit !== undefined) {
    if (builtInLimit === 0) {
      return { allowed: false, remaining: 0, resetInSeconds: 60 };
    }
    const key = `dat:agent:ratelimit:${agentDid}:${toolName}`;
    return await _checkRedisRateLimit(key, builtInLimit);
  }

  // For external Connected App tools, apply default per-app rate limits
  if (externalAppName) {
    const limit = EXTERNAL_APP_RATE_LIMITS[sandboxLevel];
    if (limit === 0) {
      return { allowed: false, remaining: 0, resetInSeconds: 60 };
    }
    // Per-app per-tool key prevents one tool from consuming another's quota
    const key = `dat:agent:ratelimit:${agentDid}:ext:${externalAppName}:${toolName}`;
    return await _checkRedisRateLimit(key, limit);
  }

  // Unknown tool with no app context — block at STRICT, allow otherwise
  if (sandboxLevel === 'STRICT') {
    return { allowed: false, remaining: 0, resetInSeconds: 60 };
  }
  return { allowed: true, remaining: 0, resetInSeconds: 60 };
}

/** Default per-tool per-minute rate limits for external Connected App tools */
const EXTERNAL_APP_RATE_LIMITS: Record<SandboxLevel, number> = {
  STRICT: 0,     // No external tool access at STRICT
  ADAPTIVE: 10,  // 10 calls/min per tool at ADAPTIVE
  OPEN: 30,      // 30 calls/min per tool at OPEN
};

/** Shared Redis INCR rate limit check */
async function _checkRedisRateLimit(key: string, limit: number): Promise<RateLimitResult> {
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, 60);
    }
    const ttl = await redis.ttl(key);
    const remaining = Math.max(0, limit - count);

    return {
      allowed: count <= limit,
      remaining,
      resetInSeconds: ttl > 0 ? ttl : 60,
    };
  } catch {
    // Redis error — allow but with 0 remaining (fail open for rate limiting)
    return { allowed: true, remaining: 0, resetInSeconds: 60 };
  }
}

// ============================================================================
// Output Sanitization
// ============================================================================

/**
 * Sanitize network response output to prevent leaking internal information.
 * Redacts private IPs, Docker service names, JWTs, and sensitive headers.
 */
export function sanitizeOutput(output: string): string {
  let sanitized = output;

  // Redact private/internal IP addresses
  sanitized = sanitized.replace(/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '[INTERNAL_IP]');
  sanitized = sanitized.replace(/\b172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/g, '[INTERNAL_IP]');
  sanitized = sanitized.replace(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, '[INTERNAL_IP]');
  sanitized = sanitized.replace(/\b127\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '[INTERNAL_IP]');

  // Redact Docker service name patterns (e.g., "authorization-service:3003")
  sanitized = sanitized.replace(/\b[a-z]+-service:\d{4}\b/gi, '[INTERNAL_SERVICE]');

  // Redact JWT-like tokens (three base64 segments separated by dots)
  sanitized = sanitized.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[TOKEN_REDACTED]');

  // Redact sensitive header values in response bodies
  for (const header of SENSITIVE_HEADER_NAMES) {
    const regex = new RegExp(`(${header}\\s*[:=]\\s*)[^\\s;,\\n]+`, 'gi');
    sanitized = sanitized.replace(regex, '$1[REDACTED]');
  }

  return sanitized;
}

/**
 * Truncate output to a maximum byte size.
 * Shared across all MCP servers (extracted from filesystem.ts).
 */
export function truncateOutput(output: string, maxSize?: number): string {
  const limit = maxSize || MAX_TOOL_OUTPUT_SIZE;
  if (Buffer.byteLength(output, 'utf8') <= limit) {
    return output;
  }
  const maxChars = Math.floor(limit * 0.9);
  const sizeKB = Math.round(limit / 1024);
  return output.slice(0, maxChars) + `\n\n[OUTPUT TRUNCATED - exceeded ${sizeKB}KB limit]`;
}

// ============================================================================
// Safe Fetch Wrapper
// ============================================================================

interface SafeFetchOptions extends RequestInit {
  timeoutMs?: number;
  maxResponseBytes?: number;
  allowedDomains?: string[];
  /** Skip Docker-internal hostname and port checks (for internal Connected Apps) */
  allowInternalHosts?: boolean;
}

interface SafeFetchResult {
  ok: boolean;
  status: number;
  statusText: string;
  body: string;
  headers: Record<string, string>;
  error?: string;
}

/**
 * Fetch a URL with SSRF protection, timeout, size limits, and output sanitization.
 */
export async function safeFetch(url: string, options?: SafeFetchOptions): Promise<SafeFetchResult> {
  // Step 1: Validate URL (SSRF protection)
  const validation = await validateUrl(url, {
    allowedDomains: options?.allowedDomains,
    allowInternalHosts: options?.allowInternalHosts,
  });
  if (!validation.valid) {
    return {
      ok: false,
      status: 0,
      statusText: 'Blocked',
      body: '',
      headers: {},
      error: validation.error,
    };
  }

  const timeoutMs = options?.timeoutMs || DEFAULT_NETWORK_TIMEOUT_MS;
  const maxBytes = options?.maxResponseBytes || MAX_NETWORK_OUTPUT_SIZE;

  // Step 2: Filter outgoing headers
  // For internal Connected Apps (allowInternalHosts), allow Authorization header
  // since it's the service-to-service auth token, not a user credential leak
  const filteredHeaders: Record<string, string> = {};
  if (options?.headers) {
    const headersObj = options.headers instanceof Headers
      ? Object.fromEntries(options.headers.entries())
      : options.headers as Record<string, string>;

    for (const [key, value] of Object.entries(headersObj)) {
      const lowerKey = key.toLowerCase();
      if (BLOCKED_OUTGOING_HEADERS.has(lowerKey)) {
        // Allow Authorization for internal Connected Apps
        if (lowerKey === 'authorization' && options?.allowInternalHosts) {
          filteredHeaders[key] = value;
        }
        continue;
      }
      filteredHeaders[key] = value;
    }
  }

  try {
    // Step 3: Make the request with timeout
    const response = await fetch(url, {
      ...options,
      headers: filteredHeaders,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });

    // Step 4: Read response body with size limit
    const contentLength = parseInt(response.headers.get('content-length') || '0');
    if (contentLength > maxBytes) {
      return {
        ok: false,
        status: response.status,
        statusText: response.statusText,
        body: '',
        headers: {},
        error: `Response too large: ${contentLength} bytes (max: ${maxBytes})`,
      };
    }

    // Read body as text with size enforcement
    const reader = response.body?.getReader();
    if (!reader) {
      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        body: '(empty response)',
        headers: extractSafeHeaders(response.headers),
      };
    }

    const chunks: Uint8Array[] = [];
    let totalSize = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalSize += value.length;
      if (totalSize > maxBytes) {
        reader.cancel();
        break;
      }
      chunks.push(value);
    }

    const decoder = new TextDecoder();
    let body = chunks.map(c => decoder.decode(c, { stream: true })).join('') + decoder.decode();

    // Step 5: Sanitize output
    body = sanitizeOutput(body);
    // Truncate to the caller's requested size (or default 20KB)
    body = truncateOutput(body, maxBytes);

    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      body,
      headers: extractSafeHeaders(response.headers),
    };
  } catch (error: any) {
    const message = error.name === 'TimeoutError'
      ? `Request timed out after ${timeoutMs}ms`
      : error.message || 'Network request failed';

    return {
      ok: false,
      status: 0,
      statusText: 'Error',
      body: '',
      headers: {},
      error: message,
    };
  }
}

/**
 * Extract safe response headers (strip sensitive ones).
 */
function extractSafeHeaders(headers: Headers): Record<string, string> {
  const safe: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (!SENSITIVE_HEADER_NAMES.includes(key.toLowerCase())) {
      safe[key] = value;
    }
  });
  return safe;
}

/**
 * Filter outgoing headers — remove sensitive ones that could be used maliciously.
 */
export function filterOutgoingHeaders(headers: Record<string, unknown>): Record<string, string> {
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string' && !BLOCKED_OUTGOING_HEADERS.has(key.toLowerCase())) {
      filtered[key] = value;
    }
  }
  return filtered;
}
