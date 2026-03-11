// ============================================================================
// MCP Protocol Routes — GET /tools and POST /tools/execute
// These endpoints are called by dat-agent via the Connected Apps system
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { validateServiceAuth } from '../middleware/auth';
import { getValidToken, getImapCredentials } from '../services/tokenManager';
import { prisma } from '../lib/prisma';
import * as microsoft from '../providers/microsoft';
import * as google from '../providers/google';
import * as imapProvider from '../providers/imap';
import { logger } from '../index';

const router = Router();

// ============================================================================
// Tool Definitions — 12 tools total
// ============================================================================

const EMAIL_TOOL_DEFINITIONS = [
  {
    name: 'list_messages',
    description: 'List recent emails. Returns subject, sender, date, and preview for each message.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {
        count: { type: 'number', description: 'Number of messages (default: 20, max: 50)' },
        folder: { type: 'string', description: 'Folder/label name (default: Inbox)' },
      },
    },
  },
  {
    name: 'read_message',
    description: 'Read the full content of a specific email by its ID.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string', description: 'The message ID to read' },
      },
      required: ['messageId'],
    },
  },
  {
    name: 'send_message',
    description: 'Send an email. Requires recipient(s), subject, and body.',
    minSandboxLevel: 'OPEN',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          description: 'Recipient email address (string) or addresses (array of strings)',
        },
        subject: { type: 'string', description: 'Email subject' },
        body: { type: 'string', description: 'Email body text' },
        cc: {
          description: 'CC recipient (string) or recipients (array of strings, optional)',
        },
        isHtml: { type: 'boolean', description: 'If true, body is HTML (default: false)' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'search_messages',
    description: 'Search emails by keyword. Returns matching messages.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        count: { type: 'number', description: 'Max results (default: 10)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_folders',
    description: 'List mail folders/labels with message counts.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_profile',
    description: 'Get the connected email address and provider information.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'connection_status',
    description: 'Check if the email connection is active and working.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

const CALENDAR_TOOL_DEFINITIONS = [
  {
    name: 'list_events',
    description: 'List upcoming calendar events. Returns subject, time, location, and attendees.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'Start date (ISO 8601, default: now)' },
        endDate: { type: 'string', description: 'End date (ISO 8601, default: 30 days from now)' },
        count: { type: 'number', description: 'Max events (default: 20)' },
      },
    },
  },
  {
    name: 'get_event',
    description: 'Get detailed information about a specific calendar event.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'The event ID' },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'create_event',
    description: 'Create a new calendar event.',
    minSandboxLevel: 'OPEN',
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'Event title' },
        start: { type: 'string', description: 'Start time (ISO 8601)' },
        end: { type: 'string', description: 'End time (ISO 8601)' },
        location: { type: 'string', description: 'Location (optional)' },
        body: { type: 'string', description: 'Event description (optional)' },
        attendees: {
          type: 'array',
          items: { type: 'string' },
          description: 'Attendee email addresses (optional)',
        },
        isAllDay: { type: 'boolean', description: 'All-day event (default: false)' },
      },
      required: ['subject', 'start', 'end'],
    },
  },
  {
    name: 'search_events',
    description: 'Search calendar events by keyword.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        count: { type: 'number', description: 'Max results (default: 10)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_calendars',
    description: 'List available calendars.',
    minSandboxLevel: 'ADAPTIVE',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

// ============================================================================
// GET /tools — Return tool definitions
// ============================================================================

router.get('/tools', (_req: Request, res: Response) => {
  // Return all tools — execution will check provider support
  const tools = [...EMAIL_TOOL_DEFINITIONS, ...CALENDAR_TOOL_DEFINITIONS];
  res.json({ tools });
});

// ============================================================================
// POST /tools/execute — Execute a tool
// ============================================================================

router.post('/tools/execute', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const serviceAuth = validateServiceAuth(req);
    if (!serviceAuth) {
      res.status(401).json({ success: false, error: 'Invalid service authentication' });
      return;
    }

    const { orgDid, provider } = serviceAuth;
    const { tool, arguments: args } = req.body;

    if (!tool || typeof tool !== 'string') {
      res.status(400).json({ success: false, error: 'Missing tool name' });
      return;
    }

    logger.info('Tool execution', { tool, provider, orgDid });

    // Check if this is a calendar tool on IMAP (not supported)
    const calendarTools = ['list_events', 'get_event', 'create_event', 'search_events', 'list_calendars'];
    if (provider === 'imap' && calendarTools.includes(tool)) {
      res.json({
        success: false,
        error: 'Calendar tools are not supported for IMAP connections. Calendar requires Microsoft Outlook or Gmail.',
      });
      return;
    }

    // Execute the tool
    const result = await executeTool(orgDid, provider, tool, args || {});

    // Update lastUsedAt
    await prisma.emailConnection.update({
      where: { organizationDid_provider: { organizationDid: orgDid, provider } },
      data: { lastUsedAt: new Date() },
    }).catch(() => {}); // Non-fatal

    res.json(result);
  } catch (error: any) {
    logger.error('Tool execution error', { error: error.message });

    if (error.message === 'ACCESS_TOKEN_EXPIRED') {
      res.json({
        success: false,
        error: 'Access token expired and could not be refreshed. Please reconnect the provider.',
      });
      return;
    }

    res.json({ success: false, error: error.message });
  }
});

