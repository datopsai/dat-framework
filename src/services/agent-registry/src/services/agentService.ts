// ============================================================================
// Agent Service - Core business logic for agent management
// ============================================================================

import {
  generateAgentDID,
  generateAPIKey,
  hashAPIKey,
  parseDID,
  isValidDID,
} from '@dat/crypto';
import { DATError, ErrorCodes } from '@dat/identity-common';
import { logger } from '../index.js';
import { emitWebhookEvent } from './webhookEventEmitter.js';
import { WebhookEventType } from '../types/webhooks.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Types
// ============================================================================

export interface AgentRegistrationInput {
  name: string;
  description?: string;
  version: string;
  agentType?: string;
  providerOrgDid: string;
  capabilities: {
    protocols: string[];
    actions: Array<{
      name: string;
      description: string;
      inputSchema?: Record<string, unknown>;
      outputSchema?: Record<string, unknown>;
      riskLevel: 'low' | 'medium' | 'high' | 'critical';
      requiresHumanApproval?: boolean;
      spendingLimit?: {
        maxAmount: number;
        currency: string;
        period: string;
      };
    }>;
    dataAccess: string[];
    externalServices: string[];
  };
  endpoints: {
    primary: string;
    healthCheck?: string;
    webhook?: string;
  };
  compliance?: {
    gdpr: boolean;
    ccpa: boolean;
    euAiAct?: {
      riskCategory: string;
      transparencyCompliant: boolean;
    };
  };
}

export interface AgentUpdateInput {
  name?: string;
  description?: string;
  version?: string;
  publicKey?: string;
  capabilities?: AgentRegistrationInput['capabilities'];
  endpoints?: AgentRegistrationInput['endpoints'];
  compliance?: AgentRegistrationInput['compliance'];
}

// ============================================================================
// Agent Registration
// ============================================================================

export async function registerAgent(input: AgentRegistrationInput) {
  logger.info('Registering new agent', { name: input.name, orgDid: input.providerOrgDid });

  // Verify organization exists
  const org = await prisma.organization.findUnique({
    where: { did: input.providerOrgDid },
  });

  if (!org) {
    throw new DATError(
      ErrorCodes.ORGANIZATION_NOT_FOUND,
      'Provider organization not found',
      404
    );
  }

  // Generate DID and keys
  const network = (process.env.DAT_NETWORK || 'testnet') as 'mainnet' | 'testnet' | 'local';
  const didResult = await generateAgentDID(network, {
    agentType: 'autonomous',
    runtimeEnvironment: 'cloud',
    controllerDid: input.providerOrgDid,
    baseUrl: process.env.API_BASE_URL || 'https://api.dat.io',
  });

  // Generate API key
  const apiKey = generateAPIKey();
  const apiKeyHash = hashAPIKey(apiKey);

  // Build agent card
  const agentCard = buildAgentCard({
    did: didResult.did,
    input,
    organizationName: org.name,
  });

  // Create agent and API key in transaction
  const agent = await prisma.$transaction(async (tx: any) => {
    const newAgent = await tx.agent.create({
      data: {
        did: didResult.did,
        name: input.name,
        description: input.description,
        version: input.version,
        providerOrgDid: input.providerOrgDid,
        agentCard: agentCard as any,
        didDocument: didResult.didDocument as any,
        publicKey: didResult.keyPair.publicKeyHex,
        verificationStatus: 'pending',
        trustScore: 0,
      },
    });

    await tx.agentAPIKey.create({
      data: {
        agentDid: newAgent.did,
        keyHash: apiKeyHash,
        name: 'Primary API Key',
        permissions: ['read', 'write'],
      },
    });

    return newAgent;
  });

  logger.info('Agent registered successfully', { did: agent.did });

  // Emit webhook event for agent registration
  emitWebhookEvent(
    agent.did,
    WebhookEventType.AGENT_REGISTERED,
    'agent',
    agent.did,
    {
      agentDid: agent.did,
      name: agent.name,
      providerOrgDid: agent.providerOrgDid,
      version: input.version,
    }
  ).catch((err) => logger.error('Failed to emit agent.registered webhook:', err));

  return {
    agent,
    apiKey, // Only returned once!
    didDocument: didResult.didDocument,
    agentCard,
  };
}

