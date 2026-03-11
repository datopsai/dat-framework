// ============================================================================
// Organization Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as organizationService from '../services/organizationService.js';
import { authenticateAPIKey, optionalAuth } from '../lib/auth.js';
import { DATError, ErrorCodes } from '@dat/identity-common';
import { requireScopes, SCOPES } from '@dat/identity-common';

const router = Router();

// ============================================================================
// Authorization Helpers (SECURITY FIX)
// ============================================================================

// DID format validation regex
const DID_PATTERN = /^did:dat:(org|agent):[a-f0-9]{8,}$/;

function validateDIDFormat(did: string): void {
  if (!did || !DID_PATTERN.test(did)) {
    throw new DATError(
      ErrorCodes.VALIDATION_ERROR,
      'Invalid DID format',
      400
    );
  }
}

function requireOrganizationOwnership(req: Request, targetOrgDid: string): void {
  // Ensure the authenticated organization matches the target
  if (req.organizationDid !== targetOrgDid) {
    throw new DATError(
      ErrorCodes.FORBIDDEN,
      'You do not have permission to perform this action on this organization',
      403
    );
  }
}

// ============================================================================
// Validation Schemas
// ============================================================================

const RegisterOrganizationSchema = z.object({
  name: z.string().min(1).max(200),
  contactEmail: z.string().email(),
  website: z.string().url().optional(),
});

const UpdateOrganizationSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  contactEmail: z.string().email().optional(),
  website: z.string().url().optional(),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/v1/organizations
 * Register a new organization
 */
router.post(
  '/',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = RegisterOrganizationSchema.parse(req.body);
      const result = await organizationService.registerOrganization(input as any);

      res.status(201).json({
        success: true,
        data: {
          organization: result.organization,
          apiKey: result.apiKey,
          didDocument: result.didDocument,
          message: 'Organization registered successfully. Save your API key - it will not be shown again!',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/organizations
 * List organizations
 */
router.get(
  '/',
  optionalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await organizationService.listOrganizations({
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
 * GET /api/v1/organizations/:did
 * Get organization by DID
 */
router.get(
  '/:did',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SECURITY FIX: Validate DID format to prevent injection
      validateDIDFormat(req.params.did);

      const org = await organizationService.getOrganizationByDID(req.params.did);

      res.json({
        success: true,
        data: org,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/organizations/:did/stats
 * Get organization statistics
 */
router.get(
  '/:did/stats',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const stats = await organizationService.getOrganizationStats(req.params.did);

      res.json({
        success: true,
        data: stats,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PUT /api/v1/organizations/:did
 * Update organization
 */
router.put(
  '/:did',
  authenticateAPIKey,
  requireScopes(SCOPES.ORGANIZATIONS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SECURITY FIX: Validate DID format
      validateDIDFormat(req.params.did);

      // SECURITY FIX: Verify ownership - only allow updating own organization
      requireOrganizationOwnership(req, req.params.did);

      const input = UpdateOrganizationSchema.parse(req.body);
      const org = await organizationService.updateOrganization(req.params.did, input);

      res.json({
        success: true,
        data: org,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/organizations/:did/rotate-key
 * Rotate organization API key
 */
router.post(
  '/:did/rotate-key',
  authenticateAPIKey,
  requireScopes(SCOPES.ORGANIZATIONS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SECURITY FIX: Validate DID format
      validateDIDFormat(req.params.did);

      // SECURITY FIX: Verify ownership - only allow rotating own API key
      requireOrganizationOwnership(req, req.params.did);

      const result = await organizationService.rotateOrganizationAPIKey(req.params.did);

      res.json({
        success: true,
        data: {
          apiKey: result.apiKey,
          message: 'API key rotated successfully. Save your new API key - it will not be shown again!',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/organizations/:did/verify
 * Verify an organization (admin only)
 */
router.post(
  '/:did/verify',
  authenticateAPIKey,
  requireScopes(SCOPES.ORGANIZATIONS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await organizationService.verifyOrganization(
        req.params.did,
        req.agentDid || 'system'
      );

      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
);

export { router as organizationRoutes };
