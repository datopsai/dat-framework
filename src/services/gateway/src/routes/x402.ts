// ============================================================================
// x402 Trust-Gated Payment Routes
// Discovery, admin config, payment history, spend aggregation, trust query proxy
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { x402PaymentGate, requireGatewayAdmin } from '../middleware/x402';
import {
  isEnabled,
  getWalletAddress,
  getNetwork,
  getFacilitatorUrl,
  getPricingTiers,
  setPricingTiers,
  getPaymentHistory,
  getPaymentStats,
  getTopSpenders,
  getSpendThresholds,
  setSpendThresholds,
  getSpendAlerts,
  getAgentSpendHistory,
  getAgentSpendStats,
  getOrgSpendHistory,
  getOrgSpendStats,
  PricingTier,
  SpendThresholdConfig,
} from '../services/x402Service';

const router = Router();

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';

// ============================================================================
// Discovery — Integration Status
// No auth required
// ============================================================================

router.get('/', async (req: Request, res: Response) => {
  const wallet = getWalletAddress();
  const tiers = await getPricingTiers();

  res.json({
    integration: 'x402',
    version: '1.0.0',
    status: isEnabled() ? 'active' : 'disabled',
    network: getNetwork(),
    facilitatorUrl: getFacilitatorUrl(),
    walletAddress: wallet ? `${wallet.slice(0, 6)}...${wallet.slice(-4)}` : null,
    pricingTiers: tiers,
    endpoints: {
      discovery: 'GET /gateway/x402/',
      config: {
        get: 'GET /gateway/x402/config',
        update: 'PUT /gateway/x402/config',
      },
      payments: {
        list: 'GET /gateway/x402/payments',
        stats: 'GET /gateway/x402/stats',
      },
      spend: {
        top: 'GET /gateway/x402/spend/top',
        thresholds: 'GET /gateway/x402/spend/thresholds',
        thresholdsUpdate: 'PUT /gateway/x402/spend/thresholds',
        alerts: 'GET /gateway/x402/spend/alerts',
        agent: 'GET /gateway/x402/spend/agent/:agentDid',
        org: 'GET /gateway/x402/spend/org/:orgDid',
      },
      trust: {
        single: 'GET /gateway/x402/trust/:agentDid',
        pillars: 'GET /gateway/x402/trust/:agentDid/pillars',
        batch: 'POST /gateway/x402/trust/batch',
        badges: 'GET /gateway/x402/trust/:agentDid/badges',
        verify: 'GET /gateway/x402/trust/:agentDid/verify',
      },
    },
    documentation: 'https://www.datops.ai/docs/integrations/x402',
  });
});

// ============================================================================
// Read-only — Pricing Configuration (public for dashboard)
// ============================================================================

router.get('/config', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tiers = await getPricingTiers();
    res.json({
      success: true,
      data: {
        enabled: isEnabled(),
        network: getNetwork(),
        walletAddress: getWalletAddress(),
        facilitatorUrl: getFacilitatorUrl(),
        tiers,
      },
    });
  } catch (error) {
    next(error);
  }
});

const PricingTierSchema = z.object({
  minTrust: z.number().min(0).max(100),
  maxTrust: z.number().min(0).max(100),
  priceUSD: z.string(),
  label: z.string().min(1).max(30),
});

const UpdateConfigSchema = z.object({
  tiers: z.array(PricingTierSchema).min(1).max(10),
});

