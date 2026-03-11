// ============================================================================
// Enclave Service
// Manages the enclave measurement allowlist
// ============================================================================

import type { PrismaClient } from '../lib/prisma.js';
import { DATError, TEEErrorCodes } from '@dat/types';
import { teeEnclavesApproved } from '../middleware/metrics.js';
import { logger } from '../index.js';

// ============================================================================
// Types
// ============================================================================

export interface RegisterEnclaveParams {
  mrEnclave: string;
  mrSigner: string;
  name: string;
  description?: string;
  version: string;
  buildHash?: string;
  sourceRepoUrl?: string;
  approvedBy: string;
  minIsvSvn?: number;
  requiredTcbLevel?: string;
}

// ============================================================================
// Service
// ============================================================================

export class EnclaveService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Register a new enclave measurement in the allowlist
   */
  async registerEnclave(params: RegisterEnclaveParams) {
    const {
      mrEnclave,
      mrSigner,
      name,
      description,
      version,
      buildHash,
      sourceRepoUrl,
      approvedBy,
      minIsvSvn = 0,
      requiredTcbLevel = 'up_to_date',
    } = params;

    // Check if already registered
    const existing = await this.prisma.enclaveMeasurement.findUnique({
      where: { mrEnclave },
    });

    if (existing) {
      throw new DATError(
        TEEErrorCodes.TEE_ATTESTATION_INVALID,
        `Enclave measurement already registered: ${mrEnclave}`,
        409,
        { existingId: existing.id, existingName: existing.name }
      );
    }

    const enclave = await this.prisma.enclaveMeasurement.create({
      data: {
        mrEnclave,
        mrSigner,
        name,
        description,
        version,
        buildHash,
        sourceRepoUrl,
        approvedBy,
        minIsvSvn,
        requiredTcbLevel,
      },
    });

    // Update gauge
    await this.updateEnclaveGauge();

    logger.info('Enclave measurement registered', {
      id: enclave.id,
      mrEnclave,
      name,
      version,
      approvedBy,
    });

    return enclave;
  }

  /**
   * Revoke an enclave measurement from the allowlist
   */
  async revokeEnclave(mrEnclave: string, reason: string) {
    const enclave = await this.prisma.enclaveMeasurement.findUnique({
      where: { mrEnclave },
    });

    if (!enclave) {
      throw new DATError(
        TEEErrorCodes.ENCLAVE_NOT_APPROVED,
        `Enclave measurement not found: ${mrEnclave}`,
        404
      );
    }

    if (enclave.status === 'revoked') {
      throw new DATError(
        TEEErrorCodes.TEE_ATTESTATION_INVALID,
        `Enclave already revoked: ${mrEnclave}`,
        400
      );
    }

    const updated = await this.prisma.enclaveMeasurement.update({
      where: { mrEnclave },
      data: {
        status: 'revoked',
        revokedAt: new Date(),
        revokeReason: reason,
      },
    });

    // Invalidate any active attestations using this enclave
    const invalidated = await this.prisma.tEEAttestation.updateMany({
      where: {
        mrEnclave,
        verificationStatus: 'valid',
      },
      data: {
        verificationStatus: 'invalid',
      },
    });

    // Update gauge
    await this.updateEnclaveGauge();

    logger.info('Enclave measurement revoked', {
      mrEnclave,
      reason,
      invalidatedAttestations: invalidated.count,
    });

    return updated;
  }

  /**
   * Check if an enclave measurement is in the allowlist and active
   */
  async isApproved(mrEnclave: string): Promise<boolean> {
    const enclave = await this.prisma.enclaveMeasurement.findUnique({
      where: { mrEnclave },
    });

    if (!enclave) {
      return false;
    }

    return enclave.status === 'active';
  }

  /**
   * List all enclave measurements with optional status filter
   */
  async listEnclaves(status?: string) {
    const where: any = {};
    if (status) {
      where.status = status;
    }

    return this.prisma.enclaveMeasurement.findMany({
      where,
      orderBy: { approvedAt: 'desc' },
    });
  }

  /**
   * Update the Prometheus gauge for approved enclaves
   */
  private async updateEnclaveGauge(): Promise<void> {
    try {
      const count = await this.prisma.enclaveMeasurement.count({
        where: { status: 'active' },
      });
      teeEnclavesApproved.set(count);
    } catch (err) {
      logger.error('Failed to update enclave gauge', { error: (err as Error).message });
    }
  }
}
