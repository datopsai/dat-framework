// ============================================================================
// Approval Policy Service — Redis-cached org-level threshold resolution
// Pattern follows resolveOrgLLMConfig() in orchestrator.ts
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { ApprovalPolicyData, DEFAULT_APPROVAL_POLICY, getRequiredApprovals, MCPToolDefinition } from '../types/index';

const CACHE_KEY_PREFIX = 'dat:agent:approval-policy:';
const CACHE_TTL = 300; // 5 minutes

/**
 * Get approval policy for an organization.
 * Redis cache → Prisma fallback → defaults.
 */
export async function getPolicy(orgDid: string | undefined): Promise<ApprovalPolicyData> {
  if (!orgDid) return DEFAULT_APPROVAL_POLICY;

  try {
    // Check Redis cache
    const cached = await redis.get(`${CACHE_KEY_PREFIX}${orgDid}`);
    if (cached) {
      return JSON.parse(cached) as ApprovalPolicyData;
    }

    // Query database
    const record = await prisma.approvalPolicy.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!record) {
      // Cache the default so we don't keep querying DB
      await redis.set(
        `${CACHE_KEY_PREFIX}${orgDid}`,
        JSON.stringify(DEFAULT_APPROVAL_POLICY),
        'EX', CACHE_TTL,
      );
      return DEFAULT_APPROVAL_POLICY;
    }

    const policy: ApprovalPolicyData = {
      highThreshold: record.highThreshold,
      mediumThreshold: record.mediumThreshold,
      lowThreshold: record.lowThreshold,
      timeoutMinutes: record.timeoutMinutes,
      allowSelfApprove: record.allowSelfApprove,
    };

    // Cache the result
    await redis.set(
      `${CACHE_KEY_PREFIX}${orgDid}`,
      JSON.stringify(policy),
      'EX', CACHE_TTL,
    );

    return policy;
  } catch (err: any) {
    console.error('[DAT-Agent] Failed to load approval policy, using defaults:', err.message);
    return DEFAULT_APPROVAL_POLICY;
  }
}

/**
 * Create or update an org's approval policy.
 * Invalidates Redis cache on save.
 */
export async function upsertPolicy(
  orgDid: string,
  data: Partial<ApprovalPolicyData>,
): Promise<ApprovalPolicyData> {
  const record = await prisma.approvalPolicy.upsert({
    where: { organizationDid: orgDid },
    create: {
      organizationDid: orgDid,
      highThreshold: data.highThreshold ?? DEFAULT_APPROVAL_POLICY.highThreshold,
      mediumThreshold: data.mediumThreshold ?? DEFAULT_APPROVAL_POLICY.mediumThreshold,
      lowThreshold: data.lowThreshold ?? DEFAULT_APPROVAL_POLICY.lowThreshold,
      timeoutMinutes: data.timeoutMinutes ?? DEFAULT_APPROVAL_POLICY.timeoutMinutes,
      allowSelfApprove: data.allowSelfApprove ?? DEFAULT_APPROVAL_POLICY.allowSelfApprove,
    },
    update: {
      ...(data.highThreshold !== undefined && { highThreshold: data.highThreshold }),
      ...(data.mediumThreshold !== undefined && { mediumThreshold: data.mediumThreshold }),
      ...(data.lowThreshold !== undefined && { lowThreshold: data.lowThreshold }),
      ...(data.timeoutMinutes !== undefined && { timeoutMinutes: data.timeoutMinutes }),
      ...(data.allowSelfApprove !== undefined && { allowSelfApprove: data.allowSelfApprove }),
    },
  });

  const policy: ApprovalPolicyData = {
    highThreshold: record.highThreshold,
    mediumThreshold: record.mediumThreshold,
    lowThreshold: record.lowThreshold,
    timeoutMinutes: record.timeoutMinutes,
    allowSelfApprove: record.allowSelfApprove,
  };

  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);

  return policy;
}

/**
 * Merge org-level policy with per-tool approval policy.
 * Org threshold is the floor; tool policy can raise it or add role requirements.
 */
export function mergeToolPolicy(
  orgPolicy: ApprovalPolicyData,
  toolDef: MCPToolDefinition,
): { requiredApprovals: number; requiredRoles: string[] } {
  const orgThreshold = getRequiredApprovals(orgPolicy, toolDef.riskLevel);
  const toolPolicy = toolDef.approvalPolicy;

  const requiredApprovals = Math.max(
    orgThreshold,
    toolPolicy?.requiredApprovals ?? 0,
  );
  const requiredRoles = toolPolicy?.requiredRoles ?? [];

  // Ensure requiredApprovals >= requiredRoles.length (each role needs ≥1 vote)
  return {
    requiredApprovals: Math.max(requiredApprovals, requiredRoles.length),
    requiredRoles,
  };
}

/**
 * Check if all required roles have been filled by approved votes.
 * Returns true when every required role has ≥1 approved vote matching that role.
 * Empty requiredRoles = pure count-based (always returns true).
 */
export function checkRoleResolution(
  requiredRoles: string[],
  votes: Array<{ decision: string; voterRole?: string | null }>,
): boolean {
  if (requiredRoles.length === 0) return true; // pure count-based
  const approvedRoles = new Set(
    votes.filter(v => v.decision === 'approved' && v.voterRole).map(v => v.voterRole!),
  );
  return requiredRoles.every(role => approvedRoles.has(role));
}

// Re-export the helper for convenience
export { getRequiredApprovals };
