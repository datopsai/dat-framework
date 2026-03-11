// ============================================================================
// Verifiable Credential Type Definitions
// W3C JSON-LD VC types for the DAT platform
// ============================================================================

import { z } from 'zod';

// ============================================================================
// W3C VC Base Types
// ============================================================================

export const W3C_CREDENTIALS_V1 = 'https://www.w3.org/2018/credentials/v1';
export const DAT_CREDENTIALS_V1 = 'https://dat.io/credentials/v1';

export const DEFAULT_CONTEXT = [W3C_CREDENTIALS_V1, DAT_CREDENTIALS_V1] as const;

export type ProofType = 'Ed25519Signature2020' | 'Groth16Proof2024';

export interface VCProof {
  type: ProofType;
  created: string;
  verificationMethod: string;
  proofPurpose: string;
  proofValue?: string; // Ed25519Signature2020 — multibase signature
  circuitId?: string;  // Groth16Proof2024
  proofData?: { pi_a: string[]; pi_b: string[][]; pi_c: string[] };
  publicSignals?: string[];
  nonce?: string;
  challenge?: string;
}

export interface VerifiableCredentialDoc {
  '@context': readonly string[] | string[];
  id: string;
  type: string[];
  issuer: string;
  issuanceDate: string;
  expirationDate?: string;
  credentialSubject: Record<string, unknown> & { id: string };
  proof: VCProof;
}

export interface VerifiablePresentationDoc {
  '@context': readonly string[] | string[];
  type: string[];
  holder: string;
  verifiableCredential: VerifiableCredentialDoc[];
  proof: VCProof;
}

// ============================================================================
// VC Type Registry
// ============================================================================

export const VC_TYPES = {
  TRUST: 'DATTrustCredential',
  ORG_MEMBERSHIP: 'DATOrgMembershipCredential',
  AGENT_VERIFICATION: 'DATAgentVerificationCredential',
  BADGE: 'DATBadgeCredential',
  HUMAN_APPROVAL: 'DATHumanApprovalCredential',
} as const;

export type VCTypeName = typeof VC_TYPES[keyof typeof VC_TYPES];

// ============================================================================
// Credential Subject Schemas (per VC type)
// ============================================================================

// DATTrustCredential — attests trust score is above a threshold
export const trustCredentialSubjectSchema = z.object({
  id: z.string().min(1, 'Subject DID required'),
  trustThreshold: z.number().int().min(0).max(100),
  trustAboveThreshold: z.literal(true),
});
export type TrustCredentialSubject = z.infer<typeof trustCredentialSubjectSchema>;

// DATOrgMembershipCredential — attests membership in an organization
export const orgMembershipCredentialSubjectSchema = z.object({
  id: z.string().min(1, 'Subject DID required'),
  organizationDid: z.string().min(1, 'Organization DID required'),
  organizationName: z.string().min(1),
  role: z.string().min(1),
});
export type OrgMembershipCredentialSubject = z.infer<typeof orgMembershipCredentialSubjectSchema>;

// DATAgentVerificationCredential — attests agent is verified on the platform
export const agentVerificationCredentialSubjectSchema = z.object({
  id: z.string().min(1, 'Subject DID required'),
  verificationMethod: z.string().min(1), // e.g. "direct", "oracle", "dvn"
  verifiedAt: z.string().datetime(),
});
export type AgentVerificationCredentialSubject = z.infer<typeof agentVerificationCredentialSubjectSchema>;

// DATBadgeCredential — attests a reputation badge
export const badgeCredentialSubjectSchema = z.object({
  id: z.string().min(1, 'Subject DID required'),
  badgeName: z.string().min(1),
  badgeTier: z.enum(['bronze', 'silver', 'gold', 'platinum']),
  awardedAt: z.string().datetime(),
});
export type BadgeCredentialSubject = z.infer<typeof badgeCredentialSubjectSchema>;