// ============================================================================
// Agent Retrieval
// ============================================================================

export async function getAgentByDID(did: string) {
  if (!isValidDID(did)) {
    throw new DATError(ErrorCodes.INVALID_DID, 'Invalid DID format', 400);
  }

  const agent = await prisma.agent.findUnique({
    where: { did },
    include: {
      organization: true,
      attestations: {
        where: {
          expiresAt: { gt: new Date() },
        },
      },
    },
  });

  if (!agent) {
    throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Agent not found', 404);
  }

  return agent;
}

export async function getAgentCard(did: string) {
  const agent = await getAgentByDID(did);
  return agent.agentCard;
}

/**
 * Get verified agents (public endpoint for demos/discovery)
 */
export async function getVerifiedAgents(limit: number = 10) {
  return prisma.agent.findMany({
    where: {
      verificationStatus: 'verified',
      enabled: true,
    },
    take: limit,
    orderBy: { createdAt: 'desc' },
    select: {
      did: true,
      name: true,
      description: true,
      verificationStatus: true,
      createdAt: true,
    },
  });
}

export async function listAgents(options: {
  orgDid?: string;
  status?: string;
  limit?: number;
  offset?: number;
}) {
  const { orgDid, status, limit = 50, offset = 0 } = options;

  const where: any = {};

  if (orgDid) {
    where.providerOrgDid = orgDid;
  }

  if (status) {
    where.verificationStatus = status;
  }

  const [agents, total] = await Promise.all([
    prisma.agent.findMany({
      where,
      take: limit,
      skip: offset,
      orderBy: { createdAt: 'desc' },
      include: {
        organization: {
          select: { name: true, did: true },
        },
      },
    }),
    prisma.agent.count({ where }),
  ]);

  return {
    agents,
    pagination: {
      total,
      limit,
      offset,
      hasMore: offset + agents.length < total,
    },
  };
}

// ============================================================================
// Agent Updates
// ============================================================================

export async function updateAgent(did: string, input: AgentUpdateInput) {
  const agent = await getAgentByDID(did);

  const updatedAgentCard = {
    ...(agent.agentCard as Record<string, any>),
  };

  if (input.name) updatedAgentCard.name = input.name;
  if (input.description) updatedAgentCard.description = input.description;
  if (input.version) updatedAgentCard.version = input.version;
  if (input.capabilities) updatedAgentCard.capabilities = input.capabilities;
  if (input.endpoints) updatedAgentCard.endpoints = input.endpoints;
  if (input.compliance) updatedAgentCard.compliance = input.compliance;

  // Also update datMetadata.updated in the DID Document (W3C DID Core compliance)
  const currentDidDoc = agent.didDocument as Record<string, any>;
  const updatedDidDoc = {
    ...currentDidDoc,
    datMetadata: {
      ...currentDidDoc.datMetadata,
      updated: new Date().toISOString(),
    },
  };

  const updated = await prisma.agent.update({
    where: { did },
    data: {
      name: input.name,
      description: input.description,
      version: input.version,
      publicKey: input.publicKey,
      agentCard: updatedAgentCard as any,
      didDocument: updatedDidDoc as any,
      updatedAt: new Date(),
    },
  });

  logger.info('Agent updated', { did });

  // Emit webhook event for agent updated
  emitWebhookEvent(
    did,
    WebhookEventType.AGENT_UPDATED,
    'agent',
    did,
    {
      agentDid: did,
      updatedFields: Object.keys(input).filter((k) => input[k as keyof AgentUpdateInput] !== undefined),
    }
  ).catch((err) => logger.error('Failed to emit agent.updated webhook:', err));

  return updated;
}

