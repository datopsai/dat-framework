// ============================================================================
// Monitoring Worker — "The Pulse"
// Background worker that ticks every 60s, checks which monitoring jobs are due,
// executes cheap checks (no Claude API), and pushes Telegram alerts on changes.
//
// Pattern matches existing background workers:
//   - reputation watchdog (15-min interval, Redis lock)
//   - erc8004-bridge sync (5-min interval, Redis lock)
//   - email-mcp token refresh (15-min interval, Redis lock)
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { logger } from '../index';
import { executeCheck, CheckResult } from './monitoringChecks';
import { pushAlert, storeEmailAlertContext } from './telegramNotifier';

// ============================================================================
// Constants
// ============================================================================

const MONITOR_INTERVAL = 60_000;       // 60s tick
const MONITOR_STARTUP_DELAY = 15_000;  // 15s after service start
const MONITOR_LOCK_KEY = 'dat:agent:monitor:lock';
const MONITOR_LOCK_TTL = 120;          // 2 min lock
const MONITOR_BATCH_SIZE = 10;         // Max jobs per cycle
const MONITOR_SUMMARY_KEY = 'dat:agent:monitor:summary';
const MONITOR_SUMMARY_TTL = 900;       // 15 min
const EMAIL_SEEN_KEY_PREFIX = 'dat:monitor:seen_emails:'; // Redis Set per job
const EMAIL_SEEN_TTL = 604800;         // 7 days

let monitorTimer: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// Worker Lifecycle
// ============================================================================

/**
 * Start the monitoring background worker.
 * Waits MONITOR_STARTUP_DELAY before the first tick, then ticks every MONITOR_INTERVAL.
 */
export function startMonitoringWorker(): void {
  if (monitorTimer) {
    logger.warn('Monitoring worker already running');
    return;
  }

  logger.info('Monitoring worker starting', {
    interval: `${MONITOR_INTERVAL / 1000}s`,
    startupDelay: `${MONITOR_STARTUP_DELAY / 1000}s`,
  });

  setTimeout(() => {
    // Initial run
    runMonitoringCycle().catch(err => {
      logger.error('Monitoring cycle error (initial)', { error: err.message });
    });

    // Recurring runs
    monitorTimer = setInterval(() => {
      runMonitoringCycle().catch(err => {
        logger.error('Monitoring cycle error', { error: err.message });
      });
    }, MONITOR_INTERVAL);
  }, MONITOR_STARTUP_DELAY);
}

/**
 * Stop the monitoring background worker.
 */
export function stopMonitoringWorker(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
    logger.info('Monitoring worker stopped');
  }
}

// ============================================================================
// Core Monitoring Cycle
// ============================================================================

/**
 * Run one monitoring cycle:
 * 1. Acquire Redis distributed lock
 * 2. Query due jobs from PostgreSQL
 * 3. Execute each check (health_check / web_scrape / api_poll)
 * 4. Compare results with previous hash — detect changes
 * 5. Push Telegram alerts when conditions fail or content changes
 * 6. Update job records (lastRunAt, lastResult, nextRunAt, etc.)
 * 7. Release lock
 */
