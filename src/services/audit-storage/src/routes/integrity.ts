// ============================================================================
// DAT Audit Storage - Integrity Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { hashService, storage, logger } from '../index';

export const integrityRouter = Router();

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/integrity/agents/:agentDid/chain
 * Get the hash chain for an agent
 */
integrityRouter.get(
  '/agents/:agentDid/chain',
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;
      const limit = parseInt(req.query.limit as string) || 100;

      const entries = await hashService.getChainEntries(agentDid, limit);
      const latestHash = entries.length > 0 ? entries[0].hash : null;

      res.json({
        agentDid,
        latestHash,
        entries,
        count: entries.length,
      });
    } catch (error) {
      logger.error('Error getting hash chain', { error });
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to get hash chain',
      });
    }
  }
);

/**
 * GET /api/v1/integrity/agents/:agentDid/verify
 * Verify the integrity of an agent's audit chain
 */
integrityRouter.get(
  '/agents/:agentDid/verify',
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;
      const limit = parseInt(req.query.limit as string) || 1000;

      logger.info('Starting chain verification', { agentDid, limit });

      const verification = await hashService.verifyChain(agentDid, limit);

      res.json({
        agentDid,
        ...verification,
      });
    } catch (error) {
      logger.error('Error verifying chain', { error });
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to verify chain',
      });
    }
  }
);

/**
 * GET /api/v1/integrity/agents/:agentDid/latest-hash
 * Get the latest hash for an agent
 */
integrityRouter.get(
  '/agents/:agentDid/latest-hash',
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;

      const hash = await hashService.getLatestHash(agentDid);

      if (!hash) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'No audit logs found for this agent',
        });
      }

      res.json({
        agentDid,
        latestHash: hash,
      });
    } catch (error) {
      logger.error('Error getting latest hash', { error });
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to get latest hash',
      });
    }
  }
);

/**
 * POST /api/v1/integrity/verify-entry
 * Verify a specific audit log entry
 */
integrityRouter.post('/verify-entry', async (req: Request, res: Response) => {
  try {
    const { key, expectedHash } = req.body;

    if (!key || !expectedHash) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'key and expectedHash are required',
      });
    }

    const entry = await storage.getAuditLog(key);
    if (!entry) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Audit log not found',
      });
    }

    const valid = await hashService.verifyEntry(entry, expectedHash);

    res.json({
      key,
      valid,
      entryHash: entry.hash,
      expectedHash,
    });
  } catch (error) {
    logger.error('Error verifying entry', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to verify entry',
    });
  }
});

/**
 * POST /api/v1/integrity/merkle-root
 * Generate Merkle root for a batch of logs
 */
integrityRouter.post('/merkle-root', async (req: Request, res: Response) => {
  try {
    const { agentDid, date } = req.body;

    if (!agentDid) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'agentDid is required',
      });
    }

    const targetDate = date ? new Date(date) : new Date();
    const startOfDay = new Date(targetDate);
    startOfDay.setUTCHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate);
    endOfDay.setUTCHours(23, 59, 59, 999);

    // Get all logs for the day
    const logs = await storage.getAgentAuditLogs(
      agentDid,
      startOfDay,
      endOfDay,
      10000
    );

    if (logs.length === 0) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No logs found for this date',
      });
    }

    // Generate Merkle root
    const root = hashService.generateMerkleRoot(logs);

    // Store the daily root
    await hashService.storeDailyMerkleRoot(agentDid, targetDate, root, logs.length);

    res.json({
      agentDid,
      date: targetDate.toISOString().split('T')[0],
      merkleRoot: root,
      entryCount: logs.length,
    });
  } catch (error) {
    logger.error('Error generating Merkle root', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to generate Merkle root',
    });
  }
});

/**
 * GET /api/v1/integrity/agents/:agentDid/merkle-root/:date
 * Get the stored Merkle root for a specific date
 */
integrityRouter.get(
  '/agents/:agentDid/merkle-root/:date',
  async (req: Request, res: Response) => {
    try {
      const { agentDid, date } = req.params;

      const result = await hashService.getDailyMerkleRoot(
        agentDid,
        new Date(date)
      );

      if (!result) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'No Merkle root found for this date',
        });
      }

      res.json({
        agentDid,
        date,
        ...result,
      });
    } catch (error) {
      logger.error('Error getting Merkle root', { error });
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to get Merkle root',
      });
    }
  }
);

/**
 * GET /api/v1/integrity/report/:agentDid
 * Generate an integrity report for an agent
 */
integrityRouter.get('/report/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const days = parseInt(req.query.days as string) || 7;

    // Verify chain
    const chainVerification = await hashService.verifyChain(agentDid, 10000);

    // Get storage stats
    const stats = await storage.getAgentStats(agentDid);

    // Get recent Merkle roots
    const merkleRoots: Array<{
      date: string;
      root: string;
      entryCount: number;
    }> = [];
    for (let i = 0; i < days; i++) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const root = await hashService.getDailyMerkleRoot(agentDid, date);
      if (root) {
        merkleRoots.push({
          date: date.toISOString().split('T')[0],
          root: root.root,
          entryCount: root.entryCount,
        });
      }
    }

    res.json({
      agentDid,
      generatedAt: new Date().toISOString(),
      chainIntegrity: {
        valid: chainVerification.valid,
        checkedCount: chainVerification.checkedCount,
        firstInvalidAt: chainVerification.firstInvalidAt,
        errorCount: chainVerification.errors.length,
      },
      storage: {
        totalLogs: stats.totalLogs,
        totalSize: stats.totalSize,
        oldestLog: stats.oldestLog?.toISOString(),
        newestLog: stats.newestLog?.toISOString(),
      },
      merkleRoots,
      reportPeriodDays: days,
    });
  } catch (error) {
    logger.error('Error generating integrity report', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to generate integrity report',
    });
  }
});
