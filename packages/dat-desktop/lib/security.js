// ============================================================================
// DAT Desktop — Shared Security
// ============================================================================

const path = require('path');

// ---- Limits ----
const MAX_FILE_SIZE = 50 * 1024;       // 50KB for file reads
const MAX_OUTPUT_SIZE = 50 * 1024;     // 50KB for command/listing output
const MAX_WRITE_SIZE = 100 * 1024;     // 100KB for file writes
const MAX_PATCH_FILE_SIZE = 200 * 1024; // 200KB for file patches
const MAX_CONTENT_SIZE = 50 * 1024;    // 50KB for page content
const TOOL_TIMEOUT_MS = 30000;         // 30s per tool execution

// ---- Command security ----
const ALLOWED_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'find', 'grep', 'wc', 'du', 'df',
  'ps', 'whoami', 'pwd', 'date', 'which', 'uname', 'sort', 'uniq',
  'file', 'stat', 'tree', 'echo',
]);

const BLOCKED_METACHARACTERS = /[|;&`$()><]/;

const ALLOWED_TEST_COMMANDS = new Set([
  'npm test', 'npm run test', 'npm run vitest', 'npm run jest',
  'npx vitest', 'npx vitest run', 'npx jest', 'npx jest --passWithNoTests',
  'pytest', 'python -m pytest',
  'cargo test', 'go test',
]);

// ---- File security ----
const BLOCKED_FILE_PATTERNS = [
  '.env', '.ssh', '.gnupg', 'credentials', '.aws',
  '.npmrc', '.pypirc', '.netrc', '.docker/config.json',
];

const BLOCKED_FILE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'];

const SENSITIVE_ENV_PATTERNS = [
  'SECRET', 'PASSWORD', 'PASSWD', 'KEY', 'TOKEN', 'CREDENTIAL', 'CRED',
  'AWS_', 'GITHUB_', 'PRIVATE', 'AUTH', 'API_KEY', 'APIKEY',
  'ENCRYPTION', 'CERTIFICATE', 'OKTA_', 'ETHEREUM_', 'MINIO_',
];

// ---- Catastrophic command patterns (safety net even with HITL) ----
const CATASTROPHIC_PATTERNS = [
  /rm\s+(-[a-zA-Z]*f[a-zA-Z]*\s+)?(-[a-zA-Z]*r[a-zA-Z]*\s+)?\//,
  /rm\s+(-[a-zA-Z]*r[a-zA-Z]*\s+)?(-[a-zA-Z]*f[a-zA-Z]*\s+)?\//,
  /mkfs/,
  /dd\s+if=/,
  /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;/,
  />\s*\/dev\/sd/,
  />\s*\/dev\/nvme/,
  /chmod\s+(-R\s+)?777\s+\//,
  /chown\s+(-R\s+)?.*\s+\//,
];

// ---- Browser URL security ----
const BLOCKED_URL_SCHEMES = ['chrome://', 'chrome-extension://', 'devtools://', 'file://', 'about:', 'data:'];

// ---- Validation functions ----

function isPathAllowed(targetPath, allowedPaths) {
  const resolved = path.resolve(targetPath);
  return allowedPaths.some(allowed => resolved.startsWith(allowed));
}

function isFileBlocked(filePath) {
  const lower = filePath.toLowerCase();
  const basename = path.basename(lower);
  if (BLOCKED_FILE_PATTERNS.some(p => lower.includes(p))) return true;
  if (BLOCKED_FILE_EXTENSIONS.some(ext => lower.endsWith(ext))) return true;
  if (basename.startsWith('.') && basename !== '.' && basename !== '..') {
    const sensitive = ['.env', '.ssh', '.gnupg', '.aws', '.npmrc', '.netrc'];
    if (sensitive.some(s => basename === s || lower.includes(s + '/'))) return true;
  }
  return false;
}

function isUrlSafe(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase().trim();
  return !BLOCKED_URL_SCHEMES.some(scheme => lower.startsWith(scheme));
}

function isCatastrophic(command) {
  return CATASTROPHIC_PATTERNS.some(pattern => pattern.test(command));
}

// ---- Output sanitization ----

function sanitizeOutput(output) {
  if (typeof output !== 'string') return String(output || '');
  let sanitized = output;
  sanitized = sanitized.replace(/Bearer\s+[a-zA-Z0-9._\-]{20,}/g, 'Bearer [REDACTED]');
  sanitized = sanitized.replace(/[a-f0-9]{64,}/gi, '[REDACTED]');
  sanitized = sanitized.replace(/password["\s:=]+[^\s"',;]{4,}/gi, 'password=[REDACTED]');
  return sanitized;
}

function truncateOutput(output, maxSize) {
  const limit = maxSize || MAX_OUTPUT_SIZE;
  const sanitized = sanitizeOutput(output);
  if (sanitized.length <= limit) return sanitized;
  return sanitized.slice(0, limit) + `\n\n... [truncated, showing ${limit} of ${sanitized.length} bytes]`;
}

module.exports = {
  MAX_FILE_SIZE,
  MAX_OUTPUT_SIZE,
  MAX_WRITE_SIZE,
  MAX_PATCH_FILE_SIZE,
  MAX_CONTENT_SIZE,
  TOOL_TIMEOUT_MS,
  ALLOWED_COMMANDS,
  BLOCKED_METACHARACTERS,
  ALLOWED_TEST_COMMANDS,
  BLOCKED_FILE_PATTERNS,
  BLOCKED_FILE_EXTENSIONS,
  SENSITIVE_ENV_PATTERNS,
  CATASTROPHIC_PATTERNS,
  BLOCKED_URL_SCHEMES,
  isPathAllowed,
  isFileBlocked,
  isUrlSafe,
  isCatastrophic,
  sanitizeOutput,
  truncateOutput,
};
