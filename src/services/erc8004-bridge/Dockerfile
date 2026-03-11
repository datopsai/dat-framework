# ============================================================================
# DAT ERC-8004 Bridge Service - Dockerfile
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
COPY src/shared/crypto/package*.json ./src/shared/crypto/
COPY src/services/erc8004-bridge/package*.json ./src/services/erc8004-bridge/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/erc8004-bridge/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/erc8004-bridge/node_modules ./src/services/erc8004-bridge/node_modules
COPY . .

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

WORKDIR /app/src/shared/crypto
RUN npm run build

# Generate Prisma client
WORKDIR /app/src/services/erc8004-bridge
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
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/node_modules ./src/services/erc8004-bridge/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/dist ./src/services/erc8004-bridge/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/src/generated ./src/services/erc8004-bridge/src/generated
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/package.json ./src/services/erc8004-bridge/
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/prisma ./src/services/erc8004-bridge/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/prisma.config.ts ./src/services/erc8004-bridge/
# ABI JSON loaded at runtime via join(__dirname, '..', 'contracts', 'erc8004-abi.json')
# __dirname = dist/lib/ → resolves to dist/contracts/
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/src/contracts ./src/services/erc8004-bridge/dist/contracts

USER dat

EXPOSE 3017

WORKDIR /app/src/services/erc8004-bridge

CMD ["node", "dist/index.js"]
