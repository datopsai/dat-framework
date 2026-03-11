// ============================================================================
// DAT GraphQL Service
// Unified API Gateway for the DAT Platform
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { useServer } from 'graphql-ws/lib/use/ws';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@apollo/server/express4';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { makeExecutableSchema } from '@graphql-tools/schema';
import DataLoader from 'dataloader';
import winston from 'winston';

import { typeDefs } from './schema/typeDefs';
import { resolvers, GraphQLContext } from './resolvers';
import { createServiceClients, ServiceClients } from './services/clients';
import { metricsMiddleware, metricsHandler } from './middleware/metrics';

// ============================================================================
// Configuration
// ============================================================================

const PORT = parseInt(process.env.PORT || '3007', 10);
const NODE_ENV = process.env.NODE_ENV || 'development';

// ============================================================================
// Logger Setup
// ============================================================================

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'graphql-service' },
  transports: [
    new winston.transports.Console({
      format:
        NODE_ENV === 'development'
          ? winston.format.combine(winston.format.colorize(), winston.format.simple())
          : winston.format.json(),
    }),
  ],
});

// ============================================================================
// Service Clients
// ============================================================================

const clients = createServiceClients();

// ============================================================================
// DataLoader Factory
// ============================================================================

function createLoaders(clients: ServiceClients) {
  return {
    agent: new DataLoader(async (dids: readonly string[]) => {
      const results = await Promise.allSettled(
        dids.map((did) => clients.identity.get(`/api/v1/agents/${did}`))
      );
      return results.map((result, index) => {
        if (result.status === 'fulfilled') {
          return result.value.data;
        }
        logger.warn(`Failed to load agent ${dids[index]}:`, result.reason);
        return null;
      });
    }),

    organization: new DataLoader(async (dids: readonly string[]) => {
      const results = await Promise.allSettled(
        dids.map((did) => clients.identity.get(`/api/v1/organizations/${did}`))
      );
      return results.map((result, index) => {
        if (result.status === 'fulfilled') {
          return result.value.data;
        }
        logger.warn(`Failed to load organization ${dids[index]}:`, result.reason);
        return null;
      });
    }),

    binding: new DataLoader(async (ids: readonly string[]) => {
      const results = await Promise.allSettled(
        ids.map((id) => clients.binding.get(`/api/v1/bindings/${id}`))
      );
      return results.map((result, index) => {
        if (result.status === 'fulfilled') {
          return result.value.data;
        }
        logger.warn(`Failed to load binding ${ids[index]}:`, result.reason);
        return null;
      });
    }),

    reputation: new DataLoader(async (dids: readonly string[]) => {
      const results = await Promise.allSettled(
        dids.map((did) => clients.reputation.get(`/api/v1/reputation/${did}`))
      );
      return results.map((result, index) => {
        if (result.status === 'fulfilled') {
          return result.value.data;
        }
        logger.warn(`Failed to load reputation ${dids[index]}:`, result.reason);
        return null;
      });
    }),
  };
}

// ============================================================================
// Express App Setup
// ============================================================================

async function startServer() {
  const app = express();
  app.set('trust proxy', 1); // Behind nginx reverse proxy

  // Create HTTP server
  const httpServer = createServer(app);

  // Create GraphQL schema
  const schema = makeExecutableSchema({ typeDefs, resolvers });

  // Create WebSocket server for subscriptions
  const wsServer = new WebSocketServer({
    server: httpServer,
    path: '/graphql',
  });

  // Set up WebSocket server with graphql-ws
  const serverCleanup = useServer(
    {
      schema,
      context: async (ctx) => {
        // Extract DAT headers from connection params
        const agentDid = ctx.connectionParams?.['X-DAT-Agent-DID'] as string | undefined;

        return {
          clients,
          agentDid,
          loaders: createLoaders(clients),
        } as GraphQLContext;
      },
      onConnect: async (ctx) => {
        logger.info('WebSocket client connected', {
          agentDid: ctx.connectionParams?.['X-DAT-Agent-DID'],
        });
        return true;
      },
      onDisconnect: async () => {
        logger.info('WebSocket client disconnected');
      },
    },
    wsServer
  );

  // Create Apollo Server
  const server = new ApolloServer<GraphQLContext>({
    schema,
    plugins: [
      // Proper shutdown for HTTP server
      ApolloServerPluginDrainHttpServer({ httpServer }),
      // Proper shutdown for WebSocket server
      {
        async serverWillStart() {
          return {
            async drainServer() {
              await serverCleanup.dispose();
            },
          };
        },
      },
    ],
    formatError: (error) => {
      logger.error('GraphQL Error:', {
        message: error.message,
        path: error.path,
        extensions: error.extensions,
      });

      // Don't expose internal errors in production
      if (NODE_ENV === 'production' && error.extensions?.code === 'INTERNAL_SERVER_ERROR') {
        return {
          message: 'Internal server error',
          extensions: { code: 'INTERNAL_SERVER_ERROR' },
        };
      }

      return error;
    },
  });

  // Start Apollo Server
  await server.start();

  // Security middleware
  app.use(
    helmet({
      contentSecurityPolicy: NODE_ENV === 'production' ? undefined : false,
    })
  );

  // CORS - Restrict to specific allowed origins
  const allowedOrigins = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
    : ['http://localhost:8080', 'http://localhost:3000'];

  const allowedOriginPatterns = [
    /^https:\/\/(www\.)?datops\.ai$/,
  ];

  app.use(
    cors({
      origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        if (allowedOriginPatterns.some(p => p.test(origin))) return callback(null, true);
        callback(new Error('Not allowed by CORS'));
      },
      credentials: true,
    })
  );

  // Metrics middleware (before routes)
  app.use(metricsMiddleware);

  // Metrics endpoint
  app.get('/metrics', metricsHandler);

  // Health check endpoint
  app.get('/health', (req, res) => {
    res.json({
      status: 'healthy',
      service: 'graphql-service',
      timestamp: new Date().toISOString(),
    });
  });

  // GraphQL endpoint
  app.use(
    '/graphql',
    express.json(),
    expressMiddleware(server, {
      context: async ({ req }) => {
        // Extract DAT headers
        const agentDid = req.headers['x-dat-agent-did'] as string | undefined;

        // Create fresh loaders for each request (for proper batching)
        const loaders = createLoaders(clients);

        return {
          clients,
          agentDid,
          loaders,
        } as GraphQLContext;
      },
    }) as any  // @apollo/server expressMiddleware types not yet updated for Express 5
  );

  // Request logging
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const duration = Date.now() - start;
      logger.info('Request completed', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration,
      });
    });
    next();
  });

  // Start server
  httpServer.listen(PORT, () => {
    logger.info(`GraphQL service ready`, {
      env: NODE_ENV,
      port: PORT,
      graphql: `http://localhost:${PORT}/graphql`,
      subscriptions: `ws://localhost:${PORT}/graphql`,
    });
  });
}

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down gracefully');
  process.exit(0);
});

// Start the server
startServer().catch((error) => {
  logger.error('Failed to start server:', error);
  process.exit(1);
});
