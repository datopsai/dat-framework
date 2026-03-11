// ============================================================================
// DAT Platform - Cryptographic Utilities
// Ed25519 signatures, DID generation, and verification
// ============================================================================

import * as ed25519 from '@noble/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { v4 as uuidv4 } from 'uuid';

// Enable synchronous methods for Ed25519
ed25519.etc.sha512Sync = (...m) => sha512(ed25519.etc.concatBytes(...m));

// ============================================================================
// Key Generation
// ============================================================================

export interface KeyPair {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
  publicKeyHex: string;
  privateKeyHex: string;
  publicKeyMultibase: string;
}

/**
 * Generate a new Ed25519 key pair for agent identity
 */
export async function generateKeyPair(): Promise<KeyPair> {
  const privateKey = ed25519.utils.randomPrivateKey();
  const publicKey = await ed25519.getPublicKeyAsync(privateKey);

  return {
    publicKey,
    privateKey,
    publicKeyHex: bytesToHex(publicKey),
    privateKeyHex: bytesToHex(privateKey),
    publicKeyMultibase: toMultibase(publicKey),
  };
}

/**
 * Generate key pair synchronously
 */
export function generateKeyPairSync(): KeyPair {
  const privateKey = ed25519.utils.randomPrivateKey();
  const publicKey = ed25519.getPublicKey(privateKey);

  return {
    publicKey,
    privateKey,
    publicKeyHex: bytesToHex(publicKey),
    privateKeyHex: bytesToHex(privateKey),
    publicKeyMultibase: toMultibase(publicKey),
  };
}

/**
 * Convert public key to multibase format (z-prefix for base58btc)
 */
function toMultibase(publicKey: Uint8Array): string {
  // Multicodec prefix for Ed25519 public key (0xed01)
  const multicodecPrefix = new Uint8Array([0xed, 0x01]);
  const prefixedKey = new Uint8Array([...multicodecPrefix, ...publicKey]);

  // Encode as base58btc with 'z' prefix
  return 'z' + base58btcEncode(prefixedKey);
}

// ============================================================================
// DID Generation
// ============================================================================

export type DIDNetwork = 'mainnet' | 'testnet' | 'local';

export interface DIDGenerationResult {
  did: string;
  keyPair: KeyPair;
  didDocument: DIDDocument;
}

export interface DIDDocument {
  '@context': string[];
  id: string;
  controller: string | string[];
  verificationMethod: VerificationMethod[];
  authentication: string[];
  assertionMethod: string[];
  capabilityInvocation?: string[];
  capabilityDelegation?: string[];
  service: DIDService[];
  datMetadata: DATMetadata;
}

interface VerificationMethod {
  id: string;
  type: string;
  controller: string;
  publicKeyMultibase: string;
}

export interface DIDService {
  id: string;
  type: string;
  serviceEndpoint: string;
}

interface DATMetadata {
  version: string;
  created: string;
  updated: string;
  deactivated?: boolean;
  deactivatedAt?: string;
  agentType: string;
  runtimeEnvironment: string;
  frameworkId?: string;
}

/**
 * Generate a new DID for an agent
 */
export async function generateAgentDID(
  network: DIDNetwork = 'mainnet',
  options: {
    agentType?: 'autonomous' | 'assisted' | 'supervised';
    runtimeEnvironment?: 'cloud' | 'edge' | 'local' | 'hybrid';
    frameworkId?: string;
    controllerDid?: string;
    baseUrl?: string;
  } = {}
): Promise<DIDGenerationResult> {
  const keyPair = await generateKeyPair();
  const uniqueId = generateUniqueId();
  const did = `did:dat:${network}:agent_${uniqueId}`;

  const now = new Date().toISOString();
  const controller = options.controllerDid || did;
  const baseUrl = options.baseUrl || 'https://api.dat.io';

  const didDocument: DIDDocument = {
    '@context': [
      'https://www.w3.org/ns/did/v1',
      'https://dat.io/ns/v1',
    ],
    id: did,
    controller,
    verificationMethod: [
      {
        id: `${did}#primary`,
        type: 'Ed25519VerificationKey2020',
        controller: did,
        publicKeyMultibase: keyPair.publicKeyMultibase,
      },
    ],
    authentication: [`${did}#primary`],
    assertionMethod: [`${did}#primary`],
    service: [
      {
        id: `${did}#agent-card`,
        type: 'AgentCard',
        serviceEndpoint: `${baseUrl}/agents/${uniqueId}/card`,
      },
    ],
    datMetadata: {
      version: '1.0.0',
      created: now,
      updated: now,
      agentType: options.agentType || 'autonomous',
      runtimeEnvironment: options.runtimeEnvironment || 'cloud',
      frameworkId: options.frameworkId,
    },
  };

  return {
    did,
    keyPair,
    didDocument,
  };
}

