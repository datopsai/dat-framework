// ============================================================================
// Built-in MCP Server: Credentials (10th server)
// Provides Verifiable Credential tools: list, verify, request, present
// Calls ZK service HTTP endpoints via safeFetch
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult, TaskContext } from '../types';
import { safeFetch, sanitizeOutput, truncateOutput } from '../lib/networkSecurity';
import { DATFrameworkAgent } from '../services/datAgentIdentity';

const ZK_SERVICE_URL = process.env.ZK_SERVICE_URL || 'http://zk-service:3011';

/** Get agent DID from singleton identity manager */
function getAgentDid(): string {
  const agent = DATFrameworkAgent.getInstance();
  return agent.isReady() ? agent.getDID() : '';
}

// ============================================================================
// Tool Definitions
// ============================================================================

export const CREDENTIALS_TOOLS: MCPToolDefinition[] = [
  {
    name: 'list_credentials',
    description: 'List Verifiable Credentials held by your agent or another agent. Use this to see what credentials have been issued (e.g., trust attestations, org membership proofs, badges).',
    inputSchema: {
      type: 'object',
      properties: {
        subjectDid: { type: 'string', description: 'Agent DID to list credentials for (defaults to your own DID)' },
        type: { type: 'string', description: 'Filter by VC type: DATTrustCredential, DATOrgMembershipCredential, DATAgentVerificationCredential, DATBadgeCredential' },
        credential_status: { type: 'string', description: 'Filter by credential lifecycle: active, revoked, expired (default: active)' },
        limit: { type: 'number', description: 'Max results (default: 20)' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'verify_credential',
    description: 'Verify an incoming Verifiable Credential or Verifiable Presentation. Checks signature validity, expiry, and revocation status. Use when another agent presents a credential to you.',
    inputSchema: {
      type: 'object',
      properties: {
        credential: { type: 'object', description: 'The W3C Verifiable Credential JSON document to verify' },
        presentation: { type: 'object', description: 'The W3C Verifiable Presentation JSON document to verify (alternative to credential)' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'request_credential',
    description: 'Request a new Verifiable Credential from the DAT platform. You can request trust attestations, org membership proofs, verification credentials, or badge credentials.',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: 'VC type: DATTrustCredential (trust above threshold), DATOrgMembershipCredential, DATAgentVerificationCredential, DATBadgeCredential',
        },
        claims: {
          type: 'object',
          description: 'Claims for the credential. For DATTrustCredential: { trustThreshold: 70, trustAboveThreshold: true }. For DATOrgMembershipCredential: { organizationDid, organizationName, role }.',
        },
        subjectDid: { type: 'string', description: 'Agent DID to issue credential for (defaults to your own DID)' },
      },
      required: ['type', 'claims'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'present_credential',
    description: 'Generate a Zero-Knowledge Proof presentation from a held Verifiable Credential. This creates a W3C Verifiable Presentation with a Groth16 ZKP proving claims without revealing raw data. For example, prove trust > 70 without revealing the actual score.',
    inputSchema: {
      type: 'object',
      properties: {
        credentialId: { type: 'string', description: 'UUID of the held credential to present' },
        challenge: { type: 'string', description: 'Challenge string from the verifier (for freshness)' },
        domain: { type: 'string', description: 'Domain of the verifier requesting the presentation' },
      },
      required: ['credentialId'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'OPEN',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeCredentialsTool(
  toolName: string,
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'list_credentials':
        return await handleListCredentials(args, taskContext);
      case 'verify_credential':
        return await handleVerifyCredential(args);
      case 'request_credential':
        return await handleRequestCredential(args, taskContext);
      case 'present_credential':
        return await handlePresentCredential(args, taskContext);
      default:
        return { success: false, output: '', error: `Unknown credentials tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.error(`Credentials tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: `Credential operation failed: ${error.message}` };
  }
}

// ============================================================================
// Tool Handlers
// ============================================================================

async function handleListCredentials(
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const subjectDid = String(args.subjectDid || getAgentDid() || '');
  if (!subjectDid) {
    return { success: false, output: '', error: 'No agent DID available. Provide subjectDid parameter.' };
  }

  const params = new URLSearchParams();
  params.set('subjectDid', subjectDid);
  if (args.type) params.set('type', String(args.type));
  if (args.credential_status || args.status) params.set('status', String(args.credential_status || args.status));
  params.set('limit', String(args.limit || 20));

  const url = `${ZK_SERVICE_URL}/api/v1/zk/vc?${params.toString()}`;

  const resp = await safeFetch(url, { method: 'GET', allowInternalHosts: true });
  if (!resp.ok) {
    return { success: false, output: '', error: `Failed to list credentials: ${resp.status} ${resp.body}` };
  }

  const data = JSON.parse(resp.body) as any;
  const credentials = data?.data?.credentials || [];

  if (credentials.length === 0) {
    return { success: true, output: `No credentials found for ${subjectDid}.` };
  }

  const lines = credentials.map((c: any, i: number) => {
    const types = (c.type || []).filter((t: string) => t !== 'VerifiableCredential').join(', ');
    return `${i + 1}. [${c.status}] ${types}\n   ID: ${c.id}\n   Issuer: ${c.issuerDid}\n   Issued: ${c.issuanceDate}\n   Expires: ${c.expirationDate || 'never'}`;
  });

  const output = `Found ${credentials.length} credential(s) for ${subjectDid}:\n\n${lines.join('\n\n')}`;
  return { success: true, output: truncateOutput(output) };
}

async function handleVerifyCredential(args: Record<string, unknown>): Promise<ToolResult> {
  // Verify a VC or VP
  if (args.presentation) {
    const url = `${ZK_SERVICE_URL}/api/v1/zk/vc/presentations/verify`;
    const resp = await safeFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presentation: args.presentation }),
      allowInternalHosts: true,
    });

    if (!resp.ok) {
      return { success: false, output: '', error: `Presentation verification failed: ${resp.status} ${resp.body}` };
    }

    const data = JSON.parse(resp.body) as any;
    const result = data?.data;
    const output = formatVerificationResult(result, 'Presentation');
    return { success: true, output: sanitizeOutput(output) };
  }

  if (args.credential) {
    const url = `${ZK_SERVICE_URL}/api/v1/zk/vc/verify`;
    const resp = await safeFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: args.credential }),
      allowInternalHosts: true,
    });

    if (!resp.ok) {
      return { success: false, output: '', error: `Credential verification failed: ${resp.status} ${resp.body}` };
    }

    const data = JSON.parse(resp.body) as any;
    const result = data?.data;
    const output = formatVerificationResult(result, 'Credential');
    return { success: true, output: sanitizeOutput(output) };
  }

  return { success: false, output: '', error: 'Provide either a "credential" or "presentation" to verify.' };
}

