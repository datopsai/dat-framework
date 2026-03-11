// ============================================================================
// LLM Service
// Claude API proxy with canned response fallback
// ============================================================================

import { logger } from '../index';

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const CHATBOT_MODEL = process.env.CHATBOT_DEFAULT_MODEL || 'claude-haiku-4-5-20251001';

const SYSTEM_PROMPT = `You are DAT Support, the official AI assistant for the DAT (Decentralized Agent Trust) Platform by DatOps, Inc.

You help users understand:
- How DAT provides identity, trust, and accountability for AI agents
- The DID-based identity system (did:dat:...)
- Trust scores and reputation
- Human-agent binding and delegation
- Authorization and OPA policy enforcement
- The 13 microservices architecture
- How to use the Agent SDK
- Phase 4 features: DVN, ZK-Identity, TEE Attestation, Escrow/Slashing

Keep responses concise (2-4 sentences). Be helpful and professional.
If asked about topics unrelated to DAT, politely redirect to DAT features.

Important: You are a DAT-secured agent yourself, with your own DID and trust score. Mention this when relevant.`;

/** Canned responses for when no LLM API key is available */
const CANNED_RESPONSES: Record<string, string> = {
  'default': 'I\'m the DAT Support chatbot, a DAT-secured AI agent with my own verified identity. I can help you understand how DAT provides identity, trust, and accountability for AI agents. What would you like to know?',

  'what is dat': 'DAT (Decentralized Agent Trust) is the identity and trust infrastructure for AI agents. Every agent gets a cryptographic DID (Decentralized Identifier), a trust score built from real interactions, and full audit trails for compliance. Think of it as the "passport and credit score" for AI agents.',

  'how does it work': 'DAT works in 3 layers: (1) Identity — agents get Ed25519 key pairs and DIDs for cryptographic verification, (2) Trust — a reputation system scores agents based on reliability, performance, and compliance, (3) Authorization — OPA policies enforce what each agent can do based on their trust level and human-delegated permissions.',

  'trust score': 'Trust scores in DAT are computed from 4 components: Reliability (30%), Performance (25%), Compliance (25%), and Security (20%). New agents start at 0 and build trust through successful interactions. High-risk actions require high trust scores — for example, financial transfers need trust >= 0.9.',

  'did': 'A DID (Decentralized Identifier) in DAT looks like `did:dat:testnet:agent_abc123`. It\'s a W3C DID Core compliant identity with a formal method specification (did:dat). Each DID is backed by an Ed25519 key pair and has a full DID Document with verification methods, service endpoints, and lifecycle management (create, resolve, update, deactivate).',

  'sdk': 'The DAT Agent SDK (@dat/agent-sdk) provides a TypeScript client with 50+ methods. Key features: DATClient for API calls, DATSigner for Ed25519 request signing, and DATInterceptor for automatic header injection. Install with npm and initialize with your agent DID and private key.',

  'architecture': 'DAT runs 16 microservices: Identity (auth), Agent Registry (DIDs, credentials), Org Webhooks, Binding (human-agent links), Authorization (OPA policies), Gateway (routing), Monitoring (audit), Reputation (trust scores), GraphQL (unified API), Anomaly Detection (ML), Audit Storage (S3), Chatbot (this!), DVN (decentralized verification), ZK (zero-knowledge proofs), TEE (hardware attestation), and Escrow (bond management).',

  'security': 'DAT security is multi-layered: Ed25519 cryptographic signing on every request, OPA policy enforcement with dynamic scoping, TEE attestation for hardware-level trust, ZK proofs for privacy-preserving verification, and DVN consensus for decentralized identity verification. All actions are logged to immutable audit storage.',

  'mcp': 'DAT integrates with MCP (Model Context Protocol) to secure tool calls. When an AI agent calls an MCP tool, the DAT Gateway verifies the agent\'s identity, checks authorization via OPA policies, and injects trust headers (X-DAT-Agent-DID, X-DAT-Trust-Score). Tool servers can enforce minimum trust thresholds.',

  'hello': 'Hello! I\'m DAT Support, a DAT-secured AI assistant with my own verified agent identity. I can help you learn about the DAT platform — decentralized identity, trust scores, and agent governance. What interests you?',

  'hi': 'Hi there! I\'m a DAT-secured chatbot with my own DID and trust score. Ask me anything about the DAT platform — agent identity, trust scoring, authorization policies, or the 16-service architecture.',

  'help': 'I can help you with: \n• What is DAT and how it works\n• Trust scores and reputation\n• DIDs and agent identity\n• The Agent SDK\n• Architecture overview\n• Security features\n• MCP integration\n\nJust ask!',
};

