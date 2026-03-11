#!/usr/bin/env node
// ============================================================================
// DAT Local MCP Bridge v1.4.0 — Lightweight laptop-to-agent connector
// Exposes local filesystem, shell, system, and write tools via MCP Connected Apps protocol
// Built-in ngrok tunnel — one command to start everything
//
// ⚠️  DEPRECATED: This tool has been merged into @datplatform/dat-desktop
//     which combines local bridge (19 tools) + browser connector (16 tools)
//     into a single process with one ngrok tunnel.
//     Install: npx @datplatform/dat-desktop
//     This file is kept for backward compatibility.
// ============================================================================

const express = require('express');
const { execSync } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Activity event bus — streams tool executions to SSE clients (no Redis needed)
const activityBus = new EventEmitter();
activityBus.setMaxListeners(20); // Support multiple browser tabs

// ============================================================================
// Configuration
// ============================================================================

// Load .env file manually (no dotenv dependency)
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) return;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!process.env[key]) process.env[key] = val;
    });
  }
} catch { /* ignore */ }

const PORT = parseInt(process.env.BRIDGE_PORT || '7077', 10);
const SECRET = process.env.BRIDGE_SECRET || '';
const ALLOWED_PATHS = (process.env.ALLOWED_PATHS || '~/Desktop,~/Documents,~/Downloads')
  .split(',')
  .map(p => p.trim())
  .map(p => p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.resolve(p));

// Auto-registration config
const DAT_AGENT_URL = process.env.DAT_AGENT_URL || '';
const DAT_ADMIN_SECRET = process.env.DAT_ADMIN_SECRET || '';
const ORG_DID = process.env.ORG_DID || '';
let TUNNEL_URL = process.env.TUNNEL_URL || ''; // Set after starting ngrok/cloudflare, or auto-set by built-in ngrok

// Built-in tunnel config (eliminates the need for a separate ngrok terminal)
const NGROK_AUTHTOKEN = process.env.NGROK_AUTHTOKEN || '';

// Mask hostname for privacy (e.g., "your-hostname.local" → "MacBook-Air.local")
function maskedHostname() {
  const raw = os.hostname();
  // Strip possessive name prefix: "Your-Hostname" → "MacBook-Air"
  return raw.replace(/^[A-Za-z]+s-/, '');
}

let registeredAppId = null; // For cleanup on shutdown
let ngrokListener = null;   // For cleanup on shutdown

// ============================================================================
// Security
// ============================================================================

const MAX_FILE_SIZE = 50 * 1024; // 50KB
const MAX_OUTPUT_SIZE = 10 * 1024; // 10KB

const ALLOWED_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'find', 'grep', 'wc', 'du', 'df',
  'ps', 'whoami', 'pwd', 'date', 'which', 'uname', 'sort', 'uniq',
  'file', 'stat', 'tree', 'echo',
]);