async function runMonitoringCycle(): Promise<void> {
  // Acquire distributed lock (prevents concurrent runs in multi-instance setups)
  const locked = await redis.set(MONITOR_LOCK_KEY, 'locked', 'EX', MONITOR_LOCK_TTL, 'NX');
  if (!locked) {
    logger.debug('Monitoring cycle skipped — lock held by another instance');
    return;
  }

  const cycleStart = Date.now();
  let jobsProcessed = 0;
  let alertsSent = 0;
  let errors = 0;

  try {
    // Query due jobs
    const now = new Date();
    const dueJobs = await prisma.monitoringJob.findMany({
      where: {
        enabled: true,
        OR: [
          { nextRunAt: { lte: now } },
          { nextRunAt: null }, // Never run yet
        ],
      },
      orderBy: { nextRunAt: 'asc' },
      take: MONITOR_BATCH_SIZE,
    });

    if (dueJobs.length === 0) {
      logger.debug('No monitoring jobs due');
      return;
    }

    logger.info(`Monitoring cycle: ${dueJobs.length} jobs due`);

    // Process each job
    for (const job of dueJobs) {
      try {
        jobsProcessed++;

        // Execute the check (pass organizationDid for email_check auth)
        const result = await executeCheck(job.type, job.target, job.conditions, job.organizationDid);

        // Determine if this is a change
        let changed: boolean;

        if (job.type === 'email_check' && result.success && result.data?.messageIds) {
          // Email check: use seen_message_ids Set diff instead of hash
          changed = await diffEmailMessages(job.id, result.data.messageIds, result);
        } else {
          // Other types: hash-based diff detection
          const previousHash = job.lastResultHash;
          changed = result.hash ? result.hash !== previousHash : false;
        }

        // Determine if alert is needed
        const alertNeeded = shouldAlert(job, result, changed);

        // Send alert if needed
        if (alertNeeded) {
          const alertSent = await sendMonitorAlert(job, result, changed);
          if (alertSent) alertsSent++;
        }

        // Calculate next run time
        const nextRunAt = new Date(Date.now() + job.intervalMinutes * 60 * 1000);

        // Update job record
        await prisma.monitoringJob.update({
          where: { id: job.id },
          data: {
            lastRunAt: now,
            lastResult: {
              success: result.success,
              data: result.data,
              error: result.error,
              responseTimeMs: result.responseTimeMs,
              conditionMet: result.conditionMet,
              changed,
              checkedAt: now.toISOString(),
            },
            lastResultHash: result.hash || job.lastResultHash,
            nextRunAt,
            consecutiveFailures: (() => {
              if (!result.success) return job.consecutiveFailures + 1; // Real failure
              // For email_check, "no unread mail" (conditionMet: false) is normal — reset counter
              if (job.type === 'email_check') return 0;
              if (result.conditionMet === false) return job.consecutiveFailures + 1;
              return 0; // Success
            })(),
          },
        });

        logger.debug('Monitoring job completed', {
          jobId: job.id,
          name: job.name,
          type: job.type,
          success: result.success,
          changed,
          alertSent: alertNeeded,
          responseTimeMs: result.responseTimeMs,
        });
      } catch (jobError: any) {
        errors++;
        logger.error('Monitoring job execution error', {
          jobId: job.id,
          name: job.name,
          error: jobError.message,
        });

        // Update job with error — don't block other jobs
        try {
          await prisma.monitoringJob.update({
            where: { id: job.id },
            data: {
              lastRunAt: now,
              lastResult: { success: false, error: jobError.message, checkedAt: now.toISOString() },
              nextRunAt: new Date(Date.now() + job.intervalMinutes * 60 * 1000),
              consecutiveFailures: job.consecutiveFailures + 1,
            },
          });
        } catch { /* ignore nested error */ }
      }
    }
  } catch (err: any) {
    logger.error('Monitoring cycle fatal error', { error: err.message });
  } finally {
    // Release lock
    try { await redis.del(MONITOR_LOCK_KEY); } catch { /* ignore */ }

    // Store cycle summary in Redis
    const cycleTimeMs = Date.now() - cycleStart;
    try {
      await redis.set(MONITOR_SUMMARY_KEY, JSON.stringify({
        lastRunAt: new Date().toISOString(),
        jobsProcessed,
        alertsSent,
        errors,
        cycleTimeMs,
      }), 'EX', MONITOR_SUMMARY_TTL);
    } catch { /* non-critical */ }

    if (jobsProcessed > 0) {
      logger.info('Monitoring cycle complete', {
        jobsProcessed,
        alertsSent,
        errors,
        cycleTimeMs,
      });
    }
  }
}

// ============================================================================
// Alert Logic
// ============================================================================

/**
 * Determine if an alert should be sent based on check result and job state.
 */
function shouldAlert(
  job: { consecutiveFailures: number; maxConsecutiveAlerts: number; lastResultHash: string | null; type: string },
  result: CheckResult,
  changed: boolean,
): boolean {
  // Don't spam — stop after N consecutive failures
  if (job.consecutiveFailures >= job.maxConsecutiveAlerts) {
    return false;
  }

  // Alert on check failure
  if (!result.success) {
    return true;
  }

  // Alert on condition not met (health_check status code wrong, api_poll condition false)
  // Skip for email_check — conditionMet: false just means "no unread emails" (normal state)
  // Email checks alert on changed: true (new unseen messages via Redis set diff)
  if (result.conditionMet === false && job.type !== 'email_check') {
    return true;
  }

  // Alert on content change (web_scrape hash diff, email_check seen-set diff)
  if ((job.type === 'web_scrape' || job.type === 'email_check') && changed) {
    // For web_scrape: only alert after first run (lastResultHash !== null)
    // For email_check: always alert on new messages (seen-set handles dedup)
    if (job.type === 'email_check' || job.lastResultHash !== null) {
      return true;
    }
  }

  return false;
}

