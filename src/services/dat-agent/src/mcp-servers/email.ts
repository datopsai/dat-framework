// ============================================================================
// Built-in MCP Server: Email
// Provides send_email (HIGH/OPEN, requiresApproval) and read_inbox (MEDIUM/ADAPTIVE)
// send_email is blocked in Phase 1 (requiresApproval=true, no approval flow yet)
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult } from '../types';
import { safeFetch, truncateOutput, MAX_NETWORK_OUTPUT_SIZE } from '../lib/networkSecurity';

// SMTP configuration (for send_email)
const SMTP_HOST = process.env.AGENT_SMTP_HOST || '';
const SMTP_PORT = parseInt(process.env.AGENT_SMTP_PORT || '587');
const SMTP_USER = process.env.AGENT_SMTP_USER || '';
const SMTP_PASS = process.env.AGENT_SMTP_PASS || '';
const SMTP_FROM = process.env.AGENT_SMTP_FROM || '';

// Email API (for read_inbox)
const EMAIL_API_URL = process.env.AGENT_EMAIL_API_URL || '';

function isSmtpConfigured(): boolean {
  return !!(SMTP_HOST && SMTP_USER && SMTP_PASS && SMTP_FROM);
}

// Lazy-loaded nodemailer transport (only created when send_email is first called)
let transporterPromise: Promise<any> | null = null;

async function getTransporter(): Promise<any> {
  if (!transporterPromise) {
    transporterPromise = (async () => {
      try {
        const nodemailer = require('nodemailer');
        return nodemailer.createTransport({
          host: SMTP_HOST,
          port: SMTP_PORT,
          secure: SMTP_PORT === 465,
          auth: { user: SMTP_USER, pass: SMTP_PASS },
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 30000,
        });
      } catch (error: any) {
        logger.error('Failed to create email transporter', { error: error.message });
        transporterPromise = null;
        throw error;
      }
    })();
  }
  return transporterPromise;
}

// Email validation regex (basic format check)
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ============================================================================
// Tool Definitions
// ============================================================================

// Only register built-in email tools when their backing services are configured.
// When email is provided via Connected Apps (email-mcp), these tools are redundant
// and their "not configured" errors confuse the LLM into choosing them over the
// working external tools.
export const EMAIL_TOOLS: MCPToolDefinition[] = [
  // send_email: only if SMTP is configured
  ...(isSmtpConfigured() ? [{
    name: 'send_email',
    description: 'Send an email to a specified recipient via SMTP. The email is sent from the configured agent email address. Requires human approval before sending (Phase 2 feature).',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address' },
        subject: { type: 'string', description: 'Email subject line (max 200 characters)' },
        body: { type: 'string', description: 'Email body in plain text (max 10000 characters)' },
      },
      required: ['to', 'subject', 'body'],
    },
    riskLevel: 'high' as const,
    requiresApproval: true, // Blocked until Phase 2 human-in-the-loop
    minSandboxLevel: 'OPEN' as const,
    approvalPolicy: { requiredApprovals: 2, requiredRoles: ['manager'] },
  }] : []),
  // read_inbox: only if EMAIL_API_URL is configured
  ...(EMAIL_API_URL ? [{
    name: 'read_inbox',
    description: 'Read recent emails from the configured inbox. Returns subject, sender, date, and a preview of recent messages.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number of emails to retrieve (default: 10, max: 25)' },
        query: { type: 'string', description: 'Optional search query to filter emails' },
      },
    },
    riskLevel: 'medium' as const,
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE' as const,
  }] : []),
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeEmailTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'send_email':
        return await sendEmail(args);
      case 'read_inbox':
        return await readInbox(args);
      default:
        return { success: false, output: '', error: `Unknown email tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.warn(`Email tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: error.message };
  }
}

// ============================================================================
// send_email — Send via SMTP (nodemailer)
// Note: This tool has requiresApproval=true, so in Phase 1 the orchestrator
// will block it before reaching this function. This code is ready for Phase 2.
// ============================================================================

