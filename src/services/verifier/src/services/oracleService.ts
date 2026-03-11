// ============================================================================
// Oracle Service - Internal ML-powered oracle verifier for DVN auto-voting
// Queries anomaly-detection ensemble for behavioral risk scores, casts
// Ed25519-signed votes to complete verification rounds automatically.
// ============================================================================

import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from 'crypto';
import { Prisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import { generateKeyPair, signMessage, type KeyPair } from '@dat/crypto';
import { logger } from '../index.js';
import type { RoundService } from './roundService.js';
import type { ConsensusService } from './consensusService.js';

// ============================================================================
// Constants
// ============================================================================

const ORACLE_DID = 'did:dat:internal:oracle';
const ORACLE_NAME = 'DAT ML Oracle Verifier';
const HKDF_INFO = 'dat-dvn-oracle-key';
const REDIS_PRIVATE_KEY = 'dat:dvn:oracle:privateKey';
const REDIS_PUBLIC_KEY = 'dat:dvn:oracle:publicKey';

const ANOMALY_DETECTION_URL = process.env.ANOMALY_DETECTION_URL || 'http://anomaly-detection-service:3008';

// Score thresholds for vote decisions
const APPROVE_THRESHOLD = 0.3;  // score <= 0.3 → approve
const REJECT_THRESHOLD = 0.7;   // score >= 0.7 → reject

// Delay before oracle picks up submitted rounds (gives real verifiers a chance)
const ORACLE_PICKUP_DELAY_MS = parseInt(process.env.ORACLE_PICKUP_DELAY_MS || '30000', 10);

// ============================================================================
// AES-256-GCM Encryption (same pattern as auditSigner.ts)
// ============================================================================

function deriveEncryptionKey(): Buffer {
  const rawKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!rawKey) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY required for oracle key encryption');
  }
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(rawKey, 'utf8'), Buffer.alloc(0), HKDF_INFO, 32)
  );
}

