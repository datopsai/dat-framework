# ============================================================================
# DAT Org & Webhook Service - Dockerfile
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
COPY src/services/org-webhook/package*.json ./src/services/org-webhook/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/org-webhook/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/org-webhook/node_modules ./src/services/org-webhook/node_modules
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

# Generate Prisma client (uses symlinked schema from identity service)
WORKDIR /app/src/services/org-webhook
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
COPY --from=builder --chown=dat:nodejs /app/src/services/org-webhook/node_modules ./src/services/org-webhook/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/dist ./src/shared/identity-common/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/identity-common/package.json ./src/shared/identity-common/
COPY --from=builder --chown=dat:nodejs /app/src/services/org-webhook/dist ./src/services/org-webhook/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/org-webhook/package.json ./src/services/org-webhook/
COPY --from=builder --chown=dat:nodejs /app/src/services/org-webhook/prisma ./src/services/org-webhook/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/org-webhook/prisma.config.ts ./src/services/org-webhook/
COPY --from=builder --chown=dat:nodejs /app/src/services/org-webhook/src/generated ./src/services/org-webhook/src/generated

USER dat

EXPOSE 3016

WORKDIR /app/src/services/org-webhook

CMD ["node", "dist/index.js"]
