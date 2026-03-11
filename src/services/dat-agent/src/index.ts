// ============================================================================
// DAT Agent Framework Service
// Autonomous agent with ReAct loop and MCP tools
// Trust is the kernel — every tool call flows through authorization
// ============================================================================

import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { prisma } from './lib/prisma';
import { DATFrameworkAgent } from './services/datAgentIdentity';
import { Orchestrator } from './services/orchestrator';
import { taskRoutes, setOrchestrator } from './routes/tasks';
import { agentRoutes, setAgentDeps } from './routes/agent';
import { toolRoutes, setToolsDeps } from './routes/tools';
import { a2aRoutes, setA2ADeps } from './routes/a2a';
import { connectedAppRoutes } from './routes/connectedApps';
import { monitorRoutes } from './routes/monitors';
import { policyRoutes } from './routes/policies';
import { startMonitoringWorker, stopMonitoringWorker } from './services/monitoringWorker';
import { NegotiationService } from './services/negotiationService';
import { MicropaymentService } from './services/micropaymentService';
import { setNegotiationService, setMicropaymentService as setDelegationMicropaymentService } from './mcp-servers/delegation';
import { paymentRoutes, setPaymentDeps } from './routes/payments';
import { setupWebSocket, setWsOrchestrator } from './routes/websocket';
import { skillsAdminRouter, governanceAdminRouter } from './routes/autotuneAdmin';

const PORT = parseInt(process.env.PORT || '3018');
const app = express();
app.set('trust proxy', 1);

// ============================================================================
// Logger (matches chatbot pattern — simple console wrapper)
// ============================================================================

export const logger = {
  info: (msg: string, meta?: any) => console.log(`[INFO] ${msg}`, meta ? JSON.stringify(meta) : ''),
  error: (msg: string, meta?: any) => console.error(`[ERROR] ${msg}`, meta ? JSON.stringify(meta) : ''),
  warn: (msg: string, meta?: any) => console.warn(`[WARN] ${msg}`, meta ? JSON.stringify(meta) : ''),
  debug: (msg: string, meta?: any) => {
    if (process.env.LOG_LEVEL === 'debug') {
      console.log(`[DEBUG] ${msg}`, meta ? JSON.stringify(meta) : '');
    }
  },
};

// ============================================================================
// Middleware
// ============================================================================

app.use(helmet() as any);

app.use(cors({
  origin: [
    'http://localhost:3000',
    'http://localhost:3000',
    'https://datops.ai',
    'https://www.datops.ai',
    'https://example.com',
    'https://www.example.com',
  ],
  credentials: true,
}));

app.use(compression() as any);

app.use(express.json({ limit: '10mb' }));

app.use(rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please try again later.' },
}) as any);

// ============================================================================
// Health Check
// ============================================================================

app.get('/health', (_req, res) => {
  const agent = DATFrameworkAgent.getInstance();
  res.json({
    status: 'healthy',
    service: 'dat-agent-service',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    agent: agent.isReady() ? {
      did: agent.getDID(),
      trustScore: agent.getTrustScore(),
      ready: true,
      verificationStatus: agent.getPublicInfo().verificationStatus,
    } : { ready: false },
  });
});

// ============================================================================
// Routes
// ============================================================================

app.use('/api/v1/agent/tasks', taskRoutes);
app.use('/api/v1/agent/monitors', monitorRoutes);
app.use('/api/v1/agent/policies', policyRoutes);
app.use('/api/v1/agent/apps', connectedAppRoutes);
app.use('/api/v1/agent/payments', paymentRoutes);
app.use('/api/v1/agent/a2a', a2aRoutes);
app.use('/api/v1/agent/skills', skillsAdminRouter);
app.use('/api/v1/agent/governance', governanceAdminRouter);
app.use('/api/v1/agent', agentRoutes);
app.use('/api/v1/agent/tools', toolRoutes);

// ============================================================================
// Error Handler
// ============================================================================

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ success: false, error: 'Internal server error' });
});

// ============================================================================
// Startup
// ============================================================================

async function start() {
  logger.info('Starting DAT Agent Framework Service...');

  // Connect to PostgreSQL
  await prisma.$connect();
  logger.info('PostgreSQL connected');

  // Initialize DAT agent identity
  const agent = DATFrameworkAgent.getInstance();
  await agent.initialize();

  // Create and start the orchestrator
  const orchestrator = new Orchestrator();

  // Create NegotiationService and wire dependencies (Phase 3B)
  const negotiationService = new NegotiationService();
  negotiationService.setDelegationService(orchestrator.getDelegationService());
  setNegotiationService(negotiationService);

  // Create MicropaymentService and wire dependencies (Phase 3C)
  const micropaymentService = new MicropaymentService();
  negotiationService.setMicropaymentService(micropaymentService);
  orchestrator.getDelegationService().setMicropaymentService(micropaymentService);
  setPaymentDeps(micropaymentService);
  setDelegationMicropaymentService(micropaymentService);

  // Wire up route dependencies
  setOrchestrator(orchestrator);
  setAgentDeps(orchestrator.getTrustGate(), orchestrator.getToolRegistry(), orchestrator);
  setToolsDeps(orchestrator.getTrustGate(), orchestrator.getToolRegistry(), orchestrator);
  setA2ADeps(orchestrator.getDelegationService(), orchestrator.getToolRegistry(), negotiationService);

  // Start task queue poller
  orchestrator.start();

  // Start monitoring background worker (proactive checks + Telegram push)
  startMonitoringWorker();

  // Start HTTP + WebSocket server
  const server = http.createServer(app);
  setupWebSocket(server);
  setWsOrchestrator(orchestrator);

  server.listen(PORT, () => {
    logger.info(`DAT Agent Framework Service running on port ${PORT}`);
    logger.info(`Agent DID: ${agent.getDID()}`);
    logger.info(`Trust Score: ${agent.getTrustScore()}`);
    logger.info('WebSocket endpoint available at /api/v1/agent/ws');
  });

  // Graceful shutdown
  const shutdown = async () => {
    logger.info('Shutting down...');
    orchestrator.stop();
    stopMonitoringWorker();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  // Prevent process crash on Redis/network transient errors
  process.on('uncaughtException', (err: Error) => {
    logger.error('Uncaught exception (process kept alive)', { error: err.message, stack: err.stack });
  });

  process.on('unhandledRejection', (reason: any) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    logger.error('Unhandled rejection (process kept alive)', { error: msg });
  });
}

start().catch(err => {
  logger.error('Failed to start DAT Agent Framework Service', { error: err.message });
  process.exit(1);
});
