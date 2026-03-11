// ============================================================================
// Built-in MCP Server: HTTP
// Provides http_get (any URL, ADAPTIVE+) and http_request (whitelisted, OPEN+)
// All requests go through safeFetch for SSRF protection + rate limiting
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult } from '../types';
import { safeFetch, filterOutgoingHeaders, truncateOutput, MAX_NETWORK_OUTPUT_SIZE } from '../lib/networkSecurity';

const HTTP_DOMAIN_WHITELIST = (process.env.AGENT_HTTP_DOMAIN_WHITELIST || '')
  .split(',')
  .map(d => d.trim().toLowerCase())
  .filter(Boolean);

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

// ============================================================================
// Tool Definitions
// ============================================================================

export const HTTP_TOOLS: MCPToolDefinition[] = [
  {
    name: 'http_get',
    description: 'Make a simple HTTP GET request to any URL. Returns the response body as text. Useful for fetching API responses, JSON data, or plain text. Only https:// URLs are allowed.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to fetch (must be https://)' },
        headers: { type: 'object', description: 'Optional request headers as key-value pairs' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'http_request',
    description: `Make an HTTP request with any method (GET, POST, PUT, PATCH, DELETE) to whitelisted domains only. Configured domains: ${HTTP_DOMAIN_WHITELIST.length > 0 ? HTTP_DOMAIN_WHITELIST.join(', ') : '(none — set AGENT_HTTP_DOMAIN_WHITELIST)'}. Supports request bodies for POST/PUT/PATCH.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The full URL to request' },
        method: { type: 'string', description: 'HTTP method: GET, POST, PUT, PATCH, DELETE (default: GET)' },
        headers: { type: 'object', description: 'Optional request headers as key-value pairs' },
        body: { type: 'string', description: 'Optional request body (for POST, PUT, PATCH)' },
      },
      required: ['url'],
    },
    riskLevel: 'high',
    requiresApproval: false,
    minSandboxLevel: 'OPEN',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeHttpTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'http_get':
        return await httpGet(args);
      case 'http_request':
        return await httpRequest(args);
      default:
        return { success: false, output: '', error: `Unknown HTTP tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.warn(`HTTP tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: error.message };
  }
}

// ============================================================================
// http_get — Simple GET to any https:// URL
// ============================================================================

async function httpGet(args: Record<string, unknown>): Promise<ToolResult> {
  const url = String(args.url || '').trim();
  if (!url) {
    return { success: false, output: '', error: 'Missing required argument: url' };
  }

  if (!url.startsWith('https://')) {
    return { success: false, output: '', error: 'Only https:// URLs are allowed.' };
  }

  // Filter user-supplied headers
  const userHeaders = args.headers && typeof args.headers === 'object'
    ? filterOutgoingHeaders(args.headers as Record<string, unknown>)
    : {};

  const result = await safeFetch(url, {
    method: 'GET',
    headers: {
      'Accept': 'application/json, text/plain, */*',
      'User-Agent': 'DATAgent/1.0',
      ...userHeaders,
    },
    timeoutMs: 10000,
  });

  if (!result.ok) {
    return {
      success: false,
      output: result.body ? truncateOutput(result.body, MAX_NETWORK_OUTPUT_SIZE) : '',
      error: result.error || `HTTP GET failed: ${result.status} ${result.statusText}`,
    };
  }

  const output = `HTTP ${result.status} ${result.statusText}\n\n${result.body}`;
  return { success: true, output: truncateOutput(output, MAX_NETWORK_OUTPUT_SIZE) };
}

// ============================================================================
// http_request — Full HTTP methods, whitelisted domains only
// ============================================================================

async function httpRequest(args: Record<string, unknown>): Promise<ToolResult> {
  if (HTTP_DOMAIN_WHITELIST.length === 0) {
    return {
      success: false,
      output: '',
      error: 'HTTP request tool requires AGENT_HTTP_DOMAIN_WHITELIST to be configured. Set a comma-separated list of allowed domains.',
    };
  }

  const url = String(args.url || '').trim();
  if (!url) {
    return { success: false, output: '', error: 'Missing required argument: url' };
  }

  // Validate method
  const method = String(args.method || 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return {
      success: false,
      output: '',
      error: `Invalid HTTP method: ${method}. Allowed: ${Array.from(ALLOWED_METHODS).join(', ')}`,
    };
  }

  // Filter user-supplied headers
  const userHeaders = args.headers && typeof args.headers === 'object'
    ? filterOutgoingHeaders(args.headers as Record<string, unknown>)
    : {};

  // Validate body for methods that support it
  const body = (args.body && typeof args.body === 'string') ? args.body : undefined;
  if (body && !['POST', 'PUT', 'PATCH'].includes(method)) {
    return {
      success: false,
      output: '',
      error: `Request body is not supported for ${method} requests. Use POST, PUT, or PATCH.`,
    };
  }

  // Body size limit (10KB)
  if (body && Buffer.byteLength(body, 'utf8') > 10 * 1024) {
    return { success: false, output: '', error: 'Request body too large (max 10KB).' };
  }

  const fetchOptions: any = {
    method,
    headers: {
      'Accept': 'application/json, text/plain, */*',
      'User-Agent': 'DATAgent/1.0',
      ...userHeaders,
    },
    timeoutMs: 15000,
    allowedDomains: HTTP_DOMAIN_WHITELIST,
  };

  if (body) {
    fetchOptions.body = body;
    // Auto-set content-type if not provided by user
    if (!userHeaders['content-type'] && !userHeaders['Content-Type']) {
      fetchOptions.headers['Content-Type'] = 'application/json';
    }
  }

  const result = await safeFetch(url, fetchOptions);

  if (!result.ok && result.error) {
    // Include response body on non-2xx for debugging (API error messages)
    const bodyPreview = result.body ? `\n\n${result.body}` : '';
    return {
      success: false,
      output: truncateOutput(bodyPreview, MAX_NETWORK_OUTPUT_SIZE),
      error: result.error || `HTTP ${method} failed: ${result.status} ${result.statusText}`,
    };
  }

  const output = `HTTP ${result.status} ${result.statusText}\n\n${result.body}`;
  return { success: true, output: truncateOutput(output, MAX_NETWORK_OUTPUT_SIZE) };
}
