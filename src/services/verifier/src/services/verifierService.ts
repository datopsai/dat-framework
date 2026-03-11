// ============================================================================
// Verifier Service - Core business logic for DVN verifier management
// ============================================================================

import { prisma, Prisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import { DATError, DVNErrorCodes } from '@dat/types';
import axios from 'axios';
import { logger } from '../index.js';
import { verifiersActive } from '../middleware/metrics.js';

const ESCROW_SERVICE_URL = process.env.ESCROW_SERVICE_URL || 'http://localhost:3013';

export class VerifierService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Register a new verifier in the DVN
   */
  async registerVerifier(params: {
    did: string;
    name: string;
    description?: string;
    operatorOrgDid: string;
    publicKey: string;
    endpoint: string;
    bondId?: string;
    stakedAmount?: number;
    stakeCurrency?: string;
    specializations?: string[];
    maxConcurrentRounds?: number;
  }) {
    // Check if verifier already exists
    const existing = await this.prisma.verifier.findUnique({
      where: { did: params.did },
    });

    if (existing) {
      throw new DATError(
        DVNErrorCodes.VERIFIER_ALREADY_EXISTS,
        `Verifier already registered with DID: ${params.did}`,
        409
      );
    }

    // Validate bond exists via Escrow service if bondId provided
    if (params.bondId) {
      try {
        const bondResponse = await axios.get(
          `${ESCROW_SERVICE_URL}/api/v1/escrow/bonds/${params.bondId}`
        );
        if (!bondResponse.data.success) {
          throw new DATError(
            DVNErrorCodes.VERIFIER_NOT_ACTIVE,
            `Bond not found: ${params.bondId}`,
            400
          );
        }
      } catch (err) {
        if (err instanceof DATError) throw err;
        logger.warn(`Failed to validate bond ${params.bondId} via Escrow service`, { error: err });
        // Continue registration even if escrow service is unreachable
      }
    }

    const verifier = await this.prisma.verifier.create({
      data: {
        did: params.did,
        name: params.name,
        description: params.description,
        operatorOrgDid: params.operatorOrgDid,
        publicKey: params.publicKey,
        endpoint: params.endpoint,
        bondId: params.bondId,
        stakedAmount: new Prisma.Decimal(params.stakedAmount || 0),
        stakeCurrency: params.stakeCurrency || 'DAT_CREDIT',
        status: 'pending',
        specializations: params.specializations || [],
        maxConcurrentRounds: params.maxConcurrentRounds || 5,
      },
    });

    logger.info(`Verifier registered: ${verifier.did}`, {
      verifierId: verifier.id,
      did: verifier.did,
      operatorOrgDid: verifier.operatorOrgDid,
    });

    return verifier;
  }

  /**
   * Activate a verifier (requires bond confirmation)
   */
  async activateVerifier(did: string) {
    const verifier = await this.prisma.verifier.findUnique({
      where: { did },
    });

    if (!verifier) {
      throw new DATError(
        DVNErrorCodes.VERIFIER_NOT_FOUND,
        `Verifier not found: ${did}`,
        404
      );
    }

    if (verifier.status === 'active') {
      return verifier;
    }

    if (verifier.status === 'deregistered') {
      throw new DATError(
        DVNErrorCodes.VERIFIER_NOT_ACTIVE,
        `Verifier is deregistered and cannot be activated: ${did}`,
        400
      );
    }

    // Verify bond exists and is active via Escrow service
    if (verifier.bondId) {
      try {
        const bondResponse = await axios.get(
          `${ESCROW_SERVICE_URL}/api/v1/escrow/bonds/${verifier.bondId}`
        );
        if (!bondResponse.data.success || bondResponse.data.data.status !== 'active') {
          throw new DATError(
            DVNErrorCodes.VERIFIER_NOT_ACTIVE,
            `Bond is not active for verifier: ${did}`,
            400
          );
        }
      } catch (err) {
        if (err instanceof DATError) throw err;
        logger.warn(`Failed to verify bond for activation of ${did}`, { error: err });
        throw new DATError(
          DVNErrorCodes.VERIFIER_NOT_ACTIVE,
          `Cannot confirm bond status for verifier activation: ${did}`,
          400
        );
      }
    }

    const updated = await this.prisma.verifier.update({
      where: { did },
      data: {
        status: 'active',
        activatedAt: new Date(),
        suspendedAt: null,
        suspendReason: null,
      },
    });

    verifiersActive.inc();
    logger.info(`Verifier activated: ${did}`);

    return updated;
  }

  /**
   * Deregister a verifier from the DVN
   */
  async deregisterVerifier(did: string) {
    const verifier = await this.prisma.verifier.findUnique({
      where: { did },
    });

    if (!verifier) {
      throw new DATError(
        DVNErrorCodes.VERIFIER_NOT_FOUND,
        `Verifier not found: ${did}`,
        404
      );
    }

    if (verifier.status === 'deregistered') {
      return verifier;
    }

    const wasActive = verifier.status === 'active';

    const updated = await this.prisma.verifier.update({
      where: { did },
      data: {
        status: 'deregistered',
      },
    });

    if (wasActive) {
      verifiersActive.dec();
    }

    logger.info(`Verifier deregistered: ${did}`);

    return updated;
  }

  /**
   * Get a verifier by DID
   */
  async getVerifier(did: string) {
    const verifier = await this.prisma.verifier.findUnique({
      where: { did },
    });

    if (!verifier) {
      throw new DATError(
        DVNErrorCodes.VERIFIER_NOT_FOUND,
        `Verifier not found: ${did}`,
        404
      );
    }

    return verifier;
  }

  /**
   * List verifiers with optional filters
   */
  async listVerifiers(params: {
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: Prisma.VerifierWhereInput = {};
    if (params.status) where.status = params.status;

    const [verifiers, total] = await Promise.all([
      this.prisma.verifier.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit || 50,
        skip: params.offset || 0,
      }),
      this.prisma.verifier.count({ where }),
    ]);

    return { verifiers, total };
  }

  /**
   * Recalculate verifier weight based on trustScore and stakedAmount
   */
  async updateWeight(did: string) {
    const verifier = await this.prisma.verifier.findUnique({
      where: { did },
    });

    if (!verifier) {
      throw new DATError(
        DVNErrorCodes.VERIFIER_NOT_FOUND,
        `Verifier not found: ${did}`,
        404
      );
    }

    // Weight formula: (trustScore / 100) * (1 + log2(1 + stakedAmount / 1000))
    const trustFactor = Number(verifier.trustScore) / 100;
    const stakeFactor = 1 + Math.log2(1 + Number(verifier.stakedAmount) / 1000);
    const newWeight = Math.max(0.1, trustFactor * stakeFactor);

    const updated = await this.prisma.verifier.update({
      where: { did },
      data: {
        weight: new Prisma.Decimal(parseFloat(newWeight.toFixed(4))),
      },
    });

    logger.info(`Verifier weight updated: ${did} -> ${newWeight.toFixed(4)}`, {
      did,
      trustScore: Number(verifier.trustScore),
      stakedAmount: Number(verifier.stakedAmount),
      newWeight,
    });

    return updated;
  }
}