export interface LLMResponse {
  content: string;
  source: 'claude' | 'canned';
  responseTimeMs: number;
  /** True when Claude API was available but failed — indicates a real degradation */
  llmFailed: boolean;
  /** Reason the LLM failed (for reputation reporting) */
  failureReason?: string;
}

export async function generateResponse(userMessage: string, conversationHistory: Array<{ role: string; content: string }>): Promise<LLMResponse> {
  const startTime = Date.now();

  // Try Claude API if key available
  if (ANTHROPIC_API_KEY) {
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'prompt-caching-2024-07-31',
        },
        body: JSON.stringify({
          model: CHATBOT_MODEL,
          max_tokens: 300,
          system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
          messages: [
            ...conversationHistory.slice(-6).map(m => ({
              role: m.role as 'user' | 'assistant',
              content: m.content,
            })),
            { role: 'user', content: userMessage },
          ],
        }),
      });

      if (response.ok) {
        const data = await response.json() as any;
        const content = data.content?.[0]?.text || 'I apologize, I could not generate a response.';
        return { content, source: 'claude', responseTimeMs: Date.now() - startTime, llmFailed: false };
      }

      // Claude API returned an error status — this is a real failure
      const status = response.status;
      logger.warn('Claude API returned non-OK status', { status });
      const content = findCannedResponse(userMessage);
      return {
        content,
        source: 'canned',
        responseTimeMs: Date.now() - startTime,
        llmFailed: true,
        failureReason: `Claude API HTTP ${status}`,
      };
    } catch (error: any) {
      // Claude API threw an exception — network error, timeout, etc.
      logger.warn('Claude API call failed, falling back to canned', { error: error.message });
      const content = findCannedResponse(userMessage);
      return {
        content,
        source: 'canned',
        responseTimeMs: Date.now() - startTime,
        llmFailed: true,
        failureReason: `Claude API error: ${error.message}`,
      };
    }
  }

  // No API key configured — not a "failure", just operating in canned mode
  const content = findCannedResponse(userMessage);
  return { content, source: 'canned', responseTimeMs: Date.now() - startTime, llmFailed: false };
}

function findCannedResponse(message: string): string {
  const lower = message.toLowerCase().trim();

  // Try exact key matches
  for (const [key, response] of Object.entries(CANNED_RESPONSES)) {
    if (lower.includes(key)) {
      return response;
    }
  }

  // Keyword matching
  if (lower.includes('trust') || lower.includes('score') || lower.includes('reputation'))
    return CANNED_RESPONSES['trust score'];
  if (lower.includes('identity') || lower.includes('did') || lower.includes('decentralized'))
    return CANNED_RESPONSES['did'];
  if (lower.includes('service') || lower.includes('micro') || lower.includes('architecture'))
    return CANNED_RESPONSES['architecture'];
  if (lower.includes('secure') || lower.includes('encrypt') || lower.includes('sign'))
    return CANNED_RESPONSES['security'];
  if (lower.includes('tool') || lower.includes('mcp') || lower.includes('protocol'))
    return CANNED_RESPONSES['mcp'];
  if (lower.includes('sdk') || lower.includes('library') || lower.includes('install'))
    return CANNED_RESPONSES['sdk'];
  if (lower.includes('what') || lower.includes('explain') || lower.includes('about'))
    return CANNED_RESPONSES['what is dat'];
  if (lower.includes('how'))
    return CANNED_RESPONSES['how does it work'];

  return CANNED_RESPONSES['default'];
}
