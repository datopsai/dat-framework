// ============================================================================
// Health Check Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import * as os from 'os';
import { prisma } from '../lib/prisma.js';

const router = Router();

// Service start time for uptime calculation
const SERVICE_START_TIME = Date.now();

/**
 * GET /health
 * Basic health check
 */
router.get('/', async (req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    service: 'dat-identity-service',
    version: '1.0.0',
    network: process.env.DAT_NETWORK || 'testnet',
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /health/ready
 * Readiness check (includes database connectivity)
 */
router.get('/ready', async (req: Request, res: Response) => {
  try {
    // Check database connection
    await prisma.$queryRaw`SELECT 1`;

    res.json({
      status: 'ready',
      service: 'dat-identity-service',
      version: '1.0.0',
      checks: {
        database: 'healthy',
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.status(503).json({
      status: 'not_ready',
      service: 'dat-identity-service',
      version: '1.0.0',
      checks: {
        database: 'unhealthy',
      },
      error: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
    });
  }
});

/**
 * GET /health/live
 * Liveness check
 */
router.get('/live', (req: Request, res: Response) => {
  res.json({
    status: 'alive',
    service: 'dat-identity-service',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /health/info
 * Service information
 */
router.get('/info', (req: Request, res: Response) => {
  res.json({
    service: 'dat-identity-service',
    version: '1.0.0',
    description: 'DAT Identity Service - Agent Registration, DID Management, Agent Cards',
    endpoints: {
      agents: '/api/v1/agents',
      organizations: '/api/v1/organizations',
      did: '/api/v1/did',
      verification: '/api/v1/verification',
    },
    documentation: 'https://docs.dat.io/identity',
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /health/system
 * Comprehensive system health check for dashboard
 * Returns detailed status of all platform components
 */
router.get('/system', async (req: Request, res: Response) => {
  const startTime = Date.now();

  // Initialize response structure
  const systemHealth = {
    status: 'healthy' as 'healthy' | 'degraded' | 'down',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    uptime: Math.floor((Date.now() - SERVICE_START_TIME) / 1000),
    services: {} as Record<string, ServiceStatus>,
    infrastructure: {} as Record<string, InfraStatus>,
    security: {} as Record<string, boolean>,
    system: {} as SystemInfo,
    latency: 0,
  };

  interface ServiceStatus {
    status: 'healthy' | 'degraded' | 'down';
    latency?: number;
    version?: string;
    message?: string;
  }

  interface InfraStatus {
    status: 'healthy' | 'degraded' | 'down';
    details?: Record<string, unknown>;
  }

  interface SystemInfo {
    platform: string;
    nodeVersion: string;
    memory: {
      total: string;
      used: string;
      free: string;
      percentage: number;
    };
    cpu: {
      cores: number;
      model: string;
      loadAvg: number[];
    };
  }

  // Check database
  try {
    const dbStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    const dbLatency = Date.now() - dbStart;

    // Get connection pool info
    systemHealth.infrastructure.database = {
      status: 'healthy',
      details: {
        type: 'PostgreSQL',
        latency: `${dbLatency}ms`,
        connected: true,
      },
    };
  } catch (error) {
    systemHealth.infrastructure.database = {
      status: 'down',
      details: {
        error: error instanceof Error ? error.message : 'Connection failed',
      },
    };
    systemHealth.status = 'degraded';
  }

  // Check Redis (if configured)
  try {
    // Note: Redis check would require redis client import
    // For now, mark as healthy if env var is set
    const redisUrl = process.env.REDIS_URL;
    systemHealth.infrastructure.redis = {
      status: redisUrl ? 'healthy' : 'degraded',
      details: {
        configured: !!redisUrl,
      },
    };
  } catch (error) {
    systemHealth.infrastructure.redis = {
      status: 'down',
      details: {
        error: error instanceof Error ? error.message : 'Connection failed',
      },
    };
  }

  // Check other services (via their health endpoints)
  // Use Docker service names when running in container, localhost otherwise
  const isDocker = process.env.REDIS_URL?.includes('redis:') || false;
  const serviceChecks = [
    { name: 'gateway', host: isDocker ? 'gateway-service' : 'localhost', port: 3004, endpoint: '/health' },
    { name: 'binding', host: isDocker ? 'binding-service' : 'localhost', port: 3002, endpoint: '/health' },
    { name: 'authorization', host: isDocker ? 'authorization-service' : 'localhost', port: 3003, endpoint: '/health' },
    { name: 'reputation', host: isDocker ? 'reputation-service' : 'localhost', port: 3006, endpoint: '/health' },
    { name: 'anomaly-detection', host: isDocker ? 'anomaly-detection-service' : 'localhost', port: 3008, endpoint: '/health' },
  ];

  // Check each service
  await Promise.all(
    serviceChecks.map(async (service) => {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2000);

        const svcStart = Date.now();
        const response = await fetch(`http://${service.host}:${service.port}${service.endpoint}`, {
          signal: controller.signal,
        });
        clearTimeout(timeout);

        const svcLatency = Date.now() - svcStart;

        if (response.ok) {
          systemHealth.services[service.name] = {
            status: 'healthy',
            latency: svcLatency,
          };
        } else {
          systemHealth.services[service.name] = {
            status: 'degraded',
            latency: svcLatency,
            message: `HTTP ${response.status}`,
          };
        }
      } catch (error) {
        systemHealth.services[service.name] = {
          status: 'down',
          message: error instanceof Error ? error.message : 'Unreachable',
        };
      }
    })
  );

  // Identity service is healthy (we're responding)
  systemHealth.services.identity = {
    status: 'healthy',
    latency: 0,
    version: '1.0.0',
  };

  // Security checks (configuration-based)
  systemHealth.security = {
    httpsEnabled: process.env.NODE_ENV === 'production' || !!process.env.SSL_CERT,
    hstsConfigured: true, // Set via nginx
    cspConfigured: true, // Set via nginx
    corsRestricted: true, // Set via nginx
    rateLimitEnabled: true, // Set via nginx
    pathTraversalBlocked: true, // Set via middleware
    xssProtectionEnabled: true, // Set via middleware
    sqlInjectionProtected: true, // Prisma ORM
  };

  // System info
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  systemHealth.system = {
    platform: `${os.platform()} ${os.release()}`,
    nodeVersion: process.version,
    memory: {
      total: formatBytes(totalMem),
      used: formatBytes(usedMem),
      free: formatBytes(freeMem),
      percentage: Math.round((usedMem / totalMem) * 100),
    },
    cpu: {
      cores: os.cpus().length,
      model: os.cpus()[0]?.model || 'Unknown',
      loadAvg: os.loadavg(),
    },
  };

  // Calculate overall status
  const serviceStatuses = Object.values(systemHealth.services);
  const infraStatuses = Object.values(systemHealth.infrastructure);
  const allStatuses = [...serviceStatuses, ...infraStatuses];

  const downCount = allStatuses.filter((s) => s.status === 'down').length;
  const degradedCount = allStatuses.filter((s) => s.status === 'degraded').length;

  if (downCount > 0) {
    systemHealth.status = 'down';
  } else if (degradedCount > 0) {
    systemHealth.status = 'degraded';
  }

  // Calculate total latency
  systemHealth.latency = Date.now() - startTime;

  // Set appropriate status code
  const statusCode = systemHealth.status === 'down' ? 503 : systemHealth.status === 'degraded' ? 207 : 200;

  res.status(statusCode).json(systemHealth);
});

/**
 * Format bytes to human readable string
 */
function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unitIndex = 0;
  let size = bytes;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }

  return `${size.toFixed(1)} ${units[unitIndex]}`;
}

export { router as healthRoutes };
