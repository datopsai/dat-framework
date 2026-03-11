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

// TEE-specific metrics
const teeAttestationsTotal = new client.Counter({
  name: 'dat_tee_attestations_total',
  help: 'Total number of TEE attestations processed',
  labelNames: ['platform', 'status'],
  registers: [register],
});

const teeVerificationDuration = new client.Histogram({
  name: 'dat_tee_verification_duration_seconds',
  help: 'Duration of TEE quote verification in seconds',
  labelNames: ['platform'],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

const teeEnclavesApproved = new client.Gauge({
  name: 'dat_tee_enclaves_approved',
  help: 'Number of currently approved enclaves in the allowlist',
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
  teeAttestationsTotal,
  teeVerificationDuration,
  teeEnclavesApproved,
};
