// ============================================================================
// MCP Client — Unified tool execution interface
// Built-in servers (in-process) + external connected app servers (HTTP)
//
// CONCURRENCY NOTE: The orchestrator runs multiple tasks concurrently
// (main task + delegated sub-tasks). Each task calls setExternalApps()
// with per-task snapshots. We use a per-task map keyed by taskId so
// concurrent tasks don't clobber each other's Connected App state.
// ============================================================================

import { logger } from '../index';
import { ToolResult, SandboxLevel, TaskContext } from '../types';
import { ToolRegistry } from './toolRegistry';
import { executeFilesystemTool } from '../mcp-servers/filesystem';
import { executeShellTool } from '../mcp-servers/shell';
import { executeWebTool } from '../mcp-servers/web';
import { executeHttpTool } from '../mcp-servers/http';
import { executeEmailTool } from '../mcp-servers/email';
import { executeDelegationTool } from '../mcp-servers/delegation';
import { executeBrowserTool } from '../mcp-servers/browser';
import { executeMemoryTool } from '../mcp-servers/memory';
import { executeSkillsTool } from '../mcp-servers/skills';
import { executeCredentialsTool } from '../mcp-servers/credentials';
import { executeSkillBuilderTool } from '../mcp-servers/skillBuilder';
import { executeExternalHttpTool } from '../mcp-servers/external-http';
import { checkToolRateLimit } from '../lib/networkSecurity';
import { DATFrameworkAgent } from './datAgentIdentity';

/** Servers that make external network requests — subject to additional rate limiting */
const NETWORK_SERVERS = new Set(['web', 'http', 'email', 'delegation', 'browser', 'skills', 'credentials', 'skillBuilder']);

/** Connected app server info for external routing */
export interface ExternalAppInfo {
  serverUrl: string;
  decryptedAuthHeader: string | null;
  /** Tool names available on this app (for fallback resolution when LLM hallucinates server names) */
  toolNames?: string[];
  /** Operation whitelist — if non-empty, only these tools can be executed. Empty = all allowed. */
  allowedTools?: string[];
}

export class MCPClient {
  private registry: ToolRegistry;

  /**
   * Per-task external app snapshots, keyed by taskId.
   * Each task gets its own isolated copy of Connected App state so concurrent
   * tasks (main + delegated sub-tasks) don't clobber each other.
   * Falls back to shared state when no taskId is provided.
   */
  private taskExternalApps: Map<string, Map<string, ExternalAppInfo>> = new Map();

  /** Shared fallback for backward compat (tools endpoint, etc.) */
  private sharedExternalApps: Map<string, ExternalAppInfo> = new Map();

  constructor(registry: ToolRegistry) {
    this.registry = registry;
  }

  /**
   * Set external app connection info for a specific task.
   * Each task gets an isolated snapshot so concurrent tasks don't interfere.
   */
  setExternalApps(apps: Map<string, ExternalAppInfo>, taskId?: string): void {
    if (taskId) {
      this.taskExternalApps.set(taskId, new Map(apps));
    }
    // Always update shared state (for tools endpoint and backward compat)
    this.sharedExternalApps = apps;
  }

  /**
   * Clear external app info for a specific task (called after task completes).
   * If no taskId, clears shared state.
   */
  clearExternalApps(taskId?: string): void {
    if (taskId) {
      this.taskExternalApps.delete(taskId);
    } else {
      this.sharedExternalApps.clear();
    }
  }

  /**
   * Get the external apps map for a given task (with shared fallback).
   */
  private getExternalApps(taskId?: string): Map<string, ExternalAppInfo> {
    if (taskId) {
      const taskApps = this.taskExternalApps.get(taskId);
      if (taskApps) return taskApps;
    }
    return this.sharedExternalApps;
  }

