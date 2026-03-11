// ============================================================================
// DAT Org Webhook Service - Compliance Report Routes
// 4 endpoints: summary, report, history, generate
// Auth: session cookie OR Bearer header → admin role check
// ============================================================================

import { Router } from 'express';
import { authenticateAPIKey, requireOrganizationAdmin, requirePermission } from '../lib/auth.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import {
  complianceReportService,
  ReportType,
} from '../services/complianceReportService.js';
import { siemForwarder } from '../services/siemForwarder.js';
import { SiemEventCategory } from '../types/siem.js';

const router = Router();

// All routes require session auth
router.use(authenticateAPIKey);

// ============================================================================
// Helper: Resolve org context from session
// ============================================================================

async function resolveOrg(req: any): Promise<{ orgId: string; orgDid: string; orgName: string } | null> {
  const orgDid = req.organizationDid;
  if (!orgDid) return null;

  // Resolve orgId from orgDid
  const org = await prisma.organization.findUnique({
    where: { did: orgDid },
    select: { id: true, did: true, name: true },
  });

  if (!org) return null;
  return { orgId: org.id, orgDid: org.did, orgName: org.name };
}

// ============================================================================
// GET /summary — Quick stats for stat cards
// Query: ?period=daily|weekly|monthly (default: weekly)
// ============================================================================

router.get('/summary', requirePermission('compliance:read'), async (req: any, res: any) => {
  try {
    const org = await resolveOrg(req);
    if (!org) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const period = (req.query.period as string) || 'weekly';
    if (!['daily', 'weekly', 'monthly'].includes(period)) {
      res.status(400).json({ success: false, error: 'Invalid period. Use daily, weekly, or monthly.' });
      return;
    }

    const summary = await complianceReportService.generateSummary(
      org.orgId,
      org.orgDid,
      period as 'daily' | 'weekly' | 'monthly',
    );

    res.json({ success: true, data: summary });
  } catch (err: any) {
    logger.error('Compliance summary error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to generate compliance summary' });
  }
});

// ============================================================================
// GET /report — Get a cached report by ID
// Query: ?id=rpt_xxx
// ============================================================================

router.get('/report', requirePermission('compliance:read'), async (req: any, res: any) => {
  try {
    const reportId = req.query.id as string;
    if (!reportId) {
      res.status(400).json({ success: false, error: 'Report ID required (?id=rpt_xxx)' });
      return;
    }

    const report = await complianceReportService.getCachedReport(reportId);
    if (!report) {
      res.status(404).json({ success: false, error: 'Report not found or expired' });
      return;
    }

    // Verify the report belongs to the requesting org
    const org = await resolveOrg(req);
    if (!org || report.orgDid !== org.orgDid) {
      res.status(403).json({ success: false, error: 'Access denied' });
      return;
    }

    res.json({ success: true, data: report });
  } catch (err: any) {
    logger.error('Compliance get report error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to retrieve compliance report' });
  }
});

// ============================================================================
// GET /history — Last 20 reports for the org
// ============================================================================

router.get('/history', requirePermission('compliance:read'), async (req: any, res: any) => {
  try {
    const org = await resolveOrg(req);
    if (!org) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const history = await complianceReportService.getHistory(org.orgDid);

    res.json({ success: true, data: history });
  } catch (err: any) {
    logger.error('Compliance history error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to retrieve compliance history' });
  }
});

// ============================================================================
// POST /generate — Generate a new report, cache it, add to history
// Body: { type: "soc2"|"gdpr"|"eu_ai_act"|"general", startDate, endDate }
// ============================================================================

router.post('/generate', requirePermission('compliance:generate'), async (req: any, res: any) => {
  try {
    const org = await resolveOrg(req);
    if (!org) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const { type, startDate, endDate } = req.body || {};

    // Validate type
    const validTypes: ReportType[] = ['soc2', 'gdpr', 'eu_ai_act', 'general'];
    if (!type || !validTypes.includes(type)) {
      res.status(400).json({
        success: false,
        error: `Invalid report type. Use: ${validTypes.join(', ')}`,
      });
      return;
    }

    // Parse dates (default to last 7 days)
    const end = endDate ? new Date(endDate) : new Date();
    const start = startDate ? new Date(startDate) : new Date(end.getTime() - 7 * 86400000);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      res.status(400).json({ success: false, error: 'Invalid date format' });
      return;
    }

    if (start >= end) {
      res.status(400).json({ success: false, error: 'Start date must be before end date' });
      return;
    }

    // Generate report
    const report = await complianceReportService.generateReport(
      org.orgId,
      org.orgDid,
      type as ReportType,
      start,
      end,
    );

    // Fire-and-forget SIEM event
    siemForwarder.forwardEvent(
      org.orgDid,
      'compliance_report' as SiemEventCategory,
      type,
      undefined,
      {
        reportId: report.id,
        complianceScore: report.complianceScore,
        openIssues: report.openIssues.length,
        period: report.summary.period.label,
      },
    ).catch(() => {});

    logger.info('Compliance report generated', {
      reportId: report.id,
      type,
      orgDid: org.orgDid,
      score: report.complianceScore,
    });

    res.json({ success: true, data: report });
  } catch (err: any) {
    logger.error('Compliance generate error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to generate compliance report' });
  }
});

export { router as complianceRoutes };