export async function disableAgent(did: string) {
  await getAgentByDID(did);

  const updated = await prisma.agent.update({
    where: { did },
    data: {
      enabled: false,
      updatedAt: new Date(),
    },
  });

  logger.info('Agent disabled', { did });

  // Emit webhook event for agent disabled
  emitWebhookEvent(
    did,
    WebhookEventType.AGENT_DISABLED,
    'agent',
    did,
    { agentDid: did, reason: 'Manually disabled' }
  ).catch((err) => logger.error('Failed to emit agent.disabled webhook:', err));

  return updated;
}

export async function enableAgent(did: string) {
  await getAgentByDID(did);

  const updated = await prisma.agent.update({
    where: { did },
    data: {
      enabled: true,
      updatedAt: new Date(),
    },
  });

  logger.info('Agent enabled', { did });

  // Emit webhook event for agent enabled
  emitWebhookEvent(
    did,
    WebhookEventType.AGENT_ENABLED,
    'agent',
    did,
    { agentDid: did }
  ).catch((err) => logger.error('Failed to emit agent.enabled webhook:', err));

  return updated;
}

// ============================================================================
// W3C DID Document Operations
// ============================================================================

/**
 * Update a DID Document's service endpoints or controller.
 * W3C DID Core Section 5.3: Update operation.
 */
export async function updateDIDDocument(did: string, updates: {
  service?: Array<{ id: string; type: string; serviceEndpoint: string }>;
  controller?: string;
}) {
  const agent = await getAgentByDID(did);
  const currentDidDoc = agent.didDocument as Record<string, any>;

  // Reject updates on deactivated DIDs
  if (currentDidDoc.datMetadata?.deactivated) {
    throw new DATError(ErrorCodes.INVALID_DID, 'Cannot update a deactivated DID', 410);
  }

  const updatedDidDoc = { ...currentDidDoc };
  if (updates.service !== undefined) {
    updatedDidDoc.service = updates.service;
  }
  if (updates.controller !== undefined) {
    updatedDidDoc.controller = updates.controller;
  }
  updatedDidDoc.datMetadata = {
    ...currentDidDoc.datMetadata,
    updated: new Date().toISOString(),
  };

  const updated = await prisma.agent.update({
    where: { did },
    data: {
      didDocument: updatedDidDoc as any,
      updatedAt: new Date(),
    },
  });

  logger.info('DID Document updated', { did, updatedFields: Object.keys(updates) });

  emitWebhookEvent(
    did,
    WebhookEventType.AGENT_UPDATED,
    'agent',
    did,
    { agentDid: did, operation: 'did_document_update', updatedFields: Object.keys(updates) }
  ).catch((err) => logger.error('Failed to emit did.updated webhook:', err));

  return updated;
}

/**
 * Permanently deactivate a DID. Per W3C DID Core, deactivation is irreversible.
 * Sets datMetadata.deactivated = true, disables agent, revokes all API keys.
 */
export async function deactivateAgent(did: string) {
  const agent = await getAgentByDID(did);
  const currentDidDoc = agent.didDocument as Record<string, any>;

  // Already deactivated
  if (currentDidDoc.datMetadata?.deactivated) {
    throw new DATError(ErrorCodes.INVALID_DID, 'DID is already deactivated', 410);
  }

  const now = new Date().toISOString();
  const deactivatedDidDoc = {
    ...currentDidDoc,
    datMetadata: {
      ...currentDidDoc.datMetadata,
      updated: now,
      deactivated: true,
      deactivatedAt: now,
    },
  };

  // Deactivate the agent and update DID Document in a transaction
  const updated = await prisma.$transaction(async (tx: any) => {
    const result = await tx.agent.update({
      where: { did },
      data: {
        enabled: false,
        didDocument: deactivatedDidDoc as any,
        updatedAt: new Date(),
      },
    });

    // Revoke all API keys
    await tx.agentAPIKey.updateMany({
      where: { agentDid: did, revoked: false },
      data: { revoked: true, revokedAt: new Date() },
    });

    return result;
  });

  logger.info('DID deactivated (permanent)', { did });

  emitWebhookEvent(
    did,
    WebhookEventType.AGENT_DISABLED,
    'agent',
    did,
    { agentDid: did, operation: 'did_deactivation', permanent: true }
  ).catch((err) => logger.error('Failed to emit did.deactivated webhook:', err));

  return updated;
}

