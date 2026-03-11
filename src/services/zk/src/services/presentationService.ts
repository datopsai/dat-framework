// ============================================================================
// Presentation Service — W3C Verifiable Presentation with ZKP
// Creates and verifies Verifiable Presentations backed by Groth16 proofs
// ============================================================================

import type { PrismaClient } from '../lib/prisma.js';
import { randomUUID, randomBytes } from 'crypto';
import { logger } from '../index.js';
import { ProofService } from './proofService.js';
import { VCService } from './vcService.js';
import * as issuerKeyManager from './issuerKeyManager.js';
import {
  DEFAULT_CONTEXT,
  VC_TYPES,
  type VerifiableCredentialDoc,
  type VerifiablePresentationDoc,
  type VCProof,
} from './vcTypes.js';

import { verifySignature, type SignedMessage } from '@dat/crypto';

// VP default expiry: 5 minutes
const VP_EXPIRY_MS = 5 * 60 * 1000;

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

export class PresentationService {
  constructor(
    private prisma: PrismaClient,
    private proofService: ProofService,
    private vcService: VCService,
  ) {}

  /**
   * Create a Verifiable Presentation with an embedded ZKP.
   *
   * For DATTrustCredential: generates a trust_threshold Groth16 proof
   * proving the agent's actual trust score exceeds the threshold WITHOUT
   * revealing the actual score.
   */
  async createPresentation(params: {
    credentialId: string;
    holderDid: string;
    challenge?: string;
    domain?: string;
  }): Promise<VerifiablePresentationDoc> {
    // 1. Fetch the VC from DB
    const vcRecord = await this.vcService.getCredential(params.credentialId);
    if (vcRecord.status !== 'active') {
      throw new Error(`VC is not active: ${vcRecord.status}`);
    }
    if (vcRecord.expirationDate && new Date(vcRecord.expirationDate) < new Date()) {
      throw new Error('VC has expired');
    }

    // Reconstruct VC document
    const credentialSubject = vcRecord.credentialSubject as Record<string, any>;
    const vcDoc: VerifiableCredentialDoc = {
      '@context': [...DEFAULT_CONTEXT],
      id: vcRecord.id,
      type: vcRecord.type as string[],
      issuer: vcRecord.issuerDid,
      issuanceDate: vcRecord.issuanceDate.toISOString(),
      expirationDate: vcRecord.expirationDate?.toISOString(),
      credentialSubject: credentialSubject as any,
      proof: vcRecord.proof as any,
    };

    // 2. Build ZKP proof based on VC type
    let vpProof: VCProof;
    const vcTypeName = (vcRecord.type as string[]).find(t => t.startsWith('DAT'));

    if (vcTypeName === VC_TYPES.TRUST) {
      vpProof = await this.buildTrustThresholdProof(params, credentialSubject);
    } else if (vcTypeName === VC_TYPES.ORG_MEMBERSHIP) {
      vpProof = await this.buildOrgMembershipProof(params, credentialSubject);
    } else {
      // Non-ZKP VC types: sign the presentation with Ed25519
      vpProof = await this.buildEd25519Proof(params);
    }

    // 3. Build the VP document
    const now = new Date();
    const expiresAt = new Date(now.getTime() + VP_EXPIRY_MS);

    const vpDoc: VerifiablePresentationDoc = {
      '@context': [...DEFAULT_CONTEXT],
      type: ['VerifiablePresentation'],
      holder: params.holderDid,
      verifiableCredential: [vcDoc],
      proof: vpProof,
    };

    // 4. Persist to DB
    await this.prisma.verifiablePresentation.create({
      data: {
        holderDid: params.holderDid,
        credentialId: params.credentialId,
        proof: vpProof as any,
        challenge: params.challenge || null,
        domain: params.domain || null,
        expiresAt,
      },
    });

    logger.info('VP created', {
      holderDid: params.holderDid,
      credentialId: params.credentialId,
      proofType: vpProof.type,
    });

    return vpDoc;
  }

  /**
   * Verify a Verifiable Presentation.
   */
  async verifyPresentation(presentation: VerifiablePresentationDoc): Promise<{
    valid: boolean;
    holder: string;
    claims: Record<string, unknown>;
    proofType: string;
    circuitId?: string;
    publicSignals?: string[];
    error?: string;
  }> {
    const proof = presentation.proof;
    const vc = presentation.verifiableCredential?.[0];
    if (!vc) {
      return { valid: false, holder: presentation.holder, claims: {}, proofType: proof.type, error: 'No credential in presentation' };
    }

    // 1. Verify the embedded VC
    const vcResult = await this.vcService.verifyCredential(vc);
    if (!vcResult.valid) {
      return {
        valid: false,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        error: `VC verification failed: ${vcResult.error}`,
      };
    }

    // 2. Verify the VP proof
    if (proof.type === 'Groth16Proof2024') {
      return this.verifyGroth16Presentation(presentation, vc);
    } else if (proof.type === 'Ed25519Signature2020') {
      return this.verifyEd25519Presentation(presentation, vc);
    }

    return {
      valid: false,
      holder: presentation.holder,
      claims: vc.credentialSubject,
      proofType: proof.type,
      error: `Unsupported proof type: ${proof.type}`,
    };
  }

