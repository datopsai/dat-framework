// ============================================================================
// ZK Approval Binding Service
// Generates cryptographic proofs for HITL approvals
// Resolves per-org ZK binding policy
// ============================================================================

import { logger } from '../index';
import { prisma } from '../lib/prisma';
import { safeFetch } from '../lib/networkSecurity';
import { redis } from '../lib/redis';

const ZK_SERVICE_URL = process.env.ZK_SERVICE_URL || 'http://zk-service:3011';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const POLICY_CACHE_TTL = 300; // 5 min

/**
 * Check if ZK approval binding is enabled for an org.
 * Redis-cached with 5-min TTL.
 */
export async function resolveZkApprovalPolicy(orgDid: string): Promise<boolean> {
  const cacheKey = `dat:zk:approval:policy:${orgDid}`;
  try {
    const cached = await redis.get(cacheKey);
    if (cached !== null) return cached === '1';
  } catch {
    // Redis unavailable — fall through to DB
  }

  try {
    const policy = await prisma.zkApprovalPolicy.findUnique({
      where: { organizationDid: orgDid },
    });
    const enabled = policy?.enabled ?? false;
    try {
      await redis.set(cacheKey, enabled ? '1' : '0', 'EX', POLICY_CACHE_TTL);
    } catch {
      // Redis write failure — non-critical
    }
    return enabled;
  } catch {
    return false;
  }
}

/**
 * Generate an approval proof via the ZK service — fire-and-forget from tasks.ts.
 * Returns { credentialId, proofHash } on success, null on failure.
 * Never throws — all errors are caught and logged.
 */
export async function generateApprovalProof(
  taskId: string,
  approvalId: string,
  approval: {
    actionServer: string;
    actionTool: string;
    riskLevel: string;
    requiredApprovals: number;
    approvalCount: number;
    organizationDid: string;
    voterRole: string;
    decision: string;
    agentDid: string;
  },
): Promise<{ credentialId: string; proofHash: string } | null> {
  try {
    const timestamp = new Date().toISOString();

    const response = await safeFetch(`${ZK_SERVICE_URL}/api/v1/zk/vc/approval-proof`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
      },
      body: JSON.stringify({
        taskId,
        approvalId,
        agentDid: approval.agentDid,
        organizationDid: approval.organizationDid,
        voterRole: approval.voterRole || 'unknown',
        actionTool: approval.actionTool,
        actionServer: approval.actionServer,
        riskLevel: approval.riskLevel,
        decision: approval.decision,
        requiredApprovals: approval.requiredApprovals,
        actualApprovals: approval.approvalCount,
        timestamp,
      }),
      allowInternalHosts: true,
    });

    if (!response.ok) {
      logger.warn('ZK approval proof generation failed', { status: response.status });
      return null;
    }

    const result = JSON.parse(response.body);
    const credentialId = result?.data?.credentialId;
    const proofHash = result?.data?.proofHash;

    // Update TaskApproval with credential reference
    if (credentialId) {
      try {
        await prisma.taskApproval.update({
          where: { id: approvalId },
          data: {
            zkCredentialId: credentialId,
            approvalHash: proofHash,
          },
        });
      } catch (dbErr: any) {
        logger.warn('Failed to update TaskApproval with ZK credential', { error: dbErr.message });
      }
    }

    logger.info('ZK approval proof generated', { taskId, approvalId, credentialId });
    return { credentialId, proofHash };
  } catch (err: any) {
    logger.warn('ZK approval proof generation error', { error: err.message });
    return null;
  }
}
