// ============================================================================
// Organization Service - Business logic for organization management
// ============================================================================

import {
  generateOrganizationDID,
  generateAPIKey,
  hashAPIKey,
  isValidDID,
} from '@dat/crypto';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Types
// ============================================================================

export interface OrganizationRegistrationInput {
  name: string;
  contactEmail: string;
  website?: string;
}

export interface OrganizationUpdateInput {
  name?: string;
  contactEmail?: string;
  website?: string;
}

// ============================================================================
// Organization Registration
// ============================================================================

export async function registerOrganization(input: OrganizationRegistrationInput) {
  logger.info('Registering new organization', { name: input.name });

  // Check for duplicate email
  const existing = await prisma.organization.findFirst({
    where: { contactEmail: input.contactEmail },
  });

  if (existing) {
    throw new DATError(
      ErrorCodes.ORGANIZATION_ALREADY_EXISTS,
      'An organization with this email already exists',
      409
    );
  }

  // Generate DID and keys
  const network = (process.env.DAT_NETWORK || 'testnet') as 'mainnet' | 'testnet' | 'local';
  const didResult = await generateOrganizationDID(network, input.name);

  // Generate API key
  const apiKey = generateAPIKey();
  const apiKeyHash = hashAPIKey(apiKey);

  // Create organization
  const org = await prisma.organization.create({
    data: {
      did: didResult.did,
      name: input.name,
      contactEmail: input.contactEmail,
      website: input.website,
      publicKey: didResult.keyPair.publicKeyHex,
      didDocument: didResult.didDocument as any,
      apiKeyHash,
      verificationStatus: 'pending',
    },
  });

  logger.info('Organization registered successfully', { did: org.did });

  return {
    organization: {
      id: org.id,
      did: org.did,
      name: org.name,
      contactEmail: org.contactEmail,
      website: org.website,
      verificationStatus: org.verificationStatus,
      createdAt: org.createdAt,
    },
    apiKey, // Only returned once!
    didDocument: didResult.didDocument,
  };
}

// ============================================================================
// Organization Retrieval
// ============================================================================

export async function getOrganizationByDID(did: string) {
  if (!isValidDID(did)) {
    throw new DATError(ErrorCodes.INVALID_DID, 'Invalid DID format', 400);
  }

  const org = await prisma.organization.findUnique({
    where: { did },
    include: {
      agents: {
        select: {
          did: true,
          name: true,
          verificationStatus: true,
          trustScore: true,
          enabled: true,
          createdAt: true,
        },
      },
    },
  });

  if (!org) {
    throw new DATError(
      ErrorCodes.ORGANIZATION_NOT_FOUND,
      'Organization not found',
      404
    );
  }

  return {
    id: org.id,
    did: org.did,
    name: org.name,
    contactEmail: org.contactEmail,
    website: org.website,
    verificationStatus: org.verificationStatus,
    agentCount: org.agents.length,
    agents: org.agents,
    createdAt: org.createdAt,
    updatedAt: org.updatedAt,
  };
}

export async function listOrganizations(options: {
  status?: string;
  limit?: number;
  offset?: number;
}) {
  const { status, limit = 50, offset = 0 } = options;

  const where: any = {};

  if (status) {
    where.verificationStatus = status;
  }

  const [organizations, total] = await Promise.all([
    prisma.organization.findMany({
      where,
      take: limit,
      skip: offset,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        did: true,
        name: true,
        contactEmail: true,
        website: true,
        verificationStatus: true,
        createdAt: true,
        _count: {
          select: { agents: true },
        },
      },
    }),
    prisma.organization.count({ where }),
  ]);

  return {
    organizations: organizations.map((org: any) => ({
      ...org,
      agentCount: org._count.agents,
    })),
    pagination: {
      total,
      limit,
      offset,
      hasMore: offset + organizations.length < total,
    },
  };
}

// ============================================================================
// Organization Updates
// ============================================================================

export async function updateOrganization(
  did: string,
  input: OrganizationUpdateInput
) {
  await getOrganizationByDID(did);

  const updated = await prisma.organization.update({
    where: { did },
    data: {
      name: input.name,
      contactEmail: input.contactEmail,
      website: input.website,
      updatedAt: new Date(),
    },
  });

  logger.info('Organization updated', { did });

  return {
    id: updated.id,
    did: updated.did,
    name: updated.name,
    contactEmail: updated.contactEmail,
    website: updated.website,
    verificationStatus: updated.verificationStatus,
    updatedAt: updated.updatedAt,
  };
}

// ============================================================================
// API Key Management
// ============================================================================

export async function rotateOrganizationAPIKey(did: string) {
  await getOrganizationByDID(did);

  // Generate new key
  const apiKey = generateAPIKey();
  const apiKeyHash = hashAPIKey(apiKey);

  await prisma.organization.update({
    where: { did },
    data: { apiKeyHash },
  });

  logger.info('Organization API key rotated', { did });

  return { apiKey }; // Only returned once!
}

export async function verifyOrganizationAPIKey(
  did: string,
  apiKey: string
): Promise<boolean> {
  const org = await prisma.organization.findUnique({
    where: { did },
  });

  if (!org || !org.apiKeyHash) {
    return false;
  }

  return hashAPIKey(apiKey) === org.apiKeyHash;
}

// ============================================================================
// Organization Verification
// ============================================================================

export async function verifyOrganization(did: string, verifierId: string) {
  const org = await getOrganizationByDID(did);

  if (org.verificationStatus === 'verified') {
    throw new DATError(
      'ALREADY_VERIFIED',
      'Organization is already verified',
      400
    );
  }

  const updated = await prisma.organization.update({
    where: { did },
    data: {
      verificationStatus: 'verified',
      updatedAt: new Date(),
    },
  });

  logger.info('Organization verified', { did, verifierId });

  return {
    did: updated.did,
    verificationStatus: updated.verificationStatus,
    verifiedAt: updated.updatedAt,
  };
}

// ============================================================================
// Statistics
// ============================================================================

export async function getOrganizationStats(did: string) {
  await getOrganizationByDID(did);

  const [
    totalAgents,
    verifiedAgents,
    pendingAgents,
    totalTrustScore,
  ] = await Promise.all([
    prisma.agent.count({ where: { providerOrgDid: did } }),
    prisma.agent.count({
      where: { providerOrgDid: did, verificationStatus: 'verified' },
    }),
    prisma.agent.count({
      where: { providerOrgDid: did, verificationStatus: 'pending' },
    }),
    prisma.agent.aggregate({
      where: { providerOrgDid: did },
      _avg: { trustScore: true },
    }),
  ]);

  return {
    totalAgents,
    verifiedAgents,
    pendingAgents,
    averageTrustScore: totalTrustScore._avg.trustScore || 0,
  };
}
