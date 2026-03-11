// ============================================================================
// Proof Service - Core ZK proof generation and verification logic
// ============================================================================

import type { PrismaClient } from '../lib/prisma.js';
import { DATError, ZKErrorCodes } from '@dat/types';
import { randomBytes } from 'crypto';
import { logger } from '../index.js';
import { CircuitManager } from './circuitManager.js';
import {
  zkProofsGeneratedTotal,
  zkProofsVerifiedTotal,
  zkProofGenerationDuration,
} from '../middleware/metrics.js';

import * as snarkjs from 'snarkjs';

// Default proof expiry: 5 minutes
const PROOF_EXPIRY_MS = 5 * 60 * 1000;

export class ProofService {
  constructor(
    private prisma: PrismaClient,
    private circuitManager: CircuitManager
  ) {}

  /**
   * Generate a ZK proof using snarkjs Groth16.
   * Loads circuit artifacts, generates witness + proof, and stores in DB.
   */
  async generateProof(params: {
    circuitId: string;
    privateInputs: Record<string, unknown>;
    publicInputs: Record<string, unknown>;
    agentDid: string;
    credentialId?: string;
    purpose?: string;
  }) {
    const startTime = process.hrtime.bigint();

    // Load circuit artifacts
    const circuit = await this.circuitManager.loadCircuit(params.circuitId);

    // Merge private and public inputs for witness generation
    const fullInputs = {
      ...params.privateInputs,
      ...params.publicInputs,
    };

    let proof: { pi_a: string[]; pi_b: string[][]; pi_c: string[]; protocol: string; curve: string };
    let publicSignals: string[];

    try {
      // Generate proof using snarkjs Groth16 full prove
      // This generates the witness internally and produces the proof
      const result = await snarkjs.groth16.fullProve(
        fullInputs,
        circuit.wasmPath,
        circuit.zkeyPath
      );

      proof = result.proof;
      publicSignals = result.publicSignals;
    } catch (err: any) {
      logger.error(`Witness/proof generation failed for circuit ${params.circuitId}`, {
        circuitId: params.circuitId,
        error: err.message,
      });

      zkProofsGeneratedTotal.inc({ circuit_id: params.circuitId, status: 'failed' });

      throw new DATError(
        ZKErrorCodes.ZK_WITNESS_GENERATION_FAILED,
        `Proof generation failed: ${err.message}`,
        500,
        { circuitId: params.circuitId }
      );
    }

    // Generate unique nonce for replay protection
    const nonce = randomBytes(32).toString('hex');

    // Set proof expiry (5 minutes from now)
    const expiresAt = new Date(Date.now() + PROOF_EXPIRY_MS);

    // Store proof in database
    const storedProof = await this.prisma.zKProof.create({
      data: {
        circuitId: params.circuitId,
        credentialId: params.credentialId,
        proofData: {
          pi_a: proof.pi_a,
          pi_b: proof.pi_b,
          pi_c: proof.pi_c,
          protocol: proof.protocol,
          curve: proof.curve,
        },
        publicSignals,
        agentDid: params.agentDid,
        nonce,
        expiresAt,
        purpose: params.purpose,
      },
    });

    // Record metrics
    const durationSeconds = Number(process.hrtime.bigint() - startTime) / 1e9;
    zkProofGenerationDuration.observe({ circuit_id: params.circuitId }, durationSeconds);
    zkProofsGeneratedTotal.inc({ circuit_id: params.circuitId, status: 'success' });

    logger.info(`ZK proof generated: ${storedProof.id}`, {
      proofId: storedProof.id,
      circuitId: params.circuitId,
      agentDid: params.agentDid,
      durationSeconds,
    });

    return {
      proofId: storedProof.id,
      circuitId: storedProof.circuitId,
      proofData: storedProof.proofData,
      publicSignals: storedProof.publicSignals,
      nonce: storedProof.nonce,
      expiresAt: storedProof.expiresAt,
      createdAt: storedProof.createdAt,
    };
  }

  /**
   * Verify a ZK proof using snarkjs Groth16 verification.
   * Loads the circuit's verification key and checks the proof.
   */
  async verifyProof(params: {
    circuitId: string;
    proof: {
      pi_a: string[];
      pi_b: string[][];
      pi_c: string[];
      protocol?: string;
      curve?: string;
    };
    publicSignals: string[];
    proofId?: string;
    verifiedBy?: string;
  }) {
    // Load verification key
    const vkey = await this.circuitManager.getVerificationKey(params.circuitId);

    let valid = false;
    try {
      valid = await snarkjs.groth16.verify(
        vkey as Record<string, unknown>,
        params.publicSignals,
        params.proof
      );
    } catch (err: any) {
      logger.error(`Proof verification error for circuit ${params.circuitId}`, {
        circuitId: params.circuitId,
        error: err.message,
      });

      zkProofsVerifiedTotal.inc({ circuit_id: params.circuitId, result: 'error' });

      throw new DATError(
        ZKErrorCodes.ZK_PROOF_INVALID,
        `Proof verification error: ${err.message}`,
        400,
        { circuitId: params.circuitId }
      );
    }

    // If a proofId is provided, update the stored proof record
    if (params.proofId) {
      await this.prisma.zKProof.update({
        where: { id: params.proofId },
        data: {
          verified: valid,
          verifiedAt: valid ? new Date() : null,
          verifiedBy: params.verifiedBy,
        },
      });
    }

    // Record metrics
    zkProofsVerifiedTotal.inc({
      circuit_id: params.circuitId,
      result: valid ? 'valid' : 'invalid',
    });

    logger.info(`ZK proof verified: ${valid}`, {
      circuitId: params.circuitId,
      valid,
      proofId: params.proofId,
    });

    return {
      valid,
      circuitId: params.circuitId,
      verifiedAt: valid ? new Date().toISOString() : null,
    };
  }

  /**
   * Get a proof by ID
   */
  async getProof(proofId: string) {
    const proof = await this.prisma.zKProof.findUnique({
      where: { id: proofId },
      include: {
        credential: true,
      },
    });

    if (!proof) {
      throw new DATError(
        ZKErrorCodes.ZK_PROOF_INVALID,
        `Proof not found: ${proofId}`,
        404
      );
    }

    // Check if proof has expired
    if (proof.expiresAt < new Date()) {
      throw new DATError(
        ZKErrorCodes.ZK_PROOF_EXPIRED,
        `Proof has expired: ${proofId}`,
        410,
        { proofId, expiresAt: proof.expiresAt }
      );
    }

    return proof;
  }
}