async function handleRequestCredential(
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const type = String(args.type || '');
  if (!type) {
    return { success: false, output: '', error: 'VC type is required (e.g., DATTrustCredential).' };
  }

  const claims = args.claims as Record<string, unknown>;
  if (!claims || typeof claims !== 'object') {
    return { success: false, output: '', error: 'Claims object is required.' };
  }

  const subjectDid = String(args.subjectDid || getAgentDid() || '');
  if (!subjectDid) {
    return { success: false, output: '', error: 'No agent DID available. Provide subjectDid parameter.' };
  }

  const url = `${ZK_SERVICE_URL}/api/v1/zk/vc/issue`;
  const resp = await safeFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subjectDid,
      type,
      claims,
    }),
    allowInternalHosts: true,
  });

  if (!resp.ok) {
    return { success: false, output: '', error: `Failed to request credential: ${resp.status} ${resp.body}` };
  }

  const data = JSON.parse(resp.body) as any;
  const vc = data?.data;

  const vcTypes = (vc?.type || []).filter((t: string) => t !== 'VerifiableCredential').join(', ');
  const output = [
    `Credential issued successfully!`,
    `  Type: ${vcTypes}`,
    `  ID: ${vc?.id}`,
    `  Issuer: ${vc?.issuer}`,
    `  Subject: ${vc?.credentialSubject?.id}`,
    `  Issued: ${vc?.issuanceDate}`,
    `  Expires: ${vc?.expirationDate || 'never'}`,
    `  Proof: ${vc?.proof?.type}`,
  ].join('\n');

  return { success: true, output };
}

async function handlePresentCredential(
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const credentialId = String(args.credentialId || '');
  if (!credentialId) {
    return { success: false, output: '', error: 'credentialId is required.' };
  }

  const holderDid = getAgentDid();
  if (!holderDid) {
    return { success: false, output: '', error: 'No agent DID available for holder.' };
  }

  const url = `${ZK_SERVICE_URL}/api/v1/zk/vc/presentations`;
  const resp = await safeFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      credentialId,
      holderDid,
      challenge: args.challenge ? String(args.challenge) : undefined,
      domain: args.domain ? String(args.domain) : undefined,
    }),
    allowInternalHosts: true,
  });

  if (!resp.ok) {
    return { success: false, output: '', error: `Failed to create presentation: ${resp.status} ${resp.body}` };
  }

  const data = JSON.parse(resp.body) as any;
  const vp = data?.data;

  const proofType = vp?.proof?.type || 'unknown';
  const circuitId = vp?.proof?.circuitId || '';
  const output = [
    `Verifiable Presentation created!`,
    `  Holder: ${vp?.holder}`,
    `  Proof type: ${proofType}`,
    circuitId ? `  Circuit: ${circuitId}` : '',
    `  Challenge: ${vp?.proof?.challenge || 'none'}`,
    `  Public signals: ${(vp?.proof?.publicSignals || []).length} values`,
    '',
    `The presentation contains a ${proofType === 'Groth16Proof2024' ? 'zero-knowledge proof' : 'digital signature'} ` +
    `that proves the credential claims without revealing raw data.`,
    '',
    `Share this presentation with the verifier. They can verify it at:`,
    `  POST ${ZK_SERVICE_URL}/api/v1/zk/vc/presentations/verify`,
  ].filter(Boolean).join('\n');

  return { success: true, output };
}

// ============================================================================
// Helpers
// ============================================================================

function formatVerificationResult(result: any, kind: string): string {
  if (!result) return `${kind} verification returned no result.`;

  const valid = result.valid ? 'VALID' : 'INVALID';
  const lines = [`${kind} verification: ${valid}`];

  if (result.checks) {
    lines.push(`  Signature: ${result.checks.signature ? 'pass' : 'fail'}`);
    lines.push(`  Expiry: ${result.checks.expiry ? 'pass' : 'fail'}`);
    lines.push(`  Revocation: ${result.checks.revocation ? 'pass' : 'fail'}`);
  }

  if (result.holder) lines.push(`  Holder: ${result.holder}`);
  if (result.proofType) lines.push(`  Proof type: ${result.proofType}`);
  if (result.circuitId) lines.push(`  Circuit: ${result.circuitId}`);
  if (result.publicSignals) lines.push(`  Public signals: ${result.publicSignals.length} values`);
  if (result.error) lines.push(`  Error: ${result.error}`);

  return lines.join('\n');
}
