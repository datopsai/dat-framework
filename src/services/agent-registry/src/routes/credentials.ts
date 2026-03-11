// ============================================================================
// DAT Agent Registry Service - Credentials Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import {
  createCredentialSchema,
  updateCredentialSchema,
  rotateCredentialSchema,
  revokeCredentialSchema,
  CredentialType,
  CredentialStatus,
  CredentialResponse,
} from '../types/credentials.js';
import { authenticateAPIKey } from '../lib/auth.js';
import { logger } from '../index.js';
import { emitWebhookEvent } from '../services/webhookEventEmitter.js';
import { WebhookEventType } from '../types/webhooks.js';
import { prisma } from '../lib/prisma.js';
import { requireScopes, SCOPES } from '@dat/identity-common';

const router = Router();

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Generate a new credential value based on type
 */
function generateCredentialValue(type: string): string {
  const randomBytes = crypto.randomBytes(32).toString('hex');

  switch (type) {
    case CredentialType.API_KEY:
      return `dat_${randomBytes}`;
    case CredentialType.WEBHOOK_SECRET:
      return `whsec_${randomBytes}`;
    case CredentialType.OAUTH_CLIENT:
      return `dat_client_${randomBytes}`;
    case CredentialType.JWT_SIGNING_KEY:
      return `dat_jwt_${randomBytes}`;
    default:
      return `dat_cred_${randomBytes}`;
  }
}

/**
 * Hash a credential for storage
 */
function hashCredential(credential: string): string {
  return crypto.createHash('sha256').update(credential).digest('hex');
}

/**
 * Derive a proper 32-byte AES key from the encryption key using HKDF
 */
function deriveEncryptionKey(rawKey: string): Buffer {
  const derived = crypto.hkdfSync('sha256', Buffer.from(rawKey, 'utf8'), Buffer.alloc(0), 'dat-credential-encryption', 32);
  return Buffer.from(derived);
}

/**
 * Encrypt sensitive data
 */
function encryptData(data: string, key?: string): string {
  const encryptionKey = key || process.env.CREDENTIAL_ENCRYPTION_KEY || 'default-key-change-in-production-32b';
  const iv = crypto.randomBytes(16);
  const derivedKey = deriveEncryptionKey(encryptionKey);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);

  let encrypted = cipher.update(data, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag();

  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

/**
 * Format credential for response
 */
function formatCredentialResponse(credential: any, includeSecret = false): CredentialResponse {
  const response: CredentialResponse = {
    id: credential.id,
    type: credential.type,
    name: credential.name,
    description: credential.description,
    scopes: credential.scopes,
    allowedIPs: credential.allowedIPs,
    allowedOrigins: credential.allowedOrigins,
    status: credential.status,
    expiresAt: credential.expiresAt?.toISOString(),
    lastUsedAt: credential.lastUsedAt?.toISOString(),
    createdAt: credential.createdAt.toISOString(),
  };

  return response;
}

// ============================================================================
// Middleware
// ============================================================================

/**
 * Validate agent DID and ensure it belongs to the authenticated organization
 */
async function validateAgentAccess(req: Request, res: Response, next: NextFunction) {
  const { agentDid } = req.params;
  const organizationDid = (req as any).organizationDid;

  if (!agentDid) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_REQUEST', message: 'Agent DID is required' },
    });
  }

  // Verify agent exists and belongs to organization
  const agent = await prisma.agent.findUnique({
    where: { did: agentDid },
  });

  if (!agent) {
    return res.status(404).json({
      success: false,
      error: { code: 'AGENT_NOT_FOUND', message: 'Agent not found' },
    });
  }

  if (agent.providerOrgDid !== organizationDid) {
    return res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Agent does not belong to your organization' },
    });
  }

  (req as any).agent = agent;
  next();
}

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/v1/agents/:agentDid/credentials
 * Create a new credential
 */