  /**
   * Execute a tool on the specified server.
   * Routes to built-in server executors or external HTTP MCP servers.
   */
  async executeTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    sandboxLevel: SandboxLevel,
    taskContext?: TaskContext,
  ): Promise<ToolResult> {
    const taskId = taskContext?.taskId;

    // Verify tool is available at current sandbox level
    if (!this.registry.isToolAvailable(serverName, toolName, sandboxLevel)) {
      return {
        success: false,
        output: '',
        error: `Tool ${serverName}/${toolName} is not available at sandbox level ${sandboxLevel}. Your trust score is too low for this tool.`,
      };
    }

    // Rate limit check for ALL network and external tools
    // Built-in tools use per-tool limits from RATE_LIMITS table
    // External Connected Apps use default per-app limits (10/min ADAPTIVE, 30/min OPEN)
    const isExternal = this.registry.isExternalServer(serverName);
    const isNetworkOrExternal = NETWORK_SERVERS.has(serverName) || isExternal;
    if (isNetworkOrExternal) {
      try {
        const agentDid = DATFrameworkAgent.getInstance().getDID();
        const rateResult = await checkToolRateLimit(
          agentDid, toolName, sandboxLevel,
          isExternal ? serverName : undefined,  // pass app name for external tools
        );
        if (!rateResult.allowed) {
          return {
            success: false,
            output: '',
            error: `Rate limit exceeded for ${serverName}/${toolName}. ${rateResult.remaining} calls remaining. Resets in ${rateResult.resetInSeconds}s.`,
          };
        }
      } catch (err: any) {
        logger.warn('Rate limit check failed, allowing execution', { error: err.message });
      }
    }

    const startTime = Date.now();
    // Track whether this execution routed through an external app
    // (either directly or via hallucinated-name fallback resolution)
    let resolvedExternalApp: string | null = null;

    try {
      let result: ToolResult;
      const externalApps = this.getExternalApps(taskId);

      switch (serverName) {
        case 'filesystem':
          result = await executeFilesystemTool(toolName, args);
          break;
        case 'shell':
          result = await executeShellTool(toolName, args);
          break;
        case 'web':
          result = await executeWebTool(toolName, args);
          break;
        case 'http':
          result = await executeHttpTool(toolName, args);
          break;
        case 'email':
          result = await executeEmailTool(toolName, args);
          break;
        case 'delegation':
          result = await executeDelegationTool(toolName, args, taskContext);
          break;
        case 'browser':
          result = await executeBrowserTool(toolName, args);
          break;
        case 'memory':
          result = await executeMemoryTool(toolName, args, taskContext);
          break;
        case 'skills':
          result = await executeSkillsTool(toolName, args);
          break;
        case 'credentials':
          result = await executeCredentialsTool(toolName, args, taskContext);
          break;
        case 'skillBuilder':
          result = await executeSkillBuilderTool(toolName, args, taskContext);
          break;
        default:
          // Check if it's a dynamic skill (format: "dynamicSkill:{name}")
          if (this.registry.isDynamicSkill(serverName)) {
            const { executeSkillPipeline } = require('../services/skillEngine');
            const { validateSkillDefinition } = require('../services/skillValidator');
            const { prisma } = require('../lib/prisma');

            const skillName = this.registry.getDynamicSkillName(serverName);
            if (!skillName) {
              result = { success: false, output: '', error: `Invalid dynamic skill server: ${serverName}` };
              break;
            }

            // Load skill definition from DB
            const orgDid = taskContext?.organizationDid || process.env.DAT_ORG_DID || '';
            const skill = await prisma.dynamicSkill.findFirst({
              where: { organizationDid: orgDid, name: skillName, status: 'active' },
            });
            if (!skill) {
              result = { success: false, output: '', error: `Dynamic skill "${skillName}" not found or not active.` };
              break;
            }

            // Validate the stored definition
            const validation = validateSkillDefinition(skill.definition);
            if (!validation.valid || !validation.definition) {
              result = { success: false, output: '', error: `Stored skill definition is invalid.` };
              break;
            }

            // Execute the pipeline
            result = await executeSkillPipeline(validation.definition, args);

            // Update usage stats (fire-and-forget)
            prisma.dynamicSkill.update({
              where: { id: skill.id },
              data: {
                usageCount: { increment: 1 },
                lastUsedAt: new Date(),
                expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // Reset 30-day expiry
              },
            }).catch((err: any) => logger.warn('Failed to update skill usage', { error: err.message }));

            break;
          }
          // Check if it's an external connected app
          if (this.registry.isExternalServer(serverName)) {
            resolvedExternalApp = serverName;
            const appInfo = externalApps.get(serverName);
            if (!appInfo) {
              result = {
                success: false,
                output: '',
                error: `Connected app "${serverName}" not available. It may have been disconnected.`,
              };
            } else if (appInfo.allowedTools && appInfo.allowedTools.length > 0 && !appInfo.allowedTools.includes(toolName)) {
              result = {
                success: false,
                output: '',
                error: `Tool "${toolName}" is not in the allowed tools list for "${serverName}". Allowed tools: ${appInfo.allowedTools.join(', ')}`,
              };
            } else {
              result = await executeExternalHttpTool(
                appInfo.serverUrl,
                appInfo.decryptedAuthHeader,
                toolName,
                args,
              );
            }
          } else {
            // Last resort: search Connected Apps for a tool with this name
            // Handles hallucinated server names like "email/send_message" when the
            // actual tool is "email-microsoft/send_message"
            const resolvedApp = Array.from(externalApps.entries())
              .find(([, appInfo]) => appInfo.toolNames?.includes(toolName));
            if (resolvedApp) {
              const [appName, appInfo] = resolvedApp;
              // SECURITY: Verify sandbox level for the RESOLVED app's tool
              // The initial isToolAvailable check at the top may have passed with
              // the hallucinated server name (which doesn't exist → returned false
              // immediately). We must re-check against the actual external app.
              if (!this.registry.isToolAvailable(appName, toolName, sandboxLevel)) {
                result = {
                  success: false,
                  output: '',
                  error: `Tool ${appName}/${toolName} is not available at sandbox level ${sandboxLevel}. Your trust score is too low for this tool.`,
                };
              } else if (appInfo.allowedTools && appInfo.allowedTools.length > 0 && !appInfo.allowedTools.includes(toolName)) {
                result = {
                  success: false,
                  output: '',
                  error: `Tool "${toolName}" is not in the allowed tools list for "${appName}". Allowed tools: ${appInfo.allowedTools.join(', ')}`,
                };
              } else {
                resolvedExternalApp = appName;
                logger.info(`Tool name resolved via Connected App: ${serverName}/${toolName} → ${appName}/${toolName}`);
                result = await executeExternalHttpTool(
                  appInfo.serverUrl,
                  appInfo.decryptedAuthHeader,
                  toolName,
                  args,
                );
              }
            } else {
              result = {
                success: false,
                output: '',
                error: `Tool "${serverName}/${toolName}" does not exist. This tool is not available — do NOT retry it. Use ONLY tools from this list: ${this.registry.getServerNames().join(', ')}. If no tool can accomplish this task, provide your best answer directly.`,
              };
            }
          }
      }

      const durationMs = Date.now() - startTime;
      const isExternalTool = resolvedExternalApp !== null;
      const effectiveAppName = resolvedExternalApp || serverName;
      logger.debug(`Tool executed: ${effectiveAppName}/${toolName}`, {
        success: result.success,
        durationMs,
        outputLength: result.output?.length || 0,
        external: isExternalTool,
        taskId,
      });

      // Structured audit logging for ALL external Connected App tool executions
      // Fires for both direct matches (email-microsoft/create_event) and
      // fallback-resolved matches (email/create_event → email-microsoft/create_event)
      if (isExternalTool) {
        logger.info('External tool executed', {
          app: effectiveAppName,
          tool: toolName,
          success: result.success,
          durationMs,
          sandboxLevel,
          taskId,
          argsKeys: Object.keys(args || {}),
        });
      }

      return result;
    } catch (error: any) {
      logger.error(`Tool execution failed: ${serverName}/${toolName}`, { error: error.message, taskId });
      return {
        success: false,
        output: '',
        error: `Tool execution error: ${error.message}`,
      };
    }
  }
}