// ============================================================================
// API Key Management
// ============================================================================

export async function rotateAPIKey(did: string, scopes?: string[]) {
  await getAgentByDID(did);

  // Revoke all existing keys
  await prisma.agentAPIKey.updateMany({
    where: { agentDid: did, revoked: false },
    data: { revoked: true, revokedAt: new Date() },
  });

  // Generate new key
  const apiKey = generateAPIKey();
  const apiKeyHash = hashAPIKey(apiKey);

  const permissions = scopes && scopes.length > 0 ? scopes : ['read', 'write'];

  await prisma.agentAPIKey.create({
    data: {
      agentDid: did,
      keyHash: apiKeyHash,
      name: 'Rotated API Key',
      permissions,
    },
  });

  logger.info('API key rotated', { did, scopes: permissions });

  return { apiKey, permissions }; // Only returned once!
}

export async function generateAdditionalAPIKey(did: string, name: string, scopes?: string[]) {
  await getAgentByDID(did);

  const apiKey = generateAPIKey();
  const apiKeyHash = hashAPIKey(apiKey);

  const permissions = scopes && scopes.length > 0 ? scopes : ['read', 'write'];

  const record = await prisma.agentAPIKey.create({
    data: {
      agentDid: did,
      keyHash: apiKeyHash,
      name: name || 'Additional API Key',
      permissions,
    },
  });

  logger.info('Additional API key generated', { did, keyId: record.id, scopes: permissions });

  return { apiKey, keyId: record.id, permissions }; // Only returned once!
}

export async function listAPIKeys(did: string) {
  await getAgentByDID(did);

  const keys = await prisma.agentAPIKey.findMany({
    where: { agentDid: did },
    select: {
      id: true,
      name: true,
      permissions: true,
      lastUsedAt: true,
      expiresAt: true,
      revoked: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  return keys;
}

export async function revokeAPIKey(did: string, keyId: string) {
  await getAgentByDID(did);

  const key = await prisma.agentAPIKey.findFirst({
    where: { id: keyId, agentDid: did },
  });

  if (!key) {
    throw new DATError(
      ErrorCodes.INVALID_API_KEY,
      'API key not found',
      404
    );
  }

  await prisma.agentAPIKey.update({
    where: { id: keyId },
    data: { revoked: true, revokedAt: new Date() },
  });

  logger.info('API key revoked', { did, keyId });

  return { revoked: true };
}

// ============================================================================
// Helper Functions
// ============================================================================

function buildAgentCard(params: {
  did: string;
  input: AgentRegistrationInput;
  organizationName: string;
}) {
  const { did, input, organizationName } = params;
  const now = new Date().toISOString();

  // Parse DID to get unique ID
  const parsed = parseDID(did);
  const agentId = parsed?.identifier || did;

  return {
    agentId: did,
    name: input.name,
    description: input.description || '',
    version: input.version,
    agentType: input.agentType || 'autonomous',
    provider: {
      organization: organizationName,
      organizationDid: input.providerOrgDid,
      contactEmail: '', // Will be filled from org
      website: '',
    },
    capabilities: input.capabilities,
    verification: {
      status: 'pending',
      level: null,
      verifiedAt: null,
      verifiedBy: null,
      attestations: [],
    },
    reputation: {
      trustScore: 0,
      totalInteractions: 0,
      successRate: 100,
      avgResponseTime: 0,
      fraudIncidents: 0,
      lastUpdated: now,
    },
    endpoints: input.endpoints,
    compliance: input.compliance || {
      gdpr: false,
      ccpa: false,
    },
  };
}
