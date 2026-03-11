// ============================================================================
// Circuit Manager - Manages circuit artifacts (wasm, zkey, verification keys)
// ============================================================================

import type { PrismaClient } from '../lib/prisma.js';
import { DATError, ZKErrorCodes } from '@dat/types';
import { logger } from '../index.js';

export class CircuitManager {
  constructor(private prisma: PrismaClient) {}

  /**
   * Load a circuit's verification key and artifact paths from the database.
   * Validates that the circuit exists and is active.
   */
  async loadCircuit(circuitId: string) {
    const vk = await this.prisma.verificationKey.findUnique({
      where: { circuitId },
    });

    if (!vk) {
      throw new DATError(
        ZKErrorCodes.ZK_CIRCUIT_NOT_FOUND,
        `Circuit not found: ${circuitId}`,
        404
      );
    }

    if (vk.status !== 'active') {
      throw new DATError(
        ZKErrorCodes.ZK_CIRCUIT_NOT_FOUND,
        `Circuit ${circuitId} is ${vk.status}`,
        400,
        { circuitId, status: vk.status }
      );
    }

    logger.debug(`Loaded circuit: ${circuitId}`, {
      circuitId,
      circuitName: vk.circuitName,
      version: vk.circuitVersion,
    });

    return {
      circuitId: vk.circuitId,
      circuitName: vk.circuitName,
      circuitVersion: vk.circuitVersion,
      verificationKey: vk.verificationKey,
      wasmPath: vk.wasmPath,
      zkeyPath: vk.zkeyPath,
      setupCeremonyId: vk.setupCeremonyId,
      contributorCount: vk.contributorCount,
      status: vk.status,
    };
  }

  /**
   * List all available circuits with their metadata.
   */
  async listCircuits() {
    const circuits = await this.prisma.verificationKey.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        circuitId: true,
        circuitName: true,
        circuitVersion: true,
        setupCeremonyId: true,
        contributorCount: true,
        wasmPath: true,
        zkeyPath: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return circuits;
  }

  /**
   * Get the verification key JSON for a specific circuit.
   */
  async getVerificationKey(circuitId: string) {
    const vk = await this.prisma.verificationKey.findUnique({
      where: { circuitId },
    });

    if (!vk) {
      throw new DATError(
        ZKErrorCodes.ZK_CIRCUIT_NOT_FOUND,
        `Circuit not found: ${circuitId}`,
        404
      );
    }

    return vk.verificationKey;
  }
}
