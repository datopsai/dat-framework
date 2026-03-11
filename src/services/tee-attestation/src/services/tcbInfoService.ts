// ============================================================================
// TCB Info Service
// Manages Intel TCB (Trusted Computing Base) information
// Caches TCB levels and fetches from Intel Provisioning Certification Service
// ============================================================================

import { Prisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import axios from 'axios';
import { logger } from '../index.js';

// ============================================================================
// Constants
// ============================================================================

const INTEL_PCS_URL = process.env.INTEL_PCS_URL ||
  'https://api.trustedservices.intel.com/sgx/certification/v4';

const TCB_CACHE_TTL_HOURS = parseInt(process.env.TCB_CACHE_TTL_HOURS || '24', 10);

// ============================================================================
// Service
// ============================================================================

export class TCBInfoService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Get TCB info for a given FMSPC (Family-Model-Stepping-Platform-CustomSKU)
   * Checks cache first, fetches from Intel PCS if stale or missing
   */
  async getTcbInfo(fmspc: string) {
    // Check cache
    const cached = await this.prisma.tCBInfo.findUnique({
      where: { fmspc },
    });

    if (cached) {
      // Check if cache is still fresh
      const now = new Date();
      if (cached.nextUpdate > now) {
        logger.debug(`TCB info cache hit for FMSPC ${fmspc}`);
        return cached;
      }

      logger.info(`TCB info cache stale for FMSPC ${fmspc}, refreshing`);
    }

    // Fetch from Intel PCS
    return this.fetchAndCacheTcbInfo(fmspc);
  }

  /**
   * Refresh TCB info from Intel PCS
   * If fmspc is provided, refresh only that FMSPC
   * Otherwise, refresh all cached FMSPCs
   */
  async refreshTcbInfo(fmspc?: string) {
    if (fmspc) {
      return this.fetchAndCacheTcbInfo(fmspc);
    }

    // Refresh all cached FMSPCs
    const allCached = await this.prisma.tCBInfo.findMany();
    const results: Array<{ fmspc: string; success: boolean; error?: string }> = [];

    for (const cached of allCached) {
      try {
        await this.fetchAndCacheTcbInfo(cached.fmspc);
        results.push({ fmspc: cached.fmspc, success: true });
      } catch (err) {
        const error = (err as Error).message;
        logger.error(`Failed to refresh TCB info for FMSPC ${cached.fmspc}`, { error });
        results.push({ fmspc: cached.fmspc, success: false, error });
      }
    }

    return results;
  }

  /**
   * Fetch TCB info from Intel PCS and cache it
   */
  private async fetchAndCacheTcbInfo(fmspc: string) {
    try {
      logger.info(`Fetching TCB info from Intel PCS for FMSPC ${fmspc}`);

      const response = await axios.get(
        `${INTEL_PCS_URL}/tcb`,
        {
          params: { fmspc },
          headers: {
            'Accept': 'application/json',
            ...(process.env.INTEL_PCS_API_KEY
              ? { 'Ocp-Apim-Subscription-Key': process.env.INTEL_PCS_API_KEY }
              : {}),
          },
          timeout: 30000,
        }
      );

      const tcbInfoJson = response.data;

      // Extract TCB levels from the response
      const tcbLevels = this.extractTcbLevels(tcbInfoJson);

      // Parse dates from the TCB info
      const issueDate = new Date(
        tcbInfoJson.tcbInfo?.issueDate || new Date().toISOString()
      );
      const nextUpdateStr = tcbInfoJson.tcbInfo?.nextUpdate;
      const nextUpdate = nextUpdateStr
        ? new Date(nextUpdateStr)
        : new Date(Date.now() + TCB_CACHE_TTL_HOURS * 60 * 60 * 1000);

      // Upsert into cache
      const tcbInfo = await this.prisma.tCBInfo.upsert({
        where: { fmspc },
        update: {
          tcbInfoJson: tcbInfoJson as Prisma.InputJsonValue,
          tcbLevels: tcbLevels as Prisma.InputJsonValue,
          fetchedAt: new Date(),
          nextUpdate,
          issueDate,
        },
        create: {
          fmspc,
          tcbInfoJson: tcbInfoJson as Prisma.InputJsonValue,
          tcbLevels: tcbLevels as Prisma.InputJsonValue,
          nextUpdate,
          issueDate,
        },
      });

      logger.info(`TCB info cached for FMSPC ${fmspc}`, {
        issueDate: issueDate.toISOString(),
        nextUpdate: nextUpdate.toISOString(),
        tcbLevelsCount: (tcbLevels as any[]).length,
      });

      return tcbInfo;
    } catch (err) {
      if (axios.isAxiosError(err)) {
        logger.error(`Intel PCS request failed for FMSPC ${fmspc}`, {
          status: err.response?.status,
          statusText: err.response?.statusText,
          url: err.config?.url,
        });
      }
      throw err;
    }
  }

  /**
   * Extract TCB levels from Intel PCS response
   */
  private extractTcbLevels(tcbInfoJson: any): any[] {
    const tcbInfo = tcbInfoJson?.tcbInfo;
    if (!tcbInfo || !tcbInfo.tcbLevels) {
      return [];
    }

    return tcbInfo.tcbLevels.map((level: any) => ({
      tcb: level.tcb,
      tcbDate: level.tcbDate,
      tcbStatus: level.tcbStatus,
      advisoryIDs: level.advisoryIDs || [],
    }));
  }

  /**
   * Get all provider configurations
   */
  async getProviderConfigs() {
    return this.prisma.tEEProviderConfig.findMany();
  }
}