async function sendEmail(args: Record<string, unknown>): Promise<ToolResult> {
  if (!isSmtpConfigured()) {
    return {
      success: false,
      output: '',
      error: 'Email sending not configured. Set AGENT_SMTP_HOST, AGENT_SMTP_USER, AGENT_SMTP_PASS, and AGENT_SMTP_FROM environment variables.',
    };
  }

  const to = String(args.to || '').trim();
  const subject = String(args.subject || '').trim();
  const body = String(args.body || '').trim();

  // Validate recipient
  if (!to) {
    return { success: false, output: '', error: 'Missing required argument: to (recipient email address)' };
  }
  if (!EMAIL_REGEX.test(to)) {
    return { success: false, output: '', error: `Invalid email address: ${to}` };
  }

  // Header injection prevention
  if (/[\r\n]/.test(to) || /[\r\n]/.test(subject)) {
    return { success: false, output: '', error: 'Invalid characters detected in email fields (possible header injection)' };
  }

  // Validate subject
  if (!subject) {
    return { success: false, output: '', error: 'Missing required argument: subject' };
  }
  if (subject.length > 200) {
    return { success: false, output: '', error: 'Subject too long (max 200 characters)' };
  }

  // Validate body
  if (!body) {
    return { success: false, output: '', error: 'Missing required argument: body' };
  }
  if (body.length > 10000) {
    return { success: false, output: '', error: 'Body too long (max 10000 characters)' };
  }

  try {
    const transporter = await getTransporter();
    await transporter.sendMail({
      from: SMTP_FROM,
      to,
      subject,
      text: body,
    });

    const preview = subject.length > 50 ? subject.slice(0, 50) + '...' : subject;
    return {
      success: true,
      output: `Email sent successfully.\n  To: ${to}\n  Subject: ${preview}\n  Body length: ${body.length} characters`,
    };
  } catch (error: any) {
    return {
      success: false,
      output: '',
      error: `Failed to send email: ${error.message}`,
    };
  }
}

// ============================================================================
// read_inbox — Read via configurable email API
// ============================================================================

async function readInbox(args: Record<string, unknown>): Promise<ToolResult> {
  if (!EMAIL_API_URL) {
    return {
      success: false,
      output: '',
      error: 'Inbox reading not configured. Set AGENT_EMAIL_API_URL environment variable to enable inbox access. This should point to an email API endpoint that returns JSON messages.',
    };
  }

  const limit = Math.min(Math.max(1, Number(args.limit) || 10), 25);
  const query = String(args.query || '').trim();

  let url = `${EMAIL_API_URL}?limit=${limit}`;
  if (query) {
    url += `&q=${encodeURIComponent(query)}`;
  }

  const result = await safeFetch(url, {
    headers: {
      'Accept': 'application/json',
      'User-Agent': 'DATAgent/1.0',
    },
    timeoutMs: 10000,
  });

  if (!result.ok) {
    return {
      success: false,
      output: '',
      error: result.error || `Email API request failed: HTTP ${result.status}`,
    };
  }

  try {
    const data = JSON.parse(result.body);
    const messages = Array.isArray(data) ? data : (data.messages || data.emails || data.data || []);

    if (messages.length === 0) {
      return { success: true, output: query ? `No emails found matching "${query}"` : 'Inbox is empty' };
    }

    const formatted = messages.slice(0, limit).map((msg: any, i: number) => {
      const from = msg.from || msg.sender || '(unknown sender)';
      const subj = msg.subject || '(no subject)';
      const date = msg.date || msg.receivedAt || msg.created_at || '';
      const preview = (msg.preview || msg.snippet || msg.body || '').slice(0, 100);
      return `[${i + 1}] From: ${from}\n    Subject: ${subj}\n    Date: ${date}\n    ${preview}${preview.length >= 100 ? '...' : ''}`;
    }).join('\n\n');

    return { success: true, output: truncateOutput(formatted, MAX_NETWORK_OUTPUT_SIZE) };
  } catch (error: any) {
    return { success: false, output: '', error: `Failed to parse email API response: ${error.message}` };
  }
}
