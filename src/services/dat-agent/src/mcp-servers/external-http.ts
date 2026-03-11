// ============================================================================
// External HTTP MCP Executor — Executes tools on connected app servers
// Protocol: POST {serverUrl}/tools/execute { tool, arguments }
// Response: { success, output } or { success: false, error }
// ============================================================================

import { ToolResult } from '../types';
import { safeFetch, sanitizeOutput, truncateOutput } from '../lib/networkSecurity';
import { didResolver } from '../services/didResolver';
import { DATFrameworkAgent } from '../services/datAgentIdentity';
import { logger } from '../index';

const EXTERNAL_TIMEOUT_MS = 15000;  // 15s for external tool execution
const MAX_RESPONSE_BYTES = 50 * 1024; // 50KB
const MAX_EXTERNAL_OUTPUT_SIZE = 30 * 1024; // 30KB for external tool output (larger than built-in 10KB)

/**
 * Execute a tool on an external HTTP MCP server.
 *
 * @param serverUrl  Base URL of the MCP server (e.g. https://my-mcp.example.com)
 * @param authHeader Decrypted auth header value (e.g. "Bearer sk-xxx") or null
 * @param toolName   Tool name to execute (e.g. "send_message")
 * @param args       Arguments for the tool
 */
export async function executeExternalHttpTool(
  serverUrl: string,
  authHeader: string | null,
  toolName: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const executeUrl = `${serverUrl.replace(/\/$/, '')}/tools/execute`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'User-Agent': 'DAT-Agent/1.0',
    'ngrok-skip-browser-warning': 'true', // Bypass ngrok free-tier HTML interstitial
  };
  if (authHeader) {
    headers['Authorization'] = authHeader;
  }

  // Sign request with agent's Ed25519 identity (proves who is calling)
  const agent = DATFrameworkAgent.getInstance();
  headers['X-DAT-Agent-DID'] = agent.getDID();
  const signed = await didResolver.signRequest({ tool: toolName, arguments: args });
  if (signed) {
    headers['X-DAT-Signature'] = signed.signature;
    headers['X-DAT-Timestamp'] = String(signed.timestamp);
    headers['X-DAT-Nonce'] = signed.nonce;
  }

  try {
    const result = await safeFetch(executeUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tool: toolName, arguments: args }),
      timeoutMs: EXTERNAL_TIMEOUT_MS,
      maxResponseBytes: MAX_RESPONSE_BYTES,
      allowInternalHosts: true, // Connected Apps are admin-registered, allow internal Docker hosts
    });

    if (!result.ok) {
      return {
        success: false,
        output: '',
        error: result.error || `External tool execution failed: HTTP ${result.status} ${result.statusText}`,
      };
    }

    // Parse response
    try {
      const data = JSON.parse(result.body);

      if (data.success === true) {
        const output = typeof data.output === 'string' ? data.output : JSON.stringify(data.output);
        return {
          success: true,
          output: truncateOutput(sanitizeOutput(output), MAX_EXTERNAL_OUTPUT_SIZE),
        };
      } else {
        return {
          success: false,
          output: data.output || '',
          error: data.error || 'External tool returned failure',
        };
      }
    } catch (parseErr: any) {
      // Not JSON — return raw body as output
      return {
        success: true,
        output: truncateOutput(sanitizeOutput(result.body)),
      };
    }
  } catch (error: any) {
    logger.error('External HTTP tool execution error', {
      serverUrl,
      toolName,
      error: error.message,
    });
    return {
      success: false,
      output: '',
      error: `External tool error: ${error.message}`,
    };
  }
}
