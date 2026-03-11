import { Request, Response, NextFunction } from 'express';
import client from 'prom-client';

// Create a Registry
const register = new client.Registry();

// Add default metrics
client.collectDefaultMetrics({ register });

// HTTP request duration histogram
const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

// HTTP request counter
const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

// Escrow-specific metrics
const bondsTotal = new client.Counter({
  name: 'dat_bonds_total',
  help: 'Total number of bonds created',
  labelNames: ['provider_type', 'currency'],
  registers: [register],
});

const escrowsTotal = new client.Counter({
  name: 'dat_escrows_total',
  help: 'Total number of escrows created',
  labelNames: ['action_type', 'status'],
  registers: [register],
});

const slashEventsTotal = new client.Counter({
  name: 'dat_slash_events_total',
  help: 'Total number of slashing events',
  labelNames: ['status'],
  registers: [register],
});

const bondBalance = new client.Gauge({
  name: 'dat_bond_balance_total',
  help: 'Total bond balance across all active bonds',
  registers: [register],
});

export function metricsMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const duration = Number(process.hrtime.bigint() - start) / 1e9;
    const route = req.route?.path || req.path;
    const labels = {
      method: req.method,
      route,
      status_code: res.statusCode.toString(),
    };

    httpRequestDuration.observe(labels, duration);
    httpRequestsTotal.inc(labels);
  });

  next();
}

export {
  register,
  bondsTotal,
  escrowsTotal,
  slashEventsTotal,
  bondBalance,
};
