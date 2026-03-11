// ============================================================================
// DAT Identity Service - Security Event Service
// Captures, persists, and alerts on security events
// ============================================================================

import { logger } from '../index.js';
import { metrics } from '../middleware/metrics.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Types
// ============================================================================

export type SecurityEventType =
  | 'login_failed'
  | 'login_success'
  | 'logout'
  | 'account_locked'
  | 'rate_limit_hit'
  | '2fa_failed'
  | '2fa_enabled'
  | '2fa_disabled'
  | 'password_changed'
  | 'suspicious_activity'
  | 'scim_user_created'
  | 'scim_user_updated'
  | 'scim_user_deactivated'
  | 'scim_user_deleted'
  | 'scim_group_created'
  | 'scim_group_updated'
  | 'scim_group_deleted';

export type SecuritySeverity = 'info' | 'warning' | 'critical';

export interface SecurityEventData {
  userId?: string;
  email?: string;
  eventType: SecurityEventType;
  severity: SecuritySeverity;
  ipAddress?: string;
  userAgent?: string;
  details?: Record<string, unknown>;
}

// ============================================================================
// Security Event Service
// ============================================================================

class SecurityEventService {

  /**
   * Log a security event — persist to DB, increment metrics, send email for critical events.
   * Designed to be called fire-and-forget (don't await in route handlers).
   */
  async logEvent(data: SecurityEventData): Promise<void> {
    try {
      // Persist to database
      await prisma.securityEvent.create({
        data: {
          userId: data.userId,
          email: data.email,
          eventType: data.eventType,
          severity: data.severity,
          ipAddress: data.ipAddress,
          userAgent: data.userAgent,
          details: data.details as any,
        },
      });

      // Increment Prometheus counter
      metrics.securityEvents.inc({
        event_type: data.eventType,
        severity: data.severity,
      });

      logger.info('Security event logged', {
        eventType: data.eventType,
        severity: data.severity,
        email: data.email,
        ipAddress: data.ipAddress,
      });

      // Forward to SIEM via org-webhook (fire-and-forget)
      this.forwardToSiem(data).catch(() => {});

      // Send email alerts for critical events
      if (data.severity === 'critical' && data.email) {
        this.sendAlertEmail(data).catch(err =>
          logger.error('Failed to send security alert email', { error: err.message })
        );
      }

      // Check for suspicious activity after login failures
      if (data.eventType === 'login_failed' && data.email) {
        this.checkSuspiciousActivity(data.email, data.ipAddress).catch(err =>
          logger.error('Failed to check suspicious activity', { error: err.message })
        );
      }
    } catch (error) {
      logger.error('Failed to log security event', {
        eventType: data.eventType,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  /**
   * Send email alert for critical security events.
   * Uses a simple Redis-based rate limit to avoid spam.
   */
  private async sendAlertEmail(data: SecurityEventData): Promise<void> {
    // Import here to avoid circular dependency at module load
    const { getTransporter, SMTP_FROM, SMTP_USER, SMTP_PASS } = await import('./emailService.js');
    const { sessionRedis } = await import('../routes/auth.js');

    if (!data.email) return;

    // Rate limit: one alert per event type per email per 15 minutes
    const rateLimitKey = `security_alert:${data.email}:${data.eventType}`;
    const alreadySent = await sessionRedis.get(rateLimitKey);
    if (alreadySent) return;

    // Set rate limit
    await sessionRedis.setex(rateLimitKey, 900, '1'); // 15 min TTL

    // Look up user name
    let firstName = 'User';
    if (data.userId) {
      const user = await prisma.user.findUnique({
        where: { id: data.userId },
        select: { firstName: true },
      });
      if (user) firstName = user.firstName;
    }

    const subject = this.getAlertSubject(data.eventType);
    const html = this.getAlertEmailHTML(firstName, data);
    const text = this.getAlertEmailText(firstName, data);

    const transport = getTransporter();

    if (SMTP_USER && SMTP_PASS) {
      await transport.sendMail({
        from: SMTP_FROM,
        to: data.email,
        subject,
        html,
        text,
      });
      metrics.securityAlerts.inc({ event_type: data.eventType });
      logger.info('Security alert email sent', { to: data.email, eventType: data.eventType });
    } else {
      logger.info('Security alert email (dev mode)', {
        to: data.email,
        eventType: data.eventType,
        subject,
      });
    }
  }

  /**
   * Forward security event to SIEM via org-webhook service.
   * Fire-and-forget — never blocks the caller.
   */
  private async forwardToSiem(data: SecurityEventData): Promise<void> {
    const orgWebhookUrl = process.env.ORG_WEBHOOK_URL;
    const adminSecret = process.env.REPUTATION_ADMIN_SECRET;
    if (!orgWebhookUrl || !adminSecret) return;

    // Look up user's org DID for routing
    let orgDid: string | undefined;
    if (data.userId) {
      try {
        const user = await prisma.user.findUnique({
          where: { id: data.userId },
          select: { organization: { select: { did: true } } },
        });
        orgDid = user?.organization?.did;
      } catch {
        // Can't resolve org — skip SIEM forwarding
        return;
      }
    }

    if (!orgDid) return;

    try {
      await fetch(`${orgWebhookUrl}/api/v1/siem/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': adminSecret,
        },
        body: JSON.stringify({
          orgDid,
          eventCategory: 'security_event',
          eventType: data.eventType,
          data: {
            severity: data.severity,
            email: data.email,
            ipAddress: data.ipAddress,
            userAgent: data.userAgent,
            details: data.details,
          },
        }),
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // Best effort
    }
  }

  private getAlertSubject(eventType: SecurityEventType): string {
    switch (eventType) {
      case 'account_locked':
        return 'Security Alert: Your account has been temporarily locked - DAT Platform';
      case 'password_changed':
        return 'Security Alert: Your password was changed - DAT Platform';
      case 'suspicious_activity':
        return 'Security Alert: Unusual login activity detected - DAT Platform';
      default:
        return 'Security Alert - DAT Platform';
    }
  }

  private getAlertEmailHTML(firstName: string, data: SecurityEventData): string {
    let title = '';
    let message = '';
    let action = '';

    switch (data.eventType) {
      case 'account_locked':
        title = 'Account Temporarily Locked';
        message = `Your account has been temporarily locked after multiple failed login attempts. This is a security measure to protect your account.`;
        action = 'If this was you, please wait 30 minutes and try again. If you did not attempt to log in, please change your password immediately.';
        break;
      case 'password_changed':
        title = 'Password Changed';
        message = `Your password was just changed successfully.`;
        action = 'If you did not make this change, please contact support immediately at support@datops.ai.';
        break;
      case 'suspicious_activity':
        title = 'Unusual Login Activity Detected';
        message = `We detected multiple failed login attempts on your account from different locations.`;
        action = 'If this was not you, we recommend changing your password and enabling two-factor authentication.';
        break;
      default:
        title = 'Security Event';
        message = `A security event was detected on your account.`;
        action = 'Please review your account activity.';
    }

    const ipInfo = data.ipAddress ? `<tr><td style="font-size: 13px; color: #64748b; padding-top: 16px;">IP Address: <strong style="color: #94a3b8;">${data.ipAddress}</strong></td></tr>` : '';
    const timeInfo = `<tr><td style="font-size: 13px; color: #64748b; padding-top: 4px;">Time: <strong style="color: #94a3b8;">${new Date().toUTCString()}</strong></td></tr>`;

    return `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin: 0; padding: 0; background-color: #0a0a0f; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table cellpadding="0" cellspacing="0" width="100%" style="background-color: #0a0a0f; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table cellpadding="0" cellspacing="0" width="600" style="max-width: 600px;">
          <tr>
            <td align="center" style="padding-bottom: 32px; font-size: 24px; font-weight: 700; color: #ffffff;">
              🛡️ DAT Platform
            </td>
          </tr>
          <tr>
            <td style="background-color: #12121a; border: 1px solid rgba(239, 68, 68, 0.3); border-radius: 16px; padding: 48px 40px;">
              <table cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  <td style="font-size: 24px; font-weight: 600; color: #ef4444; padding-bottom: 16px;">
                    ⚠️ ${title}
                  </td>
                </tr>
                <tr>
                  <td style="font-size: 16px; color: #94a3b8; line-height: 1.6; padding-bottom: 16px;">
                    Hi ${firstName},<br><br>${message}
                  </td>
                </tr>
                <tr>
                  <td style="font-size: 14px; color: #fbbf24; line-height: 1.6; padding-bottom: 16px; background-color: rgba(251, 191, 36, 0.05); border-radius: 8px; padding: 16px;">
                    ${action}
                  </td>
                </tr>
                ${ipInfo}
                ${timeInfo}
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top: 32px; font-size: 13px; color: #475569;">
              &copy; 2026 DatOps, Inc. All rights reserved.<br>
              DAT Platform — The Identity & Trust Layer for AI Agents
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  private getAlertEmailText(firstName: string, data: SecurityEventData): string {
    let message = '';
    switch (data.eventType) {
      case 'account_locked':
        message = 'Your account has been temporarily locked after multiple failed login attempts. If this was not you, please change your password immediately.';
        break;
      case 'password_changed':
        message = 'Your password was just changed. If you did not make this change, please contact support immediately at support@datops.ai.';
        break;
      case 'suspicious_activity':
        message = 'We detected multiple failed login attempts from different locations. We recommend changing your password and enabling two-factor authentication.';
        break;
      default:
        message = 'A security event was detected on your account. Please review your account activity.';
    }

    return `DAT Platform - Security Alert\n\nHi ${firstName},\n\n${message}\n\n${data.ipAddress ? `IP Address: ${data.ipAddress}\n` : ''}Time: ${new Date().toUTCString()}\n\n---\n© 2026 DatOps, Inc. All rights reserved.`;
  }

  /**
   * Check for suspicious activity: multiple failed logins from different IPs.
   */
  private async checkSuspiciousActivity(email: string, currentIP?: string): Promise<void> {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

    const recentFailures = await prisma.securityEvent.findMany({
      where: {
        email,
        eventType: 'login_failed',
        createdAt: { gte: oneHourAgo },
      },
      select: { ipAddress: true },
    });

    if (recentFailures.length < 3) return;

    const distinctIPs = new Set(recentFailures.map(e => e.ipAddress).filter(Boolean));
    if (distinctIPs.size < 2) return;

    // Already logged a suspicious_activity event recently?
    const recentSuspicious = await prisma.securityEvent.count({
      where: {
        email,
        eventType: 'suspicious_activity',
        createdAt: { gte: oneHourAgo },
      },
    });
    if (recentSuspicious > 0) return;

    // Log suspicious activity
    await this.logEvent({
      email,
      eventType: 'suspicious_activity',
      severity: 'critical',
      ipAddress: currentIP,
      details: {
        failedAttempts: recentFailures.length,
        distinctIPs: distinctIPs.size,
        ips: Array.from(distinctIPs),
      },
    });
  }

  /**
   * Query security events with filters and pagination.
   */
  async getEvents(filters: {
    userId?: string;
    email?: string;
    eventType?: string;
    severity?: string;
    startDate?: Date;
    endDate?: Date;
    limit?: number;
    offset?: number;
  }): Promise<{ events: any[]; total: number }> {
    const where: any = {};

    if (filters.userId) where.userId = filters.userId;
    if (filters.email) where.email = filters.email;
    if (filters.eventType) where.eventType = filters.eventType;
    if (filters.severity) where.severity = filters.severity;
    if (filters.startDate || filters.endDate) {
      where.createdAt = {};
      if (filters.startDate) where.createdAt.gte = filters.startDate;
      if (filters.endDate) where.createdAt.lte = filters.endDate;
    }

    const limit = Math.min(filters.limit || 50, 200);
    const offset = filters.offset || 0;

    const [events, total] = await Promise.all([
      prisma.securityEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.securityEvent.count({ where }),
    ]);

    return { events, total };
  }

  /**
   * Get summary counts for a time period.
   */
  async getSummary(organizationId: string | undefined, period: string): Promise<{
    period: string;
    counts: Record<string, number>;
    bySeverity: Record<string, number>;
    total: number;
  }> {
    const periodMs = period === '7d' ? 7 * 24 * 60 * 60 * 1000
      : period === '30d' ? 30 * 24 * 60 * 60 * 1000
      : 24 * 60 * 60 * 1000;

    const since = new Date(Date.now() - periodMs);

    // Get user IDs for this org if scoped
    let userFilter: any = {};
    if (organizationId) {
      const users = await prisma.user.findMany({
        where: { organizationId },
        select: { id: true, email: true },
      });
      const userIds = users.map(u => u.id);
      const emails = users.map(u => u.email);
      userFilter = {
        OR: [
          { userId: { in: userIds } },
          { email: { in: emails } },
        ],
      };
    }

    const where = {
      createdAt: { gte: since },
      ...userFilter,
    };

    const events = await prisma.securityEvent.findMany({
      where,
      select: { eventType: true, severity: true },
    });

    const counts: Record<string, number> = {};
    const bySeverity: Record<string, number> = {};

    for (const event of events) {
      counts[event.eventType] = (counts[event.eventType] || 0) + 1;
      bySeverity[event.severity] = (bySeverity[event.severity] || 0) + 1;
    }

    return { period, counts, bySeverity, total: events.length };
  }

  /**
   * Delete security events older than retentionDays.
   */
  async cleanupOldEvents(retentionDays: number = 90): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const result = await prisma.securityEvent.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return result.count;
  }
}

export const securityEventService = new SecurityEventService();
