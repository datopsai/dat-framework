# ============================================================================
# DAT ZK-Identity Service - Dockerfile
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
COPY src/services/zk/package*.json ./src/services/zk/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/zk/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/zk/node_modules ./src/services/zk/node_modules
COPY . .

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

WORKDIR /app/src/shared/crypto
RUN npm run build

# Generate Prisma client
WORKDIR /app/src/services/zk
RUN npx prisma generate

# Copy circuits directory (wasm, zkey, verification keys)
COPY src/services/zk/circuits/ ./circuits/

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
COPY --from=builder --chown=dat:nodejs /app/src/services/zk/node_modules ./src/services/zk/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/services/zk/dist ./src/services/zk/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/zk/package.json ./src/services/zk/
COPY --from=builder --chown=dat:nodejs /app/src/services/zk/prisma ./src/services/zk/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/zk/src/generated ./src/services/zk/src/generated
COPY --from=builder --chown=dat:nodejs /app/src/services/zk/circuits ./src/services/zk/circuits

USER dat

EXPOSE 3011

WORKDIR /app/src/services/zk

CMD ["node", "dist/index.js"]
