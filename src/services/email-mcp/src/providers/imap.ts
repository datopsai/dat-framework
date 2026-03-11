// ============================================================================
// IMAP/SMTP Provider — Email via IMAP (read) and SMTP/nodemailer (send)
// No calendar support — IMAP is email-only
// ============================================================================

import * as nodemailer from 'nodemailer';
import * as net from 'net';
import * as tls from 'tls';
import { logger } from '../index';

import type {
  EmailMessage,
  MailFolder,
  UserProfile,
} from './microsoft';

export type { EmailMessage, MailFolder, UserProfile };

// ============================================================================
// IMAP Connection Config
// ============================================================================

export interface ImapConfig {
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  user: string;
  password: string;
}

// ============================================================================
// SMTP — Send Email via nodemailer
// ============================================================================

export async function sendMessage(
  config: ImapConfig,
  to: string[],
  subject: string,
  body: string,
  options: { cc?: string[]; bcc?: string[]; isHtml?: boolean; fromName?: string } = {},
): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    auth: {
      user: config.user,
      pass: config.password,
    },
    tls: {
      rejectUnauthorized: false, // Allow self-signed certs for custom mail servers
    },
  });

  const mailOptions: nodemailer.SendMailOptions = {
    from: options.fromName ? `${options.fromName} <${config.user}>` : config.user,
    to: to.join(', '),
    subject,
    [options.isHtml ? 'html' : 'text']: body,
  };

  if (options.cc?.length) mailOptions.cc = options.cc.join(', ');
  if (options.bcc?.length) mailOptions.bcc = options.bcc.join(', ');

  await transporter.sendMail(mailOptions);
}

// ============================================================================
// IMAP — Lightweight IMAP client using raw socket
// For v1, we use a minimal IMAP implementation for reading messages
// This avoids heavy IMAP libraries while providing core functionality
// ============================================================================

class ImapClient {
  private socket: tls.TLSSocket | net.Socket | null = null;
  private buffer = '';
  private tagCounter = 0;
  private connected = false;

  constructor(private config: ImapConfig) {}

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('IMAP connection timeout')), 15000);

      const onReady = (socket: tls.TLSSocket | net.Socket) => {
        this.socket = socket;
        this.connected = true;
        this.buffer = '';

        socket.on('data', (data) => {
          this.buffer += data.toString();
        });

        // Wait for greeting
        const waitGreeting = () => {
          if (this.buffer.includes('\r\n')) {
            clearTimeout(timeout);
            resolve();
          } else {
            setTimeout(waitGreeting, 50);
          }
        };
        waitGreeting();
      };

      if (this.config.imapPort === 993) {
        const socket = tls.connect(
          { host: this.config.imapHost, port: 993, rejectUnauthorized: false },
          () => onReady(socket),
        );
        socket.on('error', (err) => { clearTimeout(timeout); reject(err); });
      } else {
        const socket = net.connect(
          { host: this.config.imapHost, port: this.config.imapPort },
          () => onReady(socket),
        );
        socket.on('error', (err) => { clearTimeout(timeout); reject(err); });
      }
    });
  }

  private async command(cmd: string): Promise<string> {
    if (!this.socket || !this.connected) throw new Error('Not connected');

    const tag = `A${++this.tagCounter}`;
    const fullCmd = `${tag} ${cmd}\r\n`;

    this.buffer = '';

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`IMAP command timeout: ${cmd.split(' ')[0]}`)), 10000);

      this.socket!.write(fullCmd);

      const checkResponse = () => {
        const lines = this.buffer.split('\r\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].startsWith(`${tag} OK`)) {
            clearTimeout(timeout);
            resolve(this.buffer);
            return;
          }
          if (lines[i].startsWith(`${tag} NO`) || lines[i].startsWith(`${tag} BAD`)) {
            clearTimeout(timeout);
            reject(new Error(`IMAP error: ${lines[i]}`));
            return;
          }
        }
        setTimeout(checkResponse, 50);
      };
      checkResponse();
    });
  }

  async login(): Promise<void> {
    await this.command(`LOGIN "${this.config.user}" "${this.config.password}"`);
  }

  async listFolders(): Promise<MailFolder[]> {
    const response = await this.command('LIST "" "*"');
    const folders: MailFolder[] = [];
    const lines = response.split('\r\n');

    for (const line of lines) {
      const match = line.match(/\* LIST \([^)]*\) "[^"]*" "?([^"\r\n]+)"?/);
      if (match) {
        const name = match[1];
        // Get status for each folder
        try {
          const statusResp = await this.command(`STATUS "${name}" (MESSAGES UNSEEN)`);
          const messagesMatch = statusResp.match(/MESSAGES\s+(\d+)/);
          const unseenMatch = statusResp.match(/UNSEEN\s+(\d+)/);
          folders.push({
            id: name,
            displayName: name,
            totalItemCount: parseInt(messagesMatch?.[1] || '0'),
            unreadItemCount: parseInt(unseenMatch?.[1] || '0'),
          });
        } catch {
          folders.push({ id: name, displayName: name, totalItemCount: 0, unreadItemCount: 0 });
        }
      }
    }

    return folders;
  }

  async selectFolder(folder: string): Promise<{ exists: number }> {
    const response = await this.command(`SELECT "${folder}"`);
    const existsMatch = response.match(/\* (\d+) EXISTS/);
    return { exists: parseInt(existsMatch?.[1] || '0') };
  }

  async fetchMessages(folder: string, count: number): Promise<EmailMessage[]> {
    const { exists } = await this.selectFolder(folder);
    if (exists === 0) return [];

    const start = Math.max(1, exists - count + 1);
    const range = `${start}:${exists}`;

    const response = await this.command(
      `FETCH ${range} (FLAGS BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE)] BODY.PEEK[TEXT])`,
    );

    return parseImapFetchResponse(response, folder);
  }

  async fetchMessage(folder: string, uid: string): Promise<EmailMessage | null> {
    await this.selectFolder(folder);
    const response = await this.command(
      `FETCH ${uid} (FLAGS BODY.PEEK[HEADER] BODY.PEEK[TEXT])`,
    );
    const messages = parseImapFetchResponse(response, folder);
    return messages[0] || null;
  }

  async searchMessages(folder: string, query: string, count: number): Promise<EmailMessage[]> {
    await this.selectFolder(folder);

    // IMAP search by subject or text
    const response = await this.command(`SEARCH OR SUBJECT "${query}" TEXT "${query}"`);
    const searchLine = response.split('\r\n').find(l => l.startsWith('* SEARCH'));
    if (!searchLine) return [];

    const uids = searchLine.replace('* SEARCH ', '').trim().split(' ').filter(Boolean);
    if (uids.length === 0) return [];

    // Fetch the last N matching messages
    const fetchUids = uids.slice(-count).join(',');
    const fetchResp = await this.command(
      `FETCH ${fetchUids} (FLAGS BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE)] BODY.PEEK[TEXT])`,
    );

    return parseImapFetchResponse(fetchResp, folder);
  }

  async disconnect(): Promise<void> {
    try {
      if (this.connected && this.socket) {
        await this.command('LOGOUT').catch(() => {});
      }
    } finally {
      this.socket?.destroy();
      this.socket = null;
      this.connected = false;
    }
  }
}

