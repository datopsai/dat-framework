// ============================================================================
// DAT Desktop — Shared Utilities
// ============================================================================

const crypto = require('crypto');
const os = require('os');

/**
 * Generate a UUID for WebSocket request correlation
 */
function generateId() {
  return crypto.randomUUID();
}

/**
 * Promise-based delay
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Format bytes as human-readable string
 */
function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/**
 * Mask hostname for privacy (e.g., "your-hostname.local" -> "MacBook-Air.local")
 */
function maskedHostname() {
  const raw = os.hostname();
  return raw.replace(/^[A-Za-z]+s-/, '');
}

/**
 * Resolve path with tilde expansion
 */
function resolvePath(inputPath) {
  const path = require('path');
  if (!inputPath) return null;
  return inputPath.startsWith('~')
    ? path.join(os.homedir(), inputPath.slice(1))
    : path.resolve(inputPath);
}

module.exports = {
  generateId,
  sleep,
  formatSize,
  maskedHostname,
  resolvePath,
};
