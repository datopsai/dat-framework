// ============================================================================
// DAT Framework Agent Identity
// Registers and manages the agent's DAT identity (DID, trust, verification)
// Pattern: Follows chatbot/src/services/dat-agent.ts
// ============================================================================

import { logger } from '../index';
import { AgentState } from '../types';
import { redis } from '../lib/redis';
import { didResolver } from './didResolver';

const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://localhost:3015';
const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';
const ORG_DID = process.env.DAT_ORG_DID || 'did:dat:testnet:org_example_00000000';
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'https://api.datops.ai';

/** Instance identity — allows multiple agents from same image */
const AGENT_INSTANCE_ID = process.env.AGENT_INSTANCE_ID || 'primary';
const AGENT_NAME_PREFIX = process.env.AGENT_NAME || 'DAT Agent Framework';
const AGENT_DESCRIPTION = process.env.AGENT_DESCRIPTION || 'Autonomous agent with ReAct loop, trust-gated tool access, and multi-agent delegation';
const AGENT_ENDPOINT_PATH = process.env.AGENT_ENDPOINT_PATH || '/api/v1/agent';
/** Enabled MCP servers — ground truth for what this agent can do */
const AGENT_ENABLED_SERVERS = (process.env.AGENT_ENABLED_SERVERS || '')
  .split(',').map(s => s.trim()).filter(Boolean);

export class DATFrameworkAgent {
  private static instance: DATFrameworkAgent;
  private state: AgentState | null = null;
  private ready = false;

  static getInstance(): DATFrameworkAgent {
    if (!DATFrameworkAgent.instance) {
      DATFrameworkAgent.instance = new DATFrameworkAgent();
    }
    return DATFrameworkAgent.instance;
  }

