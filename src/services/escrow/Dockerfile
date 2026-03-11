# ============================================================================
# DAT Escrow Service - Dockerfile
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
COPY src/services/escrow/package*.json ./src/services/escrow/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/escrow/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/escrow/node_modules ./src/services/escrow/node_modules
COPY . .

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

WORKDIR /app/src/shared/crypto
RUN npm run build

# Generate Prisma client
WORKDIR /app/src/services/escrow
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
COPY --from=builder --chown=dat:nodejs /app/src/services/escrow/node_modules ./src/services/escrow/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/services/escrow/dist ./src/services/escrow/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/escrow/src/generated ./src/services/escrow/src/generated
COPY --from=builder --chown=dat:nodejs /app/src/services/escrow/package.json ./src/services/escrow/
COPY --from=builder --chown=dat:nodejs /app/src/services/escrow/prisma ./src/services/escrow/prisma

USER dat

EXPOSE 3013

WORKDIR /app/src/services/escrow

CMD ["node", "dist/index.js"]
