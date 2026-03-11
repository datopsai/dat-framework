// ============================================================================
// Google Provider — Email via Gmail API & Calendar via Google Calendar API
// All API calls via fetch() — no googleapis SDK dependency
// ============================================================================

import { logger } from '../index';

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1';
const CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3';

// Re-export shared types for consistency
export type {
  EmailMessage,
  CalendarEvent,
  MailFolder,
  CalendarInfo,
  UserProfile,
} from './microsoft';

import type {
  EmailMessage,
  CalendarEvent,
  MailFolder,
  CalendarInfo,
  UserProfile,
} from './microsoft';

// ============================================================================
// Helper — authenticated Google API request
// ============================================================================

async function googleRequest(accessToken: string, url: string, options?: RequestInit): Promise<any> {
  const response = await fetch(url, {
    ...options,
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let errorMsg = `Google API error: HTTP ${response.status}`;
    try {
      const err = JSON.parse(text);
      errorMsg = err.error?.message || errorMsg;
    } catch { /* use default */ }

    if (response.status === 401) {
      throw new Error('ACCESS_TOKEN_EXPIRED');
    }
    throw new Error(errorMsg);
  }

  if (response.status === 204) return null;
  return response.json();
}

// ============================================================================
// Email Operations
// ============================================================================

export async function listMessages(
  accessToken: string,
  options: { count?: number; labelId?: string; pageToken?: string } = {},
): Promise<EmailMessage[]> {
  const count = Math.min(options.count || 20, 50);
  const label = options.labelId || 'INBOX';
  const pageParam = options.pageToken ? `&pageToken=${options.pageToken}` : '';

  // Step 1: Get message IDs
  const listUrl = `${GMAIL_BASE}/users/me/messages?maxResults=${count}&labelIds=${label}${pageParam}`;
  const listData = await googleRequest(accessToken, listUrl);

  if (!listData.messages || listData.messages.length === 0) {
    return [];
  }

  // Step 2: Batch fetch message details (Gmail requires individual GET per message)
  const messages = await Promise.all(
    listData.messages.slice(0, count).map(async (m: any) => {
      try {
        const msgUrl = `${GMAIL_BASE}/users/me/messages/${m.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date`;
        const msgData = await googleRequest(accessToken, msgUrl);
        return formatGmailMessage(msgData);
      } catch (err: any) {
        logger.warn(`Failed to fetch Gmail message ${m.id}`, { error: err.message });
        return null;
      }
    }),
  );

  return messages.filter(Boolean) as EmailMessage[];
}

export async function readMessage(accessToken: string, messageId: string): Promise<EmailMessage> {
  const url = `${GMAIL_BASE}/users/me/messages/${messageId}?format=full`;
  const data = await googleRequest(accessToken, url);
  return formatGmailMessage(data, true);
}

export async function sendMessage(
  accessToken: string,
  to: string[],
  subject: string,
  body: string,
  options: { cc?: string[]; bcc?: string[]; isHtml?: boolean } = {},
): Promise<void> {
  // Build RFC 2822 MIME message
  const mimeLines: string[] = [
    `To: ${to.join(', ')}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
  ];

  if (options.cc?.length) {
    mimeLines.push(`Cc: ${options.cc.join(', ')}`);
  }
  if (options.bcc?.length) {
    mimeLines.push(`Bcc: ${options.bcc.join(', ')}`);
  }

  mimeLines.push(`Content-Type: ${options.isHtml ? 'text/html' : 'text/plain'}; charset=utf-8`);
  mimeLines.push('');
  mimeLines.push(body);

  const mimeMessage = mimeLines.join('\r\n');

  // Base64url encode
  const encodedMessage = Buffer.from(mimeMessage)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  await googleRequest(accessToken, `${GMAIL_BASE}/users/me/messages/send`, {
    method: 'POST',
    body: JSON.stringify({ raw: encodedMessage }),
  });
}

export async function searchMessages(
  accessToken: string,
  query: string,
  count: number = 10,
): Promise<EmailMessage[]> {
  const maxResults = Math.min(count, 25);
  const listUrl = `${GMAIL_BASE}/users/me/messages?maxResults=${maxResults}&q=${encodeURIComponent(query)}`;
  const listData = await googleRequest(accessToken, listUrl);

  if (!listData.messages || listData.messages.length === 0) {
    return [];
  }

  const messages = await Promise.all(
    listData.messages.map(async (m: any) => {
      try {
        const msgUrl = `${GMAIL_BASE}/users/me/messages/${m.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date`;
        const msgData = await googleRequest(accessToken, msgUrl);
        return formatGmailMessage(msgData);
      } catch {
        return null;
      }
    }),
  );

  return messages.filter(Boolean) as EmailMessage[];
}

export async function listFolders(accessToken: string): Promise<MailFolder[]> {
  const url = `${GMAIL_BASE}/users/me/labels`;
  const data = await googleRequest(accessToken, url);

  return (data.labels || [])
    .filter((l: any) => l.type === 'system' || l.type === 'user')
    .map((l: any) => ({
      id: l.id,
      displayName: l.name,
      totalItemCount: l.messagesTotal || 0,
      unreadItemCount: l.messagesUnread || 0,
    }));
}

// ============================================================================
// Calendar Operations
// ============================================================================

export async function listEvents(
  accessToken: string,
  options: { startDate?: string; endDate?: string; count?: number; calendarId?: string } = {},
): Promise<CalendarEvent[]> {
  const count = Math.min(options.count || 20, 50);
  const now = new Date();
  const timeMin = options.startDate || now.toISOString();
  const timeMax = options.endDate || new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const calendarId = options.calendarId || 'primary';

  const url = `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=${count}&orderBy=startTime&singleEvents=true`;
  const data = await googleRequest(accessToken, url);
  return (data.items || []).map(formatGoogleEvent);
}

export async function getEvent(accessToken: string, eventId: string, calendarId?: string): Promise<CalendarEvent> {
  const calendar = calendarId || 'primary';
  const url = `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendar)}/events/${eventId}`;
  const data = await googleRequest(accessToken, url);
  return formatGoogleEvent(data, true);
}

export async function createEvent(
  accessToken: string,
  event: {
    subject: string;
    start: string;
    end: string;
    location?: string;
    body?: string;
    attendees?: string[];
    isAllDay?: boolean;
  },
): Promise<CalendarEvent> {
  const eventBody: any = {
    summary: event.subject,
    start: event.isAllDay
      ? { date: event.start.split('T')[0] }
      : { dateTime: event.start, timeZone: 'UTC' },
    end: event.isAllDay
      ? { date: event.end.split('T')[0] }
      : { dateTime: event.end, timeZone: 'UTC' },
  };

  if (event.location) {
    eventBody.location = event.location;
  }
  if (event.body) {
    eventBody.description = event.body;
  }
  if (event.attendees?.length) {
    eventBody.attendees = event.attendees.map(email => ({ email }));
  }

  const data = await googleRequest(accessToken, `${CALENDAR_BASE}/calendars/primary/events`, {
    method: 'POST',
    body: JSON.stringify(eventBody),
  });
  return formatGoogleEvent(data);
}

export async function searchEvents(
  accessToken: string,
  query: string,
  count: number = 10,
): Promise<CalendarEvent[]> {
  const now = new Date();
  const timeMin = now.toISOString();
  const timeMax = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString();

  const url = `${CALENDAR_BASE}/calendars/primary/events?q=${encodeURIComponent(query)}&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=${Math.min(count, 25)}&orderBy=startTime&singleEvents=true`;
  const data = await googleRequest(accessToken, url);
  return (data.items || []).map(formatGoogleEvent);
}

export async function listCalendars(accessToken: string): Promise<CalendarInfo[]> {
  const url = `${CALENDAR_BASE}/users/me/calendarList`;
  const data = await googleRequest(accessToken, url);
  return (data.items || []).map((c: any) => ({
    id: c.id,
    name: c.summary || c.id,
    color: c.backgroundColor || 'auto',
    isDefault: c.primary || false,
  }));
}

// ============================================================================
// Profile
// ============================================================================

export async function getProfile(accessToken: string): Promise<UserProfile> {
  const data = await googleRequest(accessToken, `${GMAIL_BASE}/users/me/profile`);
  return {
    id: data.historyId || '',
    email: data.emailAddress || '',
    displayName: data.emailAddress || '', // Gmail API doesn't return display name, use email
  };
}

// ============================================================================
// OAuth Token Exchange
// ============================================================================

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface GoogleOAuthCredentials {
  clientId: string;
  clientSecret: string;
}

export async function exchangeCodeForTokens(
  code: string,
  codeVerifier: string,
  redirectUri: string,
  credentials?: GoogleOAuthCredentials,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; scopes: string }> {
  const body = new URLSearchParams({
    client_id: credentials?.clientId || process.env.GOOGLE_CLIENT_ID || '',
    client_secret: credentials?.clientSecret || process.env.GOOGLE_CLIENT_SECRET || '',
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({ error_description: `HTTP ${response.status}` }));
    throw new Error(`Token exchange failed: ${(err as any).error_description || response.status}`);
  }

  const data = await response.json() as any;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: data.expires_in || 3600,
    scopes: data.scope || '',
  };
}

export async function refreshAccessToken(
  refreshToken: string,
  credentials?: GoogleOAuthCredentials,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const body = new URLSearchParams({
    client_id: credentials?.clientId || process.env.GOOGLE_CLIENT_ID || '',
    client_secret: credentials?.clientSecret || process.env.GOOGLE_CLIENT_SECRET || '',
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({ error_description: `HTTP ${response.status}` }));
    throw new Error(`Token refresh failed: ${(err as any).error_description || response.status}`);
  }

  const data = await response.json() as any;
  return {
    accessToken: data.access_token,
    refreshToken: refreshToken, // Google does not return a new refresh token
    expiresIn: data.expires_in || 3600,
  };
}

// ============================================================================
// OAuth URL Builder
// ============================================================================

export function buildAuthorizationUrl(
  redirectUri: string, state: string, codeChallenge: string,
  credentials?: { clientId: string },
): string {
  const clientId = credentials?.clientId || process.env.GOOGLE_CLIENT_ID || '';
  const scopes = 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/userinfo.email';

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: scopes,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  });

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

// ============================================================================
// Formatters
// ============================================================================

function getHeader(msg: any, name: string): string {
  const headers = msg.payload?.headers || [];
  const header = headers.find((h: any) => h.name.toLowerCase() === name.toLowerCase());
  return header?.value || '';
}

function formatGmailMessage(msg: any, includeBody?: boolean): EmailMessage {
  const result: EmailMessage = {
    id: msg.id,
    subject: getHeader(msg, 'Subject') || '(no subject)',
    from: getHeader(msg, 'From'),
    to: (getHeader(msg, 'To') || '').split(',').map((e: string) => e.trim()).filter(Boolean),
    date: getHeader(msg, 'Date') || new Date(parseInt(msg.internalDate || '0')).toISOString(),
    preview: msg.snippet || '',
    isRead: !(msg.labelIds || []).includes('UNREAD'),
    hasAttachments: (msg.payload?.parts || []).some((p: any) => p.filename && p.filename.length > 0),
  };

  if (includeBody && msg.payload) {
    result.body = extractGmailBody(msg.payload);
  }

  return result;
}

function extractGmailBody(payload: any): string {
  // Try to find text/plain part first
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64url').toString('utf-8');
  }

  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return Buffer.from(part.body.data, 'base64url').toString('utf-8');
      }
    }
    // Fallback to text/html, strip tags
    for (const part of payload.parts) {
      if (part.mimeType === 'text/html' && part.body?.data) {
        const html = Buffer.from(part.body.data, 'base64url').toString('utf-8');
        return html
          .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
    // Recurse into multipart
    for (const part of payload.parts) {
      if (part.parts) {
        const body = extractGmailBody(part);
        if (body) return body;
      }
    }
  }

  return '';
}

function formatGoogleEvent(evt: any, includeBody?: boolean): CalendarEvent {
  const result: CalendarEvent = {
    id: evt.id,
    subject: evt.summary || '(no subject)',
    start: evt.start?.dateTime || evt.start?.date || '',
    end: evt.end?.dateTime || evt.end?.date || '',
    location: evt.location || '',
    organizer: evt.organizer?.email || '',
    attendees: (evt.attendees || []).map((a: any) => a.email || ''),
    isAllDay: !evt.start?.dateTime,
    webLink: evt.htmlLink || undefined,
  };

  if (includeBody && evt.description) {
    result.body = evt.description;
  }

  return result;
}