  // ============================================================================
  // ZKP Proof Builders
  // ============================================================================

  /**
   * Build a Groth16 proof for DATTrustCredential.
   * Proves agent's trust score >= threshold without revealing the actual score.
   */
  private async buildTrustThresholdProof(
    params: { holderDid: string; challenge?: string },
    credentialSubject: Record<string, any>,
  ): Promise<VCProof> {
    const threshold = credentialSubject.trustThreshold;
    if (threshold === undefined) {
      throw new Error('Trust threshold not found in credential subject');
    }

    // Fetch the agent's actual trust score from reputation service
    const signedScore = await this.fetchSignedTrustScore(params.holderDid);

    // Scale to circuit domain (0-10000)
    const scaledScore = Math.round(signedScore.trustScore * 100);
    const scaledThreshold = threshold * 100;

    // Generate ZK proof
    const nonce = randomBytes(16).toString('hex');
    const agentDidHash = Buffer.from(params.holderDid).reduce((a, b) => a + b, 0) % (2 ** 32);

    const result = await this.proofService.generateProof({
      circuitId: 'trust_threshold',
      privateInputs: {
        actualTrustScore: scaledScore.toString(),
        agentDid: agentDidHash.toString(),
        scoreNonce: parseInt(nonce.slice(0, 8), 16).toString(),
        scoreSignature: parseInt(signedScore.nonce.slice(0, 8), 16).toString(),
      },
      publicInputs: {
        threshold: scaledThreshold.toString(),
        currentTimestamp: Math.floor(Date.now() / 1000).toString(),
      },
      agentDid: params.holderDid,
      purpose: 'trust_threshold_presentation',
    });

    return {
      type: 'Groth16Proof2024',
      created: new Date().toISOString(),
      verificationMethod: `${params.holderDid}#primary`,
      proofPurpose: 'authentication',
      circuitId: 'trust_threshold',
      proofData: result.proofData as any,
      publicSignals: result.publicSignals as string[],
      nonce: result.nonce,
      challenge: params.challenge,
    };
  }

  /**
   * Build a Groth16 proof for DATOrgMembershipCredential.
   * Proves membership in an org Merkle tree without revealing position.
   */
  private async buildOrgMembershipProof(
    params: { holderDid: string; challenge?: string },
    credentialSubject: Record<string, any>,
  ): Promise<VCProof> {
    // For org membership, we need the Merkle tree data
    // In production, this would come from the org's membership registry
    // For now, generate a proof with placeholder Merkle path
    const orgDid = credentialSubject.organizationDid;
    const nonce = randomBytes(16).toString('hex');

    // Compute leaf = hash(agentDid + orgDid + role)
    const agentDidHash = Buffer.from(params.holderDid).reduce((a, b) => a + b, 0) % (2 ** 32);
    const orgDidHash = Buffer.from(orgDid || '').reduce((a, b) => a + b, 0) % (2 ** 32);

    // For the MVP, we generate the proof with the agent as the sole member
    // (Merkle tree with one leaf — root = leaf hash)
    // Production would fetch the real Merkle tree from org registry
    const result = await this.proofService.generateProof({
      circuitId: 'org_membership',
      privateInputs: {
        agentDid: agentDidHash.toString(),
        orgDid: orgDidHash.toString(),
        role: '1', // member
        membershipNonce: parseInt(nonce.slice(0, 8), 16).toString(),
        pathElements: Array(10).fill('0'),
        pathIndices: Array(10).fill('0'),
      },
      publicInputs: {
        merkleRoot: '0', // placeholder — production would use real root
        currentTimestamp: Math.floor(Date.now() / 1000).toString(),
      },
      agentDid: params.holderDid,
      purpose: 'org_membership_presentation',
    });

    return {
      type: 'Groth16Proof2024',
      created: new Date().toISOString(),
      verificationMethod: `${params.holderDid}#primary`,
      proofPurpose: 'authentication',
      circuitId: 'org_membership',
      proofData: result.proofData as any,
      publicSignals: result.publicSignals as string[],
      nonce: result.nonce,
      challenge: params.challenge,
    };
  }

  /**
   * Build an Ed25519 signature proof for non-ZKP VC types.
   */
  private async buildEd25519Proof(
    params: { holderDid: string; challenge?: string },
  ): Promise<VCProof> {
    const payload = JSON.stringify({
      holder: params.holderDid,
      challenge: params.challenge,
      timestamp: new Date().toISOString(),
    });

    const signed = await issuerKeyManager.sign(payload);
    if (!signed) {
      throw new Error('Failed to sign presentation proof');
    }

    return {
      type: 'Ed25519Signature2020',
      created: new Date().toISOString(),
      verificationMethod: `${params.holderDid}#primary`,
      proofPurpose: 'authentication',
      proofValue: signed.signature,
      challenge: params.challenge,
    };
  }

