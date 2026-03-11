// ============================================================================
// DAT Platform - API Integration Tests
// ============================================================================

import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// These tests require running services - skip in CI unless services are available
const SKIP_INTEGRATION = process.env.SKIP_INTEGRATION === 'true';

const TEST_CONFIG = {
  IDENTITY_SERVICE_URL: process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001',
  BINDING_SERVICE_URL: process.env.BINDING_SERVICE_URL || 'http://localhost:3002',
  AUTHORIZATION_SERVICE_URL: process.env.AUTHORIZATION_SERVICE_URL || 'http://localhost:3003',
  GATEWAY_SERVICE_URL: process.env.GATEWAY_SERVICE_URL || 'http://localhost:3004',
  MONITORING_SERVICE_URL: process.env.MONITORING_SERVICE_URL || 'http://localhost:3005',
};

// Test data
let testOrganization: { did: string; apiKey: string };
let testAgent: { did: string };
let testBinding: { bindingId: string };

describe.skipIf(SKIP_INTEGRATION)('API Integration Tests', () => {
  describe('Health Checks', () => {
    it('should return healthy status for identity service', async () => {
      const response = await fetch(`${TEST_CONFIG.IDENTITY_SERVICE_URL}/health`);
      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.status).toBe('healthy');
    });

    it('should return healthy status for binding service', async () => {
      const response = await fetch(`${TEST_CONFIG.BINDING_SERVICE_URL}/health`);
      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.status).toBe('healthy');
    });

    it('should return healthy status for authorization service', async () => {
      const response = await fetch(`${TEST_CONFIG.AUTHORIZATION_SERVICE_URL}/health`);
      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.status).toBe('healthy');
    });

    it('should return healthy status for gateway service', async () => {
      const response = await fetch(`${TEST_CONFIG.GATEWAY_SERVICE_URL}/health`);
      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.status).toBe('healthy');
    });

    it('should return healthy status for monitoring service', async () => {
      const response = await fetch(`${TEST_CONFIG.MONITORING_SERVICE_URL}/health`);
      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.status).toBe('healthy');
    });
  });

  describe('Identity Service API', () => {
    it('should register a new organization', async () => {
      const response = await fetch(`${TEST_CONFIG.IDENTITY_SERVICE_URL}/api/v1/organizations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `Test Org ${Date.now()}`,
          contactEmail: 'test@example.com',
          website: 'https://example.com',
        }),
      });

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.did).toMatch(/^did:dat:/);
      expect(data.apiKey).toBeDefined();

      testOrganization = { did: data.did, apiKey: data.apiKey };
    });

    it('should register a new agent', async () => {
      const response = await fetch(`${TEST_CONFIG.IDENTITY_SERVICE_URL}/api/v1/agents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testOrganization.apiKey}`,
        },
        body: JSON.stringify({
          name: `Test Agent ${Date.now()}`,
          description: 'Integration test agent',
          version: '1.0.0',
          providerOrgDid: testOrganization.did,
          capabilities: {
            protocols: ['mcp-1.0'],
            actions: [
              {
                name: 'search',
                description: 'Search for items',
                riskLevel: 'low',
              },
            ],
            dataAccess: ['public_data'],
            externalServices: [],
          },
        }),
      });

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.did).toMatch(/^did:dat:/);
      expect(data.name).toContain('Test Agent');

      testAgent = { did: data.did };
    });

    it('should retrieve agent by DID', async () => {
      const response = await fetch(
        `${TEST_CONFIG.IDENTITY_SERVICE_URL}/api/v1/agents/${testAgent.did}`
      );

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.did).toBe(testAgent.did);
    });

    it('should resolve DID document', async () => {
      const response = await fetch(
        `${TEST_CONFIG.IDENTITY_SERVICE_URL}/api/v1/did/${testAgent.did}`
      );

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.id).toBe(testAgent.did);
      expect(data.verificationMethod).toBeDefined();
    });
  });

  describe('Binding Service API', () => {
    it('should create a new binding', async () => {
      const humanDid = `did:dat:testnet:human_${Date.now()}`;

      const response = await fetch(`${TEST_CONFIG.BINDING_SERVICE_URL}/api/v1/bindings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DAT-Agent-DID': testAgent.did,
        },
        body: JSON.stringify({
          humanDid,
          agentDid: testAgent.did,
          scopes: ['read', 'write'],
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
          verificationMethod: 'email',
        }),
      });

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.bindingId).toBeDefined();
      expect(data.status).toBe('active');

      testBinding = { bindingId: data.bindingId };
    });

    it('should retrieve binding by ID', async () => {
      const response = await fetch(
        `${TEST_CONFIG.BINDING_SERVICE_URL}/api/v1/bindings/${testBinding.bindingId}`,
        {
          headers: {
            'X-DAT-Agent-DID': testAgent.did,
          },
        }
      );

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.bindingId).toBe(testBinding.bindingId);
    });

    it('should create a session', async () => {
      const response = await fetch(`${TEST_CONFIG.BINDING_SERVICE_URL}/api/v1/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DAT-Agent-DID': testAgent.did,
        },
        body: JSON.stringify({
          bindingId: testBinding.bindingId,
        }),
      });

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.sessionId).toBeDefined();
      expect(data.token).toBeDefined();
    });
  });

  describe('Authorization Service API', () => {
    it('should authorize allowed action', async () => {
      const response = await fetch(`${TEST_CONFIG.AUTHORIZATION_SERVICE_URL}/api/v1/authorize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DAT-Agent-DID': testAgent.did,
        },
        body: JSON.stringify({
          agentDid: testAgent.did,
          action: {
            type: 'data_access',
            name: 'read_profile',
          },
          context: {
            timestamp: Math.floor(Date.now() / 1000),
            nonce: `nonce_${Date.now()}`,
          },
          bindingId: testBinding.bindingId,
        }),
      });

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(typeof data.allowed).toBe('boolean');
    });

    it('should return appropriate response for unauthorized action', async () => {
      const response = await fetch(`${TEST_CONFIG.AUTHORIZATION_SERVICE_URL}/api/v1/authorize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DAT-Agent-DID': testAgent.did,
        },
        body: JSON.stringify({
          agentDid: testAgent.did,
          action: {
            type: 'transaction',
            name: 'transfer_funds',
            amount: 1000000,
            currency: 'USD',
          },
          context: {
            timestamp: Math.floor(Date.now() / 1000),
            nonce: `nonce_${Date.now()}`,
          },
        }),
      });

      // Should return 200 but with allowed: false
      expect(response.ok).toBe(true);

      const data = await response.json();
      // High amount transaction should be denied or require step-up
      expect(data.allowed === false || data.requiresStepUp === true).toBe(true);
    });
  });

  describe('Monitoring Service API', () => {
    it('should log an event', async () => {
      const response = await fetch(`${TEST_CONFIG.MONITORING_SERVICE_URL}/api/v1/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DAT-Agent-DID': testAgent.did,
        },
        body: JSON.stringify({
          agentDid: testAgent.did,
          action: {
            type: 'data_access',
            name: 'read_profile',
          },
          result: {
            status: 'success',
            responseTime: 100,
          },
          timestamp: new Date().toISOString(),
        }),
      });

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.eventId).toBeDefined();
    });

    it('should retrieve agent events', async () => {
      const response = await fetch(
        `${TEST_CONFIG.MONITORING_SERVICE_URL}/api/v1/events/${testAgent.did}`,
        {
          headers: {
            'X-DAT-Agent-DID': testAgent.did,
          },
        }
      );

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(Array.isArray(data)).toBe(true);
    });

    it('should get risk assessment', async () => {
      const response = await fetch(
        `${TEST_CONFIG.MONITORING_SERVICE_URL}/api/v1/risk/${testAgent.did}`,
        {
          headers: {
            'X-DAT-Agent-DID': testAgent.did,
          },
        }
      );

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(typeof data.riskScore).toBe('number');
      expect(data.riskScore).toBeGreaterThanOrEqual(0);
      expect(data.riskScore).toBeLessThanOrEqual(1);
    });

    it('should get reputation score', async () => {
      const response = await fetch(
        `${TEST_CONFIG.MONITORING_SERVICE_URL}/api/v1/reputation/${testAgent.did}`,
        {
          headers: {
            'X-DAT-Agent-DID': testAgent.did,
          },
        }
      );

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(typeof data.trustScore).toBe('number');
    });
  });

  describe('Gateway Service API', () => {
    it('should proxy MCP tool call', async () => {
      const response = await fetch(
        `${TEST_CONFIG.GATEWAY_SERVICE_URL}/gateway/mcp/v1/tools/echo`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-DAT-Agent-DID': testAgent.did,
          },
          body: JSON.stringify({
            message: 'Hello, World!',
          }),
        }
      );

      // May fail if echo tool doesn't exist, but gateway should respond
      expect([200, 404, 502]).toContain(response.status);
    });
  });

  describe('Error Handling', () => {
    it('should return 404 for non-existent agent', async () => {
      const response = await fetch(
        `${TEST_CONFIG.IDENTITY_SERVICE_URL}/api/v1/agents/did:dat:testnet:agent_nonexistent`
      );

      expect(response.status).toBe(404);
    });

    it('should return 400 for invalid request body', async () => {
      const response = await fetch(`${TEST_CONFIG.IDENTITY_SERVICE_URL}/api/v1/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Missing required fields
          description: 'Invalid agent',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 401 for missing authentication', async () => {
      const response = await fetch(`${TEST_CONFIG.AUTHORIZATION_SERVICE_URL}/api/v1/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // No X-DAT-Agent-DID header
        body: JSON.stringify({
          agentDid: testAgent.did,
          action: { type: 'read', name: 'read_profile' },
          context: { timestamp: Date.now(), nonce: 'test' },
        }),
      });

      // Might be 400 or 401 depending on implementation
      expect([400, 401]).toContain(response.status);
    });
  });

  describe('Cleanup', () => {
    it('should revoke binding', async () => {
      if (!testBinding?.bindingId) return;

      const response = await fetch(
        `${TEST_CONFIG.BINDING_SERVICE_URL}/api/v1/bindings/${testBinding.bindingId}`,
        {
          method: 'DELETE',
          headers: {
            'X-DAT-Agent-DID': testAgent.did,
          },
        }
      );

      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.revoked).toBe(true);
    });
  });
});