  async initialize(): Promise<void> {
    const MAX_RETRIES = 5;
    const BASE_DELAY_MS = 3000;

    // Check Redis for a previously registered DID (survives container restarts)
    // Instance-scoped keys prevent identity conflicts across multiple agent instances
    const REDIS_DID_KEY = AGENT_INSTANCE_ID === 'primary'
      ? 'dat:agent:framework:did'           // backward compatible
      : `dat:agent:framework:${AGENT_INSTANCE_ID}:did`;
    const REDIS_APIKEY_KEY = AGENT_INSTANCE_ID === 'primary'
      ? 'dat:agent:framework:apikey'
      : `dat:agent:framework:${AGENT_INSTANCE_ID}:apikey`;
    try {
      const existingDid = await redis.get(REDIS_DID_KEY);
      const existingApiKey = await redis.get(REDIS_APIKEY_KEY);
      if (existingDid) {
        logger.info(`Reusing existing DAT agent identity: ${existingDid}`);
        this.state = {
          did: existingDid,
          apiKey: existingApiKey || '',
          trustScore: 0,
          totalInteractions: 0,
          registeredAt: new Date().toISOString(),
          verificationStatus: 'verified',
        };
        this.ready = true;
        await this.refreshTrustScore();

        // Initialize cryptographic identity layer (load or generate key pair)
        await didResolver.initialize(this.state.did);
        if (didResolver.isReady() && existingApiKey) {
          await didResolver.registerPublicKey(existingApiKey);
        }

        return;
      }
    } catch (error: any) {
      logger.warn('Redis DID lookup failed, will register new agent', { error: error.message });
    }

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        logger.info(`Registering DAT agent framework (attempt ${attempt}/${MAX_RETRIES})...`);

        const response = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: `${AGENT_NAME_PREFIX.toLowerCase().replace(/\s+/g, '_')}_${Date.now().toString(36)}`,
            description: `${AGENT_NAME_PREFIX} — ${AGENT_DESCRIPTION}`,
            version: '1.0.0',
            providerOrgDid: ORG_DID,
            capabilities: {
              protocols: ['dat/v1', 'mcp/v1', 'a2a/v1'],
              actions: [
                { name: 'tool_call', description: 'Execute MCP tools autonomously', riskLevel: 'high' },
                { name: 'task_execution', description: 'Autonomous task execution via ReAct loop', riskLevel: 'high' },
                { name: 'data_access', description: 'Read files and data within sandbox', riskLevel: 'low' },
                { name: 'network_access', description: 'Web search, URL fetch, HTTP requests via network MCP servers', riskLevel: 'medium' },
                { name: 'email_access', description: 'Send and read email via SMTP/API', riskLevel: 'high' },
              ],
              dataAccess: AGENT_ENABLED_SERVERS.length > 0
                ? AGENT_ENABLED_SERVERS
                : ['filesystem', 'shell', 'web', 'http', 'email', 'delegation', 'browser', 'memory'],
              externalServices: ['llm-provider', 'mcp-servers', 'smtp', 'brave-search', 'http-apis'],
            },
            endpoints: {
              primary: `${PUBLIC_BASE_URL}${AGENT_ENDPOINT_PATH}`,
              healthCheck: `${PUBLIC_BASE_URL}${AGENT_ENDPOINT_PATH}/health`,
            },
            compliance: { gdpr: true, ccpa: true },
          }),
          signal: AbortSignal.timeout(10000),
        });

        const data = await response.json() as any;

        if (data.success) {
          this.state = {
            did: data.data.agentDid,
            apiKey: data.data.apiKey,
            trustScore: 0,
            totalInteractions: 0,
            registeredAt: new Date().toISOString(),
            verificationStatus: 'pending',
          };
          this.ready = true;
          logger.info(`DAT agent framework registered: ${this.state.did}`);

          // Persist DID in Redis so restarts reuse the same identity
          try {
            await redis.set(REDIS_DID_KEY, this.state.did);
            if (this.state.apiKey) await redis.set(REDIS_APIKEY_KEY, this.state.apiKey);
          } catch {
            logger.warn('Failed to persist DID in Redis (will re-register on next restart)');
          }

          await this.initializeReputation();
          await this.verifyAgent();

          // Initialize cryptographic identity layer (generate key pair for new agent)
          await didResolver.initialize(this.state.did);
          if (didResolver.isReady() && this.state.apiKey) {
            await didResolver.registerPublicKey(this.state.apiKey);
          }

          return;
        } else {
          throw new Error(`Registration failed: ${JSON.stringify(data)}`);
        }
      } catch (error: any) {
        logger.warn(`Registration attempt ${attempt} failed: ${error.message}`);
        if (attempt < MAX_RETRIES) {
          const delay = BASE_DELAY_MS * attempt;
          logger.info(`Retrying in ${delay}ms...`);
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    // All retries exhausted — degraded mode
    logger.error('All registration attempts failed, running in degraded mode');
    this.state = {
      did: 'did:dat:testnet:agent_framework_offline',
      apiKey: '',
      trustScore: 0,
      totalInteractions: 0,
      registeredAt: new Date().toISOString(),
      verificationStatus: 'offline',
    };
    this.ready = true;
    logger.warn('Running in degraded mode (no real DAT identity)');
  }

  isReady(): boolean { return this.ready; }
  getDID(): string { return this.state?.did || 'not-registered'; }
  getAPIKey(): string { return this.state?.apiKey || ''; }
  getTrustScore(): number { return this.state?.trustScore || 0; }
  getInstanceId(): string { return AGENT_INSTANCE_ID; }
  getAgentName(): string { return AGENT_NAME_PREFIX; }
  getAgentDescription(): string { return AGENT_DESCRIPTION; }

  getPublicInfo() {
    return {
      did: this.state?.did,
      trustScore: this.state?.trustScore,
      totalInteractions: this.state?.totalInteractions,
      registeredAt: this.state?.registeredAt,
      verificationStatus: this.state?.verificationStatus || 'pending',
    };
  }

  /**
   * Get trust score from local Redis cache (Fix 1: Pub/Sub optimization).
   * Falls back to HTTP GET if cache miss.
   */
  async getCachedTrustScore(): Promise<number> {
    if (!this.state?.did) return 0;
    try {
      const cacheKey = `dat:agent:trust:${this.state.did}`;
      const cached = await redis.get(cacheKey);
      if (cached !== null) {
        this.state.trustScore = parseFloat(cached);
        return this.state.trustScore;
      }
    } catch {
      // Cache miss — fall through to HTTP
    }
    return this.refreshTrustScore();
  }

  /** Refresh trust score from Reputation Service via HTTP */
  async refreshTrustScore(): Promise<number> {
    if (!this.state?.did) return 0;
    try {
      const res = await fetch(`${REPUTATION_URL}/api/v1/reputation/${this.state.did}`, {
        signal: AbortSignal.timeout(3000),
      });
      const data = await res.json() as any;
      this.state.trustScore = Number(data.trustScore ?? data.data?.trustScore ?? 0);
      this.state.totalInteractions = Number(data.totalInteractions ?? data.data?.totalInteractions ?? 0);

      // Update local Redis cache
      const cacheKey = `dat:agent:trust:${this.state.did}`;
      await redis.set(cacheKey, String(this.state.trustScore), 'EX', 60);
    } catch {
      // Reputation service unavailable — use last known score
    }
    return this.state.trustScore;
  }

  incrementInteractions(): void {
    if (this.state) {
      this.state.totalInteractions++;
    }
  }

  /**
   * Report a reputation event to the Reputation Service.
   * Best-effort: failures are logged but don't block execution.
   */
  async reportReputationEvent(
    event: 'action_success' | 'action_failure' | 'action_blocked' | 'verification' | 'violation' | 'fraud' | 'delegation_success' | 'delegation_failure',
    responseTimeMs?: number,
    details?: Record<string, unknown>,
    targetDid?: string,
  ): Promise<void> {
    const agentDid = targetDid || this.state?.did;
    if (!agentDid || agentDid.includes('offline')) return;
    try {
      const body: Record<string, unknown> = { event };
      if (responseTimeMs !== undefined) body.responseTime = Math.min(Math.max(responseTimeMs, 1), 60000);
      if (details) body.details = details;

      const res = await fetch(`${REPUTATION_URL}/api/v1/reputation/${agentDid}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => 'unknown');
        logger.warn('Reputation event report rejected', { status: res.status, body: errText.slice(0, 200), agentDid });
        return;
      }

      const data = await res.json() as any;
      // Only update own cache when reporting for self (not delegatee)
      if (data?.trustScore !== undefined && (!targetDid || targetDid === this.state?.did)) {
        this.state!.trustScore = Number(data.trustScore);
        const cacheKey = `dat:agent:trust:${this.state!.did}`;
        await redis.set(cacheKey, String(this.state!.trustScore), 'EX', 60);
      }
    } catch (error: any) {
      logger.warn('Reputation event report failed (best effort)', { error: error.message, targetDid: agentDid });
    }
  }

  /** Initialize reputation score at 50 */
  private async initializeReputation(): Promise<void> {
    if (!this.state?.did || this.state.did.includes('offline')) return;
    try {
      await fetch(`${REPUTATION_URL}/api/v1/reputation/${this.state.did}/initialize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(3000),
      });
      logger.info(`Reputation initialized for ${this.state.did}`);
      await this.refreshTrustScore();
    } catch (error: any) {
      if (error?.cause?.code !== 'ERR_NON_2XX_STATUS_CODE') {
        // Try refreshing anyway (may already be initialized)
        await this.refreshTrustScore();
      }
      logger.warn('Reputation init (best effort)', { error: error.message });
    }
  }

  /** Self-verify via org admin */
  private async verifyAgent(): Promise<void> {
    if (!this.state?.did || this.state.did.includes('offline')) return;
    try {
      const res = await fetch(
        `${AGENT_REGISTRY_URL}/api/v1/verification/agents/${this.state.did}/verify-direct`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orgDid: ORG_DID,
            level: 'basic',
            notes: 'Auto-verified on DAT Agent Framework startup',
          }),
          signal: AbortSignal.timeout(5000),
        },
      );

      const data = await res.json() as any;
      if (data.success) {
        this.state.verificationStatus = 'verified';
        logger.info(`Agent verified: ${this.state.did}`);

        await this.reportReputationEvent('verification', undefined, {
          action: 'agent_verification',
          level: 'basic',
          verifiedBy: ORG_DID,
        });
        await this.refreshTrustScore();
      }
    } catch (error: any) {
      // May already be verified — that's fine
      this.state.verificationStatus = 'verified';
      logger.warn('Agent verification (best effort)', { error: error.message });
    }
  }
}