  // ============================================================================
  // VP Verification
  // ============================================================================

  private async verifyGroth16Presentation(
    presentation: VerifiablePresentationDoc,
    vc: VerifiableCredentialDoc,
  ) {
    const proof = presentation.proof;
    if (!proof.circuitId || !proof.proofData || !proof.publicSignals) {
      return {
        valid: false,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        error: 'Missing circuitId, proofData, or publicSignals in Groth16 proof',
      };
    }

    try {
      const result = await this.proofService.verifyProof({
        circuitId: proof.circuitId,
        proof: proof.proofData,
        publicSignals: proof.publicSignals,
      });

      return {
        valid: result.valid,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        circuitId: proof.circuitId,
        publicSignals: proof.publicSignals,
        error: result.valid ? undefined : 'Groth16 proof verification failed',
      };
    } catch (err: any) {
      return {
        valid: false,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        circuitId: proof.circuitId,
        error: `Groth16 verification error: ${err.message}`,
      };
    }
  }

  private async verifyEd25519Presentation(
    presentation: VerifiablePresentationDoc,
    vc: VerifiableCredentialDoc,
  ) {
    const proof = presentation.proof;
    if (!proof.proofValue) {
      return {
        valid: false,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        error: 'Missing proofValue in Ed25519 proof',
      };
    }

    // Resolve holder's public key from DID Document
    const holderPublicKeyHex = await this.resolvePublicKey(presentation.holder);
    if (!holderPublicKeyHex) {
      return {
        valid: false,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        error: `Could not resolve holder public key: ${presentation.holder}`,
      };
    }

    try {
      const payload = JSON.stringify({
        holder: presentation.holder,
        challenge: proof.challenge,
        timestamp: proof.created,
      });

      const signedMsg: SignedMessage = {
        payload,
        signature: proof.proofValue,
        signerDid: presentation.holder,
        timestamp: new Date(proof.created).getTime(),
        nonce: '',
      };

      const valid = await verifySignature(signedMsg, holderPublicKeyHex);

      return {
        valid,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        error: valid ? undefined : 'Ed25519 signature verification failed',
      };
    } catch (err: any) {
      return {
        valid: false,
        holder: presentation.holder,
        claims: vc.credentialSubject,
        proofType: proof.type,
        error: `Signature verification error: ${err.message}`,
      };
    }
  }

  // ============================================================================
  // Internal helpers
  // ============================================================================

  /**
   * Fetch the signed trust score from reputation service.
   */
  private async fetchSignedTrustScore(agentDid: string): Promise<{
    trustScore: number;
    nonce: string;
    signature: string;
  }> {
    const url = `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}/signed-score`;
    try {
      const resp = await fetch(url, {
        headers: {
          'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
        },
        signal: AbortSignal.timeout(5000),
      });

      if (!resp.ok) {
        throw new Error(`Reputation service returned ${resp.status}`);
      }

      const data = await resp.json() as any;
      return data.data || data;
    } catch (err: any) {
      logger.error(`Failed to fetch signed trust score for ${agentDid}: ${err.message}`);
      throw new Error(`Cannot fetch trust score for ZKP: ${err.message}`);
    }
  }

  /**
   * Resolve a DID's public key from agent-registry.
   */
  private async resolvePublicKey(did: string): Promise<string | null> {
    // Check if it's our own issuer
    if (did === issuerKeyManager.getIssuerDid()) {
      return issuerKeyManager.getIssuerPublicKeyHex();
    }

    const agentRegistryUrl = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';
    try {
      const resp = await fetch(`${agentRegistryUrl}/api/v1/did/${encodeURIComponent(did)}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) return null;

      const data = await resp.json() as any;
      const didDoc = data?.data?.didDocument || data?.didDocument;
      if (!didDoc?.verificationMethod) return null;

      const vm = didDoc.verificationMethod.find(
        (m: any) => m.type === 'Ed25519VerificationKey2020' && m.id?.endsWith('#primary')
      );
      if (vm?.publicKeyMultibase) {
        return decodeMultibaseToHex(vm.publicKeyMultibase);
      }
    } catch {
      // DID resolution failed
    }

    return null;
  }
}

// Multibase z + base58btc decoding
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58btcDecode(str: string): Buffer {
  const bytes: number[] = [0];
  for (const char of str) {
    const idx = BASE58_ALPHABET.indexOf(char);
    if (idx === -1) throw new Error(`Invalid base58 character: ${char}`);
    let carry = idx;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let i = 0; i < str.length && str[i] === '1'; i++) {
    bytes.push(0);
  }
  return Buffer.from(bytes.reverse());
}

function decodeMultibaseToHex(multibase: string): string | null {
  if (!multibase.startsWith('z')) return null;
  try {
    const decoded = base58btcDecode(multibase.slice(1));
    if (decoded[0] === 0xed && decoded[1] === 0x01) {
      return decoded.subarray(2).toString('hex');
    }
    return decoded.toString('hex');
  } catch {
    return null;
  }
}
