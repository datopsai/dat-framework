// ============================================================================
// Built-in MCP Server: Shell
// Provides execute_command tool with read-only allowlist
// All operations confined to AGENT_WORKSPACE (Fix 4: sandbox jail)
// ============================================================================

import { execSync } from 'child_process';
import * as path from 'path';
import { logger } from '../index';
import { MCPToolDefinition, ToolResult, MAX_TOOL_OUTPUT_SIZE } from '../types';
import { truncateOutput } from '../lib/networkSecurity';

const AGENT_WORKSPACE = process.env.AGENT_WORKSPACE || '/app/agent-workspace';

// Read-only command allowlist (ADAPTIVE sandbox and above)
const ALLOWED_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'find', 'grep', 'wc', 'du', 'df',
  'ps', 'whoami', 'pwd', 'date', 'echo', 'sort', 'uniq', 'tr',
  'cut', 'file', 'stat', 'tree', 'uname', 'uptime', 'hostname',
  'vm_stat', 'top', 'free', 'sysctl', 'nproc', 'lscpu', 'env',
]);

// Shell metacharacters that could enable command injection
const BLOCKED_METACHARACTERS = /[|;&`$()><]/;

// ============================================================================
// Tool Definitions
// ============================================================================

export const SHELL_TOOLS: MCPToolDefinition[] = [
  {
    name: 'execute_command',
    description: `Execute a read-only shell command within the agent workspace. Allowed commands: ${Array.from(ALLOWED_COMMANDS).join(', ')}. Shell metacharacters (|, ;, &, etc.) are blocked.`,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command to execute (must start with an allowed command)' },
      },
      required: ['command'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeShellTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
  if (toolName !== 'execute_command') {
    return { success: false, output: '', error: `Unknown shell tool: ${toolName}` };
  }

  try {
    return await executeCommand(args);
  } catch (error: any) {
    logger.warn(`Shell tool error`, { error: error.message });
    return { success: false, output: '', error: error.message };
  }
}

async function executeCommand(args: Record<string, unknown>): Promise<ToolResult> {
  const command = String(args.command || '').trim();
  if (!command) {
    return { success: false, output: '', error: 'Missing required argument: command' };
  }

  // Extract the base command (first word)
  const parts = command.split(/\s+/);
  const baseCommand = parts[0].toLowerCase();

  // Validate against allowlist
  if (!ALLOWED_COMMANDS.has(baseCommand)) {
    return {
      success: false,
      output: '',
      error: `ACCESS DENIED: Command "${baseCommand}" is not in the allowed list. Allowed commands: ${Array.from(ALLOWED_COMMANDS).join(', ')}`,
    };
  }

  // Check for shell metacharacters (command injection prevention)
  const argsStr = parts.slice(1).join(' ');
  if (BLOCKED_METACHARACTERS.test(argsStr)) {
    return {
      success: false,
      output: '',
      error: `ACCESS DENIED: Shell metacharacters (|, ;, &, $, etc.) are not allowed in command arguments. Only simple commands with file paths are permitted.`,
    };
  }

  // Validate any file path arguments — ensure they stay within workspace
  for (let i = 1; i < parts.length; i++) {
    const arg = parts[i];
    // Skip flags (start with -)
    if (arg.startsWith('-')) continue;

    // Check for path traversal
    if (arg.includes('..')) {
      return {
        success: false,
        output: '',
        error: `ACCESS DENIED: Path traversal detected in argument "${arg}". All paths must stay within the workspace.`,
      };
    }

    // Resolve path and check it's within workspace
    const resolved = path.resolve(AGENT_WORKSPACE, arg);
    if (!resolved.startsWith(AGENT_WORKSPACE)) {
      return {
        success: false,
        output: '',
        error: `ACCESS DENIED: Path "${arg}" resolves outside the agent workspace.`,
      };
    }
  }

  try {
    const output = execSync(command, {
      cwd: AGENT_WORKSPACE,
      timeout: 10000, // 10s timeout
      maxBuffer: MAX_TOOL_OUTPUT_SIZE * 2, // Allow some overflow for truncation
      encoding: 'utf-8',
      env: {
        ...process.env,
        PATH: '/usr/local/bin:/usr/bin:/bin', // Minimal PATH
        HOME: AGENT_WORKSPACE,
      },
    });

    return { success: true, output: truncateOutput(output || '(no output)') };
  } catch (error: any) {
    const stderr = error.stderr ? String(error.stderr).slice(0, 500) : '';
    const stdout = error.stdout ? String(error.stdout).slice(0, 500) : '';
    return {
      success: false,
      output: stdout,
      error: `Command failed (exit code ${error.status}): ${stderr || error.message}`,
    };
  }
}
