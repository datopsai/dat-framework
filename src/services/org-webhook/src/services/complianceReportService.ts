// ============================================================================
// DAT Org Webhook Service - Compliance Report Service
// Aggregates data from multiple sources into compliance-specific reports
// (SOC2, GDPR, EU AI Act). No new DB models — reads existing data + caches.
// ============================================================================

import crypto from 'crypto';
import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Redis Client (ESM shim matching service pattern)
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

redis.connect().catch((err: Error) => {
  logger.warn('Compliance report Redis connection failed', { error: err.message });
});

// ============================================================================
// Constants
// ============================================================================

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
const REPORT_CACHE_PREFIX = 'dat:compliance:report:';
const HISTORY_PREFIX = 'dat:compliance:history:';
const REPORT_CACHE_TTL = 86400; // 24h
const MAX_HISTORY = 20;

// ============================================================================
// Types
// ============================================================================

export type ReportType = 'soc2' | 'gdpr' | 'eu_ai_act' | 'general';
export type SubsectionStatus = 'pass' | 'warning' | 'fail' | 'info';
export type IssueSeverity = 'high' | 'medium' | 'low';

export interface ComplianceMetric {
  label: string;
  value: string | number;
}

export interface ReportSubsection {
  title: string;
  content: string;
  metrics: ComplianceMetric[];
  status: SubsectionStatus;
}

export interface ReportSection {
  title: string;
  controlRef?: string;  // e.g. "CC6.1" for SOC2
  subsections: ReportSubsection[];
}

export interface OpenIssue {
  severity: IssueSeverity;
  title: string;
  description: string;
}

export interface ComplianceReport {
  id: string;
  type: ReportType;
  title: string;
  orgName: string;
  orgDid: string;
  startDate: string;
  endDate: string;
  generatedAt: string;
  complianceScore: number;
  openIssues: OpenIssue[];
  sections: ReportSection[];
  summary: ComplianceSummary;
}

export interface ComplianceSummary {
  accessControl: {
    totalLogins: number;
    failedLogins: number;
    accountLocks: number;
    twoFactorAdoption: number;  // percentage
    passwordChanges: number;
    totalUsers: number;
    twoFactorEnabled: number;
  };
  trustMetrics: {
    avgTrustScore: number;
    minTrustScore: number;
    maxTrustScore: number;
    totalSignals: number;
    violationCount: number;
    fraudCount: number;
    signalsByType: Record<string, number>;
  };
  investigations: {
    investigatingCount: number;
    frozenCount: number;
    blacklistedCount: number;
    agents: Array<{ did: string; state: string; trustScore: number }>;
  };
  changeManagement: {
    teamChanges: number;
    settingsChanges: number;
    samlChanges: number;
    scimChanges: number;
  };
  monitoring: {
    siemConfigured: boolean;
    siemEnabled: boolean;
    lastDeliveryStatus: string | null;
    auditLogCount: number;
    auditCompleteness: number;  // percentage estimate
  };
  agentInventory: {
    totalAgents: number;
    verifiedAgents: number;
    pendingAgents: number;
    enabledAgents: number;
  };
  period: {
    startDate: string;
    endDate: string;
    label: string;
  };
}

export interface ReportHistoryEntry {
  id: string;
  type: ReportType;
  title: string;
  startDate: string;
  endDate: string;
  generatedAt: string;
  complianceScore: number;
  openIssueCount: number;
}

// ============================================================================
// Internal HTTP Helper
// ============================================================================

async function internalFetch(url: string): Promise<any> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    return res.json();
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

// ============================================================================
// Compliance Report Service
// ============================================================================

class ComplianceReportService {

  // --------------------------------------------------------------------------
  // Generate Summary (quick stats for stat cards)
  // --------------------------------------------------------------------------

  async generateSummary(
    orgId: string,
    orgDid: string,
    period: 'daily' | 'weekly' | 'monthly',
  ): Promise<ComplianceSummary> {
    const periodMs = period === 'monthly' ? 30 * 86400000
      : period === 'weekly' ? 7 * 86400000
      : 86400000;

    const startDate = new Date(Date.now() - periodMs);
    const endDate = new Date();

    return this.aggregateData(orgId, orgDid, startDate, endDate, period);
  }

  // --------------------------------------------------------------------------
  // Generate Full Report
  // --------------------------------------------------------------------------

