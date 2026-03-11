// ============================================================================
// Built-in MCP Server: Filesystem
// Provides read_file, list_directory, search_files tools
// All operations confined to AGENT_WORKSPACE (Fix 4: sandbox jail)
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../index';
import { MCPToolDefinition, ToolResult } from '../types';
import { truncateOutput } from '../lib/networkSecurity';

const AGENT_WORKSPACE = process.env.AGENT_WORKSPACE || '/app/agent-workspace';

// Sensitive file patterns that should never be read
const BLOCKED_PATTERNS = [
  /\.env$/i,
  /credentials/i,
  /private[_-]?key/i,
  /\.pem$/i,
  /\.key$/i,
  /\.secret$/i,
  /password/i,
  /token/i,
];

// System paths that should never be accessed
const BLOCKED_PATHS = ['/etc/', '/proc/', '/sys/', '/root/', '/home/', '/var/run/'];

/**
 * Validate and resolve a path within the agent workspace.
 * Prevents path traversal attacks (Fix 4).
 */
function validatePath(inputPath: string): string {
  // Reject explicit traversal attempts
  if (inputPath.includes('..')) {
    throw new Error(`ACCESS DENIED: Path traversal detected. Cannot use '..' in paths.`);
  }

  // Normalize '.' and empty paths to workspace root
  const normalized = (!inputPath || inputPath === '.') ? AGENT_WORKSPACE : inputPath;

  // Resolve against workspace (relative paths become workspace-relative)
  const resolved = path.resolve(AGENT_WORKSPACE, normalized);

  // Ensure resolved path is within workspace
  if (!resolved.startsWith(AGENT_WORKSPACE)) {
    throw new Error(`ACCESS DENIED: Path traversal detected. All operations must stay within ${AGENT_WORKSPACE}`);
  }

  // Check against blocked system paths
  for (const blockedPath of BLOCKED_PATHS) {
    if (resolved.startsWith(blockedPath)) {
      throw new Error(`ACCESS DENIED: Cannot access system path ${blockedPath}`);
    }
  }

  // Check against sensitive file patterns
  const basename = path.basename(resolved);
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(basename)) {
      throw new Error(`ACCESS DENIED: Cannot access sensitive file matching pattern: ${pattern.source}`);
    }
  }

  return resolved;
}

// ============================================================================
// Tool Definitions
// ============================================================================

export const FILESYSTEM_TOOLS: MCPToolDefinition[] = [
  {
    name: 'read_file',
    description: 'Read the contents of a file. Path is relative to the agent workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace' },
      },
      required: ['path'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'STRICT',
  },
  {
    name: 'list_directory',
    description: 'List files and directories in a path. Path is relative to the agent workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path relative to workspace (default: root)' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'STRICT',
  },
  {
    name: 'search_files',
    description: 'Search for text patterns in files within the workspace. Returns matching lines.',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Text pattern to search for (case-insensitive)' },
        path: { type: 'string', description: 'Directory to search in (default: workspace root)' },
        filePattern: { type: 'string', description: 'Glob-like extension filter, e.g. "*.ts" (optional)' },
      },
      required: ['pattern'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'STRICT',
  },
];

// ============================================================================
// Tool Executors
// ============================================================================

export async function executeFilesystemTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'read_file':
        return await readFile(args);
      case 'list_directory':
        return await listDirectory(args);
      case 'search_files':
        return await searchFiles(args);
      default:
        return { success: false, output: '', error: `Unknown filesystem tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.warn(`Filesystem tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: error.message };
  }
}

async function readFile(args: Record<string, unknown>): Promise<ToolResult> {
  const filePath = String(args.path || '');
  if (!filePath) {
    return { success: false, output: '', error: 'Missing required argument: path' };
  }

  const resolvedPath = validatePath(filePath);

  if (!fs.existsSync(resolvedPath)) {
    return { success: false, output: '', error: `File not found: ${filePath}` };
  }

  const stat = fs.statSync(resolvedPath);
  if (stat.isDirectory()) {
    return { success: false, output: '', error: `Path is a directory, not a file: ${filePath}` };
  }

  const content = fs.readFileSync(resolvedPath, 'utf-8');
  return { success: true, output: truncateOutput(content) };
}

async function listDirectory(args: Record<string, unknown>): Promise<ToolResult> {
  const dirPath = String(args.path || '.');
  const resolvedPath = validatePath(dirPath);

  if (!fs.existsSync(resolvedPath)) {
    return { success: false, output: '', error: `Directory not found: ${dirPath}` };
  }

  const stat = fs.statSync(resolvedPath);
  if (!stat.isDirectory()) {
    return { success: false, output: '', error: `Path is not a directory: ${dirPath}` };
  }

  const entries = fs.readdirSync(resolvedPath, { withFileTypes: true });
  const lines = entries.map(entry => {
    const type = entry.isDirectory() ? 'dir' : 'file';
    const size = entry.isFile() ? ` (${fs.statSync(path.join(resolvedPath, entry.name)).size} bytes)` : '';
    return `[${type}] ${entry.name}${size}`;
  });

  return { success: true, output: truncateOutput(lines.join('\n') || '(empty directory)') };
}

async function searchFiles(args: Record<string, unknown>): Promise<ToolResult> {
  const pattern = String(args.pattern || '');
  if (!pattern) {
    return { success: false, output: '', error: 'Missing required argument: pattern' };
  }

  const dirPath = String(args.path || '.');
  const resolvedPath = validatePath(dirPath);
  const filePattern = String(args.filePattern || '');

  if (!fs.existsSync(resolvedPath)) {
    return { success: false, output: '', error: `Directory not found: ${dirPath}` };
  }

  const results: string[] = [];
  const regex = new RegExp(pattern, 'i');
  const maxResults = 50;

  function searchDir(dir: string, depth: number) {
    if (depth > 5 || results.length >= maxResults) return;

    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (results.length >= maxResults) break;

        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
          searchDir(fullPath, depth + 1);
        } else if (entry.isFile()) {
          // File extension filter
          if (filePattern && !entry.name.endsWith(filePattern.replace('*', ''))) continue;

          try {
            const content = fs.readFileSync(fullPath, 'utf-8');
            const lines = content.split('\n');
            for (let i = 0; i < lines.length && results.length < maxResults; i++) {
              if (regex.test(lines[i])) {
                const relPath = path.relative(AGENT_WORKSPACE, fullPath);
                results.push(`${relPath}:${i + 1}: ${lines[i].trim()}`);
              }
            }
          } catch {
            // Skip files that can't be read (binary, permissions, etc.)
          }
        }
      }
    } catch {
      // Skip directories that can't be read
    }
  }

  searchDir(resolvedPath, 0);

  if (results.length === 0) {
    return { success: true, output: `No matches found for "${pattern}"` };
  }

  const footer = results.length >= maxResults ? `\n\n[Showing first ${maxResults} results]` : '';
  return { success: true, output: truncateOutput(results.join('\n') + footer) };
}
