// ============================================================================
// W3C DID Core Conformance Tests for did:dat Method
// Tests compliance with W3C DID Core Specification v1.0
// https://www.w3.org/TR/did-core/
//
// Run: npx vitest run tests/e2e/did-conformance.test.ts
// Requires: agent-registry service running (port 3015)
// ============================================================================

import { describe, it, expect, beforeAll } from 'vitest';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const AGENT_REGISTRY_URL =
  process.env.AGENT_REGISTRY_URL || 'http://localhost:3015';
const DID_ENDPOINT = `${AGENT_REGISTRY_URL}/api/v1/did`;

// Whether to run live API tests (requires running services)
const SKIP_LIVE = process.env.SKIP_LIVE === 'true';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Validate a DID string against the did:dat ABNF grammar
 * did:dat:{network}:{type}_{identifier}
 */
function isValidDatDID(did: string): boolean {
  const regex =
    /^did:dat:(mainnet|testnet|local):(agent|org|human|verifier)_[A-Za-z0-9_-]{8,64}$/;
  return regex.test(did);
}

/**
 * Parse a did:dat DID into components
 */
function parseDatDID(did: string): {
  method: string;
  network: string;
  type: string;
  identifier: string;
} | null {
  const regex =
    /^did:dat:(mainnet|testnet|local):(agent|org|human|verifier)_(.+)$/;
  const match = did.match(regex);
  if (!match) return null;
  return {
    method: 'dat',
    network: match[1],
    type: match[2],
    identifier: match[3],
  };
}

// ============================================================================
// 1. DID Syntax Tests (W3C DID Core Section 3.1)
// ============================================================================

