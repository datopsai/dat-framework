// ============================================================================
// DAT Chatbot Service
// AI chatbot with its own DAT identity, visible trust score, and audit trail
// ============================================================================

import express from 'express';
import cors from 'cors';
import { chatRoutes } from './routes/chat';
import { DATAgentManager } from './services/dat-agent';

const PORT = parseInt(process.env.PORT || '3014');
const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy

// Logger
export const logger = {
  info: (msg: string, meta?: any) => console.log(`[INFO] ${msg}`, meta ? JSON.stringify(meta) : ''),
  error: (msg: string, meta?: any) => console.error(`[ERROR] ${msg}`, meta ? JSON.stringify(meta) : ''),
  warn: (msg: string, meta?: any) => console.warn(`[WARN] ${msg}`, meta ? JSON.stringify(meta) : ''),
};

// ============================================================================
// Middleware
// ============================================================================

app.use(cors({
  origin: [
    'http://localhost:8080',
    'http://localhost:3000',
    'https://datops.ai',
    'https://www.datops.ai',
    'https://example.com',
    'https://www.example.com',
  ],
  credentials: true,
}));
app.use(express.json());

// ============================================================================
// Routes
// ============================================================================

app.get('/health', (_req, res) => {
  const agent = DATAgentManager.getInstance();
  res.json({
    status: 'healthy',
    service: 'dat-chatbot-service',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    agent: agent.isReady() ? {
      did: agent.getDID(),
      trustScore: agent.getTrustScore(),
      ready: true,
    } : { ready: false },
  });
});

app.use('/api/v1/chat', chatRoutes);

// ============================================================================
// Start
// ============================================================================

async function start() {
  // Initialize chatbot's DAT identity
  const agent = DATAgentManager.getInstance();
  await agent.initialize();

  app.listen(PORT, (error?: Error) => {
    if (error) {
      logger.error(`Failed to start Chatbot Service on port ${PORT}:`, { error: error.message });
      process.exit(1);
    }
    logger.info(`DAT Chatbot Service running on port ${PORT}`);
    logger.info(`Agent DID: ${agent.getDID()}`);
  });
}

start().catch(err => {
  logger.error('Failed to start chatbot service', { error: err.message });
  process.exit(1);
});
