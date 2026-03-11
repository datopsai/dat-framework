# ============================================================================
# DAT Identity Service - Dockerfile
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
COPY src/shared/identity-common/package*.json ./src/shared/identity-common/
COPY src/services/identity/package*.json ./src/services/identity/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/identity/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/identity/node_modules ./src/services/identity/node_modules
COPY . .

# Ensure workspace symlinks are resolved
RUN npm install --ignore-scripts 2>/dev/null || true

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

WORKDIR /app/src/shared/crypto
RUN npm run build

WORKDIR /app/src/shared/identity-common
RUN npm run build

# Generate Prisma client
WORKDIR /app/src/services/identity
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
COPY --from=builder --chown=dat:nodejs /app/src/services/identity/node_modules ./src/services/identity/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/dist ./src/shared/identity-common/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/package.json ./src/shared/identity-common/
COPY --from=builder --chown=dat:nodejs /app/src/services/identity/dist ./src/services/identity/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/identity/package.json ./src/services/identity/
COPY --from=builder --chown=dat:nodejs /app/src/services/identity/prisma ./src/services/identity/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/identity/prisma.config.ts ./src/services/identity/
COPY --from=builder --chown=dat:nodejs /app/src/services/identity/src/generated ./src/services/identity/src/generated

USER dat

EXPOSE 3001

WORKDIR /app/src/services/identity

CMD ["node", "dist/index.js"]