/**
 * Generate a DID for an organization
 */
export async function generateOrganizationDID(
  network: DIDNetwork = 'mainnet',
  organizationName: string
): Promise<DIDGenerationResult> {
  const keyPair = await generateKeyPair();
  const slug = slugify(organizationName);
  const uniqueSuffix = generateShortId();
  const did = `did:dat:${network}:org_${slug}_${uniqueSuffix}`;

  const now = new Date().toISOString();

  const didDocument: DIDDocument = {
    '@context': [
      'https://www.w3.org/ns/did/v1',
      'https://dat.io/ns/v1',
    ],
    id: did,
    controller: did,
    verificationMethod: [
      {
        id: `${did}#primary`,
        type: 'Ed25519VerificationKey2020',
        controller: did,
        publicKeyMultibase: keyPair.publicKeyMultibase,
      },
    ],
    authentication: [`${did}#primary`],
    assertionMethod: [`${did}#primary`],
    service: [],
    datMetadata: {
      version: '1.0.0',
      created: now,
      updated: now,
      agentType: 'autonomous',
      runtimeEnvironment: 'cloud',
    },
  };

  return {
    did,
    keyPair,
    didDocument,
  };
}

/**
 * Generate a DID for a human user
 */
export async function generateHumanDID(
  network: DIDNetwork = 'mainnet'
): Promise<DIDGenerationResult> {
  const keyPair = await generateKeyPair();
  const uniqueId = generateUniqueId();
  const did = `did:dat:${network}:human_${uniqueId}`;

  const now = new Date().toISOString();

  const didDocument: DIDDocument = {
    '@context': [
      'https://www.w3.org/ns/did/v1',
      'https://dat.io/ns/v1',
    ],
    id: did,
    controller: did,
    verificationMethod: [
      {
        id: `${did}#primary`,
        type: 'Ed25519VerificationKey2020',
        controller: did,
        publicKeyMultibase: keyPair.publicKeyMultibase,
      },
    ],
    authentication: [`${did}#primary`],
    assertionMethod: [`${did}#primary`],
    service: [],
    datMetadata: {
      version: '1.0.0',
      created: now,
      updated: now,
      agentType: 'supervised',
      runtimeEnvironment: 'local',
    },
  };

  return {
    did,
    keyPair,
    didDocument,
  };
}

// ============================================================================
// Signing and Verification
// ============================================================================

export interface SignedMessage {
  payload: string;
  signature: string;
  signerDid: string;
  timestamp: number;
  nonce: string;
}

/**
 * Sign a message with an Ed25519 private key
 */
export async function signMessage(
  message: string | object,
  privateKey: Uint8Array | string,
  signerDid: string
): Promise<SignedMessage> {
  const timestamp = Date.now();
  const nonce = generateNonce();

  const payload = typeof message === 'string' ? message : JSON.stringify(message);
  const dataToSign = `${payload}:${timestamp}:${nonce}`;
  const messageBytes = utf8ToBytes(dataToSign);
  const messageHash = sha256(messageBytes);

  const privKeyBytes = typeof privateKey === 'string'
    ? hexToBytes(privateKey)
    : privateKey;

  const signature = await ed25519.signAsync(messageHash, privKeyBytes);

  return {
    payload: Buffer.from(payload).toString('base64'),
    signature: bytesToHex(signature),
    signerDid,
    timestamp,
    nonce,
  };
}

/**
 * Sign a message synchronously
 */
