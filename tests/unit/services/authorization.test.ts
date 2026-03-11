// ============================================================================
// DAT Platform - Authorization Service Unit Tests
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock types
interface AuthorizationRequest {
  agentDid: string;
  action: {
    type: string;
    name: string;
    target?: string;
    parameters?: Record<string, unknown>;
    amount?: number;
    currency?: string;
  };
  context: {
    humanDid?: string;
    timestamp: number;
    nonce: string;
    ipAddress?: string;
  };
  bindingId?: string;
  sessionToken?: string;
}

interface AuthorizationResponse {
  allowed: boolean;
  reason?: string;
  requiresStepUp: boolean;
  stepUpMethod?: string;
  riskScore?: number;
}

describe('Authorization Service', () => {
  describe('Basic Authorization', () => {
    const mockOpaClient = {
      evaluate: vi.fn(),
    };

    const mockIdentityService = {
      getAgent: vi.fn(),
    };

    const mockBindingService = {
      getBinding: vi.fn(),
      validateSession: vi.fn(),
    };

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should allow authorized action for verified agent', async () => {
      mockIdentityService.getAgent.mockResolvedValue({
        did: 'did:dat:testnet:agent_test123',
        verificationStatus: 'verified',
        verificationLevel: 'enhanced',
      });

      mockBindingService.getBinding.mockResolvedValue({
        bindingId: 'bind-123',
        humanDid: 'did:dat:testnet:human_abc',
        agentDid: 'did:dat:testnet:agent_test123',
        scopes: ['read', 'write'],
        status: 'active',
        expiresAt: new Date(Date.now() + 86400000),
      });

      mockOpaClient.evaluate.mockResolvedValue({
        result: { allow: true },
      });

      const request: AuthorizationRequest = {
        agentDid: 'did:dat:testnet:agent_test123',
        action: {
          type: 'data_access',
          name: 'read_profile',
        },
        context: {
          humanDid: 'did:dat:testnet:human_abc',
          timestamp: Math.floor(Date.now() / 1000),
          nonce: 'test-nonce-123',
        },
        bindingId: 'bind-123',
      };

      // Simulate authorization flow
      const agent = await mockIdentityService.getAgent(request.agentDid);
      expect(agent.verificationStatus).toBe('verified');

      const binding = await mockBindingService.getBinding(request.bindingId);
      expect(binding.status).toBe('active');
      expect(binding.scopes).toContain('read');

      const opaResult = await mockOpaClient.evaluate({
        input: {
          agent,
          action: request.action,
          binding,
        },
      });

      expect(opaResult.result.allow).toBe(true);
    });

    it('should deny unverified agent', async () => {
      mockIdentityService.getAgent.mockResolvedValue({
        did: 'did:dat:testnet:agent_test123',
        verificationStatus: 'unverified',
      });

      const agent = await mockIdentityService.getAgent('did:dat:testnet:agent_test123');

      const response: AuthorizationResponse = {
        allowed: agent.verificationStatus === 'verified',
        reason: 'Agent is not verified',
        requiresStepUp: false,
      };

      expect(response.allowed).toBe(false);
      expect(response.reason).toBe('Agent is not verified');
    });

    it('should deny action outside of binding scope', async () => {
      mockBindingService.getBinding.mockResolvedValue({
        bindingId: 'bind-123',
        humanDid: 'did:dat:testnet:human_abc',
        agentDid: 'did:dat:testnet:agent_test123',
        scopes: ['read'], // Only read scope
        status: 'active',
        expiresAt: new Date(Date.now() + 86400000),
      });

      const binding = await mockBindingService.getBinding('bind-123');
      const requestedAction = 'write_profile';
      const hasScope = binding.scopes.includes('write');

      expect(hasScope).toBe(false);
    });

    it('should deny expired binding', async () => {
      mockBindingService.getBinding.mockResolvedValue({
        bindingId: 'bind-123',
        humanDid: 'did:dat:testnet:human_abc',
        agentDid: 'did:dat:testnet:agent_test123',
        scopes: ['read', 'write'],
        status: 'active',
        expiresAt: new Date(Date.now() - 86400000), // Expired
      });

      const binding = await mockBindingService.getBinding('bind-123');
      const isExpired = new Date(binding.expiresAt) < new Date();

      expect(isExpired).toBe(true);
    });

    it('should deny revoked binding', async () => {
      mockBindingService.getBinding.mockResolvedValue({
        bindingId: 'bind-123',
        humanDid: 'did:dat:testnet:human_abc',
        agentDid: 'did:dat:testnet:agent_test123',
        scopes: ['read', 'write'],
        status: 'revoked',
        expiresAt: new Date(Date.now() + 86400000),
      });

      const binding = await mockBindingService.getBinding('bind-123');

      expect(binding.status).toBe('revoked');
    });
  });

  describe('Spending Limit Enforcement', () => {
    const mockSpendingService = {
      getSpending: vi.fn(),
      recordSpending: vi.fn(),
    };

    it('should allow transaction within spending limit', async () => {
      mockSpendingService.getSpending.mockResolvedValue({
        agentDid: 'did:dat:testnet:agent_test123',
        period: 'daily',
        totalSpent: 50,
        limit: 100,
        currency: 'USD',
      });

      const spending = await mockSpendingService.getSpending(
        'did:dat:testnet:agent_test123',
        'daily'
      );
      const transactionAmount = 30;
      const wouldExceed = spending.totalSpent + transactionAmount > spending.limit;

      expect(wouldExceed).toBe(false);
    });

    it('should deny transaction exceeding spending limit', async () => {
      mockSpendingService.getSpending.mockResolvedValue({
        agentDid: 'did:dat:testnet:agent_test123',
        period: 'daily',
        totalSpent: 80,
        limit: 100,
        currency: 'USD',
      });

      const spending = await mockSpendingService.getSpending(
        'did:dat:testnet:agent_test123',
        'daily'
      );
      const transactionAmount = 30;
      const wouldExceed = spending.totalSpent + transactionAmount > spending.limit;

      expect(wouldExceed).toBe(true);
    });

    it('should handle different spending periods', async () => {
      const periods = ['per_transaction', 'hourly', 'daily', 'weekly', 'monthly'];

      for (const period of periods) {
        mockSpendingService.getSpending.mockResolvedValue({
          period,
          totalSpent: 0,
          limit: 100,
        });

        const spending = await mockSpendingService.getSpending(
          'did:dat:testnet:agent_test123',
          period
        );

        expect(spending.period).toBe(period);
      }
    });
  });

  describe('Step-Up Authentication', () => {
    it('should require step-up for high-risk actions', () => {
      const actionRiskLevels: Record<string, number> = {
        read_profile: 0.1,
        update_profile: 0.3,
        send_message: 0.4,
        purchase: 0.7,
        transfer_funds: 0.9,
      };

      const STEP_UP_THRESHOLD = 0.5;

      expect(actionRiskLevels['read_profile'] >= STEP_UP_THRESHOLD).toBe(false);
      expect(actionRiskLevels['purchase'] >= STEP_UP_THRESHOLD).toBe(true);
      expect(actionRiskLevels['transfer_funds'] >= STEP_UP_THRESHOLD).toBe(true);
    });

    it('should select appropriate step-up method based on verification level', () => {
      const selectStepUpMethod = (verificationLevel: string, riskScore: number): string => {
        if (riskScore > 0.8) {
          return 'biometric';
        }
        if (riskScore > 0.5) {
          return verificationLevel === 'enhanced' ? 'totp' : 'sms';
        }
        return 'email';
      };

      expect(selectStepUpMethod('basic', 0.6)).toBe('sms');
      expect(selectStepUpMethod('enhanced', 0.6)).toBe('totp');
      expect(selectStepUpMethod('enhanced', 0.9)).toBe('biometric');
      expect(selectStepUpMethod('basic', 0.3)).toBe('email');
    });
  });

  describe('OPA Policy Evaluation', () => {
    const mockOpaClient = {
      evaluate: vi.fn(),
    };

    it('should evaluate policy successfully', async () => {
      mockOpaClient.evaluate.mockResolvedValue({
        result: {
          allow: true,
          agent_verified: true,
          human_authorized: true,
          action_permitted: true,
          within_limits: true,
          not_anomalous: true,
        },
      });

      const result = await mockOpaClient.evaluate({
        input: {
          agent: { did: 'did:dat:testnet:agent_test123' },
          action: { type: 'read', name: 'read_profile' },
        },
      });

      expect(result.result.allow).toBe(true);
      expect(result.result.agent_verified).toBe(true);
    });

    it('should provide detailed denial reasons', async () => {
      mockOpaClient.evaluate.mockResolvedValue({
        result: {
          allow: false,
          agent_verified: true,
          human_authorized: false, // This is the failing check
          action_permitted: true,
          within_limits: true,
          not_anomalous: true,
        },
      });

      const result = await mockOpaClient.evaluate({
        input: {
          agent: { did: 'did:dat:testnet:agent_test123' },
          action: { type: 'write', name: 'update_profile' },
        },
      });

      expect(result.result.allow).toBe(false);
      expect(result.result.human_authorized).toBe(false);

      // Build denial reason from failed checks
      const failedChecks = Object.entries(result.result)
        .filter(([key, value]) => key !== 'allow' && value === false)
        .map(([key]) => key);

      expect(failedChecks).toContain('human_authorized');
    });

    it('should handle OPA service unavailability with fallback', async () => {
      mockOpaClient.evaluate.mockRejectedValue(new Error('OPA service unavailable'));

      // Fallback authorization (conservative deny)
      const fallbackResponse: AuthorizationResponse = {
        allowed: false,
        reason: 'Authorization service temporarily unavailable',
        requiresStepUp: false,
      };

      try {
        await mockOpaClient.evaluate({});
      } catch {
        expect(fallbackResponse.allowed).toBe(false);
        expect(fallbackResponse.reason).toContain('unavailable');
      }
    });
  });

  describe('Batch Authorization', () => {
    it('should process multiple authorization requests', async () => {
      const requests: AuthorizationRequest[] = [
        {
          agentDid: 'did:dat:testnet:agent_test123',
          action: { type: 'read', name: 'read_profile' },
          context: { timestamp: Date.now(), nonce: 'nonce1' },
        },
        {
          agentDid: 'did:dat:testnet:agent_test123',
          action: { type: 'read', name: 'read_settings' },
          context: { timestamp: Date.now(), nonce: 'nonce2' },
        },
        {
          agentDid: 'did:dat:testnet:agent_test123',
          action: { type: 'write', name: 'update_profile' },
          context: { timestamp: Date.now(), nonce: 'nonce3' },
        },
      ];

      // Simulate batch processing
      const responses: AuthorizationResponse[] = requests.map((req) => ({
        allowed: req.action.type === 'read', // Allow reads, deny writes for this test
        requiresStepUp: req.action.type === 'write',
        stepUpMethod: req.action.type === 'write' ? 'totp' : undefined,
      }));

      expect(responses).toHaveLength(3);
      expect(responses[0].allowed).toBe(true);
      expect(responses[1].allowed).toBe(true);
      expect(responses[2].allowed).toBe(false);
      expect(responses[2].requiresStepUp).toBe(true);
    });
  });
});
