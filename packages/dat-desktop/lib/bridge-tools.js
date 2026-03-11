// ============================================================================
// DAT Desktop — Local Bridge Tools (19 tools)
// Extracted from tools/local-mcp-bridge/server.js v1.4.0
// ============================================================================

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const { formatSize, resolvePath } = require('./helpers');
const {
  MAX_FILE_SIZE, MAX_OUTPUT_SIZE, MAX_WRITE_SIZE, MAX_PATCH_FILE_SIZE,
  ALLOWED_COMMANDS, BLOCKED_METACHARACTERS, ALLOWED_TEST_COMMANDS,
  SENSITIVE_ENV_PATTERNS,
  isPathAllowed, isFileBlocked, isCatastrophic,
  sanitizeOutput, truncateOutput,
} = require('./security');

// ============================================================================
// Tool Definitions
// ============================================================================

function getBridgeToolDefinitions(allowedPaths) {
  return [
    {
      name: 'list_files',
      description: `List files and directories in allowed paths. Allowed paths: ${allowedPaths.join(', ')}`,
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
      inputSchema: { type: 'object', properties: {} },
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
      inputSchema: { type: 'object', properties: {} },
      riskLevel: 'low',
      minSandboxLevel: 'STRICT',
    },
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
    {
      name: 'port_status',
      description: 'Check if specific ports are listening on localhost. Returns port, status, PID, and process name.',
      inputSchema: {
        type: 'object',
        properties: {
          ports: { type: 'array', items: { type: 'number' }, description: 'List of ports to check (e.g., [3001, 3018, 5432])' },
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
    {
      name: 'write_file',
      description: 'Create or overwrite a file. Requires human approval before execution. Path must be within allowed paths. Sensitive files and binary content are blocked. Max content size: 100KB.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path to write (must be within allowed paths)' },
          content: { type: 'string', description: 'File content to write' },
          createDirectories: { type: 'boolean', description: "Create parent directories if they don't exist (default: false)" },
        },
        required: ['path', 'content'],
      },
      riskLevel: 'high',
      requiresApproval: true,
      minSandboxLevel: 'OPEN',
    },
    {
      name: 'patch_file',
      description: 'Apply a search-and-replace edit to an existing file. Requires human approval before execution.',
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
      description: 'Execute an arbitrary shell command. Requires human approval. Unlike run_command, this is NOT limited to read-only commands. Catastrophic patterns (rm -rf /, mkfs, fork bombs) are blocked as a safety net.',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute (any command \u2014 human approves before execution)' },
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
}

// ============================================================================
// Tool Executors
// ============================================================================

async function executeBridgeTool(toolName, args, config) {
  const AP = config.ALLOWED_PATHS;
  switch (toolName) {
    case 'list_files': return listFiles(args, AP);
    case 'read_file': return readFile(args, AP);
    case 'system_info': return systemInfo();
    case 'run_command': return runCommand(args, AP);
    case 'list_processes': return listProcesses(args);
    case 'open_url': return openUrl(args);
    case 'search_files': return searchFiles(args, AP);
    case 'disk_usage': return diskUsage();
    case 'git_status': return gitStatus(args, AP);
    case 'git_log': return gitLog(args, AP);
    case 'git_diff': return gitDiff(args, AP);
    case 'port_status': return portStatus(args);
    case 'curl_local': return curlLocal(args);
    case 'npm_info': return npmInfo(args, AP);
    case 'run_test': return runTest(args, AP);
    case 'environment_vars': return environmentVars(args);
    case 'write_file': return writeFile(args, AP);
    case 'patch_file': return patchFile(args, AP);
    case 'run_terminal': return runTerminal(args, AP);
    default:
      return { success: false, error: `Unknown bridge tool: ${toolName}` };
  }
}

// ---- Filesystem ----

function listFiles(args, AP) {
  const targetPath = resolvePath(args.path || '.');
  if (!isPathAllowed(targetPath, AP)) {
    return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  }
  if (!fs.existsSync(targetPath)) {
    return { success: false, error: `Path does not exist: ${targetPath}` };
  }
  try {
    if (args.recursive) {
      const result = execSync(`find "${targetPath}" -maxdepth 2 -type f -o -type d | head -500`, { timeout: 5000, encoding: 'utf8' });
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
      } catch { return `${isDir ? 'd' : '-'} ${entry.name}`; }
    });
    const fileCount = entries.filter(e => !e.isDirectory()).length;
    const dirCount = entries.filter(e => e.isDirectory()).length;
    return { success: true, output: `Directory: ${targetPath}\n${lines.length} entries (${fileCount} files, ${dirCount} directories):\n\n${lines.join('\n')}` };
  } catch (err) { return { success: false, error: err.message }; }
}

