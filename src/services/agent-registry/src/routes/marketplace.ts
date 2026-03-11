// ============================================================================
// Marketplace Routes — Agent marketplace discovery & profile management
// Phase 3A of Agentic Economy
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticateAPIKey } from '../lib/auth.js';
import { requireScopes, SCOPES } from '@dat/identity-common';
import { DATError, ErrorCodes } from '@dat/identity-common';
import { logger } from '../index.js';

const router = Router();

// ============================================================================
// Validation
// ============================================================================

const SERVICE_NAME_PATTERN = /^[a-z][a-z0-9_]{2,39}$/;
const MAX_CATEGORIES = 10;
const MAX_CATEGORY_LENGTH = 50;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_SERVICES_PER_PROFILE = 20;

const ProfileCreateSchema = z.object({
  agentDid: z.string().min(1),
  displayName: z.string().min(1).max(100),
  description: z.string().min(1).max(MAX_DESCRIPTION_LENGTH),
  categories: z.array(z.string().max(MAX_CATEGORY_LENGTH)).max(MAX_CATEGORIES).default([]),
  credentialTypes: z.array(z.string().max(100)).max(20).default([]),
  availability: z.object({
    timezone: z.string().optional(),
    hoursPerDay: z.number().min(0).max(24).optional(),
    schedule: z.record(z.unknown()).optional(),
  }).optional(),
  slaTerms: z.object({
    maxResponseMs: z.number().positive().optional(),
    successRateGuarantee: z.number().min(0).max(100).optional(),
  }).optional(),
});

const ServiceCreateSchema = z.object({
  agentDid: z.string().min(1),
  serviceName: z.string().regex(SERVICE_NAME_PATTERN, 'Service name must match ^[a-z][a-z0-9_]{2,39}$'),
  displayName: z.string().min(1).max(100),
  description: z.string().min(1).max(MAX_DESCRIPTION_LENGTH),
  priceUsd: z.number().positive().max(1000000),
  pricingModel: z.enum(['per_task', 'per_minute', 'flat']).default('per_task'),
  inputSchema: z.record(z.unknown()).optional(),
  outputSchema: z.record(z.unknown()).optional(),
});

const ServiceUpdateSchema = z.object({
  displayName: z.string().min(1).max(100).optional(),
  description: z.string().min(1).max(MAX_DESCRIPTION_LENGTH).optional(),
  priceUsd: z.number().positive().max(1000000).optional(),
  pricingModel: z.enum(['per_task', 'per_minute', 'flat']).optional(),
  inputSchema: z.record(z.unknown()).optional(),
  outputSchema: z.record(z.unknown()).optional(),
  enabled: z.boolean().optional(),
});

// ============================================================================
// Public Endpoints (no auth)
// ============================================================================

/**
 * GET /api/v1/agents/marketplace
 * Browse the marketplace — paginated, filterable, public
 */
