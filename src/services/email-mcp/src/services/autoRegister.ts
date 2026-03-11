// ============================================================================
// Auto-Register — Register email provider as Connected App in dat-agent
// Called after successful OAuth or IMAP connection
// ============================================================================

import { prisma } from '../lib/prisma';
import { logger } from '../index';

const DAT_AGENT_URL = process.env.DAT_AGENT_URL || 'http://dat-agent-service:3018';
// Support registering with multiple agent instances (e.g., Atlas + Herald)
// DAT_AGENT_EXTRA_URLS is a comma-separated list of additional agent base URLs
const DAT_AGENT_EXTRA_URLS = (process.env.DAT_AGENT_EXTRA_URLS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const ALL_AGENT_URLS = [DAT_AGENT_URL, ...DAT_AGENT_EXTRA_URLS];
const EMAIL_MCP_SECRET = process.env.EMAIL_MCP_SERVICE_SECRET || '';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// Tool definitions that will be registered
const EMAIL_TOOLS = [
  { name: 'list_messages', description: 'List recent emails' },
  { name: 'read_message', description: 'Read a specific email by ID' },
  { name: 'send_message', description: 'Send an email' },
  { name: 'search_messages', description: 'Search emails by keyword' },
  { name: 'list_folders', description: 'List mail folders' },
  { name: 'get_profile', description: 'Get connected email profile' },
  { name: 'connection_status', description: 'Check connection status' },
];

const CALENDAR_TOOLS = [
  { name: 'list_events', description: 'List upcoming calendar events' },
  { name: 'get_event', description: 'Get calendar event details' },
  { name: 'create_event', description: 'Create a calendar event' },
  { name: 'search_events', description: 'Search calendar events' },
  { name: 'list_calendars', description: 'List available calendars' },
];

// ============================================================================
// Register Connected App in dat-agent
// ============================================================================

export async function registerWithDatAgent(
  orgDid: string,
  provider: string,
  userEmail: string,
  calendarEnabled: boolean,
): Promise<string | null> {
  const appName = `email-${provider}`;
  const tools = [...EMAIL_TOOLS];
  if (calendarEnabled && provider !== 'imap') {
    tools.push(...CALENDAR_TOOLS);
  }

  // Build the service URL that dat-agent will call to execute tools
  const serviceUrl = `http://email-mcp-service:3019`;
  const authHeader = `Bearer email-mcp:${orgDid}:${provider}:${EMAIL_MCP_SECRET}`;
  let primaryAppId: string | null = null;

  // Register with ALL agent instances (primary + extras)
  for (const agentUrl of ALL_AGENT_URLS) {
    try {
      const registerUrl = `${agentUrl}/api/v1/agent/apps?orgDid=${encodeURIComponent(orgDid)}`;
      const response = await fetch(registerUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': ADMIN_SECRET,
        },
        body: JSON.stringify({
          name: appName,
          displayName: `${providerDisplayName(provider)} (${userEmail})`,
          serverUrl: serviceUrl,
          authHeader,
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        const err = await response.text().catch(() => '');
        logger.warn('Failed to register Connected App', {
          provider,
          orgDid,
          agentUrl,
          status: response.status,
          error: err,
        });
        continue;
      }

      const data = await response.json() as any;
      const connectedAppId = data.data?.id || data.id || null;

      logger.info('Registered as Connected App', {
        provider,
        orgDid,
        agentUrl,
        connectedAppId,
        toolCount: tools.length,
      });

      // Return the primary (first) app ID for the caller
      if (agentUrl === DAT_AGENT_URL) {
        primaryAppId = connectedAppId;
      }
    } catch (error: any) {
      logger.warn('Auto-register failed (non-fatal)', {
        provider,
        orgDid,
        agentUrl,
        error: error.message,
      });
      // Continue to next URL — don't let one failure stop the rest
    }
  }

  return primaryAppId;
}

// ============================================================================
// Unregister Connected App from dat-agent
// ============================================================================

export async function unregisterFromDatAgent(
  orgDid: string,
  connectedAppId: string,
): Promise<void> {
  try {
    const response = await fetch(`${DAT_AGENT_URL}/api/v1/agent/apps/${connectedAppId}`, {
      method: 'DELETE',
      headers: {
        'X-Admin-Secret': ADMIN_SECRET,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      logger.warn('Failed to unregister Connected App', {
        connectedAppId,
        orgDid,
        status: response.status,
      });
    } else {
      logger.info('Unregistered Connected App', { connectedAppId, orgDid });
    }
  } catch (error: any) {
    logger.warn('Unregister failed (non-fatal)', {
      connectedAppId,
      orgDid,
      error: error.message,
    });
  }
}

// ============================================================================
// Helpers
// ============================================================================

function providerDisplayName(provider: string): string {
  switch (provider) {
    case 'microsoft': return 'Microsoft Outlook';
    case 'google': return 'Gmail';
    case 'imap': return 'IMAP/SMTP';
    default: return provider;
  }
}