// ============================================================================
// Public API — wraps ImapClient with connection lifecycle
// ============================================================================

async function withImapClient<T>(config: ImapConfig, fn: (client: ImapClient) => Promise<T>): Promise<T> {
  const client = new ImapClient(config);
  try {
    await client.connect();
    await client.login();
    return await fn(client);
  } finally {
    await client.disconnect().catch(() => {});
  }
}

export async function listMessages(
  config: ImapConfig,
  options: { count?: number; folderId?: string } = {},
): Promise<EmailMessage[]> {
  const count = Math.min(options.count || 20, 50);
  const folder = options.folderId || 'INBOX';

  return withImapClient(config, (client) => client.fetchMessages(folder, count));
}

export async function readMessage(config: ImapConfig, messageId: string): Promise<EmailMessage> {
  // messageId format: "folder:uid" e.g. "INBOX:42"
  const [folder, uid] = messageId.includes(':') ? messageId.split(':') : ['INBOX', messageId];

  const msg = await withImapClient(config, (client) => client.fetchMessage(folder, uid));
  if (!msg) throw new Error(`Message not found: ${messageId}`);
  return msg;
}

export async function searchMessages(
  config: ImapConfig,
  query: string,
  count: number = 10,
): Promise<EmailMessage[]> {
  return withImapClient(config, (client) => client.searchMessages('INBOX', query, count));
}

export async function listFolders(config: ImapConfig): Promise<MailFolder[]> {
  return withImapClient(config, (client) => client.listFolders());
}

export async function getProfile(config: ImapConfig): Promise<UserProfile> {
  // IMAP doesn't have a profile endpoint — return connection info
  return {
    id: `imap:${config.user}`,
    email: config.user,
    displayName: config.user,
  };
}

// ============================================================================
// Connection Test — verify IMAP/SMTP connectivity
// ============================================================================

export async function testConnection(config: ImapConfig): Promise<{ success: boolean; error?: string }> {
  try {
    // Test IMAP
    const client = new ImapClient(config);
    await client.connect();
    await client.login();
    await client.disconnect();

    // Test SMTP
    const transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpPort === 465,
      auth: { user: config.user, pass: config.password },
      tls: { rejectUnauthorized: false },
    });

    await transporter.verify();
    transporter.close();

    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// IMAP Response Parser
// ============================================================================

function parseImapFetchResponse(response: string, folder: string): EmailMessage[] {
  const messages: EmailMessage[] = [];

  // Split by FETCH responses — each starts with "* <num> FETCH"
  const fetchBlocks = response.split(/\* (\d+) FETCH/);

  for (let i = 1; i < fetchBlocks.length; i += 2) {
    const uid = fetchBlocks[i];
    const block = fetchBlocks[i + 1] || '';

    // Extract headers
    const fromMatch = block.match(/From:\s*(.+?)(?:\r\n(?!\s)|$)/i);
    const toMatch = block.match(/To:\s*(.+?)(?:\r\n(?!\s)|$)/i);
    const subjectMatch = block.match(/Subject:\s*(.+?)(?:\r\n(?!\s)|$)/i);
    const dateMatch = block.match(/Date:\s*(.+?)(?:\r\n(?!\s)|$)/i);

    // Extract flags
    const flagsMatch = block.match(/FLAGS\s*\(([^)]*)\)/);
    const flags = flagsMatch?.[1] || '';
    const isRead = flags.includes('\\Seen');

    // Extract body text (simplified)
    let bodyText = '';
    const bodyMatch = block.match(/\r\n\r\n([\s\S]*?)(?:\r\n\)|\r\nA\d+)/);
    if (bodyMatch) {
      bodyText = bodyMatch[1]
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    messages.push({
      id: `${folder}:${uid}`,
      subject: (subjectMatch?.[1] || '(no subject)').trim(),
      from: (fromMatch?.[1] || 'unknown').trim(),
      to: (toMatch?.[1] || '').split(',').map(e => e.trim()).filter(Boolean),
      date: (dateMatch?.[1] || '').trim(),
      preview: bodyText.slice(0, 200),
      body: bodyText,
      isRead,
      hasAttachments: false, // Would need BODYSTRUCTURE parsing
    });
  }

  return messages.reverse(); // Most recent first
}