router.post(
  '/:agentDid/credentials',
  authenticateAPIKey,
  requireScopes(SCOPES.CREDENTIALS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;
      const organizationDid = (req as any).organizationDid;
      const agent = (req as any).agent;

      // Validate request body
      const validation = createCredentialSchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request body',
            details: (validation as any).error?.errors,
          },
        });
      }

      const input = validation.data;

      // Generate credential value
      const credentialValue = generateCredentialValue(input.type);
      const credentialHash = hashCredential(credentialValue);

      // Encrypt the credential value for storage (optional backup)
      const encryptedData = encryptData(credentialValue);

      // Create credential
      const credential = await prisma.credential.create({
        data: {
          agentDid,
          organizationDid,
          type: input.type,
          name: input.name,
          description: input.description,
          credentialHash,
          encryptedData,
          scopes: input.scopes || [],
          allowedIPs: input.allowedIPs || [],
          allowedOrigins: input.allowedOrigins || [],
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          metadata: input.metadata,
          status: CredentialStatus.ACTIVE,
        },
      });

      logger.info(`Credential created: ${credential.id} for agent ${agentDid}`);

      // Emit webhook event
      emitWebhookEvent(
        agentDid,
        WebhookEventType.CREDENTIAL_CREATED,
        'credential',
        credential.id,
        { credentialId: credential.id, type: input.type, name: input.name }
      ).catch((err) => logger.error('Failed to emit credential.created webhook:', err));

      // Return response with the credential value (only shown once!)
      const response = formatCredentialResponse(credential);
      response.credential = credentialValue; // Only returned on creation

      res.status(201).json({
        success: true,
        data: response,
        message: 'Credential created successfully. Save the credential value - it will not be shown again.',
      });
    } catch (error) {
      logger.error('Error creating credential:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to create credential' },
      });
    }
  }
);

/**
 * GET /api/v1/agents/:agentDid/credentials
 * List all credentials for an agent
 */
router.get(
  '/:agentDid/credentials',
  authenticateAPIKey,
  requireScopes(SCOPES.CREDENTIALS_READ),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;
      const { page = '1', limit = '20', type, status } = req.query;

      const pageNum = parseInt(page as string, 10);
      const limitNum = Math.min(parseInt(limit as string, 10), 100);
      const skip = (pageNum - 1) * limitNum;

      // Build filter
      const where: any = { agentDid };
      if (type) where.type = type;
      if (status) where.status = status;

      // Get credentials
      const [credentials, total] = await Promise.all([
        prisma.credential.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limitNum,
        }),
        prisma.credential.count({ where }),
      ]);

      res.json({
        success: true,
        data: {
          credentials: credentials.map((c) => formatCredentialResponse(c)),
          total,
          page: pageNum,
          limit: limitNum,
        },
      });
    } catch (error) {
      logger.error('Error listing credentials:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to list credentials' },
      });
    }
  }
);

/**
 * GET /api/v1/agents/:agentDid/credentials/:credentialId
 * Get a specific credential
 */
router.get(
  '/:agentDid/credentials/:credentialId',
  authenticateAPIKey,
  requireScopes(SCOPES.CREDENTIALS_READ),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, credentialId } = req.params;

      const credential = await prisma.credential.findFirst({
        where: { id: credentialId, agentDid },
      });

      if (!credential) {
        return res.status(404).json({
          success: false,
          error: { code: 'CREDENTIAL_NOT_FOUND', message: 'Credential not found' },
        });
      }

      res.json({
        success: true,
        data: formatCredentialResponse(credential),
      });
    } catch (error) {
      logger.error('Error getting credential:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to get credential' },
      });
    }
  }
);

/**
 * PUT /api/v1/agents/:agentDid/credentials/:credentialId
 * Update a credential (metadata only, not the credential value)
 */
router.put(
  '/:agentDid/credentials/:credentialId',
  authenticateAPIKey,
  requireScopes(SCOPES.CREDENTIALS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, credentialId } = req.params;

      // Validate request body
      const validation = updateCredentialSchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request body',
            details: (validation as any).error?.errors,
          },
        });
      }

      const input = validation.data;

      // Find credential
      const credential = await prisma.credential.findFirst({
        where: { id: credentialId, agentDid },
      });

      if (!credential) {
        return res.status(404).json({
          success: false,
          error: { code: 'CREDENTIAL_NOT_FOUND', message: 'Credential not found' },
        });
      }

      if (credential.status !== CredentialStatus.ACTIVE) {
        return res.status(400).json({
          success: false,
          error: { code: 'CREDENTIAL_NOT_ACTIVE', message: 'Can only update active credentials' },
        });
      }

      // Update credential
      const updated = await prisma.credential.update({
        where: { id: credentialId },
        data: {
          name: input.name,
          description: input.description,
          scopes: input.scopes,
          allowedIPs: input.allowedIPs,
          allowedOrigins: input.allowedOrigins,
          metadata: input.metadata,
        },
      });

      logger.info(`Credential updated: ${credentialId}`);

      res.json({
        success: true,
        data: formatCredentialResponse(updated),
      });
    } catch (error) {
      logger.error('Error updating credential:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to update credential' },
      });
    }
  }
);

/**
 * POST /api/v1/agents/:agentDid/credentials/:credentialId/rotate
 * Rotate a credential (create new, revoke old)
 */