function readFile(args, AP) {
  const filePath = resolvePath(args.path);
  if (!isPathAllowed(filePath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  if (isFileBlocked(filePath)) return { success: false, error: 'This file is blocked for security reasons (sensitive file pattern)' };
  if (!fs.existsSync(filePath)) return { success: false, error: `File does not exist: ${filePath}` };
  try {
    const stats = fs.statSync(filePath);
    if (stats.isDirectory()) return { success: false, error: 'Path is a directory, not a file. Use list_files instead.' };
    if (stats.size > MAX_FILE_SIZE) return { success: false, error: `File too large (${formatSize(stats.size)}). Max: ${formatSize(MAX_FILE_SIZE)}` };
    let content = fs.readFileSync(filePath, 'utf8');
    if (args.maxLines && args.maxLines > 0) {
      const lines = content.split('\n');
      content = lines.slice(0, args.maxLines).join('\n');
      if (lines.length > args.maxLines) content += `\n\n... [showing ${args.maxLines} of ${lines.length} lines]`;
    }
    return { success: true, output: `File: ${filePath} (${formatSize(stats.size)})\n\n${truncateOutput(content)}` };
  } catch (err) { return { success: false, error: err.message }; }
}

function systemInfo() {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const uptime = os.uptime();
  const hours = Math.floor(uptime / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);
  const { maskedHostname } = require('./helpers');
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

function runCommand(args, AP) {
  const command = (args.command || '').trim();
  if (!command) return { success: false, error: 'Command is required' };
  const baseCommand = command.split(/\s+/)[0];
  if (!ALLOWED_COMMANDS.has(baseCommand)) {
    return { success: false, error: `Command "${baseCommand}" is not allowed. Allowed: ${Array.from(ALLOWED_COMMANDS).join(', ')}` };
  }
  if (BLOCKED_METACHARACTERS.test(command)) {
    return { success: false, error: 'Shell metacharacters (|, ;, &, `, $, (, ), >, <) are blocked' };
  }
  let cwd = os.homedir();
  if (args.cwd) {
    const cwdPath = resolvePath(args.cwd);
    if (!isPathAllowed(cwdPath, AP)) return { success: false, error: `Working directory not in allowed paths: ${cwdPath}` };
    cwd = cwdPath;
  }
  try {
    const output = execSync(command, { cwd, timeout: 10000, encoding: 'utf8', maxBuffer: MAX_OUTPUT_SIZE * 2 });
    return { success: true, output: truncateOutput(output || '(no output)') };
  } catch (err) {
    if (err.stdout) return { success: true, output: truncateOutput(err.stdout) };
    return { success: false, error: err.message.slice(0, 500) };
  }
}

function listProcesses(args) {
  try {
    let cmd = process.platform === 'darwin' ? 'ps aux | head -50' : 'ps aux --sort=-%mem | head -50';
    if (args.filter) {
      const filter = args.filter.replace(/[^a-zA-Z0-9._-]/g, '');
      cmd = process.platform === 'darwin'
        ? `ps aux | grep -i "${filter}" | grep -v grep | head -30`
        : `ps aux | grep -i "${filter}" | grep -v grep | head -30`;
    }
    const output = execSync(cmd, { timeout: 5000, encoding: 'utf8' });
    return { success: true, output: truncateOutput(output || '(no processes found)') };
  } catch (err) { return { success: false, error: err.message }; }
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
  } catch (err) { return { success: false, error: `Failed to open URL: ${err.message}` }; }
}

function searchFiles(args, AP) {
  const query = (args.query || '').trim();
  if (!query) return { success: false, error: 'Search query is required' };
  const searchPath = resolvePath(args.path || '.');
  if (!isPathAllowed(searchPath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  const maxResults = Math.min(args.maxResults || 50, 100);
  try {
    const safeQuery = query.replace(/'/g, "'\\''");
    let cmd = `grep -r -l -i '${safeQuery}' "${searchPath}"`;
    if (args.filePattern) {
      const safePattern = args.filePattern.replace(/[^a-zA-Z0-9.*?_-]/g, '');
      cmd = `grep -r -l -i --include='${safePattern}' '${safeQuery}' "${searchPath}"`;
    }
    cmd += ` | head -${maxResults}`;
    const files = execSync(cmd, { timeout: 10000, encoding: 'utf8' }).trim();
    if (!files) return { success: true, output: 'No matches found.' };
    const fileList = files.split('\n').slice(0, 50);
    const results = fileList.map(file => {
      try {
        const matchCmd = `grep -n -i '${safeQuery}' "${file}" | head -3`;
        const matches = execSync(matchCmd, { timeout: 3000, encoding: 'utf8' }).trim();
        return `${file}:\n${matches}`;
      } catch { return file; }
    });
    return { success: true, output: truncateOutput(`Search results for "${query}" in ${searchPath}:\n\n${results.join('\n\n')}`) };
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
  } catch (err) { return { success: false, error: err.message }; }
}

// ---- Git ----

function gitStatus(args, AP) {
  const repoPath = resolvePath(args.path || '.');
  if (!isPathAllowed(repoPath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  try {
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: repoPath, timeout: 5000, encoding: 'utf8' }).trim();
    let status; try { status = execSync('git status --porcelain', { cwd: repoPath, timeout: 5000, encoding: 'utf8' }); } catch { status = ''; }
    let aheadBehind = ''; try { aheadBehind = execSync('git rev-list --left-right --count HEAD...@{upstream}', { cwd: repoPath, timeout: 5000, encoding: 'utf8' }).trim(); } catch { /* no upstream */ }
    let lastCommit = ''; try { lastCommit = execSync('git log -1 --format="%h %s (%ar)"', { cwd: repoPath, timeout: 5000, encoding: 'utf8' }).trim(); } catch { /* empty repo */ }
    const lines = status.trim().split('\n').filter(l => l);
    const staged = lines.filter(l => l[0] !== ' ' && l[0] !== '?').length;
    const unstaged = lines.filter(l => l[1] !== ' ' && l[0] !== '?').length;
    const untracked = lines.filter(l => l.startsWith('??')).length;
    const clean = lines.length === 0;
    const parts = [`Repository: ${repoPath}`, `Branch: ${branch}`, `Status: ${clean ? 'Clean (no changes)' : `${staged} staged, ${unstaged} unstaged, ${untracked} untracked`}`];
    if (aheadBehind) { const [ahead, behind] = aheadBehind.split('\t'); parts.push(`Remote: ${ahead} ahead, ${behind} behind`); }
    if (lastCommit) parts.push(`Last commit: ${lastCommit}`);
    if (!clean && lines.length <= 30) parts.push('', 'Changes:', ...lines.map(l => `  ${l}`));
    else if (!clean) parts.push('', `Changes: ${lines.length} files (too many to list, use git_diff for details)`);
    return { success: true, output: parts.join('\n') };
  } catch (err) {
    if (err.message.includes('not a git repository')) return { success: false, error: `Not a git repository: ${repoPath}` };
    return { success: false, error: err.message.slice(0, 500) };
  }
}

function gitLog(args, AP) {
  const repoPath = resolvePath(args.path || '.');
  if (!isPathAllowed(repoPath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  const limit = Math.min(Math.max(args.limit || 10, 1), 50);
  try {
    let cmd = `git log -${limit} --format="%h | %an | %ar | %s"`;
    if (args.author) { const safeAuthor = args.author.replace(/[^a-zA-Z0-9 ._@-]/g, ''); cmd += ` --author="${safeAuthor}"`; }
    const output = execSync(cmd, { cwd: repoPath, timeout: 10000, encoding: 'utf8' });
    if (!output.trim()) return { success: true, output: 'No commits found.' };
    const header = 'Hash     | Author          | When         | Message';
    const separator = '---------|-----------------|--------------|--------';
    return { success: true, output: truncateOutput(`${header}\n${separator}\n${output}`) };
  } catch (err) {
    if (err.message.includes('not a git repository')) return { success: false, error: `Not a git repository: ${repoPath}` };
    return { success: false, error: err.message.slice(0, 500) };
  }
}

function gitDiff(args, AP) {
  const repoPath = resolvePath(args.path || '.');
  if (!isPathAllowed(repoPath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  try {
    let cmd = args.staged ? 'git diff --cached' : 'git diff';
    if (args.file) { const safeFile = args.file.replace(/[^a-zA-Z0-9 ._/\\-]/g, ''); cmd += ` -- "${safeFile}"`; }
    const output = execSync(cmd, { cwd: repoPath, timeout: 10000, encoding: 'utf8' });
    if (!output.trim()) return { success: true, output: args.staged ? 'No staged changes.' : 'No unstaged changes.' };
    const lines = output.split('\n');
    let result = lines.slice(0, 500).join('\n');
    if (lines.length > 500) result += `\n\n... [showing 500 of ${lines.length} lines]`;
    return { success: true, output: truncateOutput(result) };
  } catch (err) {
    if (err.message.includes('not a git repository')) return { success: false, error: `Not a git repository: ${repoPath}` };
    return { success: false, error: err.message.slice(0, 500) };
  }
}

// ---- Port & Local API ----

function portStatus(args) {
  const ports = args.ports;
  if (!Array.isArray(ports) || ports.length === 0) return { success: false, error: 'ports must be a non-empty array of port numbers' };
  if (ports.length > 20) return { success: false, error: 'Maximum 20 ports per check' };
  const results = ports.map(port => {
    const portNum = parseInt(port, 10);
    if (isNaN(portNum) || portNum < 1 || portNum > 65535) return `Port ${port}: invalid port number`;
    try {
      const cmd = process.platform === 'darwin' ? `lsof -i :${portNum} -P -n | grep LISTEN` : `ss -tlnp | grep :${portNum}`;
      const output = execSync(cmd, { timeout: 3000, encoding: 'utf8' }).trim();
      if (!output) return `Port ${portNum}: CLOSED`;
      const firstLine = output.split('\n')[0];
      const parts = firstLine.split(/\s+/);
      return `Port ${portNum}: OPEN \u2014 ${parts[0] || '?'} (PID ${parts[1] || '?'})`;
    } catch { return `Port ${portNum}: CLOSED`; }
  });
  return { success: true, output: results.join('\n') };
}

async function curlLocal(args) {
  const url = (args.url || '').trim();
  if (!url) return { success: false, error: 'URL is required' };
  try {
    const parsed = new URL(url);
    const allowedHosts = ['localhost', '127.0.0.1', '::1'];
    if (!allowedHosts.includes(parsed.hostname)) {
      return { success: false, error: `Only localhost URLs allowed. Got hostname: "${parsed.hostname}"` };
    }
  } catch { return { success: false, error: `Invalid URL: ${url}` }; }
  const method = (args.method || 'GET').toUpperCase();
  const allowedMethods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
  if (!allowedMethods.includes(method)) return { success: false, error: `Method "${method}" not allowed. Use: ${allowedMethods.join(', ')}` };
  const headers = { 'User-Agent': 'DAT-Desktop/1.0' };
  if (args.headers && typeof args.headers === 'object') {
    const blockedHeaders = ['authorization', 'cookie', 'set-cookie', 'x-admin-secret', 'x-taas-api-key'];
    for (const [key, value] of Object.entries(args.headers)) {
      if (blockedHeaders.includes(key.toLowerCase())) continue;
      headers[key] = String(value);
    }
  }
  try {
    const fetchOpts = { method, headers, signal: AbortSignal.timeout(5000) };
    if (args.body && ['POST', 'PUT', 'PATCH'].includes(method)) {
      fetchOpts.body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body);
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(url, fetchOpts);
    const body = await response.text();
    const maxBody = 5 * 1024;
    const truncatedBody = body.length > maxBody ? body.slice(0, maxBody) + `\n\n... [truncated, ${body.length} bytes total]` : body;
    return {
      success: true,
      output: [`${method} ${url}`, `Status: ${response.status} ${response.statusText}`, `Content-Type: ${response.headers.get('content-type') || 'unknown'}`, '', '--- Response Body ---', sanitizeOutput(truncatedBody)].join('\n'),
    };
  } catch (err) { return { success: false, error: `Request failed: ${err.message}` }; }
}

// ---- Dev Tools ----

function npmInfo(args, AP) {
  const projectPath = resolvePath(args.path || '.');
  if (!isPathAllowed(projectPath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  if (!fs.existsSync(path.join(projectPath, 'package.json'))) return { success: false, error: `No package.json found in: ${projectPath}` };
  const parts = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectPath, 'package.json'), 'utf8'));
    parts.push(`Project: ${pkg.name || 'unnamed'} v${pkg.version || '0.0.0'}`);
    parts.push(`Dependencies: ${Object.keys(pkg.dependencies || {}).length} production, ${Object.keys(pkg.devDependencies || {}).length} dev`);
  } catch { /* ignore */ }
  try {
    const audit = execSync('npm audit --json 2>/dev/null', { cwd: projectPath, timeout: 15000, encoding: 'utf8' });
    const auditData = JSON.parse(audit);
    const vuln = auditData.metadata?.vulnerabilities || {};
    const total = (vuln.critical || 0) + (vuln.high || 0) + (vuln.moderate || 0) + (vuln.low || 0);
    parts.push(`Vulnerabilities: ${total} total (${vuln.critical || 0} critical, ${vuln.high || 0} high, ${vuln.moderate || 0} moderate, ${vuln.low || 0} low)`);
  } catch { parts.push('Vulnerabilities: unable to check (run npm audit manually)'); }
  if (args.checkOutdated) {
    try {
      const outdated = execSync('npm outdated --json 2>/dev/null', { cwd: projectPath, timeout: 15000, encoding: 'utf8' });
      const data = JSON.parse(outdated || '{}');
      const packages = Object.entries(data);
      if (packages.length === 0) { parts.push('Outdated: all packages up to date'); }
      else {
        parts.push(`Outdated: ${packages.length} packages`);
        packages.slice(0, 15).forEach(([name, info]) => parts.push(`  ${name}: ${info.current || '?'} \u2192 ${info.latest || '?'}`));
        if (packages.length > 15) parts.push(`  ... and ${packages.length - 15} more`);
      }
    } catch { parts.push('Outdated: all packages up to date'); }
  }
  return { success: true, output: parts.join('\n') };
}

function runTest(args, AP) {
  const command = (args.command || '').trim();
  if (!command) return { success: false, error: 'Test command is required' };
  const isAllowed = Array.from(ALLOWED_TEST_COMMANDS).some(allowed => command === allowed || command.startsWith(allowed + ' '));
  if (!isAllowed) return { success: false, error: `Command not allowed. Allowed test commands: ${Array.from(ALLOWED_TEST_COMMANDS).join(', ')}` };
  if (BLOCKED_METACHARACTERS.test(command)) return { success: false, error: 'Shell metacharacters are blocked in test commands' };
  const cwd = resolvePath(args.cwd);
  if (!isPathAllowed(cwd, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  const timeout = Math.min(Math.max((args.timeout || 30) * 1000, 5000), 60000);
  try {
    const output = execSync(command, { cwd, timeout, encoding: 'utf8', maxBuffer: MAX_OUTPUT_SIZE * 3, env: { ...process.env, CI: 'true', FORCE_COLOR: '0' } });
    return { success: true, output: truncateOutput(`$ ${command}\n\n${output}`) };
  } catch (err) {
    const output = (err.stdout || '') + (err.stderr || '');
    if (output) return { success: true, output: truncateOutput(`$ ${command}\nExit code: ${err.status || 1}\n\n${output}`) };
    return { success: false, error: `Test command failed: ${err.message.slice(0, 500)}` };
  }
}

function environmentVars(args) {
  const filter = (args.filter || '').trim().toUpperCase();
  const entries = Object.entries(process.env)
    .filter(([key]) => {
      if (filter && !key.toUpperCase().includes(filter)) return false;
      const upper = key.toUpperCase();
      return !SENSITIVE_ENV_PATTERNS.some(p => upper.includes(p));
    })
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) {
    return { success: true, output: filter ? `No environment variables matching "${filter}" (sensitive vars are hidden)` : 'No environment variables found (sensitive vars are hidden)' };
  }
  const lines = entries.map(([key, value]) => {
    const val = (value || '').length > 100 ? value.slice(0, 100) + '...' : value;
    return `${key}=${val}`;
  });
  return { success: true, output: truncateOutput(`Environment variables${filter ? ` matching "${filter}"` : ''} (${entries.length} found, sensitive vars hidden):\n\n${lines.join('\n')}`) };
}

// ---- Write Tools ----

function writeFile(args, AP) {
  const filePath = resolvePath(args.path);
  if (!filePath) return { success: false, error: 'Missing required argument: path' };
  if (!args.content && args.content !== '') return { success: false, error: 'Missing required argument: content' };
  const content = String(args.content);
  if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_SIZE) return { success: false, error: `Content too large. Max size: ${formatSize(MAX_WRITE_SIZE)}` };
  if (/\x00/.test(content)) return { success: false, error: 'Binary content detected. Only text files can be written.' };
  if (!isPathAllowed(filePath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  if (isFileBlocked(filePath)) return { success: false, error: 'Cannot write to sensitive file (blocked pattern: .env, .ssh, .pem, .key, etc.)' };
  try {
    if (args.createDirectories) {
      const dir = path.dirname(filePath);
      if (!isPathAllowed(dir, AP)) return { success: false, error: `Parent directory not within allowed paths: ${dir}` };
      fs.mkdirSync(dir, { recursive: true });
    }
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) return { success: false, error: `Parent directory does not exist: ${dir}. Set createDirectories: true to create it.` };
    const existed = fs.existsSync(filePath);
    fs.writeFileSync(filePath, content, 'utf8');
    const stats = fs.statSync(filePath);
    return { success: true, output: `${existed ? 'Overwritten' : 'Created'}: ${filePath} (${formatSize(stats.size)})` };
  } catch (err) { return { success: false, error: `Failed to write file: ${err.message}` }; }
}

function patchFile(args, AP) {
  const filePath = resolvePath(args.path);
  if (!filePath) return { success: false, error: 'Missing required argument: path' };
  if (args.search === undefined || args.search === null) return { success: false, error: 'Missing required argument: search' };
  if (args.replace === undefined || args.replace === null) return { success: false, error: 'Missing required argument: replace' };
  if (!isPathAllowed(filePath, AP)) return { success: false, error: `Path not allowed. Allowed paths: ${AP.join(', ')}` };
  if (isFileBlocked(filePath)) return { success: false, error: 'Cannot patch sensitive file (blocked pattern: .env, .ssh, .pem, .key, etc.)' };
  if (!fs.existsSync(filePath)) return { success: false, error: `File does not exist: ${filePath}` };
  try {
    const stats = fs.statSync(filePath);
    if (stats.isDirectory()) return { success: false, error: 'Path is a directory, not a file' };
    if (stats.size > MAX_PATCH_FILE_SIZE) return { success: false, error: `File too large for patching (${formatSize(stats.size)}). Max: ${formatSize(MAX_PATCH_FILE_SIZE)}` };
    const content = fs.readFileSync(filePath, 'utf8');
    if (!content.includes(String(args.search))) {
      return { success: false, error: `Search string not found in file. The exact text "${String(args.search).slice(0, 100)}" does not appear in ${path.basename(filePath)}` };
    }
    let newContent, count;
    if (args.all) { count = content.split(String(args.search)).length - 1; newContent = content.replaceAll(String(args.search), String(args.replace)); }
    else { count = 1; newContent = content.replace(String(args.search), String(args.replace)); }
    if (newContent === content) return { success: true, output: 'No changes made (search and replace strings are identical)' };
    fs.writeFileSync(filePath, newContent, 'utf8');
    return { success: true, output: `Patched: ${filePath} (${count} replacement${count > 1 ? 's' : ''} made)` };
  } catch (err) { return { success: false, error: `Failed to patch file: ${err.message}` }; }
}

function runTerminal(args, AP) {
  const command = (args.command || '').trim();
  if (!command) return { success: false, error: 'Missing required argument: command' };
  if (isCatastrophic(command)) return { success: false, error: 'BLOCKED: Command matches a catastrophic pattern. This command is too dangerous even with approval.' };
  let cwd = AP[0];
  if (args.cwd) {
    const cwdPath = resolvePath(args.cwd);
    if (!isPathAllowed(cwdPath, AP)) return { success: false, error: `Working directory not in allowed paths: ${cwdPath}` };
    if (!fs.existsSync(cwdPath)) return { success: false, error: `Working directory does not exist: ${cwdPath}` };
    cwd = cwdPath;
  }
  const timeoutMs = Math.min(Math.max((args.timeout || 30) * 1000, 5000), 60000);
  try {
    const output = execSync(command, { cwd, timeout: timeoutMs, encoding: 'utf8', maxBuffer: MAX_OUTPUT_SIZE * 10, env: { ...process.env } });
    return { success: true, output: truncateOutput(`$ ${command}\n(cwd: ${cwd})\n\n${output || '(no output)'}`) };
  } catch (err) {
    const combined = ((err.stdout || '') + (err.stderr || '')).trim();
    if (combined) return { success: true, output: truncateOutput(`$ ${command}\n(cwd: ${cwd})\nExit code: ${err.status || 1}\n\n${combined}`) };
    return { success: false, error: `Command failed (exit code ${err.status || 1}): ${(err.message || '').slice(0, 500)}` };
  }
}

module.exports = {
  getBridgeToolDefinitions,
  executeBridgeTool,
};