function encrypt(plaintext: string): string {
  const key = deriveEncryptionKey();
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decrypt(ciphertext: string): string {
  const [ivHex, authTagHex, encryptedHex] = ciphertext.split(':');
  const key = deriveEncryptionKey();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

// ============================================================================
// Oracle Service
// ============================================================================

export class OracleService {
  private keyPair: KeyPair | null = null;
  private oraclePublicKeyHex: string = '';

  constructor(
    private prisma: PrismaClient,
    private redis: any,
    private roundService: RoundService,
    private consensusService: ConsensusService,
  ) {}

  /**
   * Initialize oracle: generate/load Ed25519 keys, upsert verifier record.
   */
  async initialize(): Promise<void> {
    // 1. Load or generate Ed25519 key pair
    await this.initKeys();

    if (!this.keyPair) {
      logger.error('Oracle: failed to initialize key pair, oracle will be disabled');
      return;
    }

    // 2. Upsert oracle verifier record
    await this.prisma.verifier.upsert({
      where: { did: ORACLE_DID },
      update: {
        publicKey: this.oraclePublicKeyHex,
        status: 'active',
        activatedAt: new Date(),
      },
      create: {
        did: ORACLE_DID,
        name: ORACLE_NAME,
        description: 'Internal ML-powered oracle that auto-votes on verification rounds using anomaly detection ensemble scores',
        operatorOrgDid: process.env.DAT_ORG_DID || 'did:dat:mainnet:org_datops',
        publicKey: this.oraclePublicKeyHex,
        endpoint: 'internal',
        status: 'active',
        activatedAt: new Date(),
        weight: new Prisma.Decimal(0.5),
        specializations: ['internal_oracle'],
        maxConcurrentRounds: 50,
      },
    });

    logger.info('Oracle verifier initialized', {
      did: ORACLE_DID,
      publicKey: this.oraclePublicKeyHex.slice(0, 16) + '...',
    });
  }

  /**
   * Load existing keys from Redis or generate new.
   */
  private async initKeys(): Promise<void> {
    if (!process.env.CREDENTIAL_ENCRYPTION_KEY) {
      logger.warn('Oracle: CREDENTIAL_ENCRYPTION_KEY not set, oracle disabled');
      return;
    }

    try {
      const [encPrivate, pubHex] = await Promise.all([
        this.redis.get(REDIS_PRIVATE_KEY),
        this.redis.get(REDIS_PUBLIC_KEY),
      ]);

      if (encPrivate && pubHex) {
        const privateKeyHex = decrypt(encPrivate);
        this.keyPair = {
          publicKey: Buffer.from(pubHex, 'hex'),
          privateKey: Buffer.from(privateKeyHex, 'hex'),
          publicKeyHex: pubHex,
          privateKeyHex,
          publicKeyMultibase: '',
        };
        this.oraclePublicKeyHex = pubHex;
        logger.info('Oracle: loaded existing Ed25519 key pair from Redis');
        return;
      }
    } catch (err: any) {
      logger.warn(`Oracle: failed to load keys: ${err.message}`);
    }

    // Generate new
    try {
      this.keyPair = await generateKeyPair();
      this.oraclePublicKeyHex = this.keyPair.publicKeyHex;

      const encPrivate = encrypt(this.keyPair.privateKeyHex);
      await Promise.all([
        this.redis.set(REDIS_PRIVATE_KEY, encPrivate),
        this.redis.set(REDIS_PUBLIC_KEY, this.keyPair.publicKeyHex),
      ]);

      logger.info('Oracle: generated and persisted new Ed25519 key pair');
    } catch (err: any) {
      logger.error(`Oracle: key generation failed: ${err.message}`);
    }
  }

  /**
   * Sign a vote payload using oracle's Ed25519 private key.
   */
  private async signVotePayload(roundId: string, decision: string): Promise<string> {
    if (!this.keyPair) throw new Error('Oracle key pair not initialized');

    const payload = Buffer.from(
      JSON.stringify({ roundId, verifierDid: ORACLE_DID, decision })
    ).toString('base64');

    const signed = await signMessage(payload, this.keyPair.privateKeyHex, ORACLE_DID);
    return signed.signature;
  }

  // ============================================================================
  // Background Workers
  // ============================================================================

  /**
   * Process submitted rounds: assign oracle to any round sitting in 'submitted'
   * for longer than the pickup delay (gives real verifiers first chance).
   */
  async processSubmittedRounds(): Promise<number> {
    if (!this.keyPair) return 0;

    const cutoff = new Date(Date.now() - ORACLE_PICKUP_DELAY_MS);
    const submittedRounds = await this.prisma.verificationRound.findMany({
      where: {
        status: 'submitted',
        createdAt: { lt: cutoff },
      },
      include: { assignments: true },
    });

    let assigned = 0;
    for (const round of submittedRounds) {
      // Skip if oracle already assigned
      if (round.assignments.some(a => a.verifierDid === ORACLE_DID)) continue;

      try {
        await this.roundService.assignOracleToRound(round.id, ORACLE_DID);
        assigned++;
        logger.info(`Oracle assigned to round ${round.id}`, {
          roundId: round.id,
          agentDid: round.agentDid,
        });
      } catch (err: any) {
        logger.error(`Oracle: failed to assign to round ${round.id}: ${err.message}`);
      }
    }

    return assigned;
  }

  /**
   * Process voting rounds: for rounds where oracle is assigned but hasn't voted,
   * fetch anomaly result and cast vote.
   */
  async processVotingRounds(): Promise<number> {
    if (!this.keyPair) return 0;

    // Find rounds where oracle is assigned but hasn't voted
    const oracleAssignments = await this.prisma.roundAssignment.findMany({
      where: {
        verifierDid: ORACLE_DID,
        status: 'assigned',
      },
      include: {
        round: true,
      },
    });

    let voted = 0;
    for (const assignment of oracleAssignments) {
      const round = assignment.round;
      if (round.status !== 'voting') continue;

      try {
        // Fetch anomaly result for the agent
        const anomalyResult = await this.fetchAnomalyResult(round.agentDid);

        if (!anomalyResult) {
          // No ML data — mark assignment timed_out, skip
          await this.prisma.roundAssignment.update({
            where: { id: assignment.id },
            data: { status: 'timed_out' },
          });
          logger.info(`Oracle: no ML data for ${round.agentDid}, skipping round ${round.id}`);
          continue;
        }

        // Determine vote
        const { decision, reasoning, riskLevel } = this.determineVote(anomalyResult);

        // Sign the vote
        const signature = await this.signVotePayload(round.id, decision);

        // Cast vote via consensus service
        await this.consensusService.castVote({
          roundId: round.id,
          verifierDid: ORACLE_DID,
          decision,
          reasoning,
          evidence: {
            oracle: true,
            anomalyScore: anomalyResult.compositeScore,
            riskLevel,
            modelScores: anomalyResult.modelScores || {},
            oracleVersion: '1.0',
          },
          signature,
        });

        voted++;

        logger.info(`Oracle voted on round ${round.id}`, {
          roundId: round.id,
          agentDid: round.agentDid,
          decision,
          anomalyScore: anomalyResult.compositeScore,
          riskLevel,
        });

        // If oracle is the sole verifier, tally immediately
        const assignmentCount = await this.prisma.roundAssignment.count({
          where: { roundId: round.id },
        });
        const voteCount = await this.prisma.verificationVote.count({
          where: { roundId: round.id },
        });

        if (voteCount >= assignmentCount) {
          try {
            await this.consensusService.tallyVotes(round.id);
            logger.info(`Oracle: auto-tallied round ${round.id} (sole verifier)`);
          } catch (tallyErr: any) {
            logger.error(`Oracle: failed to tally round ${round.id}: ${tallyErr.message}`);
          }
        }
      } catch (err: any) {
        logger.error(`Oracle: failed to vote on round ${round.id}: ${err.message}`);
      }
    }

    return voted;
  }

  // ============================================================================
  // Anomaly Detection Integration
  // ============================================================================

  /**
   * Fetch anomaly detection result for an agent.
   * Returns null if no data available or service unreachable.
   */
  private async fetchAnomalyResult(agentDid: string): Promise<{
    compositeScore: number;
    riskLevel: string;
    modelScores?: Record<string, number>;
    isAnomaly?: boolean;
  } | null> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);

      const response = await fetch(
        `${ANOMALY_DETECTION_URL}/api/v1/detect/${encodeURIComponent(agentDid)}`,
        { signal: controller.signal }
      );
      clearTimeout(timeout);

      if (!response.ok) {
        if (response.status === 404) return null; // No data for this agent
        logger.warn(`Oracle: anomaly API returned ${response.status} for ${agentDid}`);
        return null;
      }

      const data = await response.json() as any;

      if (!data.success || !data.data) return null;

      const result = data.data;
      return {
        compositeScore: result.compositeScore ?? result.anomalyScore ?? 0,
        riskLevel: result.riskLevel || 'unknown',
        modelScores: result.modelScores || {},
        isAnomaly: result.isAnomaly,
      };
    } catch (err: any) {
      if (err.name === 'AbortError') {
        logger.warn(`Oracle: anomaly detection timeout for ${agentDid}`);
      } else {
        logger.warn(`Oracle: anomaly detection failed for ${agentDid}: ${err.message}`);
      }
      return null;
    }
  }

  /**
   * Determine vote decision based on anomaly score.
   * score <= 0.3 → approve (low risk)
   * score >= 0.7 → reject (high risk)
   * between → approve with monitoring note (medium risk)
   */
  private determineVote(anomalyResult: {
    compositeScore: number;
    riskLevel: string;
    modelScores?: Record<string, number>;
  }): { decision: string; reasoning: string; riskLevel: string } {
    const score = anomalyResult.compositeScore;
    const modelInfo = anomalyResult.modelScores
      ? ` Model scores: IF=${anomalyResult.modelScores.isolationForest?.toFixed(3) ?? 'N/A'}, AE=${anomalyResult.modelScores.autoencoder?.toFixed(3) ?? 'N/A'}, LSTM=${anomalyResult.modelScores.lstm?.toFixed(3) ?? 'N/A'}.`
      : '';

    if (score <= APPROVE_THRESHOLD) {
      return {
        decision: 'approve',
        reasoning: `ML Oracle: Low anomaly score (${score.toFixed(3)}). Agent behavior within normal parameters.${modelInfo}`,
        riskLevel: 'low',
      };
    }

    if (score >= REJECT_THRESHOLD) {
      return {
        decision: 'reject',
        reasoning: `ML Oracle: High anomaly score (${score.toFixed(3)}). Significant behavioral anomalies detected.${modelInfo}`,
        riskLevel: 'high',
      };
    }

    // Medium risk: approve with monitoring recommendation
    return {
      decision: 'approve',
      reasoning: `ML Oracle: Medium anomaly score (${score.toFixed(3)}). Agent approved with monitoring recommended. Risk level: ${anomalyResult.riskLevel}.${modelInfo}`,
      riskLevel: 'medium',
    };
  }
}