const BLOCKED_METACHARACTERS = /[|;&`$()><]/;

const BLOCKED_FILE_PATTERNS = [
  '.env', '.ssh', '.gnupg', 'credentials', '.aws',
  '.npmrc', '.pypirc', '.netrc', '.docker/config.json',
];
const BLOCKED_FILE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'];

function isPathAllowed(targetPath) {
  const resolved = path.resolve(targetPath);
  return ALLOWED_PATHS.some(allowed => resolved.startsWith(allowed));
}

function isFileBlocked(filePath) {
  const lower = filePath.toLowerCase();
  const basename = path.basename(lower);
  if (BLOCKED_FILE_PATTERNS.some(p => lower.includes(p))) return true;
  if (BLOCKED_FILE_EXTENSIONS.some(ext => lower.endsWith(ext))) return true;
  if (basename.startsWith('.') && basename !== '.' && basename !== '..') {
    // Allow listing dotfiles but block reading sensitive ones
    const sensitive = ['.env', '.ssh', '.gnupg', '.aws', '.npmrc', '.netrc'];
    if (sensitive.some(s => basename === s || lower.includes(s + '/'))) return true;
  }
  return false;
}

function sanitizeOutput(output) {
  let sanitized = output;
  // Redact Bearer tokens that might appear in process lists
  sanitized = sanitized.replace(/Bearer\s+[a-zA-Z0-9._\-]{20,}/g, 'Bearer [REDACTED]');
  // Redact hex strings that look like secrets (64+ hex chars)
  sanitized = sanitized.replace(/[a-f0-9]{64,}/gi, '[REDACTED]');
  return sanitized;
}

function truncateOutput(output) {
  const sanitized = sanitizeOutput(output);
  if (sanitized.length <= MAX_OUTPUT_SIZE) return sanitized;
  return sanitized.slice(0, MAX_OUTPUT_SIZE) + `\n\n... [truncated, showing ${MAX_OUTPUT_SIZE} of ${sanitized.length} bytes]`;
}

// ============================================================================
// Auth Middleware
// ============================================================================

function authMiddleware(req, res, next) {
  // GET /, /tools, /events are public (health check, discovery, SSE activity stream)
  if (req.method === 'GET' && (req.path === '/tools' || req.path === '/' || req.path === '/events')) return next();

  if (!SECRET) return next(); // No secret configured = no auth

  // Support both Authorization header and ?token= query param (for EventSource SSE)
  const authHeader = req.headers.authorization;
  const queryToken = req.query.token;
  if (authHeader === `Bearer ${SECRET}` || queryToken === SECRET) return next();

  return res.status(401).json({ success: false, error: 'Unauthorized' });
}

// ============================================================================
// Tool Definitions
// ============================================================================

const TOOLS = [
  {
    name: 'list_files',
    description: `List files and directories in allowed paths. Allowed paths: ${ALLOWED_PATHS.join(', ')}`,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to list (must be within allowed paths)' },
        recursive: { type: 'boolean', description: 'List recursively (default: false, max depth 2)' },
      },
      required: ['path'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'read_file',
    description: 'Read the contents of a text file (max 50KB). Sensitive files (.env, .ssh, .pem, etc.) are blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to read' },
        maxLines: { type: 'number', description: 'Max lines to read (default: all)' },
      },
      required: ['path'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'system_info',
    description: 'Get system information: OS, hostname, uptime, memory, CPU, Node.js version.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    riskLevel: 'low',
    minSandboxLevel: 'STRICT',
  },
  {
    name: 'run_command',
    description: `Execute a read-only shell command. Allowed commands: ${Array.from(ALLOWED_COMMANDS).join(', ')}. Shell metacharacters are blocked.`,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command to execute (must start with an allowed command)' },
        cwd: { type: 'string', description: 'Working directory (must be within allowed paths)' },
      },
      required: ['command'],
    },
    riskLevel: 'medium',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'list_processes',
    description: 'List running processes with CPU and memory usage.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Filter processes by name (optional)' },
      },
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'open_url',
    description: 'Open a URL in the default browser on the local machine.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to open (must start with http:// or https://)' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    minSandboxLevel: 'OPEN',
  },
  {
    name: 'search_files',
    description: 'Search for text content within files in allowed paths. Uses grep-like search.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search string or pattern' },
        path: { type: 'string', description: 'Directory to search in (must be within allowed paths)' },
        filePattern: { type: 'string', description: 'File name pattern (e.g., "*.js", "*.txt"). Default: all files' },
        maxResults: { type: 'number', description: 'Max matching lines (default: 50)' },
      },
      required: ['query', 'path'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'disk_usage',
    description: 'Get disk usage summary for the local machine.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    riskLevel: 'low',
    minSandboxLevel: 'STRICT',
  },

  // ---- Git Tools ----
  {
    name: 'git_status',
    description: 'Get git repository status: current branch, staged/unstaged changes, ahead/behind remote.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to git repository root (must be within allowed paths)' },
      },
      required: ['path'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'git_log',
    description: 'View recent git commits with hash, message, author, and date.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to git repository root' },
        limit: { type: 'number', description: 'Number of commits to show (default: 10, max: 50)' },
        author: { type: 'string', description: 'Filter by author name (optional)' },
      },
      required: ['path'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'git_diff',
    description: 'Show uncommitted changes in a git repository. Returns unified diff format.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to git repository root' },
        staged: { type: 'boolean', description: 'Show staged changes only (default: false = unstaged)' },
        file: { type: 'string', description: 'Specific file to diff (optional, relative to repo root)' },
      },
      required: ['path'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },

  // ---- Port & Local API Tools ----
  {
    name: 'port_status',
    description: 'Check if specific ports are listening on localhost. Returns port, status, PID, and process name.',
    inputSchema: {
      type: 'object',
      properties: {
        ports: {
          type: 'array',
          items: { type: 'number' },
          description: 'List of ports to check (e.g., [3001, 3018, 5432])',
        },
      },
      required: ['ports'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'curl_local',
    description: 'Make HTTP requests to localhost only. Useful for testing local dev servers and APIs.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL (must be localhost, 127.0.0.1, or ::1)' },
        method: { type: 'string', description: 'HTTP method (default: GET). Allowed: GET, POST, PUT, DELETE, PATCH' },
        headers: { type: 'object', description: 'Request headers (optional). Authorization and Cookie headers are blocked.' },
        body: { type: 'string', description: 'Request body for POST/PUT/PATCH (optional)' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    minSandboxLevel: 'OPEN',
  },

  // ---- Dev Tools ----
  {
    name: 'npm_info',
    description: 'Get npm package information for a project: installed packages, vulnerabilities, and optionally outdated packages.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to project root (must contain package.json, within allowed paths)' },
        checkOutdated: { type: 'boolean', description: 'Also check for outdated packages (slower, default: false)' },
      },
      required: ['path'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'run_test',
    description: 'Run test commands in a project. Only allowlisted test runners: npm test, vitest, jest, pytest, cargo test, go test.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Test command to run (must be an allowed test runner)' },
        cwd: { type: 'string', description: 'Working directory (project root, must be within allowed paths)' },
        timeout: { type: 'number', description: 'Timeout in seconds (default: 30, max: 60)' },
      },
      required: ['command', 'cwd'],
    },
    riskLevel: 'medium',
    minSandboxLevel: 'ADAPTIVE',
  },

  // ---- Environment ----
  {
    name: 'environment_vars',
    description: 'List environment variables matching a filter pattern. Sensitive vars (SECRET, PASSWORD, KEY, TOKEN, etc.) are hidden.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Filter pattern (case-insensitive substring match, e.g., "NODE", "PORT", "PATH")' },
      },
    },
    riskLevel: 'low',
    minSandboxLevel: 'STRICT',
  },

  // ---- Write Tools (require human approval) ----
  {
    name: 'write_file',
    description: 'Create or overwrite a file. Requires human approval before execution. Path must be within allowed paths. Sensitive files (.env, .pem, .key, etc.) and binary content are blocked. Max content size: 100KB.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to write (must be within allowed paths)' },
        content: { type: 'string', description: 'File content to write' },
        createDirectories: { type: 'boolean', description: 'Create parent directories if they don\'t exist (default: false)' },
      },
      required: ['path', 'content'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
  },
  {
    name: 'patch_file',
    description: 'Apply a search-and-replace edit to an existing file. Requires human approval before execution. The file must exist and the search string must be found. Path must be within allowed paths.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to patch (must exist, within allowed paths)' },
        search: { type: 'string', description: 'Exact text to search for in the file' },
        replace: { type: 'string', description: 'Text to replace the search string with' },
        all: { type: 'boolean', description: 'Replace all occurrences (default: false, replaces first only)' },
      },
      required: ['path', 'search', 'replace'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
  },
  {
    name: 'run_terminal',
    description: 'Execute an arbitrary shell command. Requires human approval before execution. Unlike run_command, this is NOT limited to read-only commands — it can run npm install, git commit, make, etc. A small set of catastrophic patterns (rm -rf /, mkfs, fork bombs) are blocked as a safety net. Working directory must be within allowed paths.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute (any command — human approves before execution)' },
        cwd: { type: 'string', description: 'Working directory (must be within allowed paths, default: first allowed path)' },
        timeout: { type: 'number', description: 'Timeout in seconds (default: 30, max: 60)' },
      },
      required: ['command'],
    },
    riskLevel: 'critical',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
  },
];

// ============================================================================
// Tool Executors
// ============================================================================

async function executeTool(toolName, args) {
  switch (toolName) {
    case 'list_files': return listFiles(args);
    case 'read_file': return readFile(args);
    case 'system_info': return systemInfo();
    case 'run_command': return runCommand(args);
    case 'list_processes': return listProcesses(args);
    case 'open_url': return openUrl(args);
    case 'search_files': return searchFiles(args);
    case 'disk_usage': return diskUsage();
    case 'git_status': return gitStatus(args);
    case 'git_log': return gitLog(args);
    case 'git_diff': return gitDiff(args);
    case 'port_status': return portStatus(args);
    case 'curl_local': return curlLocal(args);
    case 'npm_info': return npmInfo(args);
    case 'run_test': return runTest(args);
    case 'environment_vars': return environmentVars(args);
    case 'write_file': return writeFile(args);
    case 'patch_file': return patchFile(args);
    case 'run_terminal': return runTerminal(args);
    default:
      return { success: false, error: `Unknown tool: ${toolName}` };
  }
}

function listFiles(args) {
  const targetPath = args.path?.startsWith('~')
    ? path.join(os.homedir(), args.path.slice(1))
    : path.resolve(args.path || '.');

  if (!isPathAllowed(targetPath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  if (!fs.existsSync(targetPath)) {
    return { success: false, error: `Path does not exist: ${targetPath}` };
  }

  try {
    if (args.recursive) {
      // Recursive with max depth 2
      const result = execSync(
        `find "${targetPath}" -maxdepth 2 -type f -o -type d | head -200`,
        { timeout: 5000, encoding: 'utf8' }
      );
      return { success: true, output: truncateOutput(result || '(empty)') };
    }

    const entries = fs.readdirSync(targetPath, { withFileTypes: true });
    const lines = entries.map(entry => {
      const isDir = entry.isDirectory();
      const fullPath = path.join(targetPath, entry.name);
      try {
        const stats = fs.statSync(fullPath);
        const size = isDir ? '' : ` (${formatSize(stats.size)})`;
        const modified = stats.mtime.toISOString().split('T')[0];
        return `${isDir ? 'd' : '-'} ${entry.name}${size}  ${modified}`;
      } catch {
        return `${isDir ? 'd' : '-'} ${entry.name}`;
      }
    });

    return { success: true, output: `Directory: ${targetPath}\n${lines.length} entries:\n\n${lines.join('\n')}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function readFile(args) {
  const filePath = args.path?.startsWith('~')
    ? path.join(os.homedir(), args.path.slice(1))
    : path.resolve(args.path);

  if (!isPathAllowed(filePath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  if (isFileBlocked(filePath)) {
    return { success: false, error: 'This file is blocked for security reasons (sensitive file pattern)' };
  }

  if (!fs.existsSync(filePath)) {
    return { success: false, error: `File does not exist: ${filePath}` };
  }

  try {
    const stats = fs.statSync(filePath);
    if (stats.isDirectory()) {
      return { success: false, error: 'Path is a directory, not a file. Use list_files instead.' };
    }
    if (stats.size > MAX_FILE_SIZE) {
      return { success: false, error: `File too large (${formatSize(stats.size)}). Max: ${formatSize(MAX_FILE_SIZE)}` };
    }

    let content = fs.readFileSync(filePath, 'utf8');

    if (args.maxLines && args.maxLines > 0) {
      const lines = content.split('\n');
      content = lines.slice(0, args.maxLines).join('\n');
      if (lines.length > args.maxLines) {
        content += `\n\n... [showing ${args.maxLines} of ${lines.length} lines]`;
      }
    }

    return {
      success: true,
      output: `File: ${filePath} (${formatSize(stats.size)})\n\n${truncateOutput(content)}`,
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function systemInfo() {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const uptime = os.uptime();

  const hours = Math.floor(uptime / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);

  const info = [
    `Hostname: ${maskedHostname()}`,
    `OS: ${os.type()} ${os.release()} (${os.arch()})`,
    `Platform: ${os.platform()}`,
    `Uptime: ${hours}h ${minutes}m`,
    `CPU: ${cpus[0]?.model || 'Unknown'} (${cpus.length} cores)`,
    `Memory: ${formatSize(totalMem - freeMem)} used / ${formatSize(totalMem)} total (${Math.round((1 - freeMem / totalMem) * 100)}%)`,
    `Free Memory: ${formatSize(freeMem)}`,
    `Home Directory: ${os.homedir()}`,
    `Node.js: ${process.version}`,
    `User: ${os.userInfo().username}`,
  ];

  return { success: true, output: info.join('\n') };
}

function runCommand(args) {
  const command = (args.command || '').trim();
  if (!command) {
    return { success: false, error: 'Command is required' };
  }

  // Extract base command
  const baseCommand = command.split(/\s+/)[0];
  if (!ALLOWED_COMMANDS.has(baseCommand)) {
    return {
      success: false,
      error: `Command "${baseCommand}" is not allowed. Allowed: ${Array.from(ALLOWED_COMMANDS).join(', ')}`,
    };
  }

  // Block metacharacters
  if (BLOCKED_METACHARACTERS.test(command)) {
    return { success: false, error: 'Shell metacharacters (|, ;, &, `, $, (, ), >, <) are blocked' };
  }

  // Validate cwd if provided
  let cwd = os.homedir();
  if (args.cwd) {
    const cwdPath = args.cwd.startsWith('~')
      ? path.join(os.homedir(), args.cwd.slice(1))
      : path.resolve(args.cwd);
    if (!isPathAllowed(cwdPath)) {
      return { success: false, error: `Working directory not in allowed paths: ${cwdPath}` };
    }
    cwd = cwdPath;
  }

  try {
    const output = execSync(command, {
      cwd,
      timeout: 10000,
      encoding: 'utf8',
      maxBuffer: MAX_OUTPUT_SIZE * 2,
    });
    return { success: true, output: truncateOutput(output || '(no output)') };
  } catch (err) {
    if (err.stdout) {
      return { success: true, output: truncateOutput(err.stdout) };
    }
    return { success: false, error: err.message.slice(0, 500) };
  }
}

function listProcesses(args) {
  try {
    let cmd = process.platform === 'darwin'
      ? 'ps aux | head -50'
      : 'ps aux --sort=-%mem | head -50';

    if (args.filter) {
      // Sanitize filter
      const filter = args.filter.replace(/[^a-zA-Z0-9._-]/g, '');
      cmd = process.platform === 'darwin'
        ? `ps aux | grep -i "${filter}" | grep -v grep | head -30`
        : `ps aux | grep -i "${filter}" | grep -v grep | head -30`;
    }

    const output = execSync(cmd, { timeout: 5000, encoding: 'utf8' });
    return { success: true, output: truncateOutput(output || '(no processes found)') };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function openUrl(args) {
  const url = (args.url || '').trim();
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return { success: false, error: 'URL must start with http:// or https://' };
  }

  try {
    const open = (await import('open')).default;
    await open(url);
    return { success: true, output: `Opened in browser: ${url}` };
  } catch (err) {
    return { success: false, error: `Failed to open URL: ${err.message}` };
  }
}

function searchFiles(args) {
  const query = (args.query || '').trim();
  if (!query) return { success: false, error: 'Search query is required' };

  const searchPath = args.path?.startsWith('~')
    ? path.join(os.homedir(), args.path.slice(1))
    : path.resolve(args.path || '.');

  if (!isPathAllowed(searchPath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  const maxResults = Math.min(args.maxResults || 50, 100);

  try {
    // Sanitize query for shell (escape special chars)
    const safeQuery = query.replace(/'/g, "'\\''");
    let cmd = `grep -r -l -i '${safeQuery}' "${searchPath}"`;

    if (args.filePattern) {
      const safePattern = args.filePattern.replace(/[^a-zA-Z0-9.*?_-]/g, '');
      cmd = `grep -r -l -i --include='${safePattern}' '${safeQuery}' "${searchPath}"`;
    }

    cmd += ` | head -${maxResults}`;

    const files = execSync(cmd, { timeout: 10000, encoding: 'utf8' }).trim();
    if (!files) return { success: true, output: 'No matches found.' };

    // Get preview lines from each matching file
    const fileList = files.split('\n').slice(0, 20);
    const results = fileList.map(file => {
      try {
        const matchCmd = `grep -n -i '${safeQuery}' "${file}" | head -3`;
        const matches = execSync(matchCmd, { timeout: 3000, encoding: 'utf8' }).trim();
        return `${file}:\n${matches}`;
      } catch {
        return file;
      }
    });

    return {
      success: true,
      output: truncateOutput(`Search results for "${query}" in ${searchPath}:\n\n${results.join('\n\n')}`),
    };
  } catch (err) {
    if (err.status === 1) return { success: true, output: 'No matches found.' };
    return { success: false, error: err.message.slice(0, 500) };
  }
}

function diskUsage() {
  try {
    const cmd = process.platform === 'darwin' ? 'df -h' : 'df -h --total';
    const output = execSync(cmd, { timeout: 5000, encoding: 'utf8' });
    return { success: true, output: truncateOutput(output) };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ============================================================================
// Git Tool Executors
// ============================================================================

function resolveRepoPath(inputPath) {
  const repoPath = inputPath?.startsWith('~')
    ? path.join(os.homedir(), inputPath.slice(1))
    : path.resolve(inputPath || '.');
  return repoPath;
}

function gitStatus(args) {
  const repoPath = resolveRepoPath(args.path);
  if (!isPathAllowed(repoPath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  try {
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: repoPath, timeout: 5000, encoding: 'utf8' }).trim();

    let status;
    try {
      status = execSync('git status --porcelain', { cwd: repoPath, timeout: 5000, encoding: 'utf8' });
    } catch { status = ''; }

    let aheadBehind = '';
    try {
      aheadBehind = execSync('git rev-list --left-right --count HEAD...@{upstream}', { cwd: repoPath, timeout: 5000, encoding: 'utf8' }).trim();
    } catch { /* no upstream */ }

    let lastCommit = '';
    try {
      lastCommit = execSync('git log -1 --format="%h %s (%ar)"', { cwd: repoPath, timeout: 5000, encoding: 'utf8' }).trim();
    } catch { /* empty repo */ }

    const lines = status.trim().split('\n').filter(l => l);
    const staged = lines.filter(l => l[0] !== ' ' && l[0] !== '?').length;
    const unstaged = lines.filter(l => l[1] !== ' ' && l[0] !== '?').length;
    const untracked = lines.filter(l => l.startsWith('??')).length;
    const clean = lines.length === 0;

    const parts = [
      `Repository: ${repoPath}`,
      `Branch: ${branch}`,
      `Status: ${clean ? 'Clean (no changes)' : `${staged} staged, ${unstaged} unstaged, ${untracked} untracked`}`,
    ];

    if (aheadBehind) {
      const [ahead, behind] = aheadBehind.split('\t');
      parts.push(`Remote: ${ahead} ahead, ${behind} behind`);
    }

    if (lastCommit) {
      parts.push(`Last commit: ${lastCommit}`);
    }

    if (!clean && lines.length <= 30) {
      parts.push('', 'Changes:', ...lines.map(l => `  ${l}`));
    } else if (!clean) {
      parts.push('', `Changes: ${lines.length} files (too many to list, use git_diff for details)`);
    }

    return { success: true, output: parts.join('\n') };
  } catch (err) {
    if (err.message.includes('not a git repository')) {
      return { success: false, error: `Not a git repository: ${repoPath}` };
    }
    return { success: false, error: err.message.slice(0, 500) };
  }
}

function gitLog(args) {
  const repoPath = resolveRepoPath(args.path);
  if (!isPathAllowed(repoPath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  const limit = Math.min(Math.max(args.limit || 10, 1), 50);

  try {
    let cmd = `git log -${limit} --format="%h | %an | %ar | %s"`;
    if (args.author) {
      const safeAuthor = args.author.replace(/[^a-zA-Z0-9 ._@-]/g, '');
      cmd += ` --author="${safeAuthor}"`;
    }

    const output = execSync(cmd, { cwd: repoPath, timeout: 10000, encoding: 'utf8' });
    if (!output.trim()) return { success: true, output: 'No commits found.' };

    const header = 'Hash     | Author          | When         | Message';
    const separator = '---------|-----------------|--------------|--------';
    return { success: true, output: truncateOutput(`${header}\n${separator}\n${output}`) };
  } catch (err) {
    if (err.message.includes('not a git repository')) {
      return { success: false, error: `Not a git repository: ${repoPath}` };
    }
    return { success: false, error: err.message.slice(0, 500) };
  }
}

function gitDiff(args) {
  const repoPath = resolveRepoPath(args.path);
  if (!isPathAllowed(repoPath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  try {
    let cmd = args.staged ? 'git diff --cached' : 'git diff';
    if (args.file) {
      const safeFile = args.file.replace(/[^a-zA-Z0-9 ._/\\-]/g, '');
      cmd += ` -- "${safeFile}"`;
    }

    const output = execSync(cmd, { cwd: repoPath, timeout: 10000, encoding: 'utf8' });
    if (!output.trim()) {
      return { success: true, output: args.staged ? 'No staged changes.' : 'No unstaged changes.' };
    }

    // Limit to 500 lines
    const lines = output.split('\n');
    let result = lines.slice(0, 500).join('\n');
    if (lines.length > 500) {
      result += `\n\n... [showing 500 of ${lines.length} lines]`;
    }

    return { success: true, output: truncateOutput(result) };
  } catch (err) {
    if (err.message.includes('not a git repository')) {
      return { success: false, error: `Not a git repository: ${repoPath}` };
    }
    return { success: false, error: err.message.slice(0, 500) };
  }
}

// ============================================================================
// Port & Local API Tool Executors
// ============================================================================

function portStatus(args) {
  const ports = args.ports;
  if (!Array.isArray(ports) || ports.length === 0) {
    return { success: false, error: 'ports must be a non-empty array of port numbers' };
  }

  if (ports.length > 20) {
    return { success: false, error: 'Maximum 20 ports per check' };
  }

  const results = ports.map(port => {
    const portNum = parseInt(port, 10);
    if (isNaN(portNum) || portNum < 1 || portNum > 65535) {
      return `Port ${port}: invalid port number`;
    }

    try {
      const cmd = process.platform === 'darwin'
        ? `lsof -i :${portNum} -P -n | grep LISTEN`
        : `ss -tlnp | grep :${portNum}`;

      const output = execSync(cmd, { timeout: 3000, encoding: 'utf8' }).trim();
      if (!output) return `Port ${portNum}: CLOSED`;

      // Parse lsof output to get process name and PID
      const firstLine = output.split('\n')[0];
      const parts = firstLine.split(/\s+/);
      const processName = parts[0] || '?';
      const pid = parts[1] || '?';

      return `Port ${portNum}: OPEN — ${processName} (PID ${pid})`;
    } catch {
      return `Port ${portNum}: CLOSED`;
    }
  });

  return { success: true, output: results.join('\n') };
}

async function curlLocal(args) {
  const url = (args.url || '').trim();
  if (!url) return { success: false, error: 'URL is required' };

  // Validate localhost only
  try {
    const parsed = new URL(url);
    const allowedHosts = ['localhost', '127.0.0.1', '::1'];
    if (!allowedHosts.includes(parsed.hostname)) {
      return { success: false, error: `Only localhost URLs allowed. Got hostname: "${parsed.hostname}". Use localhost, 127.0.0.1, or ::1` };
    }
  } catch {
    return { success: false, error: `Invalid URL: ${url}` };
  }

  const method = (args.method || 'GET').toUpperCase();
  const allowedMethods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
  if (!allowedMethods.includes(method)) {
    return { success: false, error: `Method "${method}" not allowed. Use: ${allowedMethods.join(', ')}` };
  }

  // Block sensitive headers
  const headers = { 'User-Agent': 'DAT-Local-Bridge/1.0' };
  if (args.headers && typeof args.headers === 'object') {
    const blockedHeaders = ['authorization', 'cookie', 'set-cookie', 'x-admin-secret', 'x-taas-api-key'];
    for (const [key, value] of Object.entries(args.headers)) {
      if (blockedHeaders.includes(key.toLowerCase())) continue;
      headers[key] = String(value);
    }
  }

  try {
    const fetchOpts = {
      method,
      headers,
      signal: AbortSignal.timeout(5000),
    };

    if (args.body && ['POST', 'PUT', 'PATCH'].includes(method)) {
      fetchOpts.body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body);
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const response = await fetch(url, fetchOpts);
    const body = await response.text();

    const maxBody = 5 * 1024; // 5KB
    const truncatedBody = body.length > maxBody
      ? body.slice(0, maxBody) + `\n\n... [truncated, ${body.length} bytes total]`
      : body;

    const output = [
      `${method} ${url}`,
      `Status: ${response.status} ${response.statusText}`,
      `Content-Type: ${response.headers.get('content-type') || 'unknown'}`,
      '',
      '--- Response Body ---',
      sanitizeOutput(truncatedBody),
    ].join('\n');

    return { success: true, output };
  } catch (err) {
    return { success: false, error: `Request failed: ${err.message}` };
  }
}

// ============================================================================
// Dev Tool Executors
// ============================================================================

function npmInfo(args) {
  const projectPath = resolveRepoPath(args.path);
  if (!isPathAllowed(projectPath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  if (!fs.existsSync(path.join(projectPath, 'package.json'))) {
    return { success: false, error: `No package.json found in: ${projectPath}` };
  }

  const parts = [];

  // Package info
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectPath, 'package.json'), 'utf8'));
    parts.push(`Project: ${pkg.name || 'unnamed'} v${pkg.version || '0.0.0'}`);
    const depCount = Object.keys(pkg.dependencies || {}).length;
    const devDepCount = Object.keys(pkg.devDependencies || {}).length;
    parts.push(`Dependencies: ${depCount} production, ${devDepCount} dev`);
  } catch { /* ignore */ }

  // Audit summary
  try {
    const audit = execSync('npm audit --json 2>/dev/null', { cwd: projectPath, timeout: 15000, encoding: 'utf8' });
    const auditData = JSON.parse(audit);
    const vuln = auditData.metadata?.vulnerabilities || {};
    const total = (vuln.critical || 0) + (vuln.high || 0) + (vuln.moderate || 0) + (vuln.low || 0);
    parts.push(`Vulnerabilities: ${total} total (${vuln.critical || 0} critical, ${vuln.high || 0} high, ${vuln.moderate || 0} moderate, ${vuln.low || 0} low)`);
  } catch {
    parts.push('Vulnerabilities: unable to check (run npm audit manually)');
  }

  // Outdated
  if (args.checkOutdated) {
    try {
      const outdated = execSync('npm outdated --json 2>/dev/null', { cwd: projectPath, timeout: 15000, encoding: 'utf8' });
      const data = JSON.parse(outdated || '{}');
      const packages = Object.entries(data);
      if (packages.length === 0) {
        parts.push('Outdated: all packages up to date');
      } else {
        parts.push(`Outdated: ${packages.length} packages`);
        packages.slice(0, 15).forEach(([name, info]) => {
          parts.push(`  ${name}: ${info.current || '?'} → ${info.latest || '?'}`);
        });
        if (packages.length > 15) {
          parts.push(`  ... and ${packages.length - 15} more`);
        }
      }
    } catch {
      parts.push('Outdated: all packages up to date');
    }
  }

  return { success: true, output: parts.join('\n') };
}

const ALLOWED_TEST_COMMANDS = new Set([
  'npm test', 'npm run test', 'npm run vitest', 'npm run jest',
  'npx vitest', 'npx vitest run', 'npx jest', 'npx jest --passWithNoTests',
  'pytest', 'python -m pytest',
  'cargo test', 'go test',
]);

function runTest(args) {
  const command = (args.command || '').trim();
  if (!command) return { success: false, error: 'Test command is required' };

  // Check against allowlist (exact match or prefix match with args)
  const isAllowed = Array.from(ALLOWED_TEST_COMMANDS).some(allowed => {
    return command === allowed || command.startsWith(allowed + ' ');
  });

  if (!isAllowed) {
    return {
      success: false,
      error: `Command not allowed. Allowed test commands: ${Array.from(ALLOWED_TEST_COMMANDS).join(', ')}`,
    };
  }

  // Block metacharacters
  if (BLOCKED_METACHARACTERS.test(command)) {
    return { success: false, error: 'Shell metacharacters are blocked in test commands' };
  }

  const cwd = resolveRepoPath(args.cwd);
  if (!isPathAllowed(cwd)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  const timeout = Math.min(Math.max((args.timeout || 30) * 1000, 5000), 60000);

  try {
    const output = execSync(command, {
      cwd,
      timeout,
      encoding: 'utf8',
      maxBuffer: MAX_OUTPUT_SIZE * 3,
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0' }, // Disable colors for clean output
    });
    return { success: true, output: truncateOutput(`$ ${command}\n\n${output}`) };
  } catch (err) {
    // Tests might "fail" with exit code 1 but still have useful output
    const output = (err.stdout || '') + (err.stderr || '');
    if (output) {
      return {
        success: true,
        output: truncateOutput(`$ ${command}\nExit code: ${err.status || 1}\n\n${output}`),
      };
    }
    return { success: false, error: `Test command failed: ${err.message.slice(0, 500)}` };
  }
}

// ============================================================================
// Environment Tool Executor
// ============================================================================

const SENSITIVE_ENV_PATTERNS = [
  'SECRET', 'PASSWORD', 'PASSWD', 'KEY', 'TOKEN', 'CREDENTIAL', 'CRED',
  'AWS_', 'GITHUB_', 'PRIVATE', 'AUTH', 'API_KEY', 'APIKEY',
  'ENCRYPTION', 'CERTIFICATE', 'OKTA_', 'ETHEREUM_', 'MINIO_',
];

function environmentVars(args) {
  const filter = (args.filter || '').trim().toUpperCase();

  const entries = Object.entries(process.env)
    .filter(([key]) => {
      // Apply filter if provided
      if (filter && !key.toUpperCase().includes(filter)) return false;
      // Block sensitive vars
      const upper = key.toUpperCase();
      return !SENSITIVE_ENV_PATTERNS.some(p => upper.includes(p));
    })
    .sort(([a], [b]) => a.localeCompare(b));

  if (entries.length === 0) {
    return {
      success: true,
      output: filter
        ? `No environment variables matching "${filter}" (sensitive vars are hidden)`
        : 'No environment variables found (sensitive vars are hidden)',
    };
  }

  const lines = entries.map(([key, value]) => {
    // Truncate long values
    const val = (value || '').length > 100 ? value.slice(0, 100) + '...' : value;
    return `${key}=${val}`;
  });

  return {
    success: true,
    output: truncateOutput(`Environment variables${filter ? ` matching "${filter}"` : ''} (${entries.length} found, sensitive vars hidden):\n\n${lines.join('\n')}`),
  };
}

// ============================================================================
// Write Tool Executors (require human approval via HITL)
// ============================================================================

const MAX_WRITE_SIZE = 100 * 1024; // 100KB max content
const MAX_PATCH_FILE_SIZE = 200 * 1024; // 200KB max file for patching

// Catastrophic command patterns — safety net even with HITL approval
const CATASTROPHIC_PATTERNS = [
  /rm\s+(-[a-zA-Z]*f[a-zA-Z]*\s+)?(-[a-zA-Z]*r[a-zA-Z]*\s+)?\//,  // rm -rf /
  /rm\s+(-[a-zA-Z]*r[a-zA-Z]*\s+)?(-[a-zA-Z]*f[a-zA-Z]*\s+)?\//,  // rm -fr /
  /mkfs/,                           // format filesystem
  /dd\s+if=/,                       // raw disk write
  /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;/, // fork bomb
  />\s*\/dev\/sd/,                  // overwrite disk device
  />\s*\/dev\/nvme/,                // overwrite nvme device
  /chmod\s+(-R\s+)?777\s+\//,      // recursive chmod 777 on root
  /chown\s+(-R\s+)?.*\s+\//,       // recursive chown on root
];

function resolvePath(inputPath) {
  if (!inputPath) return null;
  return inputPath.startsWith('~')
    ? path.join(os.homedir(), inputPath.slice(1))
    : path.resolve(inputPath);
}

function writeFile(args) {
  const filePath = resolvePath(args.path);
  if (!filePath) {
    return { success: false, error: 'Missing required argument: path' };
  }

  if (!args.content && args.content !== '') {
    return { success: false, error: 'Missing required argument: content' };
  }

  const content = String(args.content);

  // Size check
  if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_SIZE) {
    return { success: false, error: `Content too large. Max size: ${formatSize(MAX_WRITE_SIZE)}` };
  }

  // Binary content check
  if (/\x00/.test(content)) {
    return { success: false, error: 'Binary content detected. Only text files can be written.' };
  }

  // Path security
  if (!isPathAllowed(filePath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  if (isFileBlocked(filePath)) {
    return { success: false, error: 'Cannot write to sensitive file (blocked pattern: .env, .ssh, .pem, .key, etc.)' };
  }

  try {
    // Create parent directories if requested
    if (args.createDirectories) {
      const dir = path.dirname(filePath);
      if (!isPathAllowed(dir)) {
        return { success: false, error: `Parent directory not within allowed paths: ${dir}` };
      }
      fs.mkdirSync(dir, { recursive: true });
    }

    // Check parent directory exists
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      return { success: false, error: `Parent directory does not exist: ${dir}. Set createDirectories: true to create it.` };
    }

    const existed = fs.existsSync(filePath);
    fs.writeFileSync(filePath, content, 'utf8');

    const stats = fs.statSync(filePath);
    return {
      success: true,
      output: `${existed ? 'Overwritten' : 'Created'}: ${filePath} (${formatSize(stats.size)})`,
    };
  } catch (err) {
    return { success: false, error: `Failed to write file: ${err.message}` };
  }
}

function patchFile(args) {
  const filePath = resolvePath(args.path);
  if (!filePath) {
    return { success: false, error: 'Missing required argument: path' };
  }

  const search = args.search;
  const replace = args.replace;

  if (search === undefined || search === null) {
    return { success: false, error: 'Missing required argument: search' };
  }
  if (replace === undefined || replace === null) {
    return { success: false, error: 'Missing required argument: replace' };
  }

  // Path security
  if (!isPathAllowed(filePath)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${ALLOWED_PATHS.join(', ')}` };
  }

  if (isFileBlocked(filePath)) {
    return { success: false, error: 'Cannot patch sensitive file (blocked pattern: .env, .ssh, .pem, .key, etc.)' };
  }

  if (!fs.existsSync(filePath)) {
    return { success: false, error: `File does not exist: ${filePath}` };
  }

  try {
    const stats = fs.statSync(filePath);
    if (stats.isDirectory()) {
      return { success: false, error: 'Path is a directory, not a file' };
    }
    if (stats.size > MAX_PATCH_FILE_SIZE) {
      return { success: false, error: `File too large for patching (${formatSize(stats.size)}). Max: ${formatSize(MAX_PATCH_FILE_SIZE)}` };
    }

    const content = fs.readFileSync(filePath, 'utf8');

    // Verify search string exists
    if (!content.includes(String(search))) {
      return { success: false, error: `Search string not found in file. The exact text "${String(search).slice(0, 100)}" does not appear in ${path.basename(filePath)}` };
    }

    // Apply replacement
    let newContent;
    let count;
    if (args.all) {
      // Count occurrences
      count = content.split(String(search)).length - 1;
      newContent = content.replaceAll(String(search), String(replace));
    } else {
      count = 1;
      newContent = content.replace(String(search), String(replace));
    }

    if (newContent === content) {
      return { success: true, output: 'No changes made (search and replace strings are identical)' };
    }

    fs.writeFileSync(filePath, newContent, 'utf8');
    return {
      success: true,
      output: `Patched: ${filePath} (${count} replacement${count > 1 ? 's' : ''} made)`,
    };
  } catch (err) {
    return { success: false, error: `Failed to patch file: ${err.message}` };
  }
}

function runTerminal(args) {
  const command = (args.command || '').trim();
  if (!command) {
    return { success: false, error: 'Missing required argument: command' };
  }

  // Check for catastrophic patterns (safety net — HITL is the primary gate)
  for (const pattern of CATASTROPHIC_PATTERNS) {
    if (pattern.test(command)) {
      return {
        success: false,
        error: `BLOCKED: Command matches a catastrophic pattern. This command is too dangerous even with approval.`,
      };
    }
  }

  // Resolve working directory
  let cwd = ALLOWED_PATHS[0]; // Default to first allowed path
  if (args.cwd) {
    const cwdPath = resolvePath(args.cwd);
    if (!isPathAllowed(cwdPath)) {
      return { success: false, error: `Working directory not in allowed paths: ${cwdPath}` };
    }
    if (!fs.existsSync(cwdPath)) {
      return { success: false, error: `Working directory does not exist: ${cwdPath}` };
    }
    cwd = cwdPath;
  }

  // Timeout: max 60s, default 30s
  const timeoutMs = Math.min(Math.max((args.timeout || 30) * 1000, 5000), 60000);

  try {
    const output = execSync(command, {
      cwd,
      timeout: timeoutMs,
      encoding: 'utf8',
      maxBuffer: MAX_OUTPUT_SIZE * 10, // 100KB for terminal output
      env: { ...process.env },
    });

    return {
      success: true,
      output: truncateOutput(`$ ${command}\n(cwd: ${cwd})\n\n${output || '(no output)'}`),
    };
  } catch (err) {
    // Commands may "fail" with exit code non-zero but still have useful output
    const stdout = err.stdout || '';
    const stderr = err.stderr || '';
    const combined = (stdout + stderr).trim();

    if (combined) {
      return {
        success: true,
        output: truncateOutput(`$ ${command}\n(cwd: ${cwd})\nExit code: ${err.status || 1}\n\n${combined}`),
      };
    }

    return {
      success: false,
      error: `Command failed (exit code ${err.status || 1}): ${(err.message || '').slice(0, 500)}`,
    };
  }
}

// ============================================================================
// Helpers
// ============================================================================

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

// ============================================================================
// Auto-Registration with DAT Agent
// ============================================================================

async function autoRegister() {
  if (!DAT_AGENT_URL || !DAT_ADMIN_SECRET || !ORG_DID || !TUNNEL_URL) {
    if (DAT_AGENT_URL && !TUNNEL_URL) {
      console.log('\n  Auto-registration skipped: TUNNEL_URL not set');
      console.log('  Start your tunnel, then set TUNNEL_URL in .env and restart\n');
    }
    return;
  }

  try {
    const registerUrl = `${DAT_AGENT_URL}/api/v1/agent/apps?orgDid=${encodeURIComponent(ORG_DID)}`;
    const response = await fetch(registerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': DAT_ADMIN_SECRET,
      },
      body: JSON.stringify({
        name: 'local-bridge',
        displayName: `Local MCP Bridge (${maskedHostname()})`,
        serverUrl: TUNNEL_URL,
        authHeader: SECRET ? `Bearer ${SECRET}` : undefined,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (response.ok) {
      const data = await response.json();
      registeredAppId = data.data?.id || data.id || null;
      const toolCount = data.discovery?.toolCount || '?';
      console.log(`  ✓ Registered with DAT agent (app ID: ${registeredAppId}, ${toolCount} tools discovered)`);
    } else if (response.status === 409) {
      // App already exists — update serverUrl with current tunnel URL
      console.log('  ℹ Bridge already registered — updating tunnel URL...');
      try {
        const listResp = await fetch(
          `${DAT_AGENT_URL}/api/v1/agent/apps?orgDid=${encodeURIComponent(ORG_DID)}`,
          { headers: { 'X-Admin-Secret': DAT_ADMIN_SECRET }, signal: AbortSignal.timeout(10000) },
        );
        if (listResp.ok) {
          const listData = await listResp.json();
          const existing = (listData.data || []).find(a => a.name === 'local-bridge');
          if (existing) {
            const updateResp = await fetch(`${DAT_AGENT_URL}/api/v1/agent/apps/${existing.id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': DAT_ADMIN_SECRET },
              body: JSON.stringify({
                serverUrl: TUNNEL_URL,
                authHeader: SECRET ? `Bearer ${SECRET}` : undefined,
              }),
              signal: AbortSignal.timeout(15000),
            });
            if (updateResp.ok) {
              registeredAppId = existing.id;
              console.log(`  ✓ Updated tunnel URL for existing bridge (app ID: ${registeredAppId})`);
            } else {
              console.error(`  ✗ Failed to update bridge URL: HTTP ${updateResp.status}`);
            }
          }
        }
      } catch (updateErr) {
        console.error(`  ✗ Failed to update bridge URL: ${updateErr.message}`);
      }
    } else {
      const err = await response.text().catch(() => '');
      console.error(`  ✗ Registration failed: HTTP ${response.status} — ${err.slice(0, 200)}`);
    }
  } catch (err) {
    console.error(`  ✗ Registration failed: ${err.message}`);
  }
}

async function autoUnregister() {
  if (!registeredAppId || !DAT_AGENT_URL || !DAT_ADMIN_SECRET) return;

  try {
    const response = await fetch(`${DAT_AGENT_URL}/api/v1/agent/apps/${registeredAppId}`, {
      method: 'DELETE',
      headers: { 'X-Admin-Secret': DAT_ADMIN_SECRET },
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      console.log('  ✓ Unregistered from DAT agent');
    }
  } catch {
    // Best effort
  }
}

// ============================================================================
// Express App
// ============================================================================

const app = express();
app.use(express.json());

// CORS — must be before auth so OPTIONS preflight isn't blocked
app.use((_req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, ngrok-skip-browser-warning');
  if (_req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(authMiddleware);

// Health check (public)
app.get('/', (_req, res) => {
  res.json({
    name: 'dat-local-mcp-bridge',
    version: '1.4.0',
    tools: TOOLS.length,
    allowedPaths: ALLOWED_PATHS,
    hostname: maskedHostname(),
    streaming: true,
  });
});

// GET /tools — Tool discovery (matches Connected Apps protocol)
app.get('/tools', (_req, res) => {
  res.json({ tools: TOOLS });
});

// GET /events — Server-Sent Events stream for live activity monitoring
app.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });

  // Connection event
  res.write(`data: ${JSON.stringify({
    type: 'connected',
    bridge: 'local-mcp-bridge',
    version: '1.4.0',
    tools: TOOLS.length,
    hostname: maskedHostname(),
    timestamp: new Date().toISOString(),
  })}\n\n`);

  console.log('  ⚡ SSE client connected');

  // Relay activity events to this client
  const onActivity = (event) => {
    try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { /* client gone */ }
  };
  activityBus.on('activity', onActivity);

  // Heartbeat every 30s to keep connection alive through proxies/tunnels
  const heartbeat = setInterval(() => {
    try {
      res.write(`data: ${JSON.stringify({ type: 'heartbeat', timestamp: new Date().toISOString() })}\n\n`);
    } catch { /* client gone */ }
  }, 30000);

  // Cleanup on disconnect
  req.on('close', () => {
    activityBus.off('activity', onActivity);
    clearInterval(heartbeat);
    console.log('  ⚡ SSE client disconnected');
  });
});

// POST /tools/execute — Tool execution (matches Connected Apps protocol)
app.post('/tools/execute', async (req, res) => {
  const { tool, arguments: args } = req.body;

  if (!tool || typeof tool !== 'string') {
    return res.status(400).json({ success: false, error: 'Missing tool name' });
  }

  const toolDef = TOOLS.find(t => t.name === tool);
  if (!toolDef) {
    return res.json({ success: false, error: `Unknown tool: ${tool}. Available: ${TOOLS.map(t => t.name).join(', ')}` });
  }

  const startTime = Date.now();
  const argsSummary = JSON.stringify(args || {}).slice(0, 200);
  console.log(`  → ${tool}(${argsSummary.slice(0, 100)})`);

  // Emit start event to SSE clients
  activityBus.emit('activity', {
    type: 'tool_start',
    tool,
    args: argsSummary,
    timestamp: new Date().toISOString(),
  });

  try {
    const result = await executeTool(tool, args || {});
    const durationMs = Date.now() - startTime;
    console.log(`  ← ${tool}: ${result.success ? 'ok' : 'error'} (${(result.output || result.error || '').length} chars, ${durationMs}ms)`);

    // Emit completion event to SSE clients
    activityBus.emit('activity', {
      type: result.success ? 'tool_complete' : 'tool_error',
      tool,
      success: result.success,
      preview: (result.output || result.error || '').slice(0, 150),
      durationMs,
      timestamp: new Date().toISOString(),
    });

    res.json(result);
  } catch (err) {
    const durationMs = Date.now() - startTime;
    console.error(`  ✗ ${tool}: ${err.message} (${durationMs}ms)`);

    activityBus.emit('activity', {
      type: 'tool_error',
      tool,
      success: false,
      error: err.message,
      durationMs,
      timestamp: new Date().toISOString(),
    });

    res.json({ success: false, error: err.message });
  }
});

// ============================================================================
// Start
// ============================================================================

app.listen(PORT, async () => {
  console.log(`
╔══════════════════════════════════════════════════╗
║         DAT Local MCP Bridge v1.4.0              ║
╚══════════════════════════════════════════════════╝

  Server:   http://localhost:${PORT}
  Tools:    ${TOOLS.length} tools available
  Stream:   GET /events (SSE live activity feed)
  Auth:     ${SECRET ? 'Bearer token required' : 'No auth (set BRIDGE_SECRET in .env)'}
  Paths:    ${ALLOWED_PATHS.join(', ')}
`);

  // Test tool discovery
  console.log('  Tools:');
  TOOLS.forEach(t => console.log(`    • ${t.name} — ${t.description.slice(0, 60)}...`));
  console.log('');

  // Start built-in ngrok tunnel if authtoken is configured
  if (NGROK_AUTHTOKEN && !TUNNEL_URL) {
    await startNgrokTunnel();
  } else if (TUNNEL_URL) {
    console.log(`  Tunnel:   ${TUNNEL_URL} (from .env)`);
  }

  // Try auto-registration (uses TUNNEL_URL which may have been set by ngrok above)
  await autoRegister();

  // Show next steps only if tunnel is not running
  if (!TUNNEL_URL) {
    console.log(`
  ┌─────────────────────────────────────────────────┐
  │  No tunnel configured. Two options:             │
  │                                                 │
  │  Option A (recommended): Add to .env:           │
  │    NGROK_AUTHTOKEN=your_token_here              │
  │    (get free token: ngrok.com/signup)            │
  │                                                 │
  │  Option B: Run ngrok manually:                  │
  │    ngrok http ${PORT}                            │
  │    Then set TUNNEL_URL in .env and restart       │
  └─────────────────────────────────────────────────┘
`);
  } else {
    console.log(`
  ✓ Ready! Create an agent task: "List files on my Desktop"
`);
  }
});

// ============================================================================
// Built-in ngrok Tunnel
// ============================================================================

async function startNgrokTunnel() {
  try {
    const ngrok = require('@ngrok/ngrok');
    console.log('  Starting ngrok tunnel...');

    ngrokListener = await ngrok.forward({
      addr: PORT,
      authtoken: NGROK_AUTHTOKEN,
    });

    TUNNEL_URL = ngrokListener.url();
    console.log(`  Tunnel:   ${TUNNEL_URL}`);
    console.log('  ✓ ngrok tunnel active (built-in — no separate terminal needed)');
  } catch (err) {
    console.error(`  ✗ ngrok tunnel failed: ${err.message}`);
    console.log('  Falling back to manual tunnel mode');
    console.log(`  Run: ngrok http ${PORT}`);
  }
}

// ============================================================================
// Graceful Shutdown
// ============================================================================

async function shutdown(signal) {
  console.log(`\n  ${signal} received — shutting down...`);
  await autoUnregister();
  if (ngrokListener) {
    try {
      await ngrokListener.close();
      console.log('  ✓ ngrok tunnel closed');
    } catch { /* best effort */ }
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