  async generateReport(
    orgId: string,
    orgDid: string,
    type: ReportType,
    startDate: Date,
    endDate: Date,
  ): Promise<ComplianceReport> {
    const reportId = `rpt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    // Get org name
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true },
    });
    const orgName = org?.name || 'Unknown Organization';

    // Aggregate data
    const periodLabel = this.computePeriodLabel(startDate, endDate);
    const summary = await this.aggregateData(orgId, orgDid, startDate, endDate, periodLabel);

    // Build sections based on report type
    const sections = this.buildSections(type, summary);

    // Compute compliance score and open issues
    const complianceScore = this.computeComplianceScore(summary);
    const openIssues = this.computeOpenIssues(summary);

    const report: ComplianceReport = {
      id: reportId,
      type,
      title: this.getReportTitle(type),
      orgName,
      orgDid,
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
      generatedAt: new Date().toISOString(),
      complianceScore,
      openIssues,
      sections,
      summary,
    };

    // Cache report
    await this.cacheReport(report);

    // Add to history
    await this.addToHistory(orgDid, report);

    return report;
  }

  // --------------------------------------------------------------------------
  // Get Cached Report
  // --------------------------------------------------------------------------

  async getCachedReport(reportId: string): Promise<ComplianceReport | null> {
    try {
      const raw = await redis.get(`${REPORT_CACHE_PREFIX}${reportId}`);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // --------------------------------------------------------------------------
  // Get Report History
  // --------------------------------------------------------------------------

  async getHistory(orgDid: string): Promise<ReportHistoryEntry[]> {
    try {
      const raw = await redis.get(`${HISTORY_PREFIX}${orgDid}`);
      if (!raw) return [];
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }

  // --------------------------------------------------------------------------
  // Data Aggregation (multi-source)
  // --------------------------------------------------------------------------

  private async aggregateData(
    orgId: string,
    orgDid: string,
    startDate: Date,
    endDate: Date,
    periodLabel: string,
  ): Promise<ComplianceSummary> {
    // All queries in parallel with graceful degradation
    const [
      accessControlData,
      agentData,
      changeData,
      monitoringData,
      reputationData,
    ] = await Promise.allSettled([
      this.queryAccessControl(orgId, startDate, endDate),
      this.queryAgentInventory(orgDid),
      this.queryChangeManagement(orgId, startDate, endDate),
      this.queryMonitoring(orgDid, orgId, startDate, endDate),
      this.queryReputationData(orgDid),
    ]);

    const ac = accessControlData.status === 'fulfilled' ? accessControlData.value : null;
    const agents = agentData.status === 'fulfilled' ? agentData.value : null;
    const changes = changeData.status === 'fulfilled' ? changeData.value : null;
    const monitoring = monitoringData.status === 'fulfilled' ? monitoringData.value : null;
    const reputation = reputationData.status === 'fulfilled' ? reputationData.value : null;

    return {
      accessControl: {
        totalLogins: ac?.totalLogins ?? 0,
        failedLogins: ac?.failedLogins ?? 0,
        accountLocks: ac?.accountLocks ?? 0,
        twoFactorAdoption: ac?.twoFactorAdoption ?? 0,
        passwordChanges: ac?.passwordChanges ?? 0,
        totalUsers: ac?.totalUsers ?? 0,
        twoFactorEnabled: ac?.twoFactorEnabled ?? 0,
      },
      trustMetrics: {
        avgTrustScore: reputation?.avgTrustScore ?? 50,
        minTrustScore: reputation?.minTrustScore ?? 0,
        maxTrustScore: reputation?.maxTrustScore ?? 0,
        totalSignals: reputation?.totalSignals ?? 0,
        violationCount: reputation?.violationCount ?? 0,
        fraudCount: reputation?.fraudCount ?? 0,
        signalsByType: reputation?.signalsByType ?? {},
      },
      investigations: {
        investigatingCount: reputation?.investigatingCount ?? 0,
        frozenCount: reputation?.frozenCount ?? 0,
        blacklistedCount: reputation?.blacklistedCount ?? 0,
        agents: reputation?.investigationAgents ?? [],
      },
      changeManagement: {
        teamChanges: changes?.teamChanges ?? 0,
        settingsChanges: changes?.settingsChanges ?? 0,
        samlChanges: changes?.samlChanges ?? 0,
        scimChanges: changes?.scimChanges ?? 0,
      },
      monitoring: {
        siemConfigured: monitoring?.siemConfigured ?? false,
        siemEnabled: monitoring?.siemEnabled ?? false,
        lastDeliveryStatus: monitoring?.lastDeliveryStatus ?? null,
        auditLogCount: monitoring?.auditLogCount ?? 0,
        auditCompleteness: monitoring?.auditCompleteness ?? 0,
      },
      agentInventory: {
        totalAgents: agents?.totalAgents ?? 0,
        verifiedAgents: agents?.verifiedAgents ?? 0,
        pendingAgents: agents?.pendingAgents ?? 0,
        enabledAgents: agents?.enabledAgents ?? 0,
      },
      period: {
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString(),
        label: periodLabel,
      },
    };
  }

  // --------------------------------------------------------------------------
  // Query: Access Control (SecurityEvent + User tables)
  // --------------------------------------------------------------------------

  private async queryAccessControl(orgId: string, startDate: Date, endDate: Date) {
    // Get org users for security event filtering
    const orgUsers = await prisma.user.findMany({
      where: { organizationId: orgId },
      select: { id: true, email: true, totpEnabled: true },
    });

    const userIds = orgUsers.map(u => u.id);
    const userEmails = orgUsers.map(u => u.email);
    const totalUsers = orgUsers.length;
    const twoFactorEnabled = orgUsers.filter(u => u.totpEnabled).length;

    // Security events for org users
    const securityEvents = await prisma.securityEvent.findMany({
      where: {
        createdAt: { gte: startDate, lte: endDate },
        OR: [
          { userId: { in: userIds } },
          { email: { in: userEmails } },
        ],
      },
      select: { eventType: true },
    });

    let totalLogins = 0;
    let failedLogins = 0;
    let accountLocks = 0;
    let passwordChanges = 0;

    for (const evt of securityEvents) {
      if (evt.eventType === 'login_success') totalLogins++;
      if (evt.eventType === 'login_failed') failedLogins++;
      if (evt.eventType === 'account_locked') accountLocks++;
      if (evt.eventType === 'password_changed') passwordChanges++;
    }

    const twoFactorAdoption = totalUsers > 0
      ? Math.round((twoFactorEnabled / totalUsers) * 100)
      : 0;

    return {
      totalLogins,
      failedLogins,
      accountLocks,
      twoFactorAdoption,
      passwordChanges,
      totalUsers,
      twoFactorEnabled,
    };
  }

  // --------------------------------------------------------------------------
  // Query: Agent Inventory (Agent table)
  // --------------------------------------------------------------------------

  private async queryAgentInventory(orgDid: string) {
    const agents = await prisma.agent.findMany({
      where: { providerOrgDid: orgDid },
      select: { did: true, verificationStatus: true, enabled: true },
    });

    return {
      totalAgents: agents.length,
      verifiedAgents: agents.filter(a => a.verificationStatus === 'verified').length,
      pendingAgents: agents.filter(a => a.verificationStatus === 'pending').length,
      enabledAgents: agents.filter(a => a.enabled).length,
    };
  }

  // --------------------------------------------------------------------------
  // Query: Change Management (UserAuditLog)
  // --------------------------------------------------------------------------

  private async queryChangeManagement(orgId: string, startDate: Date, endDate: Date) {
    const auditLogs = await prisma.userAuditLog.findMany({
      where: {
        organizationId: orgId,
        createdAt: { gte: startDate, lte: endDate },
        method: { in: ['POST', 'PUT', 'PATCH', 'DELETE'] },
      },
      select: { actionCategory: true },
    });

    let teamChanges = 0;
    let settingsChanges = 0;
    let samlChanges = 0;
    let scimChanges = 0;

    for (const log of auditLogs) {
      if (log.actionCategory === 'team') teamChanges++;
      if (log.actionCategory === 'settings') settingsChanges++;
      if (log.actionCategory === 'saml') samlChanges++;
      if (log.actionCategory === 'scim') scimChanges++;
    }

    return { teamChanges, settingsChanges, samlChanges, scimChanges };
  }

  // --------------------------------------------------------------------------
  // Query: Monitoring (SiemConfig + audit log completeness)
  // --------------------------------------------------------------------------

  private async queryMonitoring(orgDid: string, orgId: string, startDate: Date, endDate: Date) {
    const [siemConfig, auditLogCount] = await Promise.all([
      prisma.siemConfig.findUnique({ where: { organizationDid: orgDid } }),
      prisma.userAuditLog.count({
        where: {
          organizationId: orgId,
          createdAt: { gte: startDate, lte: endDate },
        },
      }),
    ]);

    // Estimate audit completeness: >100 logs/day = 100%, proportional below
    const daySpan = Math.max(1, (endDate.getTime() - startDate.getTime()) / 86400000);
    const logsPerDay = auditLogCount / daySpan;
    const auditCompleteness = Math.min(100, Math.round((logsPerDay / 100) * 100));

    return {
      siemConfigured: !!siemConfig,
      siemEnabled: siemConfig?.enabled ?? false,
      lastDeliveryStatus: siemConfig?.lastDeliveryStatus ?? null,
      auditLogCount,
      auditCompleteness,
    };
  }

  // --------------------------------------------------------------------------
  // Query: Reputation Data (via internal HTTP to reputation:3006)
  // --------------------------------------------------------------------------

  private async queryReputationData(orgDid: string) {
    // Get org agents for DID lookup
    const agents = await prisma.agent.findMany({
      where: { providerOrgDid: orgDid },
      select: { did: true },
    });
    const agentDids = agents.map(a => a.did);

    if (agentDids.length === 0) {
      return {
        avgTrustScore: 0,
        minTrustScore: 0,
        maxTrustScore: 0,
        totalSignals: 0,
        violationCount: 0,
        fraudCount: 0,
        signalsByType: {},
        investigatingCount: 0,
        frozenCount: 0,
        blacklistedCount: 0,
        investigationAgents: [],
      };
    }

    // Fetch trust scores in parallel (max 50 agents)
    const agentsToQuery = agentDids.slice(0, 50);
    const scoreResults = await Promise.allSettled(
      agentsToQuery.map(did =>
        internalFetch(`${REPUTATION_URL}/api/v1/reputation/${encodeURIComponent(did)}`)
      )
    );

    const scores: number[] = [];
    for (const result of scoreResults) {
      if (result.status === 'fulfilled' && result.value?.data?.trustScore != null) {
        scores.push(parseFloat(result.value.data.trustScore));
      }
    }

    // Fetch investigation states
    const investigationResult = await internalFetch(
      `${REPUTATION_URL}/api/v1/reputation/admin/investigating`
    );
    let investigatingCount = 0;
    let frozenCount = 0;
    let blacklistedCount = 0;
    const investigationAgents: Array<{ did: string; state: string; trustScore: number }> = [];

    if (investigationResult?.data) {
      const allInvestigations = Array.isArray(investigationResult.data)
        ? investigationResult.data
        : [];
      // Filter to org agents only
      for (const inv of allInvestigations) {
        if (agentDids.includes(inv.agentDid)) {
          const state = inv.investigationState || 'investigating';
          if (state === 'investigating') investigatingCount++;
          if (state === 'frozen') frozenCount++;
          if (state === 'blacklisted') blacklistedCount++;
          investigationAgents.push({
            did: inv.agentDid,
            state,
            trustScore: parseFloat(inv.trustScore || '0'),
          });
        }
      }
    }

    // Fetch signals for first 10 agents to get aggregate signal stats
    const signalDids = agentDids.slice(0, 10);
    const signalResults = await Promise.allSettled(
      signalDids.map(did =>
        internalFetch(`${REPUTATION_URL}/api/v1/signals/${encodeURIComponent(did)}?limit=100`)
      )
    );

    let totalSignals = 0;
    let violationCount = 0;
    let fraudCount = 0;
    const signalsByType: Record<string, number> = {};

    for (const result of signalResults) {
      if (result.status === 'fulfilled' && result.value?.data) {
        const signals = Array.isArray(result.value.data) ? result.value.data : [];
        totalSignals += signals.length;
        for (const sig of signals) {
          const type = sig.type || sig.signal || 'unknown';
          signalsByType[type] = (signalsByType[type] || 0) + 1;
          if (type === 'violation') violationCount++;
          if (type === 'fraud') fraudCount++;
        }
      }
    }

    return {
      avgTrustScore: scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length * 10) / 10 : 0,
      minTrustScore: scores.length > 0 ? Math.round(Math.min(...scores) * 10) / 10 : 0,
      maxTrustScore: scores.length > 0 ? Math.round(Math.max(...scores) * 10) / 10 : 0,
      totalSignals,
      violationCount,
      fraudCount,
      signalsByType,
      investigatingCount,
      frozenCount,
      blacklistedCount,
      investigationAgents,
    };
  }

  // --------------------------------------------------------------------------
  // Compliance Score (0-100, weighted)
  // --------------------------------------------------------------------------

  private computeComplianceScore(summary: ComplianceSummary): number {
    let score = 0;

    // 2FA adoption (15 pts): >=80% = full, else proportional
    const tfaPct = summary.accessControl.twoFactorAdoption;
    score += tfaPct >= 80 ? 15 : Math.round((tfaPct / 80) * 15);

    // SIEM configured + enabled (15 pts)
    if (summary.monitoring.siemConfigured && summary.monitoring.siemEnabled) {
      score += 15;
    } else if (summary.monitoring.siemConfigured) {
      score += 7;
    }

    // No blacklisted agents (15 pts)
    score += summary.investigations.blacklistedCount === 0 ? 15 : 0;

    // Avg trust >= 70 (15 pts), else proportional
    const avgTrust = summary.trustMetrics.avgTrustScore;
    score += avgTrust >= 70 ? 15 : Math.round((avgTrust / 70) * 15);

    // Zero violations (15 pts), else 15 - violations*2, min 0
    score += summary.trustMetrics.violationCount === 0
      ? 15
      : Math.max(0, 15 - summary.trustMetrics.violationCount * 2);

    // Audit log completeness >= 90% (15 pts), else proportional
    const completeness = summary.monitoring.auditCompleteness;
    score += completeness >= 90 ? 15 : Math.round((completeness / 90) * 15);

    // Password policy / low failed logins (10 pts)
    const failRate = summary.accessControl.totalLogins > 0
      ? summary.accessControl.failedLogins / summary.accessControl.totalLogins
      : 0;
    score += failRate <= 0.1 ? 10 : Math.max(0, 10 - Math.round(failRate * 20));

    return Math.min(100, Math.max(0, score));
  }

  // --------------------------------------------------------------------------
  // Open Issues Detection
  // --------------------------------------------------------------------------

  private computeOpenIssues(summary: ComplianceSummary): OpenIssue[] {
    const issues: OpenIssue[] = [];

    if (summary.accessControl.twoFactorAdoption < 50) {
      issues.push({
        severity: 'high',
        title: 'Low 2FA adoption',
        description: `Only ${summary.accessControl.twoFactorAdoption}% of users have 2FA enabled. Target: 80%+.`,
      });
    } else if (summary.accessControl.twoFactorAdoption < 80) {
      issues.push({
        severity: 'medium',
        title: '2FA adoption below target',
        description: `${summary.accessControl.twoFactorAdoption}% of users have 2FA enabled. Target: 80%+.`,
      });
    }

    if (!summary.monitoring.siemConfigured) {
      issues.push({
        severity: 'medium',
        title: 'SIEM export not configured',
        description: 'External SIEM integration is not set up. Configure in Settings > Integrations.',
      });
    } else if (!summary.monitoring.siemEnabled) {
      issues.push({
        severity: 'low',
        title: 'SIEM export disabled',
        description: 'SIEM integration is configured but disabled.',
      });
    }

    if (summary.investigations.blacklistedCount > 0) {
      issues.push({
        severity: 'high',
        title: 'Blacklisted agents in fleet',
        description: `${summary.investigations.blacklistedCount} agent(s) are permanently blacklisted.`,
      });
    }

    if (summary.investigations.frozenCount > 0) {
      issues.push({
        severity: 'medium',
        title: 'Frozen agents under investigation',
        description: `${summary.investigations.frozenCount} agent(s) are currently frozen.`,
      });
    }

    if (summary.trustMetrics.avgTrustScore < 50 && summary.agentInventory.totalAgents > 0) {
      issues.push({
        severity: 'medium',
        title: 'Low average trust score',
        description: `Average trust score is ${summary.trustMetrics.avgTrustScore}. Target: 70+.`,
      });
    }

    if (summary.trustMetrics.violationCount > 5) {
      issues.push({
        severity: 'high',
        title: 'High violation count',
        description: `${summary.trustMetrics.violationCount} violations detected in reporting period.`,
      });
    }

    if (summary.trustMetrics.fraudCount > 0) {
      issues.push({
        severity: 'high',
        title: 'Fraud signals detected',
        description: `${summary.trustMetrics.fraudCount} fraud signal(s) detected in reporting period.`,
      });
    }

    return issues;
  }

  // --------------------------------------------------------------------------
  // Report Section Templates
  // --------------------------------------------------------------------------

  private buildSections(type: ReportType, summary: ComplianceSummary): ReportSection[] {
    switch (type) {
      case 'soc2': return this.buildSOC2Sections(summary);
      case 'gdpr': return this.buildGDPRSections(summary);
      case 'eu_ai_act': return this.buildEUAIActSections(summary);
      default: return this.buildGeneralSections(summary);
    }
  }

  // -- SOC2 Type II (6 sections) --

  private buildSOC2Sections(s: ComplianceSummary): ReportSection[] {
    return [
      {
        title: 'Executive Summary',
        controlRef: 'Overview',
        subsections: [{
          title: 'Report Overview',
          content: 'Summary of organizational compliance posture for the reporting period.',
          metrics: [
            { label: 'Reporting Period', value: s.period.label },
            { label: 'Total Agents', value: s.agentInventory.totalAgents },
            { label: 'Verified Agents', value: s.agentInventory.verifiedAgents },
            { label: 'Total Users', value: s.accessControl.totalUsers },
            { label: 'Compliance Score', value: `${this.computeComplianceScore(s)}/100` },
          ],
          status: 'info',
        }],
      },
      {
        title: 'Access Control',
        controlRef: 'CC6.1, CC6.3',
        subsections: [
          {
            title: 'Authentication Controls',
            content: 'User authentication mechanisms including multi-factor authentication and login monitoring.',
            metrics: [
              { label: 'Successful Logins', value: s.accessControl.totalLogins },
              { label: 'Failed Login Attempts', value: s.accessControl.failedLogins },
              { label: 'Account Lockouts', value: s.accessControl.accountLocks },
              { label: '2FA Adoption', value: `${s.accessControl.twoFactorAdoption}%` },
              { label: '2FA Enabled Users', value: `${s.accessControl.twoFactorEnabled}/${s.accessControl.totalUsers}` },
              { label: 'Password Changes', value: s.accessControl.passwordChanges },
            ],
            status: s.accessControl.twoFactorAdoption >= 80 ? 'pass' : s.accessControl.twoFactorAdoption >= 50 ? 'warning' : 'fail',
          },
        ],
      },
      {
        title: 'Change Management',
        controlRef: 'CC8.1',
        subsections: [{
          title: 'Configuration Changes',
          content: 'Tracked changes to team membership, platform settings, and identity provider configurations.',
          metrics: [
            { label: 'Team Changes', value: s.changeManagement.teamChanges },
            { label: 'Settings Changes', value: s.changeManagement.settingsChanges },
            { label: 'SAML Config Changes', value: s.changeManagement.samlChanges },
            { label: 'SCIM Config Changes', value: s.changeManagement.scimChanges },
          ],
          status: 'pass',
        }],
      },
      {
        title: 'System Operations',
        controlRef: 'CC7.1, CC7.2',
        subsections: [
          {
            title: 'Trust Score Distribution',
            content: 'Agent trust score metrics and behavioral signal analysis.',
            metrics: [
              { label: 'Average Trust Score', value: s.trustMetrics.avgTrustScore },
              { label: 'Minimum Trust Score', value: s.trustMetrics.minTrustScore },
              { label: 'Maximum Trust Score', value: s.trustMetrics.maxTrustScore },
              { label: 'Total Signals', value: s.trustMetrics.totalSignals },
            ],
            status: s.trustMetrics.avgTrustScore >= 70 ? 'pass' : s.trustMetrics.avgTrustScore >= 50 ? 'warning' : 'fail',
          },
          {
            title: 'Signal Breakdown',
            content: 'Trust signal distribution by type during the reporting period.',
            metrics: Object.entries(s.trustMetrics.signalsByType).map(([type, count]) => ({
              label: type.replace(/_/g, ' '),
              value: count,
            })),
            status: s.trustMetrics.violationCount === 0 && s.trustMetrics.fraudCount === 0 ? 'pass' : 'warning',
          },
        ],
      },
      {
        title: 'Risk Assessment',
        controlRef: 'CC3.1',
        subsections: [
          {
            title: 'Investigation Status',
            content: 'Agent investigation and enforcement actions during the reporting period.',
            metrics: [
              { label: 'Under Investigation', value: s.investigations.investigatingCount },
              { label: 'Frozen', value: s.investigations.frozenCount },
              { label: 'Blacklisted', value: s.investigations.blacklistedCount },
              { label: 'Violations', value: s.trustMetrics.violationCount },
              { label: 'Fraud Signals', value: s.trustMetrics.fraudCount },
            ],
            status: s.investigations.blacklistedCount === 0 && s.trustMetrics.fraudCount === 0 ? 'pass' : 'fail',
          },
        ],
      },
      {
        title: 'Monitoring & Logging',
        controlRef: 'CC7.3',
        subsections: [{
          title: 'Audit & SIEM Status',
          content: 'External SIEM integration and audit log completeness.',
          metrics: [
            { label: 'SIEM Configured', value: s.monitoring.siemConfigured ? 'Yes' : 'No' },
            { label: 'SIEM Enabled', value: s.monitoring.siemEnabled ? 'Yes' : 'No' },
            { label: 'Last Delivery', value: s.monitoring.lastDeliveryStatus || 'N/A' },
            { label: 'Audit Log Entries', value: s.monitoring.auditLogCount },
            { label: 'Audit Completeness', value: `${s.monitoring.auditCompleteness}%` },
          ],
          status: s.monitoring.siemConfigured && s.monitoring.siemEnabled && s.monitoring.auditCompleteness >= 90 ? 'pass' : 'warning',
        }],
      },
    ];
  }

  // -- GDPR Article 32 (5 sections) --

  private buildGDPRSections(s: ComplianceSummary): ReportSection[] {
    return [
      {
        title: 'Data Processing Summary',
        controlRef: 'Art. 30',
        subsections: [{
          title: 'Processing Activities Overview',
          content: 'Summary of data processing activities including agent operations and user interactions.',
          metrics: [
            { label: 'Reporting Period', value: s.period.label },
            { label: 'Total Agents', value: s.agentInventory.totalAgents },
            { label: 'Enabled Agents', value: s.agentInventory.enabledAgents },
            { label: 'Total Interactions (Signals)', value: s.trustMetrics.totalSignals },
            { label: 'Total Users', value: s.accessControl.totalUsers },
          ],
          status: 'info',
        }],
      },
      {
        title: 'Security Measures',
        controlRef: 'Art. 32',
        subsections: [
          {
            title: 'Authentication & Access Controls',
            content: 'Technical measures ensuring confidentiality and integrity of personal data processing.',
            metrics: [
              { label: '2FA Adoption', value: `${s.accessControl.twoFactorAdoption}%` },
              { label: 'Failed Login Attempts', value: s.accessControl.failedLogins },
              { label: 'Account Lockouts', value: s.accessControl.accountLocks },
              { label: 'Password Changes', value: s.accessControl.passwordChanges },
              { label: 'SIEM Monitoring', value: s.monitoring.siemEnabled ? 'Active' : 'Inactive' },
            ],
            status: s.accessControl.twoFactorAdoption >= 80 ? 'pass' : 'warning',
          },
        ],
      },
      {
        title: 'Incident Log',
        controlRef: 'Art. 33',
        subsections: [{
          title: 'Security Incidents & Violations',
          content: 'Record of security incidents, policy violations, and breach indicators.',
          metrics: [
            { label: 'Security Violations', value: s.trustMetrics.violationCount },
            { label: 'Fraud Indicators', value: s.trustMetrics.fraudCount },
            { label: 'Agents Under Investigation', value: s.investigations.investigatingCount },
            { label: 'Frozen Agents', value: s.investigations.frozenCount },
            { label: 'Blacklisted Agents', value: s.investigations.blacklistedCount },
          ],
          status: s.trustMetrics.violationCount === 0 && s.trustMetrics.fraudCount === 0 ? 'pass' : 'fail',
        }],
      },
      {
        title: 'Data Subject Rights',
        controlRef: 'Art. 15-20',
        subsections: [{
          title: 'DID-Based Identity Operations',
          content: 'Agent identity lifecycle operations supporting data subject access and portability rights.',
          metrics: [
            { label: 'Total Agent DIDs', value: s.agentInventory.totalAgents },
            { label: 'Verified Identities', value: s.agentInventory.verifiedAgents },
            { label: 'Pending Verification', value: s.agentInventory.pendingAgents },
          ],
          status: 'info',
        }],
      },
      {
        title: 'Breach Assessment',
        controlRef: 'Art. 34',
        subsections: [{
          title: 'Breach Risk Indicators',
          content: 'Assessment of potential breach indicators based on fraud signals and unauthorized access patterns.',
          metrics: [
            { label: 'Fraud Signals', value: s.trustMetrics.fraudCount },
            { label: 'Failed Logins', value: s.accessControl.failedLogins },
            { label: 'Account Lockouts', value: s.accessControl.accountLocks },
            { label: 'Avg Trust Score', value: s.trustMetrics.avgTrustScore },
          ],
          status: s.trustMetrics.fraudCount === 0 && s.accessControl.accountLocks <= 2 ? 'pass' : 'warning',
        }],
      },
    ];
  }

  // -- EU AI Act (5 sections) --

  private buildEUAIActSections(s: ComplianceSummary): ReportSection[] {
    return [
      {
        title: 'AI System Inventory',
        controlRef: 'Art. 9',
        subsections: [{
          title: 'Agent Registry',
          content: 'Complete inventory of AI agent systems including trust scores and operational status.',
          metrics: [
            { label: 'Total AI Agents', value: s.agentInventory.totalAgents },
            { label: 'Verified Agents', value: s.agentInventory.verifiedAgents },
            { label: 'Enabled Agents', value: s.agentInventory.enabledAgents },
            { label: 'Avg Trust Score', value: s.trustMetrics.avgTrustScore },
            { label: 'Min Trust Score', value: s.trustMetrics.minTrustScore },
            { label: 'Max Trust Score', value: s.trustMetrics.maxTrustScore },
          ],
          status: s.agentInventory.verifiedAgents >= s.agentInventory.totalAgents * 0.8 ? 'pass' : 'warning',
        }],
      },
      {
        title: 'Human Oversight',
        controlRef: 'Art. 14',
        subsections: [{
          title: 'Approval & Review Controls',
          content: 'Human-in-the-loop controls for AI agent operations including investigation and approval workflows.',
          metrics: [
            { label: 'Team Changes (Admin Actions)', value: s.changeManagement.teamChanges },
            { label: 'Settings Changes', value: s.changeManagement.settingsChanges },
            { label: 'Active Investigations', value: s.investigations.investigatingCount },
            { label: 'Enforcement Actions (Frozen)', value: s.investigations.frozenCount },
          ],
          status: 'info',
        }],
      },
      {
        title: 'Transparency & Audit',
        controlRef: 'Art. 13',
        subsections: [{
          title: 'Audit Trail & Logging',
          content: 'Transparency measures including audit logging completeness and SIEM event forwarding.',
          metrics: [
            { label: 'Audit Log Entries', value: s.monitoring.auditLogCount },
            { label: 'Audit Completeness', value: `${s.monitoring.auditCompleteness}%` },
            { label: 'SIEM Active', value: s.monitoring.siemEnabled ? 'Yes' : 'No' },
            { label: 'Total Trust Signals', value: s.trustMetrics.totalSignals },
          ],
          status: s.monitoring.auditCompleteness >= 90 ? 'pass' : 'warning',
        }],
      },
      {
        title: 'Risk Management',
        controlRef: 'Art. 9',
        subsections: [{
          title: 'Trust Distribution & Investigation Outcomes',
          content: 'Risk assessment based on trust score distribution and investigation actions taken.',
          metrics: [
            { label: 'Avg Trust Score', value: s.trustMetrics.avgTrustScore },
            { label: 'Violations', value: s.trustMetrics.violationCount },
            { label: 'Fraud Signals', value: s.trustMetrics.fraudCount },
            { label: 'Blacklisted Agents', value: s.investigations.blacklistedCount },
          ],
          status: s.trustMetrics.fraudCount === 0 && s.investigations.blacklistedCount === 0 ? 'pass' : 'fail',
        }],
      },
      {
        title: 'Continuous Monitoring',
        controlRef: 'Art. 72',
        subsections: [{
          title: 'Monitoring Infrastructure',
          content: 'Ongoing monitoring systems including anomaly detection and watchdog activity.',
          metrics: [
            { label: 'SIEM Configured', value: s.monitoring.siemConfigured ? 'Yes' : 'No' },
            { label: 'SIEM Delivery Status', value: s.monitoring.lastDeliveryStatus || 'N/A' },
            { label: 'Total Signals Processed', value: s.trustMetrics.totalSignals },
            { label: 'Signal Types Observed', value: Object.keys(s.trustMetrics.signalsByType).length },
          ],
          status: s.monitoring.siemEnabled ? 'pass' : 'warning',
        }],
      },
    ];
  }

  // -- General (all SOC2 sections without control refs) --

  private buildGeneralSections(s: ComplianceSummary): ReportSection[] {
    const soc2 = this.buildSOC2Sections(s);
    return soc2.map(section => ({
      ...section,
      controlRef: undefined,
    }));
  }

  // --------------------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------------------

  private getReportTitle(type: ReportType): string {
    switch (type) {
      case 'soc2': return 'SOC 2 Type II Compliance Report';
      case 'gdpr': return 'GDPR Article 32 Compliance Report';
      case 'eu_ai_act': return 'EU AI Act Compliance Report';
      default: return 'General Compliance Report';
    }
  }

  private computePeriodLabel(startDate: Date, endDate: Date): string {
    const days = Math.round((endDate.getTime() - startDate.getTime()) / 86400000);
    if (days <= 1) return 'daily';
    if (days <= 7) return 'weekly';
    return 'monthly';
  }

  private async cacheReport(report: ComplianceReport): Promise<void> {
    try {
      await redis.set(
        `${REPORT_CACHE_PREFIX}${report.id}`,
        JSON.stringify(report),
        'EX',
        REPORT_CACHE_TTL,
      );
    } catch (err: any) {
      logger.warn('Failed to cache compliance report', { error: err.message });
    }
  }

  private async addToHistory(orgDid: string, report: ComplianceReport): Promise<void> {
    try {
      const historyKey = `${HISTORY_PREFIX}${orgDid}`;
      const raw = await redis.get(historyKey);
      const history: ReportHistoryEntry[] = raw ? JSON.parse(raw) : [];

      history.unshift({
        id: report.id,
        type: report.type,
        title: report.title,
        startDate: report.startDate,
        endDate: report.endDate,
        generatedAt: report.generatedAt,
        complianceScore: report.complianceScore,
        openIssueCount: report.openIssues.length,
      });

      // Keep only last N entries
      if (history.length > MAX_HISTORY) {
        history.length = MAX_HISTORY;
      }

      await redis.set(historyKey, JSON.stringify(history), 'EX', REPORT_CACHE_TTL);
    } catch (err: any) {
      logger.warn('Failed to update compliance report history', { error: err.message });
    }
  }
}

export const complianceReportService = new ComplianceReportService();
