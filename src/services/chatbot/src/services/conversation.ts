// ============================================================================
// Conversation Manager
// Manages chat sessions and message history (in-memory for now)
// ============================================================================

import { v4 as uuidv4 } from 'uuid';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  auditId: string;
  responseTimeMs?: number;
}

export interface ChatSession {
  id: string;
  createdAt: string;
  lastActivity: string;
  messages: ChatMessage[];
  metadata: {
    userAgent?: string;
    ipAddress?: string;
    origin?: string;
  };
}

// In-memory session store (production would use Redis)
const sessions = new Map<string, ChatSession>();

// Auto-cleanup sessions older than 1 hour
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, session] of sessions) {
    if (new Date(session.lastActivity).getTime() < cutoff) {
      sessions.delete(id);
    }
  }
}, 5 * 60 * 1000);

export function createSession(metadata?: ChatSession['metadata']): ChatSession {
  const session: ChatSession = {
    id: uuidv4(),
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString(),
    messages: [],
    metadata: metadata || {},
  };
  sessions.set(session.id, session);
  return session;
}

export function getSession(sessionId: string): ChatSession | undefined {
  return sessions.get(sessionId);
}

export function addMessage(sessionId: string, message: ChatMessage): void {
  const session = sessions.get(sessionId);
  if (session) {
    session.messages.push(message);
    session.lastActivity = new Date().toISOString();
  }
}

export function getSessionAuditTrail(sessionId: string): Array<{
  messageId: string;
  auditId: string;
  role: string;
  timestamp: string;
  responseTimeMs?: number;
}> {
  const session = sessions.get(sessionId);
  if (!session) return [];
  return session.messages.map(m => ({
    messageId: m.id,
    auditId: m.auditId,
    role: m.role,
    timestamp: m.timestamp,
    responseTimeMs: m.responseTimeMs,
  }));
}

export function getActiveSessions(): number {
  return sessions.size;
}
