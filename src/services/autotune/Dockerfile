# ============================================================================
# DAT AutoTune Service - Dockerfile
# ============================================================================

FROM node:20-alpine AS base

RUN apk add --no-cache libc6-compat openssl

WORKDIR /app

# ============================================================================
# Dependencies Stage
# ============================================================================

FROM base AS deps

COPY package*.json ./
COPY src/shared/types/package*.json ./src/shared/types/
COPY src/shared/crypto/package*.json ./src/shared/crypto/
COPY src/shared/identity-common/package*.json ./src/shared/identity-common/
COPY src/services/autotune/package*.json ./src/services/autotune/

RUN npm install
RUN mkdir -p src/services/autotune/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/autotune/node_modules ./src/services/autotune/node_modules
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
WORKDIR /app/src/services/autotune
RUN npx prisma generate

# Build the service
RUN npm run build

# ============================================================================
# Production Stage
# ============================================================================

FROM base AS runner

ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 dat

WORKDIR /app

COPY --from=builder --chown=dat:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/autotune/node_modules ./src/services/autotune/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/dist ./src/shared/identity-common/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/package.json ./src/shared/identity-common/
COPY --from=builder --chown=dat:nodejs /app/src/services/autotune/dist ./src/services/autotune/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/autotune/package.json ./src/services/autotune/
COPY --from=builder --chown=dat:nodejs /app/src/services/autotune/prisma ./src/services/autotune/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/autotune/src/generated ./src/services/autotune/src/generated

USER dat

EXPOSE 3020

WORKDIR /app/src/services/autotune

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3020/health || exit 1

CMD ["node", "dist/index.js"]