// ============================================================================
// Tool Executor — dispatch to provider
// ============================================================================

async function executeTool(
  orgDid: string,
  provider: string,
  tool: string,
  args: Record<string, any>,
): Promise<{ success: boolean; output?: string; error?: string }> {
  try {
    if (provider === 'imap') {
      return executeImapTool(orgDid, tool, args);
    }

    // OAuth providers (microsoft/google)
    const accessToken = await getValidToken(orgDid, provider);

    if (provider === 'microsoft') {
      return executeMicrosoftTool(accessToken, tool, args);
    } else if (provider === 'google') {
      return executeGoogleTool(accessToken, tool, args);
    }

    return { success: false, error: `Unknown provider: ${provider}` };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// Microsoft Tool Executor
// ============================================================================

async function executeMicrosoftTool(
  accessToken: string,
  tool: string,
  args: Record<string, any>,
): Promise<{ success: boolean; output?: string; error?: string }> {
  switch (tool) {
    case 'list_messages': {
      const messages = await microsoft.listMessages(accessToken, {
        count: args.count,
        folderId: args.folder,
      });
      return { success: true, output: formatMessageList(messages) };
    }

    case 'read_message': {
      const message = await microsoft.readMessage(accessToken, args.messageId);
      return { success: true, output: formatFullMessage(message) };
    }

    case 'send_message': {
      // Normalize `to` — accept both string and array (LLMs often pass a string)
      const toRecipients: string[] = Array.isArray(args.to) ? args.to : [String(args.to)];
      await microsoft.sendMessage(accessToken, toRecipients, args.subject, args.body, {
        cc: args.cc ? (Array.isArray(args.cc) ? args.cc : [String(args.cc)]) : undefined,
        isHtml: args.isHtml,
      });
      return { success: true, output: `Email sent to ${toRecipients.join(', ')}` };
    }

    case 'search_messages': {
      const results = await microsoft.searchMessages(accessToken, args.query, args.count);
      return { success: true, output: formatMessageList(results) };
    }

    case 'list_folders': {
      const folders = await microsoft.listFolders(accessToken);
      return { success: true, output: formatFolderList(folders) };
    }

    case 'get_profile': {
      const profile = await microsoft.getProfile(accessToken);
      return {
        success: true,
        output: `Provider: Microsoft Outlook\nEmail: ${profile.email}\nName: ${profile.displayName}`,
      };
    }

    case 'connection_status': {
      // If we got here, the token is valid
      return { success: true, output: 'Connection status: Active (Microsoft Outlook)' };
    }

    case 'list_events': {
      const events = await microsoft.listEvents(accessToken, {
        startDate: args.startDate,
        endDate: args.endDate,
        count: args.count,
      });
      return { success: true, output: formatEventList(events) };
    }

    case 'get_event': {
      const event = await microsoft.getEvent(accessToken, args.eventId);
      return { success: true, output: formatFullEvent(event) };
    }

    case 'create_event': {
      const event = await microsoft.createEvent(accessToken, {
        subject: args.subject,
        start: args.start,
        end: args.end,
        location: args.location,
        body: args.body,
        attendees: args.attendees,
        isAllDay: args.isAllDay,
      });
      return { success: true, output: `Event created: "${event.subject}" (${event.start} - ${event.end})` };
    }

    case 'search_events': {
      const events = await microsoft.searchEvents(accessToken, args.query, args.count);
      return { success: true, output: formatEventList(events) };
    }

    case 'list_calendars': {
      const calendars = await microsoft.listCalendars(accessToken);
      return { success: true, output: formatCalendarList(calendars) };
    }

    default:
      return { success: false, error: `Unknown tool: ${tool}` };
  }
}

// ============================================================================
// Google Tool Executor
// ============================================================================

async function executeGoogleTool(
  accessToken: string,
  tool: string,
  args: Record<string, any>,
): Promise<{ success: boolean; output?: string; error?: string }> {
  switch (tool) {
    case 'list_messages': {
      const messages = await google.listMessages(accessToken, {
        count: args.count,
        labelId: args.folder,
      });
      return { success: true, output: formatMessageList(messages) };
    }

    case 'read_message': {
      const message = await google.readMessage(accessToken, args.messageId);
      return { success: true, output: formatFullMessage(message) };
    }

    case 'send_message': {
      // Normalize `to` — accept both string and array (LLMs often pass a string)
      const toRecipients: string[] = Array.isArray(args.to) ? args.to : [String(args.to)];
      await google.sendMessage(accessToken, toRecipients, args.subject, args.body, {
        cc: args.cc ? (Array.isArray(args.cc) ? args.cc : [String(args.cc)]) : undefined,
        isHtml: args.isHtml,
      });
      return { success: true, output: `Email sent to ${toRecipients.join(', ')}` };
    }

    case 'search_messages': {
      const results = await google.searchMessages(accessToken, args.query, args.count);
      return { success: true, output: formatMessageList(results) };
    }

    case 'list_folders': {
      const folders = await google.listFolders(accessToken);
      return { success: true, output: formatFolderList(folders) };
    }

    case 'get_profile': {
      const profile = await google.getProfile(accessToken);
      return {
        success: true,
        output: `Provider: Gmail\nEmail: ${profile.email}\nName: ${profile.displayName}`,
      };
    }

    case 'connection_status': {
      return { success: true, output: 'Connection status: Active (Gmail)' };
    }

    case 'list_events': {
      const events = await google.listEvents(accessToken, {
        startDate: args.startDate,
        endDate: args.endDate,
        count: args.count,
      });
      return { success: true, output: formatEventList(events) };
    }

    case 'get_event': {
      const event = await google.getEvent(accessToken, args.eventId);
      return { success: true, output: formatFullEvent(event) };
    }

    case 'create_event': {
      const event = await google.createEvent(accessToken, {
        subject: args.subject,
        start: args.start,
        end: args.end,
        location: args.location,
        body: args.body,
        attendees: args.attendees,
        isAllDay: args.isAllDay,
      });
      return { success: true, output: `Event created: "${event.subject}" (${event.start} - ${event.end})` };
    }

    case 'search_events': {
      const events = await google.searchEvents(accessToken, args.query, args.count);
      return { success: true, output: formatEventList(events) };
    }

    case 'list_calendars': {
      const calendars = await google.listCalendars(accessToken);
      return { success: true, output: formatCalendarList(calendars) };
    }

    default:
      return { success: false, error: `Unknown tool: ${tool}` };
  }
}

// ============================================================================
// IMAP Tool Executor
// ============================================================================

async function executeImapTool(
  orgDid: string,
  tool: string,
  args: Record<string, any>,
): Promise<{ success: boolean; output?: string; error?: string }> {
  const config = await getImapCredentials(orgDid);
  if (!config) {
    return { success: false, error: 'IMAP connection not found or credentials missing' };
  }

  switch (tool) {
    case 'list_messages': {
      const messages = await imapProvider.listMessages(config, {
        count: args.count,
        folderId: args.folder,
      });
      return { success: true, output: formatMessageList(messages) };
    }

    case 'read_message': {
      const message = await imapProvider.readMessage(config, args.messageId);
      return { success: true, output: formatFullMessage(message) };
    }

    case 'send_message': {
      // Normalize `to` — accept both string and array (LLMs often pass a string)
      const toRecipients: string[] = Array.isArray(args.to) ? args.to : [String(args.to)];
      await imapProvider.sendMessage(config, toRecipients, args.subject, args.body, {
        cc: args.cc ? (Array.isArray(args.cc) ? args.cc : [String(args.cc)]) : undefined,
        isHtml: args.isHtml,
      });
      return { success: true, output: `Email sent to ${toRecipients.join(', ')}` };
    }

    case 'search_messages': {
      const results = await imapProvider.searchMessages(config, args.query, args.count);
      return { success: true, output: formatMessageList(results) };
    }

    case 'list_folders': {
      const folders = await imapProvider.listFolders(config);
      return { success: true, output: formatFolderList(folders) };
    }

    case 'get_profile': {
      const profile = await imapProvider.getProfile(config);
      return {
        success: true,
        output: `Provider: IMAP/SMTP\nEmail: ${profile.email}\nServer: ${config.imapHost}`,
      };
    }

    case 'connection_status': {
      return { success: true, output: `Connection status: Active (IMAP: ${config.imapHost})` };
    }

    default:
      return { success: false, error: `Unknown tool: ${tool}` };
  }
}

// ============================================================================
// Output Formatters — human-readable text for LLM consumption
// ============================================================================

function formatMessageList(messages: microsoft.EmailMessage[]): string {
  if (messages.length === 0) return 'No messages found.';

  return messages.map((m, i) => {
    const readStatus = m.isRead ? '' : ' [UNREAD]';
    const attachIcon = m.hasAttachments ? ' 📎' : '';
    return `[${i + 1}] ${m.subject}${readStatus}${attachIcon}\n    From: ${m.from}\n    Date: ${m.date}\n    Preview: ${m.preview.slice(0, 120)}${m.preview.length > 120 ? '...' : ''}\n    ID: ${m.id}`;
  }).join('\n\n');
}

function formatFullMessage(message: microsoft.EmailMessage): string {
  const lines = [
    `Subject: ${message.subject}`,
    `From: ${message.from}`,
    `To: ${message.to.join(', ')}`,
    `Date: ${message.date}`,
    `Read: ${message.isRead ? 'Yes' : 'No'}`,
    `Attachments: ${message.hasAttachments ? 'Yes' : 'No'}`,
    `ID: ${message.id}`,
    '',
    '--- Body ---',
    message.body || message.preview || '(empty)',
  ];
  return lines.join('\n');
}

function formatFolderList(folders: microsoft.MailFolder[]): string {
  if (folders.length === 0) return 'No folders found.';

  return folders.map(f =>
    `${f.displayName} — ${f.totalItemCount} messages (${f.unreadItemCount} unread)  [ID: ${f.id}]`
  ).join('\n');
}

function formatEventList(events: microsoft.CalendarEvent[]): string {
  if (events.length === 0) return 'No events found.';

  return events.map((e, i) => {
    const location = e.location ? `\n    Location: ${e.location}` : '';
    const attendees = e.attendees.length > 0 ? `\n    Attendees: ${e.attendees.join(', ')}` : '';
    return `[${i + 1}] ${e.subject}\n    ${e.start} — ${e.end}${e.isAllDay ? ' (All Day)' : ''}${location}${attendees}`;
  }).join('\n\n');
}

function formatFullEvent(event: microsoft.CalendarEvent): string {
  const lines = [
    `Subject: ${event.subject}`,
    `Start: ${event.start}`,
    `End: ${event.end}`,
    `All Day: ${event.isAllDay ? 'Yes' : 'No'}`,
    event.location ? `Location: ${event.location}` : null,
    `Organizer: ${event.organizer}`,
    event.attendees.length > 0 ? `Attendees: ${event.attendees.join(', ')}` : null,
    event.webLink ? `Link: ${event.webLink}` : null,
    `ID: ${event.id}`,
  ].filter(Boolean);

  if (event.body) {
    lines.push('', '--- Description ---', event.body);
  }

  return lines.join('\n');
}

function formatCalendarList(calendars: microsoft.CalendarInfo[]): string {
  if (calendars.length === 0) return 'No calendars found.';

  return calendars.map(c => {
    const defaultFlag = c.isDefault ? ' (default)' : '';
    return `${c.name}${defaultFlag}  [ID: ${c.id}]`;
  }).join('\n');
}

// ============================================================================
// Export
// ============================================================================

export { router as mcpRoutes };
