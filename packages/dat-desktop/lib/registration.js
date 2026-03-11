// ============================================================================
// DAT Desktop — Auto-Registration with DAT Agent Connected Apps
// ============================================================================

const { maskedHostname } = require('./helpers');

let registeredAppId = null;

const APP_NAME = 'dat-desktop';
const APP_DISPLAY_PREFIX = 'DAT Desktop';

/**
 * Register as a Connected App with the DAT agent.
 * On 409 (already exists), updates the tunnel URL.
 */
async function registerApp(tunnelUrl, config) {
  if (!config.DAT_AGENT_URL || !config.DAT_ADMIN_SECRET || !config.ORG_DID || !tunnelUrl) {
    if (config.DAT_AGENT_URL && !tunnelUrl) {
      console.log('\n  Auto-registration skipped: no tunnel URL available');
      console.log('  Configure NGROK_AUTHTOKEN or TUNNEL_URL in .env and restart\n');
    }
    return null;
  }

  try {
    const registerUrl = `${config.DAT_AGENT_URL}/api/v1/agent/apps?orgDid=${encodeURIComponent(config.ORG_DID)}`;
    const response = await fetch(registerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': config.DAT_ADMIN_SECRET,
      },
      body: JSON.stringify({
        name: APP_NAME,
        displayName: `${APP_DISPLAY_PREFIX} (${maskedHostname()})`,
        serverUrl: tunnelUrl,
        authHeader: config.SECRET ? `Bearer ${config.SECRET}` : undefined,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (response.ok) {
      const data = await response.json();
      registeredAppId = data.data?.id || data.id || null;
      const toolCount = data.discovery?.toolCount || '?';
      console.log(`  \u2713 Registered with DAT agent (app ID: ${registeredAppId}, ${toolCount} tools discovered)`);
      return registeredAppId;
    }

    if (response.status === 409) {
      // Already exists — update tunnel URL
      console.log(`  \u2139 ${APP_NAME} already registered \u2014 updating tunnel URL...`);
      return await updateExistingApp(tunnelUrl, config);
    }

    const err = await response.text().catch(() => '');
    console.error(`  \u2717 Registration failed: HTTP ${response.status} \u2014 ${err.slice(0, 200)}`);
    return null;
  } catch (err) {
    console.error(`  \u2717 Registration failed: ${err.message}`);
    return null;
  }
}

/**
 * Update an existing Connected App with the current tunnel URL.
 */
async function updateExistingApp(tunnelUrl, config) {
  try {
    const listResp = await fetch(
      `${config.DAT_AGENT_URL}/api/v1/agent/apps?orgDid=${encodeURIComponent(config.ORG_DID)}`,
      { headers: { 'X-Admin-Secret': config.DAT_ADMIN_SECRET }, signal: AbortSignal.timeout(10000) },
    );

    if (!listResp.ok) return null;

    const listData = await listResp.json();
    const existing = (listData.data || []).find(a => a.name === APP_NAME);
    if (!existing) return null;

    const updateResp = await fetch(`${config.DAT_AGENT_URL}/api/v1/agent/apps/${existing.id}?orgDid=${encodeURIComponent(config.ORG_DID)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': config.DAT_ADMIN_SECRET },
      body: JSON.stringify({
        serverUrl: tunnelUrl,
        authHeader: config.SECRET ? `Bearer ${config.SECRET}` : undefined,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (updateResp.ok) {
      registeredAppId = existing.id;
      console.log(`  \u2713 Updated tunnel URL for existing app (app ID: ${registeredAppId})`);
      return registeredAppId;
    }

    console.error(`  \u2717 Failed to update app URL: HTTP ${updateResp.status}`);
    return null;
  } catch (err) {
    console.error(`  \u2717 Failed to update app URL: ${err.message}`);
    return null;
  }
}

/**
 * Unregister the Connected App on shutdown (best effort).
 */
async function unregisterApp(config) {
  if (!registeredAppId || !config.DAT_AGENT_URL || !config.DAT_ADMIN_SECRET) return;

  try {
    const response = await fetch(`${config.DAT_AGENT_URL}/api/v1/agent/apps/${registeredAppId}?orgDid=${encodeURIComponent(config.ORG_DID)}`, {
      method: 'DELETE',
      headers: { 'X-Admin-Secret': config.DAT_ADMIN_SECRET },
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      console.log('  \u2713 Unregistered from DAT agent');
    }
  } catch {
    // Best effort
  }
}

/**
 * Get the registered app ID (for status/health endpoints).
 */
function getRegisteredAppId() {
  return registeredAppId;
}

module.exports = {
  APP_NAME,
  registerApp,
  unregisterApp,
  getRegisteredAppId,
};