router.put('/config', requireGatewayAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = UpdateConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_CONFIG', message: 'Invalid pricing tiers', details: (parsed as any).error?.issues },
      });
      return;
    }

    await setPricingTiers(parsed.data.tiers as PricingTier[]);

    res.json({
      success: true,
      message: 'Pricing tiers updated',
      data: { tiers: parsed.data.tiers },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Read-only — Payment History (public for dashboard)
// ============================================================================

router.get('/payments', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const offset = parseInt(req.query.offset as string) || 0;
    const did = req.query.did as string | undefined;

    const { payments, total } = await getPaymentHistory(limit, offset, did);

    res.json({
      success: true,
      data: {
        payments,
        pagination: { total, limit, offset, hasMore: offset + limit < total },
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Read-only — Payment Stats (public for dashboard)
// ============================================================================

router.get('/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stats = await getPaymentStats();
    res.json({ success: true, data: stats });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Spend Aggregation — Top Spenders (admin)
// ============================================================================

router.get('/spend/top', requireGatewayAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const days = Math.min(parseInt(req.query.days as string) || 7, 90);
    const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
    const topAgents = await getTopSpenders(days, limit);
    res.json({ success: true, data: { topAgents, days, limit } });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Spend Aggregation — Threshold Config (admin)
// ============================================================================

router.get('/spend/thresholds', requireGatewayAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orgDid = req.query.orgDid as string;
    if (!orgDid) {
      res.status(400).json({
        success: false,
        error: { code: 'MISSING_ORG_DID', message: 'orgDid query parameter required' },
      });
      return;
    }
    const config = await getSpendThresholds(orgDid);
    res.json({
      success: true,
      data: config || {
        orgDailyLimit: 0,
        agentDailyLimit: 0,
        orgMonthlyLimit: 0,
        alertChannels: [],
        enabled: false,
      },
    });
  } catch (error) {
    next(error);
  }
});

const ThresholdConfigSchema = z.object({
  orgDailyLimit: z.number().min(0).max(100000),
  agentDailyLimit: z.number().min(0).max(100000),
  orgMonthlyLimit: z.number().min(0).max(1000000),
  alertChannels: z.array(z.enum(['telegram', 'slack', 'siem'])).max(3),
  enabled: z.boolean(),
});

router.put('/spend/thresholds', requireGatewayAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orgDid = req.body.orgDid || req.query.orgDid;
    if (!orgDid) {
      res.status(400).json({
        success: false,
        error: { code: 'MISSING_ORG_DID', message: 'orgDid required' },
      });
      return;
    }

    const parsed = ThresholdConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_CONFIG', message: 'Invalid threshold config', details: (parsed as any).error?.issues },
      });
      return;
    }

    await setSpendThresholds(orgDid, parsed.data as SpendThresholdConfig);
    res.json({
      success: true,
      message: 'Spend thresholds updated',
      data: parsed.data,
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Spend Aggregation — Alert History (admin)
// ============================================================================

router.get('/spend/alerts', requireGatewayAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orgDid = req.query.orgDid as string;
    if (!orgDid) {
      res.status(400).json({
        success: false,
        error: { code: 'MISSING_ORG_DID', message: 'orgDid query parameter required' },
      });
      return;
    }
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
    const alerts = await getSpendAlerts(orgDid, limit);
    res.json({ success: true, data: { alerts, total: alerts.length } });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Spend Aggregation — Per-Agent Spend (admin)
// ============================================================================

router.get('/spend/agent/:agentDid', requireGatewayAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;
    const days = Math.min(parseInt(req.query.days as string) || 7, 90);

    const [dailyBreakdown, stats] = await Promise.all([
      getAgentSpendHistory(agentDid, days),
      getAgentSpendStats(agentDid),
    ]);

    res.json({
      success: true,
      data: {
        agentDid,
        totalSpend: stats.totalSpent,
        totalPayments: stats.totalPayments,
        dailyBreakdown,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Spend Aggregation — Per-Org Spend (admin)
// ============================================================================

router.get('/spend/org/:orgDid', requireGatewayAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { orgDid } = req.params;
    const days = Math.min(parseInt(req.query.days as string) || 7, 90);

    const [dailyBreakdown, stats, topAgents] = await Promise.all([
      getOrgSpendHistory(orgDid, days),
      getOrgSpendStats(orgDid),
      getTopSpenders(days, 5), // top 5 agents across all orgs (filtered below)
    ]);

    res.json({
      success: true,
      data: {
        orgDid,
        totalSpend: stats.totalSpent,
        totalPayments: stats.totalPayments,
        dailyBreakdown,
        topAgents: topAgents.filter((a) => a.orgDid === orgDid),
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// x402-Protected Trust Query Proxy
// Each endpoint applies x402PaymentGate middleware, then proxies to
// the reputation service (same pattern as Okta trust query).
// ============================================================================

// --- Single Agent Trust Score ---

router.get('/trust/:agentDid', x402PaymentGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;

    const response = await fetch(
      `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (!response.ok) {
      if (response.status === 404) {
        res.status(404).json({
          success: false,
          error: { code: 'AGENT_NOT_FOUND', message: 'Agent not found in DAT reputation system' },
        });
        return;
      }
      throw new Error(`Reputation service returned ${response.status}`);
    }

    const data = await response.json() as any;

    res.json({
      success: true,
      data: {
        agentDid: data.agentDid,
        trustScore: data.trustScore,
        pillars: {
          reliability: data.reliabilityScore,
          performance: data.performanceScore,
          compliance: data.complianceScore,
          security: data.securityScore,
          reportingFidelity: data.reportingFidelityScore,
        },
        investigationState: data.investigationState,
        totalInteractions: data.totalInteractions,
        lastActivity: data.lastActivity,
      },
    });
  } catch (error) {
    next(error);
  }
});

// --- Pillar Breakdown ---

router.get('/trust/:agentDid/pillars', x402PaymentGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;

    const response = await fetch(
      `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (!response.ok) {
      if (response.status === 404) {
        res.status(404).json({
          success: false,
          error: { code: 'AGENT_NOT_FOUND', message: 'Agent not found' },
        });
        return;
      }
      throw new Error(`Reputation service returned ${response.status}`);
    }

    const data = await response.json() as any;

    res.json({
      success: true,
      data: {
        agentDid: data.agentDid,
        trustScore: data.trustScore,
        formula: '(R×0.25) + (P×0.20) + (C×0.20) + (S×0.15) + (RF×0.20)',
        pillars: {
          reliability: { score: data.reliabilityScore, weight: 0.25 },
          performance: { score: data.performanceScore, weight: 0.20 },
          compliance: { score: data.complianceScore, weight: 0.20 },
          security: { score: data.securityScore, weight: 0.15 },
          reportingFidelity: { score: data.reportingFidelityScore, weight: 0.20 },
        },
        investigationState: data.investigationState,
      },
    });
  } catch (error) {
    next(error);
  }
});

// --- Batch Lookup ---

const BatchSchema = z.object({
  agentDids: z.array(z.string()).min(1).max(100),
});

router.post('/trust/batch', x402PaymentGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = BatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_REQUEST', message: 'agentDids array required (1-100 items)' },
      });
      return;
    }

    const results = await Promise.allSettled(
      parsed.data.agentDids.map(async (did) => {
        const response = await fetch(
          `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(did)}`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (!response.ok) return { agentDid: did, error: 'not_found' };
        const data = await response.json() as any;
        return {
          agentDid: data.agentDid,
          trustScore: data.trustScore,
          pillars: {
            reliability: data.reliabilityScore,
            performance: data.performanceScore,
            compliance: data.complianceScore,
            security: data.securityScore,
            reportingFidelity: data.reportingFidelityScore,
          },
          investigationState: data.investigationState,
        };
      })
    );

    const agents = results.map((r) =>
      r.status === 'fulfilled' ? r.value : { agentDid: 'unknown', error: 'lookup_failed' }
    );

    res.json({ success: true, data: { agents, total: agents.length } });
  } catch (error) {
    next(error);
  }
});

// --- Agent Badges ---

router.get('/trust/:agentDid/badges', x402PaymentGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;

    const response = await fetch(
      `${REPUTATION_SERVICE_URL}/api/v1/badges/${encodeURIComponent(agentDid)}`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (!response.ok) {
      if (response.status === 404) {
        res.json({ success: true, data: { agentDid, badges: [] } });
        return;
      }
      throw new Error(`Reputation service returned ${response.status}`);
    }

    const data = await response.json() as any;

    res.json({
      success: true,
      data: {
        agentDid,
        badges: data.badges || data.data?.badges || [],
      },
    });
  } catch (error) {
    next(error);
  }
});

// --- Trust Verification (Boolean Check) ---

router.get('/trust/:agentDid/verify', x402PaymentGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;
    const threshold = parseFloat(req.query.threshold as string) || 50;

    const response = await fetch(
      `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (!response.ok) {
      if (response.status === 404) {
        res.json({
          success: true,
          data: { agentDid, trusted: false, trustScore: 0, threshold, reason: 'Agent not found' },
        });
        return;
      }
      throw new Error(`Reputation service returned ${response.status}`);
    }

    const data = await response.json() as any;
    const trustScore = data.trustScore || 0;

    res.json({
      success: true,
      data: {
        agentDid,
        trusted: trustScore >= threshold,
        trustScore,
        threshold,
        investigationState: data.investigationState,
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as x402Routes };