export function signMessageSync(
  message: string | object,
  privateKey: Uint8Array | string,
  signerDid: string
): SignedMessage {
  const timestamp = Date.now();
  const nonce = generateNonce();

  const payload = typeof message === 'string' ? message : JSON.stringify(message);
  const dataToSign = `${payload}:${timestamp}:${nonce}`;
  const messageBytes = utf8ToBytes(dataToSign);
  const messageHash = sha256(messageBytes);

  const privKeyBytes = typeof privateKey === 'string'
    ? hexToBytes(privateKey)
    : privateKey;

  const signature = ed25519.sign(messageHash, privKeyBytes);

  return {
    payload: Buffer.from(payload).toString('base64'),
    signature: bytesToHex(signature),
    signerDid,
    timestamp,
    nonce,
  };
}

/**
 * Verify a signed message
 */
export async function verifySignature(
  signedMessage: SignedMessage,
  publicKey: Uint8Array | string
): Promise<boolean> {
  try {
    const payload = Buffer.from(signedMessage.payload, 'base64').toString();
    const dataToSign = `${payload}:${signedMessage.timestamp}:${signedMessage.nonce}`;
    const messageBytes = utf8ToBytes(dataToSign);
    const messageHash = sha256(messageBytes);

    const pubKeyBytes = typeof publicKey === 'string'
      ? hexToBytes(publicKey)
      : publicKey;

    const signatureBytes = hexToBytes(signedMessage.signature);

    return await ed25519.verifyAsync(signatureBytes, messageHash, pubKeyBytes);
  } catch {
    return false;
  }
}

/**
 * Verify signature synchronously
 */
export function verifySignatureSync(
  signedMessage: SignedMessage,
  publicKey: Uint8Array | string
): boolean {
  try {
    const payload = Buffer.from(signedMessage.payload, 'base64').toString();
    const dataToSign = `${payload}:${signedMessage.timestamp}:${signedMessage.nonce}`;
    const messageBytes = utf8ToBytes(dataToSign);
    const messageHash = sha256(messageBytes);

    const pubKeyBytes = typeof publicKey === 'string'
      ? hexToBytes(publicKey)
      : publicKey;

    const signatureBytes = hexToBytes(signedMessage.signature);

    return ed25519.verify(signatureBytes, messageHash, pubKeyBytes);
  } catch {
    return false;
  }
}

// ============================================================================
// DID Parsing and Validation
// ============================================================================

export interface ParsedDID {
  method: string;
  network: DIDNetwork;
  type: 'agent' | 'org' | 'human' | 'verifier';
  identifier: string;
  full: string;
}

/**
 * Parse a DAT DID string
 */
export function parseDID(did: string): ParsedDID | null {
  const regex = /^did:dat:(mainnet|testnet|local):(agent|org|human|verifier)_(.+)$/;
  const match = did.match(regex);

  if (!match) {
    return null;
  }

  return {
    method: 'dat',
    network: match[1] as DIDNetwork,
    type: match[2] as 'agent' | 'org' | 'human' | 'verifier',
    identifier: match[3],
    full: did,
  };
}

/**
 * Validate a DID format
 */
export function isValidDID(did: string): boolean {
  return parseDID(did) !== null;
}

// ============================================================================
// API Key Generation
// ============================================================================

/**
 * Generate a secure API key for agent authentication
 */
export function generateAPIKey(): string {
  const bytes = ed25519.utils.randomPrivateKey().slice(0, 32);
  const key = bytesToHex(bytes);
  return `dat_${key}`;
}

/**
 * Hash an API key for storage
 */
export function hashAPIKey(apiKey: string): string {
  const bytes = utf8ToBytes(apiKey);
  return bytesToHex(sha256(bytes));
}

/**
 * Verify an API key against its hash
 */
