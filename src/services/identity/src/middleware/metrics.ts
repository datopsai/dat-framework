// ============================================================================
// Prometheus Metrics Middleware
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import client from 'prom-client';

// Create a Registry
const register = new client.Registry();

// Add default metrics (CPU, memory, etc.)
client.collectDefaultMetrics({ register });

// Custom metrics
const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.001, 0.005, 0.015, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 1, 2, 5],
  registers: [register],
});

const httpRequestTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

const activeConnections = new client.Gauge({
  name: 'http_active_connections',
  help: 'Number of active HTTP connections',
  registers: [register],
});

// Service-specific metrics - Counters
const agentsRegisteredCounter = new client.Counter({
  name: 'dat_agents_registered_counter',
  help: 'Counter of agents registered since service start',
  registers: [register],
});

const agentsVerifiedCounter = new client.Counter({
  name: 'dat_agents_verified_counter',
  help: 'Counter of agents verified since service start',
  registers: [register],
});

const organizationsRegisteredCounter = new client.Counter({
  name: 'dat_organizations_registered_counter',
  help: 'Counter of organizations registered since service start',
  registers: [register],
});

const apiKeyRotations = new client.Counter({
  name: 'dat_api_key_rotations_total',
  help: 'Total number of API key rotations',
  registers: [register],
});

// Security event counters
const securityEventsCounter = new client.Counter({
  name: 'dat_security_events_total',
  help: 'Total security events by type and severity',
  labelNames: ['event_type', 'severity'],
  registers: [register],
});

const securityAlertsCounter = new client.Counter({
  name: 'dat_security_alerts_sent_total',
  help: 'Total security alert emails sent',
  labelNames: ['event_type'],
  registers: [register],
});

// Gauges for current counts (populated from database)
const registeredAgentsGauge = new client.Gauge({
  name: 'dat_registered_agents_total',
  help: 'Current total number of registered agents',
  registers: [register],
});

const verifiedAgentsGauge = new client.Gauge({
  name: 'dat_verified_agents_total',
  help: 'Current total number of verified agents',
  registers: [register],
});

const pendingAgentsGauge = new client.Gauge({
  name: 'dat_pending_agents_total',
  help: 'Current total number of pending agents',
  registers: [register],
});

const organizationsGauge = new client.Gauge({
  name: 'dat_organizations_total',
  help: 'Current total number of organizations',
  registers: [register],
});

// Function to update gauges from database
let prismaClient: any = null;

export function setPrismaClient(prisma: any) {
  prismaClient = prisma;
}

async function updateGaugesFromDatabase() {
  if (!prismaClient) return;

  try {
    const [totalAgents, verifiedAgents, pendingAgents, totalOrgs] = await Promise.all([
      prismaClient.agent.count(),
      prismaClient.agent.count({ where: { verificationStatus: 'verified' } }),
      prismaClient.agent.count({ where: { verificationStatus: 'pending' } }),
      prismaClient.organization.count(),
    ]);

    registeredAgentsGauge.set(totalAgents);
    verifiedAgentsGauge.set(verifiedAgents);
    pendingAgentsGauge.set(pendingAgents);
    organizationsGauge.set(totalOrgs);
  } catch (error) {
    console.error('Failed to update metrics from database:', error);
  }
}

// Update gauges every 30 seconds
setInterval(updateGaugesFromDatabase, 30000);
// Initial update
setTimeout(updateGaugesFromDatabase, 5000);

// Middleware to track request metrics
export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  // Skip metrics endpoint itself
  if (req.path === '/metrics') {
    return next();
  }

  activeConnections.inc();
  const start = process.hrtime();

  res.on('finish', () => {
    activeConnections.dec();
    const [seconds, nanoseconds] = process.hrtime(start);
    const duration = seconds + nanoseconds / 1e9;

    // Normalize route path (replace IDs with :id)
    const route = normalizeRoute(req.route?.path || req.path);

    httpRequestDuration.observe(
      { method: req.method, route, status_code: res.statusCode },
      duration
    );
    httpRequestTotal.inc({ method: req.method, route, status_code: res.statusCode });
  });

  next();
}

// Normalize route paths for better metric aggregation
function normalizeRoute(path: string): string {
  return path
    .replace(/\/did:dat:[^/]+/g, '/:did')
    .replace(/\/[a-f0-9-]{36}/g, '/:id')
    .replace(/\/[a-f0-9]{24,}/g, '/:id');
}

// Metrics endpoint handler
export async function metricsHandler(req: Request, res: Response) {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
}

// Export counters for use in routes
export const metrics = {
  agentsRegistered: agentsRegisteredCounter,
  agentsVerified: agentsVerifiedCounter,
  organizationsRegistered: organizationsRegisteredCounter,
  apiKeyRotations,
  registeredAgentsGauge,
  verifiedAgentsGauge,
  pendingAgentsGauge,
  organizationsGauge,
  securityEvents: securityEventsCounter,
  securityAlerts: securityAlertsCounter,
};

export { register };
