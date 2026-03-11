// ============================================================================
// TEE Attestation Service
// Core logic for submitting, verifying, and managing TEE attestations
// ============================================================================

import { DATError, TEEErrorCodes } from '@dat/types';
import { hashQuote } from '@dat/crypto';
import { Prisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import { TEEProvider, TEEQuoteVerificationResult } from '../providers/teeProvider.js';
import { EnclaveService } from './enclaveService.js';
import { teeAttestationsTotal, teeVerificationDuration } from '../middleware/metrics.js';
import { logger } from '../index.js';

// ============================================================================
// Types
// ============================================================================

export interface SubmitAttestationParams {
  agentDid: string;
  platform: string;
  rawQuote: Buffer;
  enclaveInfo?: {
    platformVersion?: string;
    identityAttestationId?: string;
    metadata?: Record<string, unknown>;
  };
}

export interface ListAttestationsQuery {
  agentDid?: string;
  platform?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

// ============================================================================
// Service
// ============================================================================

export class AttestationService {
  private providers: Map<string, TEEProvider> = new Map();

  constructor(
    private prisma: PrismaClient,
    private enclaveService: EnclaveService
  ) {}

  /**
   * Register a TEE platform provider
   */
  registerProvider(provider: TEEProvider): void {
    this.providers.set(provider.platform, provider);
    logger.info(`Registered TEE provider: ${provider.platform}`);
  }

  /**
   * Get provider for a platform, ensuring it's enabled
   */
  private async getProvider(platform: string): Promise<TEEProvider> {
    const provider = this.providers.get(platform);
    if (!provider) {
      throw new DATError(
        TEEErrorCodes.TEE_PLATFORM_NOT_SUPPORTED,
        `TEE platform not supported: ${platform}`,
        400
      );
    }

    // Check if platform is enabled in config
    const config = await this.prisma.tEEProviderConfig.findUnique({
      where: { platform },
    });

    if (config && !config.enabled) {
      throw new DATError(
        TEEErrorCodes.TEE_PLATFORM_NOT_SUPPORTED,
        `TEE platform is disabled: ${platform}`,
        400
      );
    }

    return provider;
  }

  /**
   * Submit a new TEE attestation
   * Verifies the quote, checks enclave allowlist, stores attestation, sets expiry
   */
  async submitAttestation(params: SubmitAttestationParams) {
    const { agentDid, platform, rawQuote, enclaveInfo } = params;

    // Get provider for platform
    const provider = await this.getProvider(platform);

    // Hash the raw quote for deduplication
    const quoteHash = hashQuote(new Uint8Array(rawQuote));

    // Check for duplicate quote
    const existingAttestation = await this.prisma.tEEAttestation.findUnique({
      where: { quoteHash },
    });

    if (existingAttestation) {
      throw new DATError(
        TEEErrorCodes.TEE_ATTESTATION_INVALID,
        'Duplicate attestation quote: this quote has already been submitted',
        409,
        { existingId: existingAttestation.id }
      );
    }

    // Verify the quote via the platform provider
    const verificationStart = process.hrtime.bigint();
    let verificationResult: TEEQuoteVerificationResult;

    try {
      verificationResult = await provider.verifyQuote(rawQuote);
    } catch (err) {
      teeAttestationsTotal.inc({ platform, status: 'invalid' });
      throw err;
    }

    const verificationDuration = Number(process.hrtime.bigint() - verificationStart) / 1e9;
    teeVerificationDuration.observe({ platform }, verificationDuration);

    if (!verificationResult.valid) {
      teeAttestationsTotal.inc({ platform, status: 'invalid' });
      throw new DATError(
        TEEErrorCodes.TEE_ATTESTATION_INVALID,
        'TEE quote verification failed: signature invalid',
        400,
        { details: verificationResult.details }
      );
    }

    // Check enclave against allowlist
    const isApproved = await this.enclaveService.isApproved(verificationResult.mrEnclave);
    if (!isApproved) {
      teeAttestationsTotal.inc({ platform, status: 'invalid' });
      throw new DATError(
        TEEErrorCodes.ENCLAVE_NOT_APPROVED,
        `Enclave measurement not in allowlist: ${verificationResult.mrEnclave}`,
        403,
        { mrEnclave: verificationResult.mrEnclave }
      );
    }

    // Check minimum ISV SVN against enclave requirements
    const enclaveMeasurement = await this.prisma.enclaveMeasurement.findUnique({
      where: { mrEnclave: verificationResult.mrEnclave },
    });

    if (enclaveMeasurement) {
      if (verificationResult.isvSvn < enclaveMeasurement.minIsvSvn) {
        teeAttestationsTotal.inc({ platform, status: 'invalid' });
        throw new DATError(
          TEEErrorCodes.TCB_LEVEL_INSUFFICIENT,
          `ISV SVN ${verificationResult.isvSvn} below minimum required ${enclaveMeasurement.minIsvSvn}`,
          400
        );
      }
    }

    // Get attestation interval from provider config
    const providerConfig = await this.prisma.tEEProviderConfig.findUnique({
      where: { platform },
    });

    const intervalHours = providerConfig?.attestationIntervalHours || 24;
    const maxAgeHours = providerConfig?.maxAttestationAgeHours || 168;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + maxAgeHours * 60 * 60 * 1000);
    const nextAttestationDue = new Date(now.getTime() + intervalHours * 60 * 60 * 1000);

    // Store the attestation
    const attestation = await this.prisma.tEEAttestation.create({
      data: {
        agentDid,
        platform,
        platformVersion: enclaveInfo?.platformVersion,
        quoteHash,
        mrEnclave: verificationResult.mrEnclave,
        mrSigner: verificationResult.mrSigner,
        isvProdId: verificationResult.isvProdId,
        isvSvn: verificationResult.isvSvn,
        tcbLevel: verificationResult.tcbLevel,
        advisoryIds: verificationResult.advisoryIds,
        verificationStatus: 'valid',
        verifiedAt: now,
        verificationDetails: verificationResult.details as Prisma.InputJsonValue,
        attestedAt: now,
        expiresAt,
        nextAttestationDue,
        identityAttestationId: enclaveInfo?.identityAttestationId,
        metadata: (enclaveInfo?.metadata || undefined) as Prisma.InputJsonValue | undefined,
      },
    });

    teeAttestationsTotal.inc({ platform, status: 'valid' });

    logger.info('TEE attestation submitted successfully', {
      attestationId: attestation.id,
      agentDid,
      platform,
      mrEnclave: verificationResult.mrEnclave,
      tcbLevel: verificationResult.tcbLevel,
      expiresAt: expiresAt.toISOString(),
    });

    return attestation;
  }

  /**
   * Get a specific attestation by ID
   */
  async getAttestation(attestationId: string) {
    const attestation = await this.prisma.tEEAttestation.findUnique({
      where: { id: attestationId },
    });

    if (!attestation) {
      throw new DATError(
        TEEErrorCodes.TEE_ATTESTATION_INVALID,
        `Attestation not found: ${attestationId}`,
        404
      );
    }

    return attestation;
  }

  /**
   * List attestations with optional filters
   */
  async listAttestations(query: ListAttestationsQuery) {
    const { agentDid, platform, status, limit = 50, offset = 0 } = query;

    const where: any = {};
    if (agentDid) where.agentDid = agentDid;
    if (platform) where.platform = platform;
    if (status) where.verificationStatus = status;

    const [attestations, total] = await Promise.all([
      this.prisma.tEEAttestation.findMany({
        where,
        orderBy: { attestedAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.tEEAttestation.count({ where }),
    ]);

    return { attestations, total };
  }

  /**
   * Refresh an existing attestation with a new quote
   * Re-verifies and updates expiry
   */
  async refreshAttestation(attestationId: string, rawQuote: Buffer) {
    const existing = await this.getAttestation(attestationId);

    const provider = await this.getProvider(existing.platform);

    // Hash the new quote
    const quoteHash = hashQuote(new Uint8Array(rawQuote));

    // Verify the new quote
    const verificationStart = process.hrtime.bigint();
    const verificationResult = await provider.verifyQuote(rawQuote);
    const verificationDuration = Number(process.hrtime.bigint() - verificationStart) / 1e9;
    teeVerificationDuration.observe({ platform: existing.platform }, verificationDuration);

    if (!verificationResult.valid) {
      teeAttestationsTotal.inc({ platform: existing.platform, status: 'invalid' });
      throw new DATError(
        TEEErrorCodes.TEE_ATTESTATION_INVALID,
        'Refresh quote verification failed: signature invalid',
        400
      );
    }

    // Ensure MRENCLAVE matches the original attestation
    if (verificationResult.mrEnclave !== existing.mrEnclave) {
      throw new DATError(
        TEEErrorCodes.TEE_ATTESTATION_INVALID,
        'Refresh quote MRENCLAVE does not match original attestation',
        400,
        {
          expected: existing.mrEnclave,
          received: verificationResult.mrEnclave,
        }
      );
    }

    // Get provider config for interval
    const providerConfig = await this.prisma.tEEProviderConfig.findUnique({
      where: { platform: existing.platform },
    });

    const intervalHours = providerConfig?.attestationIntervalHours || 24;
    const maxAgeHours = providerConfig?.maxAttestationAgeHours || 168;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + maxAgeHours * 60 * 60 * 1000);
    const nextAttestationDue = new Date(now.getTime() + intervalHours * 60 * 60 * 1000);

    // Update the attestation
    const updated = await this.prisma.tEEAttestation.update({
      where: { id: attestationId },
      data: {
        quoteHash,
        isvSvn: verificationResult.isvSvn,
        tcbLevel: verificationResult.tcbLevel,
        advisoryIds: verificationResult.advisoryIds,
        verificationStatus: 'valid',
        verifiedAt: now,
        verificationDetails: verificationResult.details as Prisma.InputJsonValue,
        attestedAt: now,
        expiresAt,
        nextAttestationDue,
      },
    });

    teeAttestationsTotal.inc({ platform: existing.platform, status: 'valid' });

    logger.info('TEE attestation refreshed successfully', {
      attestationId,
      agentDid: existing.agentDid,
      platform: existing.platform,
      newTcbLevel: verificationResult.tcbLevel,
      newExpiresAt: expiresAt.toISOString(),
    });

    return updated;
  }

  /**
   * Check attestation freshness and mark expired attestations
   * Called periodically by background task
   */
  async checkFreshness(): Promise<number> {
    const now = new Date();

    // Find attestations that are past their nextAttestationDue and still valid
    const staleAttestations = await this.prisma.tEEAttestation.findMany({
      where: {
        verificationStatus: 'valid',
        OR: [
          { expiresAt: { lte: now } },
          { nextAttestationDue: { lte: now } },
        ],
      },
    });

    if (staleAttestations.length === 0) {
      return 0;
    }

    // Separate expired from due-for-refresh
    const expiredIds: string[] = [];
    const dueForRefreshIds: string[] = [];

    for (const attestation of staleAttestations) {
      if (attestation.expiresAt <= now) {
        expiredIds.push(attestation.id);
      } else if (attestation.nextAttestationDue && attestation.nextAttestationDue <= now) {
        dueForRefreshIds.push(attestation.id);
      }
    }

    // Mark expired attestations
    if (expiredIds.length > 0) {
      await this.prisma.tEEAttestation.updateMany({
        where: { id: { in: expiredIds } },
        data: { verificationStatus: 'expired' },
      });

      logger.info(`Marked ${expiredIds.length} attestations as expired`);

      for (const id of expiredIds) {
        const att = staleAttestations.find((a) => a.id === id);
        if (att) {
          teeAttestationsTotal.inc({ platform: att.platform, status: 'expired' });
        }
      }
    }

    // Log attestations due for refresh (agents should re-attest)
    if (dueForRefreshIds.length > 0) {
      logger.warn(`${dueForRefreshIds.length} attestations are due for refresh`, {
        attestationIds: dueForRefreshIds,
      });
    }

    return expiredIds.length + dueForRefreshIds.length;
  }
}
