// ============================================================================
// Agent Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { timingSafeEqual, createHash } from 'crypto';
import * as agentService from '../services/agentService.js';
import { prisma } from '../lib/prisma.js';
import { authenticateAPIKey, optionalAuth } from '../lib/auth.js';
import { requireScopes, SCOPES } from '@dat/identity-common';
import { DATError, ErrorCodes } from '@dat/identity-common';

const router = Router();

// ============================================================================
// Internal API — SDK key lookup (gateway → agent-registry service-to-service)
// ============================================================================

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

/**
 * GET /api/v1/agents/internal/by-key-hash/:keyHash
 * Internal endpoint for gateway to validate SDK API keys.
 * Auth: X-Admin-Secret header (service-to-service only).
 * Returns agent DID, org DID, permissions, enabled status.
 */
router.get(
  '/internal/by-key-hash/:keyHash',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Verify admin secret (service-to-service auth)
      const secret = req.get('X-Admin-Secret') || '';
      if (!ADMIN_SECRET || !secret) {
        res.status(401).json({ error: 'Unauthorized', message: 'Missing admin secret' });
        return;
      }

      try {
        const secretBuf = Buffer.from(secret, 'utf-8');
        const expectedBuf = Buffer.from(ADMIN_SECRET, 'utf-8');
        if (secretBuf.length !== expectedBuf.length || !timingSafeEqual(secretBuf, expectedBuf)) {
          res.status(401).json({ error: 'Unauthorized', message: 'Invalid admin secret' });
          return;
        }
      } catch {
        res.status(401).json({ error: 'Unauthorized', message: 'Invalid admin secret' });
        return;
      }

      const { keyHash } = req.params;
      if (!keyHash || !/^[0-9a-f]{64}$/.test(keyHash)) {
        res.status(400).json({ error: 'Bad Request', message: 'Invalid key hash format' });
        return;
      }

      // Look up API key by hash, join with agent
      const apiKey = await prisma.agentAPIKey.findUnique({
        where: { keyHash },
        include: {
          agent: {
            select: {
              did: true,
              providerOrgDid: true,
              enabled: true,
              name: true,
            },
          },
        },
      });

      if (!apiKey) {
        res.status(404).json({ error: 'Not Found', message: 'API key not found' });
        return;
      }

      // Check if key is revoked or expired
      if (apiKey.revoked) {
        res.status(403).json({ error: 'Forbidden', message: 'API key has been revoked' });
        return;
      }

      if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
        res.status(403).json({ error: 'Forbidden', message: 'API key has expired' });
        return;
      }

      if (!apiKey.agent.enabled) {
        res.status(403).json({ error: 'Forbidden', message: 'Agent is disabled' });
        return;
      }

      // Update lastUsedAt (fire-and-forget)
      prisma.agentAPIKey.update({
        where: { id: apiKey.id },
        data: { lastUsedAt: new Date() },
      }).catch(() => {});

      res.json({
        success: true,
        data: {
          agentDid: apiKey.agent.did,
          organizationDid: apiKey.agent.providerOrgDid,
          permissions: apiKey.permissions,
          enabled: apiKey.agent.enabled,
          agentName: apiKey.agent.name,
          keyId: apiKey.id,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// Security Helpers (SECURITY FIX)
// ============================================================================

// SSRF Protection: Block internal/private IP addresses
const BLOCKED_IP_PATTERNS = [
  /^127\./,           // localhost
  /^10\./,            // Private class A
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./, // Private class B
  /^192\.168\./,      // Private class C
  /^169\.254\./,      // Link-local
  /^0\./,             // Invalid
  /^localhost$/i,
  /^.*\.local$/i,
  /^.*\.internal$/i,
  /^\[::1\]/,         // IPv6 localhost
  /^\[fe80:/i,        // IPv6 link-local
  /^\[fc/i,           // IPv6 private
  /^\[fd/i,           // IPv6 private
];

const BLOCKED_SCHEMES = ['file:', 'ftp:', 'gopher:', 'data:', 'javascript:'];

function validateEndpointUrl(url: string, fieldName: string): void {
  try {
    const parsed = new URL(url);

    // Check scheme
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new DATError(
        ErrorCodes.VALIDATION_ERROR,
        `${fieldName}: Only HTTP/HTTPS URLs are allowed`,
        400
      );
    }

    // Prefer HTTPS in production
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new DATError(
        ErrorCodes.VALIDATION_ERROR,
        `${fieldName}: HTTPS is required in production`,
        400
      );
    }

    // Check for blocked hosts (SSRF protection)
    // In development mode, allow localhost for testing
    const hostname = parsed.hostname;
    const isDevelopment = process.env.NODE_ENV !== 'production';
    const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

    if (!(isDevelopment && isLocalhost)) {
      for (const pattern of BLOCKED_IP_PATTERNS) {
        if (pattern.test(hostname)) {
          throw new DATError(
            ErrorCodes.VALIDATION_ERROR,
            `${fieldName}: Internal/private addresses are not allowed`,
            400
          );
        }
      }
    }

    // Block common internal service names
    const blockedHostnames = ['kubernetes', 'docker', 'metadata', 'consul', 'vault'];
    if (blockedHostnames.some((h) => hostname.includes(h))) {
      throw new DATError(
        ErrorCodes.VALIDATION_ERROR,
        `${fieldName}: This hostname is not allowed`,
        400
      );
    }

    // Check port (block common internal service ports)
    const blockedPorts = [22, 25, 135, 139, 445, 3306, 5432, 6379, 27017];
    const port = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
    if (blockedPorts.includes(port)) {
      throw new DATError(
        ErrorCodes.VALIDATION_ERROR,
        `${fieldName}: This port is not allowed`,
        400
      );
    }
  } catch (error) {
    if (error instanceof DATError) throw error;
    throw new DATError(
      ErrorCodes.VALIDATION_ERROR,
      `${fieldName}: Invalid URL format`,
      400
    );
  }
}

// DID format validation - supports both formats:
// - did:dat:org:xxx (legacy)
// - did:dat:testnet:org_xxx (current)
// - did:dat:testnet:agent_xxx (current)
const DID_PATTERN = /^did:dat:(testnet:)?(org|agent)[_:][\w-]+$/;

function validateDIDFormat(did: string, fieldName: string = 'DID'): void {
  if (!did || !DID_PATTERN.test(did)) {
    throw new DATError(
      ErrorCodes.VALIDATION_ERROR,
      `${fieldName}: Invalid DID format. Expected format: did:dat:testnet:org_xxx or did:dat:org:xxx`,
      400
    );
  }
}

// ============================================================================
// Validation Schemas
// ============================================================================

const ActionSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500),
  inputSchema: z.record(z.unknown()).optional(),
  outputSchema: z.record(z.unknown()).optional(),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']),
  requiresHumanApproval: z.boolean().optional(),
  spendingLimit: z.object({
    maxAmount: z.number().positive(),
    currency: z.string().length(3),
    period: z.enum(['per_transaction', 'hourly', 'daily', 'weekly', 'monthly']),
  }).optional(),
});

const CapabilitiesSchema = z.object({
  protocols: z.array(z.string()), // Accept any protocol string - validated at business logic level
  actions: z.array(z.union([
    ActionSchema,
    // Also accept simplified action format from frontend
    z.object({
      name: z.string(),
      riskLevel: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      description: z.string().optional(),
    })
  ])),
  dataAccess: z.array(z.union([
    z.string(),
    // Also accept object format with sensitivity level
    z.object({
      name: z.string(),
      sensitivityLevel: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    })
  ])),
  externalServices: z.array(z.string()),
});

const EndpointsSchema = z.object({
  primary: z.string().url(),
  healthCheck: z.string().url().optional(),
  webhook: z.string().url().optional(),
});

const ComplianceSchema = z.object({
  gdpr: z.boolean(),
  ccpa: z.boolean(),
  euAiAct: z.object({
    riskCategory: z.enum(['minimal', 'limited', 'high', 'unacceptable']),
    transparencyCompliant: z.boolean(),
  }).optional(),
}).optional();

const RegisterAgentSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(1000).optional(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  providerOrgDid: z.string().startsWith('did:dat:'),
  capabilities: CapabilitiesSchema,
  endpoints: EndpointsSchema,
  compliance: ComplianceSchema,
});

const UpdateAgentSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
  publicKey: z.string().regex(/^[0-9a-f]{64}$/).optional(), // Ed25519 public key hex
  capabilities: CapabilitiesSchema.optional(),
  endpoints: EndpointsSchema.optional(),
  compliance: ComplianceSchema,
});

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/v1/agents
 * Register a new agent
 */
router.post(
  '/',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = RegisterAgentSchema.parse(req.body);

      // SECURITY FIX: Validate provider organization DID format
      validateDIDFormat(input.providerOrgDid, 'providerOrgDid');

      // SECURITY FIX: Validate all endpoint URLs (SSRF protection)
      if (input.endpoints) {
        validateEndpointUrl(input.endpoints.primary, 'endpoints.primary');
        if (input.endpoints.healthCheck) {
          validateEndpointUrl(input.endpoints.healthCheck, 'endpoints.healthCheck');
        }
        if (input.endpoints.webhook) {
          validateEndpointUrl(input.endpoints.webhook, 'endpoints.webhook');
        }
      }

      const result = await agentService.registerAgent(input as any);

      res.status(201).json({
        success: true,
        data: {
          agentDid: result.agent.did,
          agentCard: result.agentCard,
          apiKey: result.apiKey,
          didDocument: result.didDocument,
          message: 'Agent registered successfully. Save your API key - it will not be shown again!',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/agents
 * List agents (with optional filters)
 * SECURITY: Requires authentication - only returns agents belonging to the authenticated organization
 * For public discovery, use GET /api/v1/agents/:did/card endpoint
 */
router.get(
  '/',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_READ),  // SECURITY FIX: Require authentication
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SECURITY: Always filter by the authenticated organization
      // This prevents organizations from seeing each other's agents
      const orgDid = req.organizationDid;

      if (!orgDid) {
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'Authentication required to list agents',
          401
        );
      }

      const result = await agentService.listAgents({
        orgDid,
        status: req.query.status as string,
        limit: parseInt(req.query.limit as string) || 50,
        offset: parseInt(req.query.offset as string) || 0,
      });

      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/agents/discover
 * Public A2A agent discovery endpoint.
 * Returns all verified, enabled agents with their agent cards and trust scores.
 * No authentication required — this is how agents find each other on the network.
 * Used by the gateway's A2A discovery route for cross-org agent discovery.
 */
router.get(
  '/discover',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(parseInt(req.query.limit as string) || 100, 200);

      const result = await agentService.listAgents({
        status: 'verified',
        limit,
        offset: 0,
      });

      // Filter for enabled agents and return discovery-safe fields only
      const agents = result.agents
        .filter((a: any) => a.enabled)
        .map((a: any) => ({
          did: a.did,
          name: a.name,
          description: a.description,
          verificationStatus: a.verificationStatus,
          trustScore: a.trustScore,
          agentCard: a.agentCard,
          providerOrgDid: a.providerOrgDid,
          createdAt: a.createdAt,
        }));

      res.json({
        success: true,
        data: {
          agents,
          count: agents.length,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/agents/:did
 * Get agent by DID
 */
router.get(
  '/:did',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SECURITY FIX: Validate DID format before database query
      validateDIDFormat(req.params.did, 'agent DID');

      const agent = await agentService.getAgentByDID(req.params.did);

      res.json({
        success: true,
        data: {
          agent: {
            did: agent.did,
            name: agent.name,
            description: agent.description,
            version: agent.version,
            providerOrgDid: agent.providerOrgDid,
            publicKey: agent.publicKey,
            verificationStatus: agent.verificationStatus,
            verificationLevel: agent.verificationLevel,
            trustScore: agent.trustScore,
            enabled: agent.enabled,
            createdAt: agent.createdAt,
            updatedAt: agent.updatedAt,
          },
          agentCard: agent.agentCard,
          attestations: agent.attestations,
          organization: agent.organization,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/agents/public/verified
 * Get list of verified agents (public endpoint for demos and discovery)
 */
router.get(
  '/public/verified',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
      const agents = await agentService.getVerifiedAgents(limit);

      res.json({
        success: true,
        agents: agents.map(agent => ({
          did: agent.did,
          name: agent.name,
          description: agent.description,
          verificationStatus: agent.verificationStatus,
          createdAt: agent.createdAt,
        })),
        count: agents.length,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/agents/:did/card
 * Get agent card (public endpoint for A2A compatibility)
 */
router.get(
  '/:did/card',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SECURITY FIX: Validate DID format
      validateDIDFormat(req.params.did, 'agent DID');

      const agentCard = await agentService.getAgentCard(req.params.did);

      res.json({
        success: true,
        data: agentCard,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PUT /api/v1/agents/:did
 * Update agent (requires authentication)
 */
router.put(
  '/:did',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SECURITY FIX: Validate DID format
      validateDIDFormat(req.params.did, 'agent DID');

      const input = UpdateAgentSchema.parse(req.body);

      // SECURITY FIX: Validate endpoint URLs if provided (SSRF protection)
      if (input.endpoints) {
        if (input.endpoints.primary) {
          validateEndpointUrl(input.endpoints.primary, 'endpoints.primary');
        }
        if (input.endpoints.healthCheck) {
          validateEndpointUrl(input.endpoints.healthCheck, 'endpoints.healthCheck');
        }
        if (input.endpoints.webhook) {
          validateEndpointUrl(input.endpoints.webhook, 'endpoints.webhook');
        }
      }

      const agent = await agentService.updateAgent(req.params.did, input as any);

      res.json({
        success: true,
        data: {
          did: agent.did,
          name: agent.name,
          description: agent.description,
          version: agent.version,
          updatedAt: agent.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/agents/:did/disable
 * Disable an agent
 */
router.post(
  '/:did/disable',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const agent = await agentService.disableAgent(req.params.did);

      res.json({
        success: true,
        data: {
          did: agent.did,
          enabled: agent.enabled,
          message: 'Agent disabled successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/agents/:did/enable
 * Enable an agent
 */
router.post(
  '/:did/enable',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const agent = await agentService.enableAgent(req.params.did);

      res.json({
        success: true,
        data: {
          did: agent.did,
          enabled: agent.enabled,
          message: 'Agent enabled successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/agents/:did/rotate-key
 * Rotate API key
 */
router.post(
  '/:did/rotate-key',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_KEYS_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scopes } = req.body || {};
      const result = await agentService.rotateAPIKey(req.params.did, scopes);

      res.json({
        success: true,
        data: {
          apiKey: result.apiKey,
          permissions: result.permissions,
          message: 'API key rotated successfully. Save your new API key - it will not be shown again!',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/agents/:did/api-keys
 * List API keys (metadata only, no actual keys)
 */
router.get(
  '/:did/api-keys',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_READ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const keys = await agentService.listAPIKeys(req.params.did);

      res.json({
        success: true,
        data: keys,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/agents/:did/api-keys
 * Generate an additional API key with optional scoped permissions
 */
router.post(
  '/:did/api-keys',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_KEYS_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name, scopes } = req.body;

      if (scopes && !Array.isArray(scopes)) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'scopes must be an array of scope strings',
          400
        );
      }

      const result = await agentService.generateAdditionalAPIKey(
        req.params.did,
        name || 'Additional API Key',
        scopes
      );

      res.status(201).json({
        success: true,
        data: {
          apiKey: result.apiKey,
          keyId: result.keyId,
          permissions: result.permissions,
          message: 'API key generated successfully. Save your API key - it will not be shown again!',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * DELETE /api/v1/agents/:did/api-keys/:keyId
 * Revoke an API key
 */
router.delete(
  '/:did/api-keys/:keyId',
  authenticateAPIKey, requireScopes(SCOPES.AGENTS_KEYS_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await agentService.revokeAPIKey(req.params.did, req.params.keyId);

      res.json({
        success: true,
        data: {
          message: 'API key revoked successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

export { router as agentRoutes };
