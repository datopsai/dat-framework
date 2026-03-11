// ============================================================================
// Policy Routes — Org-level approval + DLP policy configuration
// Mounted at /api/v1/agent/policies
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { requireAuthWithUser } from '../middleware/auth';
import { hasPermission } from '@dat/identity-common';
import * as approvalPolicyService from '../services/approvalPolicyService';
import * as dlpService from '../services/dlpService';
import * as cognitiveSecurityService from '../services/cognitiveSecurityService';
import * as tokenBudgetService from '../services/tokenBudgetService';
import * as personalityService from '../services/personalityService';
import { LLMRateLimitManager } from '../services/llmRateLimitManager';
import { classifyInjection } from '../lib/llmClassifier';
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';

const router = Router();

// ============================================================================
// Approval Policy Schemas & Routes
// ============================================================================

const upsertPolicySchema = z.object({
  highThreshold: z.number().int().min(1).max(5).optional(),
  mediumThreshold: z.number().int().min(0).max(5).optional(),
  lowThreshold: z.number().int().min(0).max(5).optional(),
  timeoutMinutes: z.number().int().min(1).max(60).optional(),
  allowSelfApprove: z.boolean().optional(),
});

// ============================================================================
// GET /approval — Get org's current approval policy (or defaults)
// ============================================================================

router.get('/approval', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const orgDid = auth.organizationDid;
    const policy = await approvalPolicyService.getPolicy(orgDid);

    res.json({ success: true, data: policy });
  } catch (err: any) {
    logger.error('Failed to get approval policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// PUT /approval — Create or update approval policy (admin only)
// ============================================================================

router.put('/approval', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    // Admin check
    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify approval policies' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = upsertPolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid policy data',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const policy = await approvalPolicyService.upsertPolicy(orgDid, parsed.data);

    logger.info('Approval policy updated', { orgDid, policy });
    res.json({ success: true, data: policy });
  } catch (err: any) {
    logger.error('Failed to update approval policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// DLP Policy Schemas & Routes
// ============================================================================

const dlpPolicySchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(['redact', 'block']).optional(),
  categories: z.array(z.enum(['ssn', 'creditCard', 'email', 'phone', 'apiKey', 'ipAddress', 'passport'])).optional(),
  allowlist: z.array(z.string().max(200)).max(50).optional(),
});

const dlpTestSchema = z.object({
  text: z.string().min(1).max(50000),
  policy: dlpPolicySchema.optional(), // Optional policy override for preview
});

// ============================================================================
// GET /dlp/stats — Aggregate DLP intercept stats (admin only)
// MUST be declared BEFORE GET /dlp (Express route ordering)
// ============================================================================

router.get('/dlp/stats', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ error: 'Organization required' });
      return;
    }

    const stats = await dlpService.getDlpInterceptStats(orgDid);
    res.json({ success: true, data: stats });
  } catch (err: any) {
    logger.error('Failed to get DLP stats:', err.message);
    res.status(500).json({ error: 'Failed to load DLP stats' });
  }
});

// ============================================================================
// GET /dlp — Get org's current DLP policy (or defaults)
// ============================================================================

