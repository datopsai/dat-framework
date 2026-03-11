// ============================================================================
// VC Service — W3C Verifiable Credential issuance, verification, revocation
// ============================================================================

import type { PrismaClient } from '../lib/prisma.js';
import { Prisma } from '../lib/prisma.js';
import { randomUUID } from 'crypto';
import { logger } from '../index.js';
import {
  DEFAULT_CONTEXT,
  VC_TYPES,
  VC_TYPE_DEFINITIONS,
  getVCTypeDefinition,
  validateCredentialSubject,
  type VCTypeName,
  type VerifiableCredentialDoc,
  type VCProof,
} from './vcTypes.js';
import * as issuerKeyManager from './issuerKeyManager.js';

import { verifySignature, type SignedMessage } from '@dat/crypto';

// ============================================================================
// Public API
// ============================================================================

export class VCService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Issue a W3C Verifiable Credential.
   */
  async issueCredential(params: {
    subjectDid: string;
    type: VCTypeName;
    claims: Record<string, unknown>;
    expiresInMs?: number;
    zkCredentialId?: string;
  }): Promise<VerifiableCredentialDoc> {
    const typeDef = getVCTypeDefinition(params.type);
    if (!typeDef) {
      throw new Error(`Unknown VC type: ${params.type}`);
    }

    // Build credentialSubject from claims + subject DID
    const credentialSubject = { id: params.subjectDid, ...params.claims };

    // Validate credential subject against the type schema
    const validation = validateCredentialSubject(params.type, credentialSubject);
    if (!validation.valid) {
      throw new Error(`Invalid credential subject: ${validation.error}`);
    }

    const issuerDid = issuerKeyManager.getIssuerDid();
    if (!issuerDid) {
      throw new Error('Issuer DID not configured. Initialize issuer key manager first.');
    }

    const now = new Date();
    const expiryMs = params.expiresInMs || typeDef.defaultExpiryMs;
    const expirationDate = new Date(now.getTime() + expiryMs);
    const vcId = randomUUID();

    // Build the VC document (without proof) for signing
    const vcTypes = ['VerifiableCredential', params.type];
    const vcDoc: Omit<VerifiableCredentialDoc, 'proof'> = {
      '@context': [...DEFAULT_CONTEXT],
      id: vcId,
      type: vcTypes,
      issuer: issuerDid,
      issuanceDate: now.toISOString(),
      expirationDate: expirationDate.toISOString(),
      credentialSubject,
    };

    // Sign the document (JSON-serialize minus proof, then Ed25519 sign)
    const canonicalPayload = JSON.stringify(vcDoc);
    const signed = await issuerKeyManager.sign(canonicalPayload);
    if (!signed) {
      throw new Error('Failed to sign credential. Issuer key pair may not be initialized.');
    }

    // Encode full signature envelope (verifier needs payload+timestamp+nonce to reconstruct)
    const proofValue = Buffer.from(JSON.stringify({
      sig: signed.signature,
      payload: signed.payload,
      ts: signed.timestamp,
      n: signed.nonce,
    })).toString('base64');

    const proof: VCProof = {
      type: 'Ed25519Signature2020',
      created: now.toISOString(),
      verificationMethod: `${issuerDid}#primary`,
      proofPurpose: 'assertionMethod',
      proofValue,
    };

    const fullVcDoc: VerifiableCredentialDoc = { ...vcDoc, proof };

    // Persist to database
    await this.prisma.verifiableCredential.create({
      data: {
        id: vcId,
        type: vcTypes,
        issuerDid,
        subjectDid: params.subjectDid,
        issuanceDate: now,
        expirationDate,
        credentialSubject: credentialSubject as any,
        proof: proof as any,
        status: 'active',
        zkCredentialId: params.zkCredentialId || null,
        metadata: {
          vcTypeName: params.type,
          signedBy: issuerDid,
        } as any,
      },
    });

    logger.info(`VC issued: ${vcId}`, {
      vcId,
      type: params.type,
      subjectDid: params.subjectDid,
      issuerDid,
    });

    return fullVcDoc;
  }

  /**
   * Verify a Verifiable Credential (stateless signature check + expiry + revocation).
   */
  async verifyCredential(credential: VerifiableCredentialDoc): Promise<{
    valid: boolean;
    checks: { signature: boolean; expiry: boolean; revocation: boolean };
    error?: string;
  }> {
    const checks = { signature: false, expiry: false, revocation: false };

    // 1. Check expiry
    if (credential.expirationDate) {
      const expiry = new Date(credential.expirationDate);
      if (expiry > new Date()) {
        checks.expiry = true;
      } else {
        return { valid: false, checks, error: 'Credential has expired' };
      }
    } else {
      checks.expiry = true; // no expiry = never expires
    }

    // 2. Check revocation (if we have it in our DB)
    try {
      const dbRecord = await this.prisma.verifiableCredential.findUnique({
        where: { id: credential.id },
        select: { status: true },
      });
      if (dbRecord) {
        if (dbRecord.status === 'revoked') {
          return { valid: false, checks, error: 'Credential has been revoked' };
        }
        checks.revocation = true;
      } else {
        // Not in our DB — can't check revocation, pass by default
        checks.revocation = true;
      }
    } catch {
      // DB error — skip revocation check gracefully
      checks.revocation = true;
    }

    // 3. Verify Ed25519 signature
    if (credential.proof.type !== 'Ed25519Signature2020') {
      return { valid: false, checks, error: `Unsupported proof type: ${credential.proof.type}` };
    }

    try {
      // Reconstruct the payload that was signed (VC doc minus proof)
      const { proof, ...vcWithoutProof } = credential;
      const canonicalPayload = JSON.stringify(vcWithoutProof);

      // Resolve issuer public key
      const issuerPublicKeyHex = await this.resolveIssuerPublicKey(credential.issuer);
      if (!issuerPublicKeyHex) {
        return { valid: false, checks, error: `Could not resolve issuer public key for ${credential.issuer}` };
      }

      // Decode the proof envelope
      let sigEnvelope: { sig: string; payload: string; ts: number; n: string };
      try {
        sigEnvelope = JSON.parse(Buffer.from(proof.proofValue || '', 'base64').toString());
      } catch {
        return { valid: false, checks, error: 'Invalid proofValue encoding' };
      }

      const signedMsg: SignedMessage = {
        payload: sigEnvelope.payload,
        signature: sigEnvelope.sig,
        signerDid: credential.issuer,
        timestamp: sigEnvelope.ts,
        nonce: sigEnvelope.n,
      };

      const sigValid = await verifySignature(signedMsg, issuerPublicKeyHex);
      checks.signature = sigValid;

      if (!sigValid) {
        return { valid: false, checks, error: 'Ed25519 signature verification failed' };
      }
    } catch (err: any) {
      return { valid: false, checks, error: `Signature verification error: ${err.message}` };
    }

    return { valid: true, checks };
  }

  /**
   * Revoke a VC by ID.
   */
  async revokeCredential(vcId: string, revokedBy: string): Promise<{ id: string; status: string; revokedAt: Date }> {
    const vc = await this.prisma.verifiableCredential.findUnique({
      where: { id: vcId },
    });

    if (!vc) {
      throw new Error(`VC not found: ${vcId}`);
    }
    if (vc.status === 'revoked') {
      throw new Error(`VC already revoked: ${vcId}`);
    }

    const now = new Date();
    await this.prisma.verifiableCredential.update({
      where: { id: vcId },
      data: {
        status: 'revoked',
        revokedAt: now,
        revokedBy,
      },
    });

    logger.info(`VC revoked: ${vcId}`, { vcId, revokedBy });
    return { id: vcId, status: 'revoked', revokedAt: now };
  }

  /**
   * List VCs with optional filters.
   */
  async listCredentials(params: {
    subjectDid?: string;
    type?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ credentials: any[]; total: number }> {
    const where: Prisma.VerifiableCredentialWhereInput = {};
    if (params.subjectDid) where.subjectDid = params.subjectDid;
    if (params.type) where.type = { has: params.type };
    if (params.status) where.status = params.status;

    const [credentials, total] = await Promise.all([
      this.prisma.verifiableCredential.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit || 50,
        skip: params.offset || 0,
      }),
      this.prisma.verifiableCredential.count({ where }),
    ]);

    return { credentials, total };
  }

  /**
   * Get a single VC by ID.
   */
  async getCredential(vcId: string) {
    const vc = await this.prisma.verifiableCredential.findUnique({
      where: { id: vcId },
      include: { presentations: true },
    });
    if (!vc) {
      throw new Error(`VC not found: ${vcId}`);
    }
    return vc;
  }

  // ============================================================================
  // Internal helpers
  // ============================================================================

  /**
   * Resolve issuer's Ed25519 public key hex.
   * First checks if it's our own issuer, then tries DID resolution via agent-registry.
   */
  private async resolveIssuerPublicKey(issuerDid: string): Promise<string | null> {
    // Check if this is our own platform issuer
    if (issuerDid === issuerKeyManager.getIssuerDid()) {
      return issuerKeyManager.getIssuerPublicKeyHex();
    }

    // Try to resolve via agent-registry DID Document
    const agentRegistryUrl = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';
    try {
      const resp = await fetch(`${agentRegistryUrl}/api/v1/did/${encodeURIComponent(issuerDid)}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) return null;

      const data = await resp.json() as any;
      const didDoc = data?.data?.didDocument || data?.didDocument;
      if (!didDoc?.verificationMethod) return null;

      // Find the #primary verification method with Ed25519
      const vm = didDoc.verificationMethod.find(
        (m: any) => m.type === 'Ed25519VerificationKey2020' && m.id?.endsWith('#primary')
      );
      if (vm?.publicKeyMultibase) {
        return decodeMultibaseToHex(vm.publicKeyMultibase);
      }
    } catch {
      // DID resolution failed — can't verify
    }

    return null;
  }
}

// ============================================================================
// Multibase decoding (z + base58btc → hex, strip Ed25519 0xed01 prefix)
// ============================================================================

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
  // Leading '1's in base58 = leading zero bytes
  for (let i = 0; i < str.length && str[i] === '1'; i++) {
    bytes.push(0);
  }
  return Buffer.from(bytes.reverse());
}

function decodeMultibaseToHex(multibase: string): string | null {
  if (!multibase.startsWith('z')) return null;
  try {
    const decoded = base58btcDecode(multibase.slice(1));
    // Strip 2-byte Ed25519 multicodec prefix (0xed, 0x01)
    if (decoded[0] === 0xed && decoded[1] === 0x01) {
      return decoded.subarray(2).toString('hex');
    }
    return decoded.toString('hex');
  } catch {
    return null;
  }
}
