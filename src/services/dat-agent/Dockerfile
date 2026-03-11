# ============================================================================
# DAT Agent Framework Service - Dockerfile
# Autonomous agent with ReAct loop and MCP tools
# ============================================================================

FROM node:20-alpine AS base

# Install dependencies for native modules + Chromium for Playwright
RUN apk add --no-cache libc6-compat openssl chromium nss freetype harfbuzz ca-certificates ttf-freefont

WORKDIR /app

# ============================================================================
# Dependencies Stage
# ============================================================================

FROM base AS deps

# Skip Playwright browser download — we use system Chromium
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Copy package files
COPY package*.json ./
COPY src/shared/types/package*.json ./src/shared/types/
COPY src/shared/crypto/package*.json ./src/shared/crypto/
COPY src/shared/identity-common/package*.json ./src/shared/identity-common/
COPY src/services/dat-agent/package*.json ./src/services/dat-agent/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/dat-agent/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/dat-agent/node_modules ./src/services/dat-agent/node_modules
COPY . .

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

WORKDIR /app/src/shared/crypto
RUN npm run build

WORKDIR /app/src/shared/identity-common
RUN npm run build

# Generate Prisma client
WORKDIR /app/src/services/dat-agent
RUN npx prisma generate

# Build the service
RUN npm run build

# ============================================================================
# Production Stage
# ============================================================================

FROM base AS runner

ENV NODE_ENV=production
# Use system Chromium instead of Playwright's bundled one (Alpine-compatible)
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Create non-root user
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 dat

WORKDIR /app

# Copy built files
COPY --from=builder --chown=dat:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/dat-agent/node_modules ./src/services/dat-agent/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/dist ./src/shared/identity-common/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/package.json ./src/shared/identity-common/
COPY --from=builder --chown=dat:nodejs /app/src/services/dat-agent/dist ./src/services/dat-agent/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/dat-agent/src/generated ./src/services/dat-agent/src/generated
COPY --from=builder --chown=dat:nodejs /app/src/services/dat-agent/package.json ./src/services/dat-agent/
COPY --from=builder --chown=dat:nodejs /app/src/services/dat-agent/prisma ./src/services/dat-agent/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/dat-agent/prisma.config.ts ./src/services/dat-agent/

# Create agent workspace directory
RUN mkdir -p /app/agent-workspace && chown dat:nodejs /app/agent-workspace

USER dat

ENV PORT=3018
EXPOSE ${PORT}

WORKDIR /app/src/services/dat-agent

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:${PORT}/health || exit 1

CMD ["node", "dist/index.js"]
