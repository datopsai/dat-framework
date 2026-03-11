// ============================================================================
// Credential Service - ZK credential lifecycle management
// ============================================================================

import type { PrismaClient } from '../lib/prisma.js';
import { Prisma } from '../lib/prisma.js';
import { DATError, ZKErrorCodes } from '@dat/types';
import { randomBytes, createHash } from 'crypto';
import axios from 'axios';
import { logger } from '../index.js';
import { zkCredentialsIssuedTotal } from '../middleware/metrics.js';

// Default credential expiry: 30 days
const CREDENTIAL_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

// Identity service URL for agent validation
const IDENTITY_SERVICE_URL = process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001';

export class CredentialService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Issue a new ZK credential to an agent.
   * Validates agent via Identity service, generates Poseidon hash commitment.
   */
  async issueCredential(params: {
    agentDid: string;
    credentialType: string;
    publicInputs: Record<string, unknown>;
    issuedBy: string;
    circuitId?: string;
    circuitVersion?: string;
    expiresInMs?: number;
    metadata?: Record<string, unknown>;
  }) {
    // Validate agent exists via Identity service
    try {
      await axios.get(`${IDENTITY_SERVICE_URL}/api/v1/identity/agents/${params.agentDid}`, {
        timeout: 5000,
      });
    } catch (err: any) {
      if (err.response?.status === 404) {
        throw new DATError(
          ZKErrorCodes.ZK_CREDENTIAL_EXPIRED,
          `Agent not found: ${params.agentDid}`,
          404,
          { agentDid: params.agentDid }
        );
      }
      // If Identity service is unavailable, log warning but continue
      logger.warn(`Identity service validation failed for agent ${params.agentDid}`, {
        error: err.message,
      });
    }

    // Generate Poseidon hash commitment
    // In production this would use circomlibjs Poseidon hash.
    // For now, we use a deterministic hash combining agent DID + credential type + random salt
    const salt = randomBytes(32).toString('hex');
    const commitmentInput = `${params.agentDid}:${params.credentialType}:${JSON.stringify(params.publicInputs)}:${salt}`;
    const commitment = createHash('sha256').update(commitmentInput).digest('hex');

    // Determine circuit ID and version
    const circuitId = params.circuitId || `${params.credentialType}_circuit`;
    const circuitVersion = params.circuitVersion || '1.0.0';

    // Set expiry
    const expiresAt = new Date(Date.now() + (params.expiresInMs || CREDENTIAL_EXPIRY_MS));

    const credential = await this.prisma.zKCredential.create({
      data: {
        agentDid: params.agentDid,
        credentialType: params.credentialType,
        circuitId,
        circuitVersion,
        commitment,
        publicInputs: params.publicInputs as any,
        issuedBy: params.issuedBy,
        expiresAt,
        status: 'active',
        metadata: (params.metadata || {}) as any,
      },
    });

    // Record metrics
    zkCredentialsIssuedTotal.inc({
      credential_type: params.credentialType,
      status: 'issued',
    });

    logger.info(`ZK credential issued: ${credential.id}`, {
      credentialId: credential.id,
      agentDid: params.agentDid,
      credentialType: params.credentialType,
      circuitId,
    });

    return {
      credentialId: credential.id,
      agentDid: credential.agentDid,
      credentialType: credential.credentialType,
      circuitId: credential.circuitId,
      circuitVersion: credential.circuitVersion,
      commitment: credential.commitment,
      publicInputs: credential.publicInputs,
      issuedBy: credential.issuedBy,
      issuedAt: credential.issuedAt,
      expiresAt: credential.expiresAt,
      status: credential.status,
    };
  }

  /**
   * Revoke a ZK credential
   */
  async revokeCredential(params: {
    credentialId: string;
    reason: string;
    revokedBy: string;
  }) {
    const credential = await this.prisma.zKCredential.findUnique({
      where: { id: params.credentialId },
    });

    if (!credential) {
      throw new DATError(
        ZKErrorCodes.ZK_CREDENTIAL_REVOKED,
        `Credential not found: ${params.credentialId}`,
        404
      );
    }

    if (credential.status === 'revoked') {
      throw new DATError(
        ZKErrorCodes.ZK_CREDENTIAL_REVOKED,
        `Credential already revoked: ${params.credentialId}`,
        400,
        { revokedAt: credential.revokedAt }
      );
    }

    const updated = await this.prisma.zKCredential.update({
      where: { id: params.credentialId },
      data: {
        status: 'revoked',
        revokedAt: new Date(),
        revokedBy: params.revokedBy,
        revokeReason: params.reason,
      },
    });

    logger.info(`ZK credential revoked: ${params.credentialId}`, {
      credentialId: params.credentialId,
      reason: params.reason,
      revokedBy: params.revokedBy,
    });

    return {
      credentialId: updated.id,
      status: updated.status,
      revokedAt: updated.revokedAt,
      revokedBy: updated.revokedBy,
      revokeReason: updated.revokeReason,
    };
  }

  /**
   * Get a credential by ID
   */
  async getCredential(credentialId: string) {
    const credential = await this.prisma.zKCredential.findUnique({
      where: { id: credentialId },
      include: {
        proofs: {
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
    });

    if (!credential) {
      throw new DATError(
        ZKErrorCodes.ZK_CREDENTIAL_EXPIRED,
        `Credential not found: ${credentialId}`,
        404
      );
    }

    return credential;
  }

  /**
   * List credentials with optional filters
   */
  async listCredentials(params: {
    agentDid?: string;
    credentialType?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: Prisma.ZKCredentialWhereInput = {};
    if (params.agentDid) where.agentDid = params.agentDid;
    if (params.credentialType) where.credentialType = params.credentialType;
    if (params.status) where.status = params.status;

    const [credentials, total] = await Promise.all([
      this.prisma.zKCredential.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit || 50,
        skip: params.offset || 0,
      }),
      this.prisma.zKCredential.count({ where }),
    ]);

    return { credentials, total };
  }
}
