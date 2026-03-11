// ============================================================================
// Microsoft Graph Provider — Email & Calendar via Microsoft Graph API v1.0
// All API calls via fetch() — no SDK dependency
// ============================================================================

import { logger } from '../index';

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';

export interface EmailMessage {
  id: string;
  subject: string;
  from: string;
  to: string[];
  date: string;
  preview: string;
  body?: string;
  isRead: boolean;
  hasAttachments: boolean;
}

export interface CalendarEvent {
  id: string;
  subject: string;
  start: string;
  end: string;
  location: string;
  organizer: string;
  attendees: string[];
  isAllDay: boolean;
  body?: string;
  webLink?: string;
}

export interface MailFolder {
  id: string;
  displayName: string;
  totalItemCount: number;
  unreadItemCount: number;
}

export interface CalendarInfo {
  id: string;
  name: string;
  color: string;
  isDefault: boolean;
}

export interface UserProfile {
  email: string;
  displayName: string;
  id: string;
}

// ============================================================================
// Helper — authenticated Graph API request
// ============================================================================

async function graphRequest(accessToken: string, path: string, options?: RequestInit): Promise<any> {
  const url = path.startsWith('http') ? path : `${GRAPH_BASE}${path}`;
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
    let errorMsg = `Microsoft Graph API error: HTTP ${response.status}`;
    try {
      const err = JSON.parse(text);
      errorMsg = err.error?.message || errorMsg;
    } catch { /* use default */ }

    if (response.status === 401) {
      throw new Error('ACCESS_TOKEN_EXPIRED');
    }
    throw new Error(errorMsg);
  }

  // Some Graph API endpoints return empty body (202 Accepted, 204 No Content)
  if (response.status === 202 || response.status === 204) return null;
  const text = await response.text();
  if (!text || text.trim() === '') return null;
  return JSON.parse(text);
}

// ============================================================================
// Email Operations
// ============================================================================

export async function listMessages(
  accessToken: string,
  options: { count?: number; folderId?: string; skip?: number } = {},
): Promise<EmailMessage[]> {
  const count = Math.min(options.count || 20, 50);
  const skip = options.skip || 0;
  const folder = options.folderId ? `/mailFolders/${options.folderId}` : '';
  const path = `/me${folder}/messages?$top=${count}&$skip=${skip}&$orderby=receivedDateTime desc&$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,isRead,hasAttachments`;

  const data = await graphRequest(accessToken, path);
  return (data.value || []).map(formatMessage);
}

export async function readMessage(accessToken: string, messageId: string): Promise<EmailMessage> {
  const path = `/me/messages/${messageId}?$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,body,isRead,hasAttachments`;
  const data = await graphRequest(accessToken, path);
  return formatMessage(data, true);
}

export async function sendMessage(
  accessToken: string,
  to: string[],
  subject: string,
  body: string,
  options: { cc?: string[]; bcc?: string[]; isHtml?: boolean } = {},
): Promise<void> {
  const message: any = {
    subject,
    body: {
      contentType: options.isHtml ? 'HTML' : 'Text',
      content: body,
    },
    toRecipients: to.map(email => ({ emailAddress: { address: email } })),
  };

  if (options.cc?.length) {
    message.ccRecipients = options.cc.map(email => ({ emailAddress: { address: email } }));
  }
  if (options.bcc?.length) {
    message.bccRecipients = options.bcc.map(email => ({ emailAddress: { address: email } }));
  }

  await graphRequest(accessToken, '/me/sendMail', {
    method: 'POST',
    body: JSON.stringify({ message, saveToSentItems: true }),
  });
}

export async function searchMessages(
  accessToken: string,
  query: string,
  count: number = 10,
): Promise<EmailMessage[]> {
  const path = `/me/messages?$search="${encodeURIComponent(query)}"&$top=${Math.min(count, 25)}&$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,isRead,hasAttachments`;
  const data = await graphRequest(accessToken, path);
  return (data.value || []).map(formatMessage);
}

