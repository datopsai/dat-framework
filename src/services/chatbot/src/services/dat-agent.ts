// ============================================================================
// DAT Agent Manager
// Registers and manages the chatbot's own DAT identity
// ============================================================================

import axios from 'axios';
import { logger } from '../index';

const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || process.env.IDENTITY_SERVICE_URL || 'http://localhost:3015';
const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';
const ORG_DID = process.env.DAT_ORG_DID || 'did:dat:testnet:org_example_00000000';
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'https://api.datops.ai';
// Pre-configured DID to reuse across restarts (set after first registration)
const CHATBOT_AGENT_DID = process.env.CHATBOT_AGENT_DID || '';

interface AgentState {
  did: string;
  apiKey: string;
  trustScore: number;
  totalInteractions: number;
  registeredAt: string;
  verificationStatus: string;
}

export class DATAgentManager {
  private static instance: DATAgentManager;
  private state: AgentState | null = null;
  private ready = false;

  static getInstance(): DATAgentManager {
    if (!DATAgentManager.instance) {
      DATAgentManager.instance = new DATAgentManager();
    }
    return DATAgentManager.instance;
  }

  async initialize(): Promise<void> {
    const MAX_RETRIES = 5;
    const BASE_DELAY_MS = 3000;

    // If CHATBOT_AGENT_DID is set, reuse the existing identity (no registration needed)
    if (CHATBOT_AGENT_DID) {
      logger.info(`Reusing pre-configured chatbot agent identity: ${CHATBOT_AGENT_DID}`);
      this.state = {
        did: CHATBOT_AGENT_DID,
        apiKey: '',
        trustScore: 0,
        totalInteractions: 0,
        registeredAt: new Date().toISOString(),
        verificationStatus: 'verified',
      };
      this.ready = true;
      await this.refreshTrustScore();
      return;
    }

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        logger.info(`Registering chatbot agent with DAT platform (attempt ${attempt}/${MAX_RETRIES})...`);

        const response = await axios.post(`${AGENT_REGISTRY_URL}/api/v1/agents`, {
          name: `dat_chatbot_${Date.now().toString(36)}`,
          description: 'DAT Platform Support Chatbot — answers questions about DAT, demonstrates agent identity and trust.',
          version: '1.0.0',
          providerOrgDid: ORG_DID,
          capabilities: {
            protocols: ['dat/v1', 'chat/v1'],
            actions: [
              { name: 'message', description: 'Send chat messages', riskLevel: 'low' },
              { name: 'data_access', description: 'Access DAT documentation', riskLevel: 'low' },
            ],
            dataAccess: ['documentation', 'faq'],
            externalServices: ['llm-provider'],
          },
          endpoints: {
            primary: `${PUBLIC_BASE_URL}/api/v1/chat`,
            healthCheck: `${PUBLIC_BASE_URL}/api/v1/chat/health`,
          },
          compliance: { gdpr: true, ccpa: true },
        }, { timeout: 10000 });

        if (response.data.success) {
          this.state = {
            did: response.data.data.agentDid,
            apiKey: response.data.data.apiKey,
            trustScore: 0,
            totalInteractions: 0,
            registeredAt: new Date().toISOString(),
            verificationStatus: 'pending',
          };
          this.ready = true;
          logger.info(`Chatbot agent registered: ${this.state.did}`);

          // Initialize reputation so trust score starts at 50 (not 0)
          await this.initializeReputation();

          // Self-verify: org admin verifies its own chatbot agent
          await this.verifyAgent();
          return;
        } else {
          throw new Error(`Registration failed: ${JSON.stringify(response.data)}`);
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

    // All retries exhausted — run in degraded mode
    logger.error('All registration attempts failed, running in degraded mode');
    this.state = {
      did: 'did:dat:testnet:agent_chatbot_offline',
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

  getPublicInfo() {
    return {
      did: this.state?.did,
      trustScore: this.state?.trustScore,
      totalInteractions: this.state?.totalInteractions,
      registeredAt: this.state?.registeredAt,
      verificationStatus: this.state?.verificationStatus || 'pending',
    };
  }

  /** Refresh trust score from Reputation Service */
  async refreshTrustScore(): Promise<number> {
    if (!this.state?.did) return 0;
    try {
      const res = await axios.get(`${REPUTATION_URL}/api/v1/reputation/${this.state.did}`);
      this.state.trustScore = Number(res.data.trustScore ?? res.data.data?.trustScore ?? 0);
      this.state.totalInteractions = Number(res.data.totalInteractions ?? res.data.data?.totalInteractions ?? 0);
    } catch {
      // Reputation service unavailable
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
   * Called after each chat interaction to organically build trust.
   */
  async reportReputationEvent(
    event: 'action_success' | 'action_failure' | 'action_blocked' | 'verification' | 'violation' | 'fraud',
    responseTimeMs?: number,
    details?: Record<string, unknown>,
  ): Promise<void> {
    if (!this.state?.did || this.state.did.includes('offline')) return;
    try {
      const body: Record<string, unknown> = { event };
      if (responseTimeMs !== undefined) body.responseTime = Math.max(responseTimeMs, 1); // Must be > 0
      if (details) body.details = details;

      const res = await axios.post(
        `${REPUTATION_URL}/api/v1/reputation/${this.state.did}/update`,
        body,
        { timeout: 3000 },
      );

      // Update local trust score from response
      if (res.data?.trustScore !== undefined) {
        this.state.trustScore = Number(res.data.trustScore);
      }
      if (res.data?.totalInteractions !== undefined) {
        this.state.totalInteractions = Number(res.data.totalInteractions);
      }
    } catch (error: any) {
      logger.warn('Reputation event report failed (best effort)', { error: error.message });
    }
  }

  /**
   * Initialize reputation score in the Reputation Service.
   * Called once on startup after agent registration.
   * Safe to call if already initialized (returns 409).
   */
  async initializeReputation(): Promise<void> {
    if (!this.state?.did || this.state.did.includes('offline')) return;
    try {
      await axios.post(
        `${REPUTATION_URL}/api/v1/reputation/${this.state.did}/initialize`,
        {},
        { timeout: 3000 },
      );
      logger.info(`Reputation initialized for ${this.state.did}`);
      // Refresh trust score after initialization
      await this.refreshTrustScore();
    } catch (error: any) {
      if (error.response?.status === 409) {
        // Already initialized — just refresh the score
        logger.info('Reputation already initialized, refreshing score');
        await this.refreshTrustScore();
      } else {
        logger.warn('Failed to initialize reputation (best effort)', { error: error.message });
      }
    }
  }

  /**
   * Self-verify the chatbot agent via the org admin direct-verify endpoint.
   * Called once on startup after registration and reputation initialization.
   * Also reports a 'verification' event to the Reputation Service (+2 compliance).
   */
  async verifyAgent(): Promise<void> {
    if (!this.state?.did || this.state.did.includes('offline')) return;
    try {
      const res = await axios.post(
        `${AGENT_REGISTRY_URL}/api/v1/verification/agents/${this.state.did}/verify-direct`,
        {
          orgDid: ORG_DID,
          level: 'basic',
          notes: 'Auto-verified on chatbot startup',
        },
        { timeout: 5000 },
      );

      if (res.data.success) {
        this.state.verificationStatus = 'verified';
        logger.info(`Agent verified: ${this.state.did}`);

        // Report verification event to Reputation Service (+2 compliance)
        await this.reportReputationEvent('verification', undefined, {
          action: 'agent_verification',
          level: 'basic',
          verifiedBy: ORG_DID,
        });

        // Refresh trust score to reflect the verification bonus
        await this.refreshTrustScore();
      }
    } catch (error: any) {
      if (error.response?.status === 409 || error.response?.data?.data?.verificationStatus === 'verified') {
        // Already verified
        this.state.verificationStatus = 'verified';
        logger.info('Agent already verified');
      } else {
        logger.warn('Agent verification failed (best effort)', { error: error.message });
      }
    }
  }
}
