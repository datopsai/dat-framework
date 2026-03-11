# ============================================================================
# Email MCP Service - Dockerfile
# Universal Email & Calendar MCP Server (Microsoft, Google, IMAP/SMTP)
# ============================================================================

FROM node:20-alpine AS base

# Install dependencies for native modules
RUN apk add --no-cache libc6-compat openssl

WORKDIR /app

# ============================================================================
# Dependencies Stage
# ============================================================================

FROM base AS deps

# Copy package files
COPY package*.json ./
COPY src/shared/types/package*.json ./src/shared/types/
COPY src/services/email-mcp/package*.json ./src/services/email-mcp/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/email-mcp/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/email-mcp/node_modules ./src/services/email-mcp/node_modules
COPY . .

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

# Generate Prisma client
WORKDIR /app/src/services/email-mcp
RUN npx prisma generate

# Build the service
RUN npm run build

# ============================================================================
# Production Stage
# ============================================================================

FROM base AS runner

ENV NODE_ENV=production

# Create non-root user
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 dat

WORKDIR /app

# Copy built files
COPY --from=builder --chown=dat:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/email-mcp/node_modules ./src/services/email-mcp/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/services/email-mcp/dist ./src/services/email-mcp/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/email-mcp/src/generated ./src/services/email-mcp/src/generated
COPY --from=builder --chown=dat:nodejs /app/src/services/email-mcp/package.json ./src/services/email-mcp/
COPY --from=builder --chown=dat:nodejs /app/src/services/email-mcp/prisma ./src/services/email-mcp/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/email-mcp/prisma.config.ts ./src/services/email-mcp/

USER dat

EXPOSE 3019

WORKDIR /app/src/services/email-mcp

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3019/health || exit 1

CMD ["node", "dist/index.js"]