// DATHumanApprovalCredential — cryptographic proof of human HITL approval
export const humanApprovalCredentialSubjectSchema = z.object({
  id: z.string().min(1, 'Agent DID required'),       // agent that received the approval
  approvalHash: z.string().min(1),                     // HMAC-SHA256 binding hash
  organizationDid: z.string().min(1),                  // org context
  voterRole: z.string().min(1),                        // role that approved (e.g., "manager", "security")
  actionTool: z.string().min(1),                       // tool name (e.g., "send_email")
  actionServer: z.string().min(1),                     // server name (e.g., "email")
  riskLevel: z.string().min(1),                        // "low" | "medium" | "high"
  decision: z.enum(['approved', 'rejected']),
  requiredApprovals: z.number().int().min(1),
  actualApprovals: z.number().int().min(0),
  approvedAt: z.string().datetime(),
});
export type HumanApprovalCredentialSubject = z.infer<typeof humanApprovalCredentialSubjectSchema>;

// ============================================================================
// VC Type Metadata
// ============================================================================

export interface VCTypeDefinition {
  type: string;
  description: string;
  credentialSubjectSchema: z.ZodType;
  defaultExpiryMs: number;
  circuitId?: string; // for ZKP-backed VCs
}

export const VC_TYPE_DEFINITIONS: Record<VCTypeName, VCTypeDefinition> = {
  [VC_TYPES.TRUST]: {
    type: VC_TYPES.TRUST,
    description: 'Attests that an agent trust score exceeds a given threshold',
    credentialSubjectSchema: trustCredentialSubjectSchema,
    defaultExpiryMs: 7 * 24 * 60 * 60 * 1000, // 7 days
    circuitId: 'trust_threshold',
  },
  [VC_TYPES.ORG_MEMBERSHIP]: {
    type: VC_TYPES.ORG_MEMBERSHIP,
    description: 'Attests that an agent is a member of a specific organization',
    credentialSubjectSchema: orgMembershipCredentialSubjectSchema,
    defaultExpiryMs: 90 * 24 * 60 * 60 * 1000, // 90 days
    circuitId: 'org_membership',
  },
  [VC_TYPES.AGENT_VERIFICATION]: {
    type: VC_TYPES.AGENT_VERIFICATION,
    description: 'Attests that an agent has been verified on the DAT platform',
    credentialSubjectSchema: agentVerificationCredentialSubjectSchema,
    defaultExpiryMs: 365 * 24 * 60 * 60 * 1000, // 1 year
  },
  [VC_TYPES.BADGE]: {
    type: VC_TYPES.BADGE,
    description: 'Attests that an agent holds a specific reputation badge',
    credentialSubjectSchema: badgeCredentialSubjectSchema,
    defaultExpiryMs: 90 * 24 * 60 * 60 * 1000, // 90 days
  },
  [VC_TYPES.HUMAN_APPROVAL]: {
    type: VC_TYPES.HUMAN_APPROVAL,
    description: 'Cryptographic proof that an authorized human approved an agent action without exposing voter identity',
    credentialSubjectSchema: humanApprovalCredentialSubjectSchema,
    defaultExpiryMs: 24 * 60 * 60 * 1000, // 24 hours
    // No circuitId — uses Ed25519 signature proof, not Groth16
  },
};

// ============================================================================
// Validation Helpers
// ============================================================================

export function getVCTypeDefinition(typeName: string): VCTypeDefinition | null {
  return (VC_TYPE_DEFINITIONS as Record<string, VCTypeDefinition>)[typeName] || null;
}

export function validateCredentialSubject(
  typeName: string,
  subject: unknown,
): { valid: boolean; error?: string } {
  const def = getVCTypeDefinition(typeName);
  if (!def) {
    return { valid: false, error: `Unknown VC type: ${typeName}` };
  }
  const result = def.credentialSubjectSchema.safeParse(subject);
  if (!result.success) {
    const issues = (result as any).error?.issues;
    return {
      valid: false,
      error: issues ? issues.map((i: any) => `${i.path.join('.')}: ${i.message}`).join('; ') : 'Validation failed',
    };
  }
  return { valid: true };
}
