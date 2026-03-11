// ============================================================================
// Verification Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import axios from 'axios';
import { DATError, ErrorCodes } from '@dat/identity-common';
import { authenticateAPIKey } from '../lib/auth.js';
import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';
import { requireScopes, SCOPES } from '@dat/identity-common';

const VERIFIER_SERVICE_URL = process.env.VERIFIER_SERVICE_URL || 'http://localhost:3010';
const ENABLE_DVN = process.env.ENABLE_DVN === 'true';

const router = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const AttestationSchema = z.object({
  type: z.enum(['code_audit', 'security_review', 'compliance_check', 'behavior_analysis', 'identity_verification']),
  issuer: z.string().min(1),
  issuerDid: z.string().optional(),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  certificateUrl: z.string().url().optional(),
  signature: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const RequestVerificationSchema = z.object({
  level: z.enum(['basic', 'standard', 'enhanced', 'maximum']),
  attestations: z.array(AttestationSchema).optional(),
  useDVN: z.boolean().optional(),
  dvnMinVerifiers: z.number().int().min(1).optional(),
});

const ReviewVerificationSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  notes: z.string().optional(),
  level: z.enum(['basic', 'standard', 'enhanced', 'maximum']).optional(),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/v1/verification/agents/:did/request
 * Request verification for an agent
 */
router.post(
  '/agents/:did/request',
  authenticateAPIKey,
  requireScopes(SCOPES.VERIFICATION_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;
      const input = RequestVerificationSchema.parse(req.body);

      // Check agent exists
      const agent = await prisma.agent.findUnique({
        where: { did },
      });

      if (!agent) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Agent not found', 404);
      }

      // Check for pending request
      const existingRequest = await prisma.verificationRequest.findFirst({
        where: {
          agentDid: did,
          status: { in: ['pending', 'in_progress'] },
        },
      });

      if (existingRequest) {
        throw new DATError(
          ErrorCodes.VERIFICATION_PENDING,
          'A verification request is already pending',
          409
        );
      }

      // If DVN is enabled and requested, route through DVN
      if (ENABLE_DVN && input.useDVN) {
        try {
          const dvnResponse = await axios.post(`${VERIFIER_SERVICE_URL}/api/v1/rounds/create`, {
            agentDid: did,
            requestedLevel: input.level,
            requesterDid: req.agentDid || did,
            attestations: input.attestations,
            minVerifiers: input.dvnMinVerifiers,
          });

          const round = dvnResponse.data.data;

          const request = await prisma.verificationRequest.create({
            data: {
              agentDid: did,
              requestedLevel: input.level,
              status: 'in_progress',
              attestations: (input.attestations || []) as any,
              reviewerNotes: `DVN round: ${round.roundId}`,
            },
          });

          logger.info('DVN verification round created', { did, roundId: round.roundId });

          res.status(201).json({
            success: true,
            data: {
              requestId: request.id,
              status: 'in_progress',
              requestedLevel: request.requestedLevel,
              dvnRoundId: round.roundId,
              dvnStatus: round.status,
              message: 'Verification request submitted to DVN for consensus review',
            },
          });
          return;
        } catch (dvnError) {
          logger.warn('DVN verification failed, falling back to standard flow', { did, error: dvnError });
        }
      }

      // Create verification request (standard flow)
      const request = await prisma.verificationRequest.create({
        data: {
          agentDid: did,
          requestedLevel: input.level,
          status: 'pending',
          attestations: (input.attestations || []) as any,
        },
      });

      // Add attestations if provided
      if (input.attestations && input.attestations.length > 0) {
        await prisma.attestation.createMany({
          data: input.attestations.map((att: any) => ({
            agentDid: did,
            type: att.type,
            issuer: att.issuer,
            issuerDid: att.issuerDid,
            issuedAt: new Date(att.issuedAt),
            expiresAt: new Date(att.expiresAt),
            certificateUrl: att.certificateUrl,
            signature: att.signature,
            metadata: att.metadata as any,
          })),
        });
      }

      logger.info('Verification request created', { did, level: input.level });

      res.status(201).json({
        success: true,
        data: {
          requestId: request.id,
          status: request.status,
          requestedLevel: request.requestedLevel,
          message: 'Verification request submitted successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/verification/agents/:did/status
 * Get verification status for an agent
 */
router.get(
  '/agents/:did/status',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;

      const agent = await prisma.agent.findUnique({
        where: { did },
        select: {
          verificationStatus: true,
          verificationLevel: true,
          verifiedAt: true,
          verifiedBy: true,
        },
      });

      if (!agent) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Agent not found', 404);
      }

      const pendingRequest = await prisma.verificationRequest.findFirst({
        where: {
          agentDid: did,
          status: { in: ['pending', 'in_progress'] },
        },
        orderBy: { requestedAt: 'desc' },
      });

      const attestations = await prisma.attestation.findMany({
        where: { agentDid: did },
        orderBy: { issuedAt: 'desc' },
      });

      res.json({
        success: true,
        data: {
          did,
          status: agent.verificationStatus,
          level: agent.verificationLevel,
          verifiedAt: agent.verifiedAt,
          verifiedBy: agent.verifiedBy,
          pendingRequest: pendingRequest ? {
            id: pendingRequest.id,
            requestedLevel: pendingRequest.requestedLevel,
            status: pendingRequest.status,
            requestedAt: pendingRequest.requestedAt,
          } : null,
          attestations: attestations.map((att: any) => ({
            id: att.id,
            type: att.type,
            issuer: att.issuer,
            issuedAt: att.issuedAt,
            expiresAt: att.expiresAt,
            verified: att.verified,
          })),
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/verification/requests/:requestId/review
 * Review a verification request (admin only)
 */
router.post(
  '/requests/:requestId/review',
  authenticateAPIKey,
  requireScopes(SCOPES.VERIFICATION_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { requestId } = req.params;
      const input = ReviewVerificationSchema.parse(req.body);

      const request = await prisma.verificationRequest.findUnique({
        where: { id: requestId },
      });

      if (!request) {
        throw new DATError('REQUEST_NOT_FOUND', 'Verification request not found', 404);
      }

      if (request.status !== 'pending' && request.status !== 'in_progress') {
        throw new DATError(
          'REQUEST_ALREADY_PROCESSED',
          'This request has already been processed',
          400
        );
      }

      const now = new Date();

      // Update request
      await prisma.verificationRequest.update({
        where: { id: requestId },
        data: {
          status: input.status,
          reviewerNotes: input.notes,
          processedAt: now,
          processedBy: req.agentDid,
        },
      });

      // Update agent verification status
      if (input.status === 'approved') {
        await prisma.agent.update({
          where: { did: request.agentDid },
          data: {
            verificationStatus: 'verified',
            verificationLevel: input.level || request.requestedLevel,
            verifiedAt: now,
            verifiedBy: req.agentDid,
          },
        });

        // Mark attestations as verified
        await prisma.attestation.updateMany({
          where: { agentDid: request.agentDid },
          data: { verified: true },
        });
      } else {
        await prisma.agent.update({
          where: { did: request.agentDid },
          data: {
            verificationStatus: 'rejected',
          },
        });
      }

      logger.info('Verification request reviewed', {
        requestId,
        status: input.status,
        reviewer: req.agentDid,
      });

      res.json({
        success: true,
        data: {
          requestId,
          status: input.status,
          agentDid: request.agentDid,
          message: `Verification request ${input.status}`,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/verification/requests
 * List verification requests (admin only)
 */
router.get(
  '/requests',
  authenticateAPIKey,
  requireScopes(SCOPES.VERIFICATION_READ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = req.query.status as string;
      const limit = parseInt(req.query.limit as string) || 50;
      const offset = parseInt(req.query.offset as string) || 0;

      const where: any = {};
      if (status) {
        where.status = status;
      }

      const [requests, total] = await Promise.all([
        prisma.verificationRequest.findMany({
          where,
          take: limit,
          skip: offset,
          orderBy: { requestedAt: 'desc' },
        }),
        prisma.verificationRequest.count({ where }),
      ]);

      res.json({
        success: true,
        data: {
          requests,
          pagination: {
            total,
            limit,
            offset,
            hasMore: offset + requests.length < total,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/verification/agents/:did/attestations
 * Add attestation to an agent
 */
router.post(
  '/agents/:did/attestations',
  authenticateAPIKey,
  requireScopes(SCOPES.VERIFICATION_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;
      const input = AttestationSchema.parse(req.body);

      // Check agent exists
      const agent = await prisma.agent.findUnique({
        where: { did },
      });

      if (!agent) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Agent not found', 404);
      }

      const attestation = await prisma.attestation.create({
        data: {
          agentDid: did,
          type: input.type,
          issuer: input.issuer,
          issuerDid: input.issuerDid,
          issuedAt: new Date(input.issuedAt),
          expiresAt: new Date(input.expiresAt),
          certificateUrl: input.certificateUrl,
          signature: input.signature,
          metadata: input.metadata as any,
        },
      });

      logger.info('Attestation added', { did, type: input.type });

      res.status(201).json({
        success: true,
        data: {
          attestationId: attestation.id,
          type: attestation.type,
          issuer: attestation.issuer,
          message: 'Attestation added successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/verification/agents/:did/verify-direct
 * Direct verification for organization admins (dashboard use)
 * This endpoint allows org admins to verify their own agents without the full workflow
 * No API key required - uses orgDid in body to verify ownership
 */
router.post(
  '/agents/:did/verify-direct',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;
      const { orgDid, level = 'basic', notes } = req.body;

      if (!orgDid) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Organization DID (orgDid) is required',
          400
        );
      }

      // Check agent exists
      const agent = await prisma.agent.findUnique({
        where: { did },
        include: { organization: true },
      });

      if (!agent) {
        throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Agent not found', 404);
      }

      // Verify ownership - agent must belong to the requesting organization
      if (agent.providerOrgDid !== orgDid) {
        throw new DATError(
          'UNAUTHORIZED',
          'You can only verify agents belonging to your organization',
          403
        );
      }

      const now = new Date();

      // Update agent verification status directly
      await prisma.agent.update({
        where: { did },
        data: {
          verificationStatus: 'verified',
          verificationLevel: level,
          verifiedAt: now,
          verifiedBy: orgDid,
        },
      });

      // Create a verification request record for audit trail
      await prisma.verificationRequest.create({
        data: {
          agentDid: did,
          requestedLevel: level,
          status: 'approved',
          reviewerNotes: notes || 'Direct verification via dashboard',
          processedAt: now,
          processedBy: orgDid,
        },
      });

      logger.info('Agent verified directly', { did, orgDid, level });

      res.json({
        success: true,
        data: {
          did,
          verificationStatus: 'verified',
          verificationLevel: level,
          verifiedAt: now,
          verifiedBy: orgDid,
          message: 'Agent verified successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

export { router as verificationRoutes };