router.get('/dlp', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const policy = await dlpService.getPolicy(auth.organizationDid);
    res.json({ success: true, data: policy });
  } catch (err: any) {
    logger.error('Failed to get DLP policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// PUT /dlp — Create or update DLP policy (admin only)
// ============================================================================

router.put('/dlp', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify DLP policies' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = dlpPolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid DLP policy data',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const policy = await dlpService.upsertPolicy(orgDid, parsed.data);

    logger.info('DLP policy updated', { orgDid, enabled: policy.enabled, mode: policy.mode, categories: policy.categories });
    res.json({ success: true, data: policy });
  } catch (err: any) {
    logger.error('Failed to update DLP policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// DELETE /dlp — Reset DLP policy to defaults (admin only)
// ============================================================================

router.delete('/dlp', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify DLP policies' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    await dlpService.deletePolicy(orgDid);

    logger.info('DLP policy reset to defaults', { orgDid });
    res.json({ success: true, message: 'DLP policy reset to defaults' });
  } catch (err: any) {
    logger.error('Failed to delete DLP policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// POST /dlp/test — Test DLP scan on sample text (admin only)
// ============================================================================

router.post('/dlp/test', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const parsed = dlpTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request — provide { text: string }',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    // Use override policy from request body, or fall back to org's saved policy
    const policy = parsed.data.policy
      ? parsed.data.policy
      : await dlpService.getPolicy(auth.organizationDid);
    const result = dlpService.testScan(parsed.data.text, policy);

    res.json({
      success: true,
      data: {
        redactedText: result.redactedText,
        findings: result.findings,
        blocked: result.blocked,
        policyUsed: policy,
      },
    });
  } catch (err: any) {
    logger.error('Failed to test DLP scan', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Cognitive Security Policy Schemas & Routes
// ============================================================================

const cognitivePolicySchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(['log', 'sanitize', 'block']).optional(),
  categories: z.array(z.enum(['role_hijack', 'data_exfil', 'privilege_escalation', 'prompt_leak', 'encoding_evasion'])).optional(),
  sensitivity: z.enum(['low', 'medium', 'high']).optional(),
  allowlist: z.array(z.string().max(200)).max(50).optional(),
  llmClassifierEnabled: z.boolean().optional(),
});

const cognitiveTestSchema = z.object({
  text: z.string().min(1).max(50000),
  policy: cognitivePolicySchema.optional(), // Optional policy override for preview
});

// ============================================================================
// GET /cognitive-security — Get org's current cognitive security policy (or defaults)
// ============================================================================

router.get('/cognitive-security', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const policy = await cognitiveSecurityService.getPolicy(auth.organizationDid);
    res.json({ success: true, data: policy });
  } catch (err: any) {
    logger.error('Failed to get cognitive security policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// PUT /cognitive-security — Create or update cognitive security policy (admin only)
// ============================================================================

router.put('/cognitive-security', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify cognitive security policies' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = cognitivePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid cognitive security policy data',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const policy = await cognitiveSecurityService.upsertPolicy(orgDid, parsed.data);

    logger.info('Cognitive security policy updated', { orgDid, enabled: policy.enabled, mode: policy.mode, sensitivity: policy.sensitivity });
    res.json({ success: true, data: policy });
  } catch (err: any) {
    logger.error('Failed to update cognitive security policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// DELETE /cognitive-security — Reset cognitive security policy to defaults (admin only)
// ============================================================================

router.delete('/cognitive-security', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify cognitive security policies' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    await cognitiveSecurityService.deletePolicy(orgDid);

    logger.info('Cognitive security policy reset to defaults', { orgDid });
    res.json({ success: true, message: 'Cognitive security policy reset to defaults' });
  } catch (err: any) {
    logger.error('Failed to delete cognitive security policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// POST /cognitive-security/test — Test cognitive security scan on sample text (admin only)
// ============================================================================

router.post('/cognitive-security/test', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const parsed = cognitiveTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request — provide { text: string }',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    // Use override policy from request body, or fall back to org's saved policy
    const policy = parsed.data.policy
      ? parsed.data.policy
      : await cognitiveSecurityService.getPolicy(auth.organizationDid);
    const result = cognitiveSecurityService.testScan(parsed.data.text, policy);

    // Run LLM classifier if enabled and regex found nothing
    let llmClassification = undefined;
    if (policy.llmClassifierEnabled && result.findings.length === 0) {
      try {
        const llmResult = await classifyInjection(parsed.data.text);
        llmClassification = {
          injectionProbability: llmResult.injectionProbability,
          isInjection: llmResult.isInjection,
          reason: llmResult.reason,
          categories: llmResult.categories,
          latencyMs: llmResult.latencyMs,
          cached: llmResult.cached,
        };
      } catch (err: any) {
        llmClassification = { error: err.message };
      }
    }

    res.json({
      success: true,
      data: {
        sanitizedText: result.sanitizedText,
        findings: result.findings,
        blocked: result.blocked,
        highestSeverity: result.highestSeverity,
        llmClassification,
        policyUsed: policy,
      },
    });
  } catch (err: any) {
    logger.error('Failed to test cognitive security scan', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Token Budget (LLM Cost) Schemas & Routes
// ============================================================================

const tokenBudgetSchema = z.object({
  enabled: z.boolean().optional(),
  agentDailyLimit: z.number().min(0).max(10000).optional(),
  orgDailyLimit: z.number().min(0).max(100000).optional(),
  orgMonthlyLimit: z.number().min(0).max(1000000).optional(),
  alertChannels: z.array(z.enum(['telegram', 'slack', 'siem'])).optional(),
  hardLimit: z.boolean().optional(),
});

// ============================================================================
// GET /budget — Get org's current LLM budget config (or defaults)
// ============================================================================

router.get('/budget', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const budget = await tokenBudgetService.getBudget(auth.organizationDid);
    res.json({ success: true, data: budget });
  } catch (err: any) {
    logger.error('Failed to get token budget', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// PUT /budget — Create or update LLM budget (admin only)
// ============================================================================

router.put('/budget', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify LLM budgets' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = tokenBudgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid budget data',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const budget = await tokenBudgetService.upsertBudget(orgDid, parsed.data);

    logger.info('Token budget updated', { orgDid, enabled: budget.enabled, hardLimit: budget.hardLimit });
    res.json({ success: true, data: budget });
  } catch (err: any) {
    logger.error('Failed to update token budget', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// DELETE /budget — Reset LLM budget to defaults (admin only)
// ============================================================================

router.delete('/budget', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify LLM budgets' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    await tokenBudgetService.deleteBudget(orgDid);

    logger.info('Token budget reset to defaults', { orgDid });
    res.json({ success: true, message: 'LLM budget reset to defaults' });
  } catch (err: any) {
    logger.error('Failed to delete token budget', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// GET /budget/spend — Get org's LLM spend stats (admin only)
// ============================================================================

router.get('/budget/spend', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const rateLimiter = LLMRateLimitManager.getInstance();
    const stats = await rateLimiter.getOrgCostStats(orgDid);

    res.json({ success: true, data: stats });
  } catch (err: any) {
    logger.error('Failed to get LLM spend stats', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// GET /budget/alerts — Get recent LLM cost alerts (admin only)
// ============================================================================

router.get('/budget/alerts', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const limit = Math.min(parseInt(req.query.limit as string, 10) || 20, 100);
    const rateLimiter = LLMRateLimitManager.getInstance();
    const alerts = await rateLimiter.getAlerts(orgDid, limit);

    res.json({ success: true, data: alerts });
  } catch (err: any) {
    logger.error('Failed to get LLM cost alerts', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// ZK Approval Binding Schemas & Routes
// ============================================================================

const zkApprovalPolicySchema = z.object({
  enabled: z.boolean(),
});

// ============================================================================
// GET /zk-approval — Get org's current ZK approval binding policy (or defaults)
// ============================================================================

router.get('/zk-approval', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const orgDid = auth.organizationDid;
    let policy = null;
    try {
      policy = await prisma.zkApprovalPolicy.findUnique({
        where: { organizationDid: orgDid },
      });
    } catch {
      // Table may not exist yet
    }

    res.json({
      success: true,
      data: {
        enabled: policy?.enabled ?? false,
      },
    });
  } catch (err: any) {
    logger.error('Failed to get ZK approval policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// PUT /zk-approval — Create or update ZK approval binding policy (admin only)
// ============================================================================

router.put('/zk-approval', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify ZK approval policies' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = zkApprovalPolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid ZK approval policy data',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const policy = await prisma.zkApprovalPolicy.upsert({
      where: { organizationDid: orgDid },
      update: { enabled: parsed.data.enabled },
      create: { organizationDid: orgDid, enabled: parsed.data.enabled },
    });

    // Invalidate Redis cache
    try {
      await redis.del(`dat:zk:approval:policy:${orgDid}`);
    } catch {
      // Non-critical
    }

    logger.info('ZK approval policy updated', { orgDid, enabled: policy.enabled });
    res.json({ success: true, data: { enabled: policy.enabled } });
  } catch (err: any) {
    logger.error('Failed to update ZK approval policy', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Agent Personality Schemas & Routes
// ============================================================================

const personalitySchema = z.object({
  enabled: z.boolean().optional(),
  agentName: z.string().min(1).max(50).optional(),
  tone: z.enum(['professional', 'friendly', 'casual', 'technical', 'concise']).optional(),
  verbosity: z.enum(['brief', 'balanced', 'detailed']).optional(),
  customInstructions: z.string().max(2000).optional(),
});

// ============================================================================
// GET /personality — Get org's current agent personality (or defaults)
// ============================================================================

router.get('/personality', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const personality = await personalityService.getPersonality(auth.organizationDid);
    res.json({ success: true, data: personality });
  } catch (err: any) {
    logger.error('Failed to get personality config', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// PUT /personality — Create or update agent personality (admin only)
// ============================================================================

router.put('/personality', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify agent personality' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = personalitySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid personality data',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const personality = await personalityService.upsertPersonality(orgDid, parsed.data);

    logger.info('Agent personality updated', { orgDid, enabled: personality.enabled, agentName: personality.agentName, tone: personality.tone });
    res.json({ success: true, data: personality });
  } catch (err: any) {
    logger.error('Failed to update personality config', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// DELETE /personality — Reset agent personality to defaults (admin only)
// ============================================================================

router.delete('/personality', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.isAdmin && !hasPermission(auth.permissions, 'settings:write')) {
      res.status(403).json({ success: false, error: 'Admin access required to modify agent personality' });
      return;
    }

    const orgDid = auth.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    await personalityService.deletePersonality(orgDid);

    logger.info('Agent personality reset to defaults', { orgDid });
    res.json({ success: true, message: 'Agent personality reset to defaults' });
  } catch (err: any) {
    logger.error('Failed to delete personality config', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

export { router as policyRoutes };