router.post(
  '/:agentDid/credentials/:credentialId/rotate',
  authenticateAPIKey,
  requireScopes(SCOPES.CREDENTIALS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, credentialId } = req.params;
      const organizationDid = (req as any).organizationDid;

      // Validate request body
      const validation = rotateCredentialSchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request body',
            details: (validation as any).error?.errors,
          },
        });
      }

      const input = validation.data;

      // Find old credential
      const oldCredential = await prisma.credential.findFirst({
        where: { id: credentialId, agentDid },
      });

      if (!oldCredential) {
        return res.status(404).json({
          success: false,
          error: { code: 'CREDENTIAL_NOT_FOUND', message: 'Credential not found' },
        });
      }

      if (oldCredential.status !== CredentialStatus.ACTIVE) {
        return res.status(400).json({
          success: false,
          error: { code: 'CREDENTIAL_NOT_ACTIVE', message: 'Can only rotate active credentials' },
        });
      }

      // Generate new credential
      const newCredentialValue = generateCredentialValue(oldCredential.type);
      const newCredentialHash = hashCredential(newCredentialValue);
      const encryptedData = encryptData(newCredentialValue);

      // Transaction: create new credential and mark old as rotated
      const [newCredential, _] = await prisma.$transaction([
        prisma.credential.create({
          data: {
            agentDid,
            organizationDid,
            type: oldCredential.type,
            name: oldCredential.name,
            description: oldCredential.description,
            credentialHash: newCredentialHash,
            encryptedData,
            scopes: oldCredential.scopes,
            allowedIPs: oldCredential.allowedIPs,
            allowedOrigins: oldCredential.allowedOrigins,
            expiresAt: input.expiresAt ? new Date(input.expiresAt) : oldCredential.expiresAt,
            metadata: oldCredential.metadata,
            status: CredentialStatus.ACTIVE,
            previousId: oldCredential.id,
          },
        }),
        prisma.credential.update({
          where: { id: credentialId },
          data: {
            status: CredentialStatus.ROTATED,
            rotatedAt: new Date(),
            revokeReason: input.reason || 'Rotated',
          },
        }),
      ]);

      logger.info(`Credential rotated: ${credentialId} -> ${newCredential.id}`);

      // Emit webhook event
      emitWebhookEvent(
        agentDid,
        WebhookEventType.CREDENTIAL_ROTATED,
        'credential',
        newCredential.id,
        {
          newCredentialId: newCredential.id,
          oldCredentialId: credentialId,
          type: oldCredential.type,
          reason: input.reason
        }
      ).catch((err) => logger.error('Failed to emit credential.rotated webhook:', err));

      // Return new credential with value
      const response = formatCredentialResponse(newCredential);
      response.credential = newCredentialValue;

      res.json({
        success: true,
        data: {
          newCredential: response,
          oldCredentialId: credentialId,
        },
        message: 'Credential rotated successfully. Save the new credential value - it will not be shown again.',
      });
    } catch (error) {
      logger.error('Error rotating credential:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to rotate credential' },
      });
    }
  }
);

/**
 * DELETE /api/v1/agents/:agentDid/credentials/:credentialId
 * Revoke a credential
 */
router.delete(
  '/:agentDid/credentials/:credentialId',
  authenticateAPIKey,
  requireScopes(SCOPES.CREDENTIALS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, credentialId } = req.params;
      const organizationDid = (req as any).organizationDid;

      // Validate request body
      const validation = revokeCredentialSchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request body',
            details: (validation as any).error?.errors,
          },
        });
      }

      const input = validation.data;

      // Find credential
      const credential = await prisma.credential.findFirst({
        where: { id: credentialId, agentDid },
      });

      if (!credential) {
        return res.status(404).json({
          success: false,
          error: { code: 'CREDENTIAL_NOT_FOUND', message: 'Credential not found' },
        });
      }

      if (credential.status === CredentialStatus.REVOKED) {
        return res.status(400).json({
          success: false,
          error: { code: 'CREDENTIAL_ALREADY_REVOKED', message: 'Credential is already revoked' },
        });
      }

      // Revoke credential
      const revoked = await prisma.credential.update({
        where: { id: credentialId },
        data: {
          status: CredentialStatus.REVOKED,
          revokedAt: new Date(),
          revokedBy: organizationDid,
          revokeReason: input.reason || 'Revoked by user',
        },
      });

      logger.info(`Credential revoked: ${credentialId}`);

      // Emit webhook event
      emitWebhookEvent(
        agentDid,
        WebhookEventType.CREDENTIAL_REVOKED,
        'credential',
        credentialId,
        {
          credentialId,
          type: credential.type,
          reason: input.reason || 'Revoked by user'
        }
      ).catch((err) => logger.error('Failed to emit credential.revoked webhook:', err));

      res.json({
        success: true,
        data: formatCredentialResponse(revoked),
        message: 'Credential revoked successfully',
      });
    } catch (error) {
      logger.error('Error revoking credential:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to revoke credential' },
      });
    }
  }
);

export { router as credentialRoutes };