router.get(
  '/',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const {
        service_type,
        category,
        max_price,
        min_trust,
        has_credential,
        sort = 'trust_desc',
        limit: limitStr = '20',
        offset: offsetStr = '0',
      } = req.query;

      const limit = Math.min(Math.max(parseInt(limitStr as string) || 20, 1), 100);
      const offset = Math.max(parseInt(offsetStr as string) || 0, 0);

      // Build where clause
      const where: any = { enabled: true };

      if (category) {
        where.categories = { has: category as string };
      }

      if (has_credential) {
        where.credentialTypes = { has: has_credential as string };
      }

      // Service-level filters need a relation filter
      if (service_type || max_price) {
        where.services = { some: { enabled: true } as any };
        if (service_type) {
          (where.services.some as any).name = service_type as string;
        }
        if (max_price) {
          const maxPriceNum = parseFloat(max_price as string);
          if (!isNaN(maxPriceNum) && maxPriceNum > 0) {
            (where.services.some as any).priceUsd = { lte: maxPriceNum };
          }
        }
      }

      // Query profiles with services
      const [profiles, total] = await Promise.all([
        prisma.marketplaceProfile.findMany({
          where,
          include: {
            services: {
              where: { enabled: true },
              orderBy: { priceUsd: 'asc' },
            },
          },
          take: limit,
          skip: offset,
          orderBy: sort === 'price_asc'
            ? { services: { _count: 'asc' } }
            : sort === 'tasks_desc'
            ? { totalTasks: 'desc' }
            : sort === 'success_rate_desc'
            ? { successRate: 'desc' }
            : { createdAt: 'desc' }, // Default — trust_desc applied at gateway
        }),
        prisma.marketplaceProfile.count({ where }),
      ]);

      // Look up agent names from Agent model
      const agentDids = profiles.map(p => p.agentDid);
      const agents = agentDids.length > 0
        ? await prisma.agent.findMany({
            where: { did: { in: agentDids }, enabled: true, verificationStatus: 'verified' },
            select: { did: true, name: true, description: true, trustScore: true, providerOrgDid: true },
          })
        : [];

      const agentMap = new Map(agents.map(a => [a.did, a]));

      // Filter min_trust if specified (uses agent-registry trust score as approximation)
      const minTrustNum = min_trust ? parseFloat(min_trust as string) : 0;

      const results = profiles
        .map(profile => {
          const agent = agentMap.get(profile.agentDid);
          if (!agent) return null; // Agent not found or not verified/enabled

          const trustScore = parseFloat(String(agent.trustScore)) || 0;
          if (trustScore < minTrustNum) return null;

          return {
            did: profile.agentDid,
            name: agent.name,
            description: profile.description,
            displayName: profile.displayName,
            trustScore,
            categories: profile.categories,
            credentialTypes: profile.credentialTypes,
            services: profile.services.map(s => ({
              id: s.id,
              name: s.name,
              displayName: s.displayName,
              description: s.description,
              priceUsd: parseFloat(String(s.priceUsd)),
              pricingModel: s.pricingModel,
            })),
            availability: profile.availability,
            slaTerms: profile.slaTerms,
            totalTasks: profile.totalTasks,
            successRate: profile.successRate ? parseFloat(String(profile.successRate)) : null,
            avgResponseMs: profile.avgResponseMs,
            verified: true,
            organizationDid: agent.providerOrgDid,
            featured: profile.featured,
          };
        })
        .filter(Boolean);

      // Sort by trust score descending if sort=trust_desc (default)
      if (sort === 'trust_desc') {
        results.sort((a: any, b: any) => (b?.trustScore || 0) - (a?.trustScore || 0));
      }

      res.json({
        success: true,
        data: {
          agents: results,
          total,
          limit,
          offset,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/agents/marketplace/:did
 * Get specific agent's marketplace profile + services
 */
router.get(
  '/:did',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;

      const profile = await prisma.marketplaceProfile.findUnique({
        where: { agentDid: did },
        include: {
          services: {
            where: { enabled: true },
            orderBy: { priceUsd: 'asc' },
          },
        },
      });

      if (!profile || !profile.enabled) {
        throw new DATError(
          ErrorCodes.AGENT_NOT_FOUND,
          'Agent marketplace profile not found',
          404
        );
      }

      // Get agent info
      const agent = await prisma.agent.findUnique({
        where: { did },
        select: { did: true, name: true, description: true, trustScore: true, providerOrgDid: true, verificationStatus: true },
      });

      res.json({
        success: true,
        data: {
          did: profile.agentDid,
          name: agent?.name || 'Unknown Agent',
          displayName: profile.displayName,
          description: profile.description,
          trustScore: agent ? parseFloat(String(agent.trustScore)) : 0,
          verified: agent?.verificationStatus === 'verified',
          organizationDid: agent?.providerOrgDid,
          categories: profile.categories,
          credentialTypes: profile.credentialTypes,
          services: profile.services.map(s => ({
            id: s.id,
            name: s.name,
            displayName: s.displayName,
            description: s.description,
            priceUsd: parseFloat(String(s.priceUsd)),
            pricingModel: s.pricingModel,
            inputSchema: s.inputSchema,
            outputSchema: s.outputSchema,
          })),
          availability: profile.availability,
          slaTerms: profile.slaTerms,
          totalTasks: profile.totalTasks,
          successRate: profile.successRate ? parseFloat(String(profile.successRate)) : null,
          avgResponseMs: profile.avgResponseMs,
          featured: profile.featured,
          createdAt: profile.createdAt,
          updatedAt: profile.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// Authenticated Endpoints (API key + AGENTS_WRITE scope)
// ============================================================================

/**
 * POST /api/v1/agents/marketplace/profile
 * Create or update marketplace profile (upsert by agentDid)
 */
router.post(
  '/profile',
  authenticateAPIKey as any,
  (requireScopes(SCOPES.AGENTS_WRITE) as any),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ProfileCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          `Invalid profile data: ${(parsed as any).error?.issues?.map((i: any) => i.message).join(', ') || 'validation failed'}`,
          400
        );
      }

      const { agentDid, displayName, description, categories, credentialTypes, availability, slaTerms } = parsed.data;

      // Verify agent exists and is verified
      const agent = await prisma.agent.findUnique({
        where: { did: agentDid },
        select: { did: true, verificationStatus: true, enabled: true },
      });

      if (!agent) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Agent not found', 404);
      }

      if (agent.verificationStatus !== 'verified' || !agent.enabled) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Only verified and enabled agents can create marketplace profiles',
          400
        );
      }

      // Upsert profile
      const profile = await prisma.marketplaceProfile.upsert({
        where: { agentDid },
        create: {
          agentDid,
          displayName,
          description,
          categories,
          credentialTypes,
          availability: (availability || undefined) as any,
          slaTerms: (slaTerms || undefined) as any,
        },
        update: {
          displayName,
          description,
          categories,
          credentialTypes,
          availability: (availability || undefined) as any,
          slaTerms: (slaTerms || undefined) as any,
        },
      });

      // Get service count separately
      const serviceCount = await prisma.marketplaceService.count({
        where: { profileId: profile.id },
      });

      logger.info('Marketplace profile upserted', { agentDid, profileId: profile.id });

      res.status(200).json({
        success: true,
        data: {
          profile: {
            id: profile.id,
            agentDid: profile.agentDid,
            displayName: profile.displayName,
          },
          serviceCount,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/agents/marketplace/profile/services
 * Add a service to marketplace profile
 */
router.post(
  '/profile/services',
  authenticateAPIKey as any,
  (requireScopes(SCOPES.AGENTS_WRITE) as any),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ServiceCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          `Invalid service data: ${(parsed as any).error?.issues?.map((i: any) => i.message).join(', ') || 'validation failed'}`,
          400
        );
      }

      const { agentDid, serviceName, displayName, description, priceUsd, pricingModel, inputSchema, outputSchema } = parsed.data;

      // Find profile
      const profile = await prisma.marketplaceProfile.findUnique({
        where: { agentDid },
        include: { services: true },
      });

      if (!profile) {
        throw new DATError(
          ErrorCodes.AGENT_NOT_FOUND,
          'Marketplace profile not found. Create a profile first via POST /profile',
          404
        );
      }

      // Check service limit
      if (profile.services.length >= MAX_SERVICES_PER_PROFILE) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          `Maximum ${MAX_SERVICES_PER_PROFILE} services per profile`,
          400
        );
      }

      // Check for duplicate service name
      const existing = profile.services.find(s => s.name === serviceName);
      if (existing) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          `Service '${serviceName}' already exists. Use PUT to update it.`,
          400
        );
      }

      const service = await prisma.marketplaceService.create({
        data: {
          profileId: profile.id,
          name: serviceName,
          displayName,
          description,
          priceUsd,
          pricingModel,
          inputSchema: (inputSchema || undefined) as any,
          outputSchema: (outputSchema || undefined) as any,
        },
      });

      logger.info('Marketplace service created', { agentDid, serviceName, serviceId: service.id });

      res.status(201).json({
        success: true,
        data: {
          serviceId: service.id,
          name: service.name,
          displayName: service.displayName,
          priceUsd: parseFloat(String(service.priceUsd)),
          pricingModel: service.pricingModel,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PUT /api/v1/agents/marketplace/profile/services/:serviceId
 * Update a marketplace service
 */
router.put(
  '/profile/services/:serviceId',
  authenticateAPIKey as any,
  (requireScopes(SCOPES.AGENTS_WRITE) as any),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { serviceId } = req.params;

      const parsed = ServiceUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          `Invalid update data: ${(parsed as any).error?.issues?.map((i: any) => i.message).join(', ') || 'validation failed'}`,
          400
        );
      }

      // Check service exists
      const existing = await prisma.marketplaceService.findUnique({
        where: { id: serviceId },
        include: { profile: { select: { agentDid: true } } },
      });

      if (!existing) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Service not found', 404);
      }

      const updated = await prisma.marketplaceService.update({
        where: { id: serviceId },
        data: parsed.data as any,
      });

      logger.info('Marketplace service updated', { serviceId, agentDid: existing.profile.agentDid });

      res.json({
        success: true,
        data: {
          serviceId: updated.id,
          name: updated.name,
          displayName: updated.displayName,
          priceUsd: parseFloat(String(updated.priceUsd)),
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * DELETE /api/v1/agents/marketplace/profile/services/:serviceId
 * Remove a marketplace service
 */
router.delete(
  '/profile/services/:serviceId',
  authenticateAPIKey as any,
  (requireScopes(SCOPES.AGENTS_WRITE) as any),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { serviceId } = req.params;

      const existing = await prisma.marketplaceService.findUnique({
        where: { id: serviceId },
        include: { profile: { select: { agentDid: true } } },
      });

      if (!existing) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Service not found', 404);
      }

      await prisma.marketplaceService.delete({ where: { id: serviceId } });

      logger.info('Marketplace service deleted', { serviceId, agentDid: existing.profile.agentDid });

      res.json({ success: true, message: 'Service removed from marketplace' });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * DELETE /api/v1/agents/marketplace/profile
 * Opt-out of marketplace (delete profile + all services via cascade)
 */
router.delete(
  '/profile',
  authenticateAPIKey as any,
  (requireScopes(SCOPES.AGENTS_WRITE) as any),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { agentDid } = req.body;

      if (!agentDid) {
        throw new DATError(ErrorCodes.VALIDATION_ERROR, 'agentDid is required', 400);
      }

      const profile = await prisma.marketplaceProfile.findUnique({
        where: { agentDid },
      });

      if (!profile) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Marketplace profile not found', 404);
      }

      await prisma.marketplaceProfile.delete({ where: { agentDid } });

      logger.info('Marketplace profile deleted (opt-out)', { agentDid });

      res.json({ success: true, message: 'Marketplace profile and all services removed' });
    } catch (error) {
      next(error);
    }
  }
);

export { router as marketplaceRoutes };