export function verifyAPIKey(apiKey: string, hash: string): boolean {
  return hashAPIKey(apiKey) === hash;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Generate a unique identifier
 */
function generateUniqueId(): string {
  return uuidv4().replace(/-/g, '').substring(0, 16);
}

/**
 * Generate a short unique ID
 */
function generateShortId(): string {
  return uuidv4().replace(/-/g, '').substring(0, 8);
}

/**
 * Generate a cryptographic nonce
 */
export function generateNonce(): string {
  const bytes = ed25519.utils.randomPrivateKey().slice(0, 16);
  return bytesToHex(bytes);
}

/**
 * Slugify a string
 */
function slugify(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .substring(0, 32);
}

// ============================================================================
// Base58btc Encoding (simplified implementation)
// ============================================================================

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE = BigInt(58);

function base58btcEncode(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';

  // Count leading zeros
  let zeros = 0;
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) {
    zeros++;
  }

  // Convert to BigInt
  let num = BigInt(0);
  for (const byte of bytes) {
    num = num * BigInt(256) + BigInt(byte);
  }

  // Encode
  let encoded = '';
  while (num > 0) {
    const remainder = Number(num % BASE);
    num = num / BASE;
    encoded = ALPHABET[remainder] + encoded;
  }

  // Add leading '1's for zeros
  return ALPHABET[0].repeat(zeros) + encoded;
}

// ============================================================================
// Exports
// ============================================================================

// ============================================================================
// Verifier DID Generation
// ============================================================================

/**
 * Generate a DID for a verifier node in the DVN
 */
export async function generateVerifierDID(
  network: DIDNetwork = 'mainnet',
  options: {
    controllerDid?: string;
    baseUrl?: string;
  } = {}
): Promise<DIDGenerationResult> {
  const keyPair = await generateKeyPair();
  const uniqueId = generateUniqueId();
  const did = `did:dat:${network}:verifier_${uniqueId}`;

  const now = new Date().toISOString();
  const controller = options.controllerDid || did;

  const didDocument: DIDDocument = {
    '@context': [
      'https://www.w3.org/ns/did/v1',
      'https://dat.io/ns/v1',
    ],
    id: did,
    controller,
    verificationMethod: [
      {
        id: `${did}#primary`,
        type: 'Ed25519VerificationKey2020',
        controller: did,
        publicKeyMultibase: keyPair.publicKeyMultibase,
      },
    ],
    authentication: [`${did}#primary`],
    assertionMethod: [`${did}#primary`],
    service: [
      {
        id: `${did}#verifier`,
        type: 'VerifierEndpoint',
        serviceEndpoint: options.baseUrl || 'https://api.dat.io',
      },
    ],
    datMetadata: {
      version: '1.0.0',
      created: now,
      updated: now,
      agentType: 'autonomous',
      runtimeEnvironment: 'cloud',
    },
  };

  return {
    did,
    keyPair,
    didDocument,
  };
}

// ============================================================================
// Weighted Multi-Sig Helpers (DVN)
// ============================================================================

export interface WeightedVote {
  signature: string;
  weight: number;
  publicKey: string;
  decision: 'approve' | 'reject' | 'abstain';
}

export interface ConsensusResult {
  passed: boolean;
  approvalWeight: number;
  rejectionWeight: number;
  totalWeight: number;
  threshold: number;
}

/**
 * Calculate weighted multi-sig consensus from DVN votes
 */
export function calculateWeightedConsensus(
  votes: WeightedVote[],
  threshold: number
): ConsensusResult {
  let approvalWeight = 0;
  let rejectionWeight = 0;
  let totalWeight = 0;

  for (const vote of votes) {
    if (vote.decision === 'abstain') continue;
    totalWeight += vote.weight;
    if (vote.decision === 'approve') {
      approvalWeight += vote.weight;
    } else {
      rejectionWeight += vote.weight;
    }
  }

  const passed = totalWeight > 0 && (approvalWeight / totalWeight) >= threshold;

  return {
    passed,
    approvalWeight,
    rejectionWeight,
    totalWeight,
    threshold,
  };
}

// ============================================================================
// TEE Quote Hashing
// ============================================================================

/**
 * Hash a raw TEE attestation quote for storage and comparison
 */
export function hashQuote(rawQuote: Uint8Array): string {
  return bytesToHex(sha256(rawQuote));
}

// ============================================================================
// Exports
// ============================================================================

export {
  bytesToHex,
  hexToBytes,
  utf8ToBytes,
  sha256,
};