export async function listFolders(accessToken: string): Promise<MailFolder[]> {
  const path = '/me/mailFolders?$select=id,displayName,totalItemCount,unreadItemCount';
  const data = await graphRequest(accessToken, path);
  return (data.value || []).map((f: any) => ({
    id: f.id,
    displayName: f.displayName,
    totalItemCount: f.totalItemCount || 0,
    unreadItemCount: f.unreadItemCount || 0,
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
  const start = options.startDate || now.toISOString();
  const end = options.endDate || new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();

  const calendar = options.calendarId ? `/calendars/${options.calendarId}` : '/calendar';
  const path = `/me${calendar}/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}&$top=${count}&$orderby=start/dateTime&$select=id,subject,start,end,location,organizer,attendees,isAllDay,webLink`;

  const data = await graphRequest(accessToken, path);
  return (data.value || []).map(formatEvent);
}

export async function getEvent(accessToken: string, eventId: string): Promise<CalendarEvent> {
  const path = `/me/events/${eventId}?$select=id,subject,start,end,location,organizer,attendees,isAllDay,body,webLink`;
  const data = await graphRequest(accessToken, path);
  return formatEvent(data, true);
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
    subject: event.subject,
    start: {
      dateTime: event.start,
      timeZone: 'UTC',
    },
    end: {
      dateTime: event.end,
      timeZone: 'UTC',
    },
    isAllDay: event.isAllDay || false,
  };

  if (event.location) {
    eventBody.location = { displayName: event.location };
  }
  if (event.body) {
    eventBody.body = { contentType: 'Text', content: event.body };
  }
  if (event.attendees?.length) {
    eventBody.attendees = event.attendees.map(email => ({
      emailAddress: { address: email },
      type: 'required',
    }));
  }

  const data = await graphRequest(accessToken, '/me/calendar/events', {
    method: 'POST',
    body: JSON.stringify(eventBody),
  });
  return formatEvent(data);
}

export async function searchEvents(
  accessToken: string,
  query: string,
  count: number = 10,
): Promise<CalendarEvent[]> {
  // Graph doesn't support $search on events — use $filter with contains
  const now = new Date();
  const start = now.toISOString();
  const end = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString();

  const path = `/me/calendar/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}&$filter=contains(subject,'${encodeURIComponent(query)}')&$top=${Math.min(count, 25)}&$select=id,subject,start,end,location,organizer,attendees,isAllDay,webLink`;
  const data = await graphRequest(accessToken, path);
  return (data.value || []).map(formatEvent);
}

export async function listCalendars(accessToken: string): Promise<CalendarInfo[]> {
  const path = '/me/calendars?$select=id,name,color,isDefaultCalendar';
  const data = await graphRequest(accessToken, path);
  return (data.value || []).map((c: any) => ({
    id: c.id,
    name: c.name,
    color: c.color || 'auto',
    isDefault: c.isDefaultCalendar || false,
  }));
}

// ============================================================================
// Profile
// ============================================================================

export async function getProfile(accessToken: string): Promise<UserProfile> {
  const data = await graphRequest(accessToken, '/me?$select=id,displayName,mail,userPrincipalName');
  return {
    id: data.id,
    email: data.mail || data.userPrincipalName || '',
    displayName: data.displayName || '',
  };
}

// ============================================================================
// OAuth Token Exchange
// ============================================================================

const MICROSOFT_TENANT = process.env.MICROSOFT_TENANT_ID || 'common';
const MICROSOFT_TOKEN_URL = `https://login.microsoftonline.com/${MICROSOFT_TENANT}/oauth2/v2.0/token`;

export interface MicrosoftOAuthCredentials {
  clientId: string;
  clientSecret: string;
  tenantId: string;
}

export async function exchangeCodeForTokens(
  code: string,
  codeVerifier: string,
  redirectUri: string,
  credentials?: MicrosoftOAuthCredentials,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; scopes: string }> {
  const clientId = credentials?.clientId || process.env.MICROSOFT_CLIENT_ID || '';
  const clientSecret = credentials?.clientSecret || process.env.MICROSOFT_CLIENT_SECRET || '';
  const tenant = credentials?.tenantId || process.env.MICROSOFT_TENANT_ID || 'common';
  const tokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const response = await fetch(tokenUrl, {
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
  credentials?: MicrosoftOAuthCredentials,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const clientId = credentials?.clientId || process.env.MICROSOFT_CLIENT_ID || '';
  const clientSecret = credentials?.clientSecret || process.env.MICROSOFT_CLIENT_SECRET || '';
  const tenant = credentials?.tenantId || process.env.MICROSOFT_TENANT_ID || 'common';
  const tokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const response = await fetch(tokenUrl, {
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
    refreshToken: data.refresh_token || refreshToken, // Microsoft may not always return a new refresh token
    expiresIn: data.expires_in || 3600,
  };
}

// ============================================================================
// OAuth URL Builder
// ============================================================================

export function buildAuthorizationUrl(
  redirectUri: string, state: string, codeChallenge: string,
  credentials?: { clientId: string; tenantId: string },
): string {
  const tenant = credentials?.tenantId || process.env.MICROSOFT_TENANT_ID || 'common';
  const clientId = credentials?.clientId || process.env.MICROSOFT_CLIENT_ID || '';
  const scopes = 'Mail.Read Mail.Send Mail.ReadWrite Calendars.Read Calendars.ReadWrite User.Read offline_access';

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: scopes,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    response_mode: 'query',
  });

  return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?${params.toString()}`;
}

// ============================================================================
// Formatters
// ============================================================================

function formatMessage(msg: any, includeBody?: boolean): EmailMessage {
  const result: EmailMessage = {
    id: msg.id,
    subject: msg.subject || '(no subject)',
    from: msg.from?.emailAddress?.address || 'unknown',
    to: (msg.toRecipients || []).map((r: any) => r.emailAddress?.address || ''),
    date: msg.receivedDateTime || '',
    preview: msg.bodyPreview || '',
    isRead: msg.isRead || false,
    hasAttachments: msg.hasAttachments || false,
  };

  if (includeBody && msg.body) {
    // Strip HTML for plain text output
    result.body = msg.body.content
      ?.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      ?.replace(/<[^>]+>/g, ' ')
      ?.replace(/\s+/g, ' ')
      ?.trim() || '';
  }

  return result;
}

function formatEvent(evt: any, includeBody?: boolean): CalendarEvent {
  const result: CalendarEvent = {
    id: evt.id,
    subject: evt.subject || '(no subject)',
    start: evt.start?.dateTime || '',
    end: evt.end?.dateTime || '',
    location: evt.location?.displayName || '',
    organizer: evt.organizer?.emailAddress?.address || '',
    attendees: (evt.attendees || []).map((a: any) => a.emailAddress?.address || ''),
    isAllDay: evt.isAllDay || false,
    webLink: evt.webLink || undefined,
  };

  if (includeBody && evt.body) {
    result.body = evt.body.content
      ?.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      ?.replace(/<[^>]+>/g, ' ')
      ?.replace(/\s+/g, ' ')
      ?.trim() || '';
  }

  return result;
}
