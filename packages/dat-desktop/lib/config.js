// ============================================================================
// DAT Desktop — Configuration
// ============================================================================

const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * Parse a .env file manually (no dotenv dependency).
 * Only sets vars that are not already in process.env.
 */
function loadEnvFile(envPath) {
  try {
    if (!fs.existsSync(envPath)) return;
    fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) return;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!process.env[key]) process.env[key] = val;
    });
  } catch { /* ignore */ }
}

/**
 * Load and validate configuration from environment.
 * Returns a typed config object.
 */
function loadConfig() {
  // Load .env from current working directory
  loadEnvFile(path.join(process.cwd(), '.env'));

  const PORT = parseInt(process.env.PORT || process.env.BRIDGE_PORT || process.env.CONNECTOR_PORT || '7077', 10);
  const SECRET = process.env.DAT_SECRET || process.env.BRIDGE_SECRET || process.env.CONNECTOR_SECRET || '';

  const ALLOWED_PATHS = (process.env.ALLOWED_PATHS || `${os.homedir()}/Desktop,${os.homedir()}/Documents,${os.homedir()}/Downloads`)
    .split(',')
    .map(p => p.trim())
    .map(p => p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.resolve(p));

  return {
    PORT,
    SECRET,
    ALLOWED_PATHS,

    // Auto-registration
    DAT_AGENT_URL: process.env.DAT_AGENT_URL || '',
    DAT_ADMIN_SECRET: process.env.DAT_ADMIN_SECRET || '',
    ORG_DID: process.env.ORG_DID || '',
    TUNNEL_URL: process.env.TUNNEL_URL || '',

    // ngrok
    NGROK_AUTHTOKEN: process.env.NGROK_AUTHTOKEN || '',
    NGROK_DOMAIN: process.env.NGROK_DOMAIN || '',
  };
}

/**
 * Validate that required config is present for auto-registration.
 * Returns array of missing field names (empty = all good).
 */
function validateForRegistration(config) {
  const missing = [];
  if (!config.DAT_AGENT_URL) missing.push('DAT_AGENT_URL');
  if (!config.DAT_ADMIN_SECRET) missing.push('DAT_ADMIN_SECRET');
  if (!config.ORG_DID) missing.push('ORG_DID');
  return missing;
}

module.exports = {
  loadEnvFile,
  loadConfig,
  validateForRegistration,
};