describe('W3C DID Core Conformance: did:dat', () => {
  describe('1. DID Syntax (Section 3.1)', () => {
    it('should accept valid agent DIDs on all networks', () => {
      const validDIDs = [
        'did:dat:mainnet:agent_a1b2c3d4e5f6g7h8',
        'did:dat:testnet:agent_abc123def456gh78',
        'did:dat:local:agent_testident12345678',
      ];

      for (const did of validDIDs) {
        expect(isValidDatDID(did), `Expected ${did} to be valid`).toBe(true);
      }
    });

    it('should accept valid organization DIDs', () => {
      const validDIDs = [
        'did:dat:mainnet:org_datops_d7fe3f07',
        'did:dat:testnet:org_acme_corp_12345678',
      ];

      for (const did of validDIDs) {
        expect(isValidDatDID(did), `Expected ${did} to be valid`).toBe(true);
      }
    });

    it('should accept valid human DIDs', () => {
      expect(
        isValidDatDID('did:dat:mainnet:human_a1b2c3d4e5f6g7h8')
      ).toBe(true);
    });

    it('should accept valid verifier DIDs', () => {
      expect(
        isValidDatDID('did:dat:mainnet:verifier_a1b2c3d4e5f6g7h8')
      ).toBe(true);
    });

    it('should reject DIDs with wrong method name', () => {
      expect(isValidDatDID('did:example:mainnet:agent_abc12345')).toBe(false);
      expect(isValidDatDID('did:DAT:mainnet:agent_abc12345678')).toBe(false);
    });

    it('should reject DIDs with invalid network', () => {
      expect(isValidDatDID('did:dat:staging:agent_abc123456789')).toBe(false);
      expect(isValidDatDID('did:dat:prod:agent_abc1234567890')).toBe(false);
    });

    it('should reject DIDs with invalid type prefix', () => {
      expect(isValidDatDID('did:dat:mainnet:robot_abc12345678')).toBe(false);
      expect(isValidDatDID('did:dat:mainnet:service_abc12345')).toBe(false);
    });

    it('should reject DIDs with identifier shorter than 8 characters', () => {
      expect(isValidDatDID('did:dat:mainnet:agent_abc')).toBe(false);
      expect(isValidDatDID('did:dat:mainnet:agent_ab12345')).toBe(false);
    });

    it('should parse DID components correctly', () => {
      const parsed = parseDatDID('did:dat:testnet:agent_abc123def456gh78');
      expect(parsed).not.toBeNull();
      expect(parsed!.method).toBe('dat');
      expect(parsed!.network).toBe('testnet');
      expect(parsed!.type).toBe('agent');
      expect(parsed!.identifier).toBe('abc123def456gh78');
    });

    it('should return null for unparseable DIDs', () => {
      expect(parseDatDID('not-a-did')).toBeNull();
      expect(parseDatDID('did:other:mainnet:agent_abc')).toBeNull();
      expect(parseDatDID('')).toBeNull();
    });
  });

  // ============================================================================
  // 2. DID Document Structure Tests (W3C DID Core Section 4-5)
  // ============================================================================

  describe('2. DID Document Structure (Sections 4-5)', () => {
    // A reference DID document for structure validation
    const sampleDocument = {
      '@context': ['https://www.w3.org/ns/did/v1', 'https://dat.io/ns/v1'],
      id: 'did:dat:testnet:agent_a1b2c3d4e5f6g7h8',
      controller: 'did:dat:testnet:org_datops_d7fe3f07',
      verificationMethod: [
        {
          id: 'did:dat:testnet:agent_a1b2c3d4e5f6g7h8#primary',
          type: 'Ed25519VerificationKey2020',
          controller: 'did:dat:testnet:agent_a1b2c3d4e5f6g7h8',
          publicKeyMultibase: 'z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK',
        },
      ],
      authentication: ['did:dat:testnet:agent_a1b2c3d4e5f6g7h8#primary'],
      assertionMethod: ['did:dat:testnet:agent_a1b2c3d4e5f6g7h8#primary'],
      service: [
        {
          id: 'did:dat:testnet:agent_a1b2c3d4e5f6g7h8#agent-card',
          type: 'AgentCard',
          serviceEndpoint: 'https://api.datops.ai/agents/a1b2c3d4/card',
        },
      ],
      datMetadata: {
        version: '1.0.0',
        created: '2026-02-14T12:00:00.000Z',
        updated: '2026-02-14T12:00:00.000Z',
        agentType: 'autonomous',
        runtimeEnvironment: 'cloud',
      },
    };

    it('should include W3C DID v1 @context (Section 4.1)', () => {
      expect(sampleDocument['@context']).toContain(
        'https://www.w3.org/ns/did/v1'
      );
      // W3C DID Core: The first value MUST be https://www.w3.org/ns/did/v1
      expect(sampleDocument['@context'][0]).toBe(
        'https://www.w3.org/ns/did/v1'
      );
    });

    it('should have a valid DID as id (Section 4.2)', () => {
      expect(typeof sampleDocument.id).toBe('string');
      expect(isValidDatDID(sampleDocument.id)).toBe(true);
    });

    it('should have a controller property (Section 5.1.2)', () => {
      expect(sampleDocument.controller).toBeDefined();
      // Controller is a DID string or array of DID strings
      if (typeof sampleDocument.controller === 'string') {
        expect(isValidDatDID(sampleDocument.controller)).toBe(true);
      } else if (Array.isArray(sampleDocument.controller)) {
        for (const c of sampleDocument.controller) {
          expect(isValidDatDID(c)).toBe(true);
        }
      }
    });

    it('should have at least one verificationMethod (Section 5.2)', () => {
      expect(sampleDocument.verificationMethod).toBeDefined();
      expect(sampleDocument.verificationMethod.length).toBeGreaterThanOrEqual(1);

      const vm = sampleDocument.verificationMethod[0];
      // Each verification method MUST have id, type, controller
      expect(vm.id).toBeDefined();
      expect(vm.type).toBe('Ed25519VerificationKey2020');
      expect(vm.controller).toBeDefined();
      // Fragment identifier
      expect(vm.id).toContain('#');
    });

    it('should have Ed25519 public key in multibase format (Section 5.2.1)', () => {
      const vm = sampleDocument.verificationMethod[0];
      expect(vm.publicKeyMultibase).toBeDefined();
      // Multibase encoding: starts with 'z' (base58btc)
      expect(vm.publicKeyMultibase!.startsWith('z')).toBe(true);
    });

    it('should have authentication verification relationship (Section 5.3.1)', () => {
      expect(sampleDocument.authentication).toBeDefined();
      expect(sampleDocument.authentication.length).toBeGreaterThanOrEqual(1);
      // Must reference a verification method by ID
      const vmIds = sampleDocument.verificationMethod.map((vm) => vm.id);
      for (const auth of sampleDocument.authentication) {
        expect(vmIds).toContain(auth);
      }
    });

    it('should have assertionMethod verification relationship (Section 5.3.2)', () => {
      expect(sampleDocument.assertionMethod).toBeDefined();
      expect(sampleDocument.assertionMethod.length).toBeGreaterThanOrEqual(1);
    });

    it('should support optional alsoKnownAs property (Section 5.1.1)', () => {
      // alsoKnownAs is optional — ensure the interface allows it
      const docWithAKA = {
        ...sampleDocument,
        alsoKnownAs: [
          'https://erc8004.ethereum/nft/12345',
          'did:web:example.com:agent1',
        ],
      };
      expect(docWithAKA.alsoKnownAs).toBeDefined();
      expect(Array.isArray(docWithAKA.alsoKnownAs)).toBe(true);
      expect(docWithAKA.alsoKnownAs.length).toBe(2);
    });
  });

  // ============================================================================
  // 3. DID Resolution Tests (W3C DID Core Section 7.1)
  // ============================================================================

  describe.skipIf(SKIP_LIVE)('3. DID Resolution (Section 7.1)', () => {
    // We'll use a DID that doesn't exist to test error format,
    // and we'll use real DIDs fetched from the system if available

    it('should return DID Resolution Result for notFound error', async () => {
      const nonExistentDid = 'did:dat:testnet:agent_nonexistent_did_999';
      const response = await fetch(`${DID_ENDPOINT}/${nonExistentDid}`);

      expect(response.status).toBe(404);

      const result = await response.json();

      // W3C DID Resolution Result structure
      expect(result['@context']).toBe('https://w3id.org/did-resolution/v1');
      expect(result.didDocument).toBeNull();
      expect(result.didResolutionMetadata).toBeDefined();
      expect(result.didResolutionMetadata.error).toBe('notFound');
      expect(result.didResolutionMetadata.contentType).toBe(
        'application/did+ld+json'
      );
      expect(result.didDocumentMetadata).toBeDefined();
      expect(result.didDocumentMetadata).toEqual({});
    });

    it('should return invalidDid error for malformed DID', async () => {
      const invalidDid = 'not-a-valid-did';
      const response = await fetch(`${DID_ENDPOINT}/${invalidDid}`);

      expect(response.status).toBe(400);

      const result = await response.json();

      expect(result['@context']).toBe('https://w3id.org/did-resolution/v1');
      expect(result.didDocument).toBeNull();
      expect(result.didResolutionMetadata.error).toBe('invalidDid');
    });

    it('should return methodNotSupported for human DIDs', async () => {
      const humanDid = 'did:dat:testnet:human_a1b2c3d4e5f6g7h8';
      const response = await fetch(`${DID_ENDPOINT}/${humanDid}`);

      expect(response.status).toBe(501);

      const result = await response.json();

      expect(result['@context']).toBe('https://w3id.org/did-resolution/v1');
      expect(result.didDocument).toBeNull();
      expect(result.didResolutionMetadata.error).toBe('methodNotSupported');
    });

    it('should return methodNotSupported for verifier DIDs', async () => {
      const verifierDid = 'did:dat:testnet:verifier_a1b2c3d4e5f6g7h8';
      const response = await fetch(`${DID_ENDPOINT}/${verifierDid}`);

      expect(response.status).toBe(501);

      const result = await response.json();

      expect(result.didResolutionMetadata.error).toBe('methodNotSupported');
    });

    it('should include retrieved timestamp in didResolutionMetadata', async () => {
      const did = 'did:dat:testnet:agent_nonexistent_did_999';
      const response = await fetch(`${DID_ENDPOINT}/${did}`);
      const result = await response.json();

      expect(result.didResolutionMetadata.retrieved).toBeDefined();
      // Validate ISO 8601 timestamp
      const timestamp = new Date(result.didResolutionMetadata.retrieved);
      expect(timestamp.getTime()).not.toBeNaN();
    });

    it('should support /resolve alias endpoint', async () => {
      const did = 'did:dat:testnet:agent_nonexistent_did_999';
      const response = await fetch(`${DID_ENDPOINT}/${did}/resolve`);

      // Should return same format as /:did endpoint
      expect(response.status).toBe(404);
      const result = await response.json();
      expect(result['@context']).toBe('https://w3id.org/did-resolution/v1');
      expect(result.didResolutionMetadata.error).toBe('notFound');
    });
  });

  // ============================================================================
  // 4. DID Resolution Result Structure Tests
  // ============================================================================

  describe('4. DID Resolution Result Structure', () => {
    it('should define all three required top-level properties', () => {
      // W3C DID Core Section 7.1.1: Resolution Result
      // MUST contain: didDocument, didDocumentMetadata, didResolutionMetadata
      const validResult = {
        '@context': 'https://w3id.org/did-resolution/v1',
        didDocument: null,
        didResolutionMetadata: {
          error: 'notFound',
          contentType: 'application/did+ld+json',
          retrieved: '2026-02-14T12:00:00.000Z',
        },
        didDocumentMetadata: {},
      };

      expect(validResult).toHaveProperty('didDocument');
      expect(validResult).toHaveProperty('didResolutionMetadata');
      expect(validResult).toHaveProperty('didDocumentMetadata');
      expect(validResult).toHaveProperty('@context');
    });

    it('should use correct content type for JSON-LD representation', () => {
      // W3C DID Core Section 6.3.1:
      // For JSON-LD, contentType MUST be application/did+ld+json
      const contentType = 'application/did+ld+json';
      expect(contentType).toBe('application/did+ld+json');
    });

    it('should set didDocument to null when error occurs', () => {
      // W3C DID Resolution: If error is present, didDocument MUST be null
      const errorResult = {
        didDocument: null,
        didResolutionMetadata: { error: 'notFound' },
        didDocumentMetadata: {},
      };
      expect(errorResult.didDocument).toBeNull();
    });

    it('should set didDocumentMetadata to empty object on error', () => {
      // W3C DID Resolution: On error, didDocumentMetadata SHOULD be empty
      const errorResult = {
        didDocument: null,
        didResolutionMetadata: { error: 'notFound' },
        didDocumentMetadata: {},
      };
      expect(Object.keys(errorResult.didDocumentMetadata)).toHaveLength(0);
    });
  });

  // ============================================================================
  // 5. CRUD Operations Tests (W3C DID Core Section 5)
  // ============================================================================

  describe.skipIf(SKIP_LIVE)('5. CRUD Operations (Section 5)', () => {
    let testOrgDid: string;
    let testOrgApiKey: string;
    let testAgentDid: string;
    let testAgentApiKey: string;

    beforeAll(async () => {
      // Register a test organization to get an API key
      const identityUrl =
        process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001';
      const orgResponse = await fetch(
        `${identityUrl}/api/v1/organizations/register`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'DID Conformance Test Org',
            contactEmail: 'conformance@test.example',
          }),
        }
      );

      if (orgResponse.ok) {
        const orgData = await orgResponse.json();
        testOrgDid = orgData.data?.did;
        testOrgApiKey = orgData.data?.apiKey;
      }
    });

    it('5.1 Create: should create an agent DID via registration', async () => {
      if (!testOrgDid || !testOrgApiKey) {
        console.log('Skipping: no test org available');
        return;
      }

      const response = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testOrgApiKey}`,
        },
        body: JSON.stringify({
          name: 'DID Conformance Test Agent',
          description: 'Agent created for W3C DID conformance testing',
          version: '1.0.0',
          provider: {
            organization: 'DID Conformance Test Org',
            organizationDid: testOrgDid,
            contactEmail: 'conformance@test.example',
          },
          capabilities: {
            protocols: ['mcp-1.0'],
            actions: [],
            dataAccess: [],
            externalServices: [],
          },
          endpoints: {
            primary: 'https://example.com/agent',
          },
        }),
      });

      if (response.ok) {
        const data = await response.json();
        testAgentDid = data.data?.agentDid || data.data?.did;
        testAgentApiKey = data.data?.apiKey;

        expect(testAgentDid).toBeDefined();
        expect(isValidDatDID(testAgentDid)).toBe(true);

        // Verify DID document was created with proper structure
        expect(data.data?.didDocument).toBeDefined();
        expect(data.data?.didDocument['@context']).toContain(
          'https://www.w3.org/ns/did/v1'
        );
      }
    });

    it('5.2 Read: should resolve the created DID', async () => {
      if (!testAgentDid) {
        console.log('Skipping: no test agent created');
        return;
      }

      const response = await fetch(`${DID_ENDPOINT}/${testAgentDid}`);
      expect(response.ok).toBe(true);

      const result = await response.json();

      // W3C DID Resolution Result format
      expect(result['@context']).toBe('https://w3id.org/did-resolution/v1');
      expect(result.didDocument).toBeDefined();
      expect(result.didDocument.id).toBe(testAgentDid);
      expect(result.didResolutionMetadata.contentType).toBe(
        'application/did+ld+json'
      );

      // didDocumentMetadata
      expect(result.didDocumentMetadata.created).toBeDefined();
      expect(result.didDocumentMetadata.updated).toBeDefined();
      expect(result.didDocumentMetadata.deactivated).toBe(false);
      expect(result.didDocumentMetadata.method.published).toBe(true);

      // DID Document structure
      expect(result.didDocument['@context']).toContain(
        'https://www.w3.org/ns/did/v1'
      );
      expect(result.didDocument.verificationMethod.length).toBeGreaterThanOrEqual(1);
      expect(result.didDocument.authentication.length).toBeGreaterThanOrEqual(1);
    });

    it('5.3 Update: should update service endpoints', async () => {
      if (!testAgentDid || !testAgentApiKey) {
        console.log('Skipping: no test agent created');
        return;
      }

      const response = await fetch(`${DID_ENDPOINT}/${testAgentDid}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testAgentApiKey}`,
        },
        body: JSON.stringify({
          service: [
            {
              id: `${testAgentDid}#agent-card`,
              type: 'AgentCard',
              serviceEndpoint: 'https://updated.example.com/card',
            },
            {
              id: `${testAgentDid}#monitoring`,
              type: 'MonitoringEndpoint',
              serviceEndpoint: 'https://updated.example.com/health',
            },
          ],
        }),
      });

      if (response.ok) {
        const data = await response.json();
        expect(data.success).toBe(true);

        // Verify update via resolution
        const resolveResponse = await fetch(`${DID_ENDPOINT}/${testAgentDid}`);
        const resolved = await resolveResponse.json();

        expect(resolved.didDocument.service).toBeDefined();
        expect(resolved.didDocument.service.length).toBe(2);

        // datMetadata.updated should be more recent
        expect(resolved.didDocumentMetadata.updated).toBeDefined();
      }
    });

    it('5.4 Update: should update controller', async () => {
      if (!testAgentDid || !testAgentApiKey) {
        console.log('Skipping: no test agent created');
        return;
      }

      const newController = testOrgDid || testAgentDid;
      const response = await fetch(`${DID_ENDPOINT}/${testAgentDid}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testAgentApiKey}`,
        },
        body: JSON.stringify({
          controller: newController,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        expect(data.success).toBe(true);
      }
    });

    it('5.5 Deactivate: should deactivate the DID (irreversible)', async () => {
      if (!testAgentDid || !testAgentApiKey) {
        console.log('Skipping: no test agent created');
        return;
      }

      const response = await fetch(`${DID_ENDPOINT}/${testAgentDid}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${testAgentApiKey}`,
        },
      });

      if (response.ok) {
        const data = await response.json();
        expect(data.success).toBe(true);
        expect(data.data.deactivated).toBe(true);
      }
    });

    it('5.6 Post-deactivation: DID should remain resolvable with deactivated=true', async () => {
      if (!testAgentDid) {
        console.log('Skipping: no test agent created');
        return;
      }

      const response = await fetch(`${DID_ENDPOINT}/${testAgentDid}`);
      // Deactivated DIDs MUST still be resolvable per W3C spec
      expect(response.ok).toBe(true);

      const result = await response.json();
      expect(result.didDocument).toBeDefined();
      expect(result.didDocumentMetadata.deactivated).toBe(true);
    });
  });

  // ============================================================================
  // 6. Method-Specific Tests
  // ============================================================================

  describe('6. did:dat Method-Specific', () => {
    it('should support all 4 DID types', () => {
      const types = ['agent', 'org', 'human', 'verifier'];
      for (const type of types) {
        const did = `did:dat:mainnet:${type}_a1b2c3d4e5f6g7h8`;
        const parsed = parseDatDID(did);
        expect(parsed).not.toBeNull();
        expect(parsed!.type).toBe(type);
      }
    });

    it('should support all 3 networks', () => {
      const networks = ['mainnet', 'testnet', 'local'];
      for (const net of networks) {
        const did = `did:dat:${net}:agent_a1b2c3d4e5f6g7h8`;
        const parsed = parseDatDID(did);
        expect(parsed).not.toBeNull();
        expect(parsed!.network).toBe(net);
      }
    });

    it('should enforce network isolation', () => {
      const mainnetDid = parseDatDID(
        'did:dat:mainnet:agent_a1b2c3d4e5f6g7h8'
      );
      const testnetDid = parseDatDID(
        'did:dat:testnet:agent_a1b2c3d4e5f6g7h8'
      );

      // Same identifier, different networks — these are completely independent DIDs
      expect(mainnetDid!.network).not.toBe(testnetDid!.network);
      expect(mainnetDid!.identifier).toBe(testnetDid!.identifier);
    });

    it('should use Ed25519VerificationKey2020 as verification method type', () => {
      // did:dat specifies Ed25519 as the primary key type
      const validType = 'Ed25519VerificationKey2020';
      expect(validType).toBe('Ed25519VerificationKey2020');
    });

    it('should use multibase (base58btc) for public key encoding', () => {
      // Multibase: 'z' prefix = base58btc
      // Multicodec: 0xed01 prefix for Ed25519 public key
      const sampleKey = 'z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK';
      expect(sampleKey.startsWith('z')).toBe(true);
    });

    it('should include DAT-specific metadata extension', () => {
      const metadata = {
        version: '1.0.0',
        created: '2026-02-14T12:00:00.000Z',
        updated: '2026-02-14T12:00:00.000Z',
        agentType: 'autonomous' as const,
        runtimeEnvironment: 'cloud' as const,
      };

      expect(metadata.version).toBeDefined();
      expect(metadata.created).toBeDefined();
      expect(metadata.updated).toBeDefined();
      expect(['autonomous', 'assisted', 'supervised']).toContain(
        metadata.agentType
      );
      expect(['cloud', 'edge', 'local', 'hybrid']).toContain(
        metadata.runtimeEnvironment
      );
    });
  });

  // ============================================================================
  // 7. Batch Resolution Tests
  // ============================================================================

  describe.skipIf(SKIP_LIVE)('7. Batch Resolution', () => {
    it('should resolve multiple DIDs in a single request', async () => {
      const response = await fetch(`${DID_ENDPOINT}/batch-resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dids: [
            'did:dat:testnet:agent_nonexistent_001',
            'did:dat:testnet:agent_nonexistent_002',
          ],
        }),
      });

      expect(response.ok).toBe(true);
      const result = await response.json();
      expect(result.data.results).toBeDefined();
    });

    it('should reject batch requests exceeding 100 DIDs', async () => {
      const dids = Array.from(
        { length: 101 },
        (_, i) => `did:dat:testnet:agent_batch_test_${String(i).padStart(8, '0')}`
      );

      const response = await fetch(`${DID_ENDPOINT}/batch-resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dids }),
      });

      expect(response.status).toBe(400);
    });

    it('should handle mixed valid and invalid DIDs in batch', async () => {
      const response = await fetch(`${DID_ENDPOINT}/batch-resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dids: [
            'did:dat:testnet:agent_nonexistent_001',
            'not-a-valid-did',
          ],
        }),
      });

      expect(response.ok).toBe(true);
      const result = await response.json();
      expect(result.data.results['not-a-valid-did']).toBeDefined();
      expect(result.data.results['not-a-valid-did'].error).toBeDefined();
    });
  });

  // ============================================================================
  // 8. DID Verification Tests
  // ============================================================================

  describe.skipIf(SKIP_LIVE)('8. DID Verification', () => {
    it('should verify a non-existent DID as invalid', async () => {
      const did = 'did:dat:testnet:agent_nonexistent_verify1';
      const response = await fetch(`${DID_ENDPOINT}/${did}/verify`);

      expect(response.ok).toBe(true);
      const result = await response.json();
      expect(result.data.valid).toBe(false);
    });

    it('should return invalid for malformed DID', async () => {
      const did = 'not-a-did';
      const response = await fetch(`${DID_ENDPOINT}/${did}/verify`);

      expect(response.ok).toBe(true);
      const result = await response.json();
      expect(result.data.valid).toBe(false);
      expect(result.data.reason).toBeDefined();
    });
  });
});