/**
 * Send a monitoring alert to the Telegram user associated with this job's agentDid.
 */
async function sendMonitorAlert(
  job: { id: string; name: string; type: string; target: string; agentDid: string; consecutiveFailures: number },
  result: CheckResult,
  changed: boolean,
): Promise<boolean> {
  // Build alert message
  let emoji = '🔴';
  let status = 'ALERT';

  // Email-specific emoji/status
  if (job.type === 'email_check' && result.success && changed) {
    emoji = '📧';
    status = 'NEW EMAIL';
  } else if (result.success && changed) {
    emoji = '🔵';
    status = 'CHANGE DETECTED';
  } else if (!result.success) {
    emoji = '🔴';
    status = 'CHECK FAILED';
  } else if (result.conditionMet === false) {
    emoji = '🟡';
    status = 'CONDITION NOT MET';
  }

  const lines: string[] = [
    `${emoji} Monitor: ${job.name}`,
    `Status: ${status}`,
    job.type === 'email_check' ? `Provider: ${job.target}` : `Target: ${job.target}`,
  ];

  if (result.error) {
    lines.push(`Error: ${result.error}`);
  }

  if (result.responseTimeMs !== undefined) {
    lines.push(`Response: ${result.responseTimeMs}ms`);
  }

  if (result.data?.statusCode) {
    lines.push(`HTTP ${result.data.statusCode}`);
  }

  if (changed && job.type === 'web_scrape') {
    lines.push('Content has changed since last check.');
    if (result.data?.textPreview) {
      const preview = result.data.textPreview.slice(0, 200);
      lines.push(`Preview: ${preview}...`);
    }
  }

  if (changed && job.type === 'email_check') {
    const newCount = result.data?.newCount || result.data?.messageCount || 0;
    lines.push(`${newCount} new message${newCount !== 1 ? 's' : ''} detected.`);
    if (result.data?.outputPreview) {
      const preview = result.data.outputPreview.slice(0, 300);
      lines.push(`\n${preview}`);
    }
    lines.push('\nReply "Read it" to have your DAT agent process this.');
  }

  if (result.conditionMet === false) {
    lines.push('Configured condition was not satisfied.');
  }

  if (job.consecutiveFailures > 0) {
    lines.push(`Consecutive failures: ${job.consecutiveFailures + 1}`);
  }

  const alertText = lines.join('\n');

  const sent = await pushAlert(job.agentDid, alertText);

  // Store context so gateway can rewrite "Read it" replies into actionable goals
  if (sent && job.type === 'email_check' && changed) {
    const preview = result.data?.outputPreview?.slice(0, 300) || '';
    await storeEmailAlertContext(job.agentDid, job.target, preview);
  }

  return sent;
}

// ============================================================================
// Email Seen-Message-IDs Diff
// ============================================================================

/**
 * Diff incoming email message IDs against the seen set in Redis.
 * Only truly new messages (never seen before) trigger alerts.
 * This avoids the lastResultHash trap where read-state changes cause false alerts.
 *
 * Returns true if there are new (unseen) messages.
 * Mutates result.data.newCount with the count of new messages.
 */
async function diffEmailMessages(
  jobId: string,
  messageIds: string[],
  result: CheckResult,
): Promise<boolean> {
  if (!messageIds || messageIds.length === 0) {
    return false;
  }

  const seenKey = `${EMAIL_SEEN_KEY_PREFIX}${jobId}`;

  try {
    // Load seen set from Redis
    const seenSet = new Set(await redis.smembers(seenKey));

    // Filter to only truly new message IDs
    const newIds = messageIds.filter(id => !seenSet.has(id));

    if (newIds.length === 0) {
      // All messages already seen — no alert
      if (result.data) result.data.newCount = 0;
      return false;
    }

    // Add new IDs to seen set
    await redis.sadd(seenKey, ...newIds);

    // Refresh TTL on every check cycle (prevents unbounded growth)
    await redis.expire(seenKey, EMAIL_SEEN_TTL);

    // Update result with new message count
    if (result.data) result.data.newCount = newIds.length;

    logger.info('Email check: new messages detected', {
      jobId,
      totalMessages: messageIds.length,
      newMessages: newIds.length,
      seenMessages: seenSet.size,
    });

    return true;
  } catch (err: any) {
    logger.error('Email seen-set diff error', { jobId, error: err.message });
    // On Redis error, fall through — treat all messages as potentially new
    if (result.data) result.data.newCount = messageIds.length;
    return messageIds.length > 0;
  }
}
