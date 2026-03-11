# ============================================================================
# DAT TEE Attestation Service - Dockerfile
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
COPY src/services/tee-attestation/package*.json ./src/services/tee-attestation/

# Install dependencies
RUN npm install
RUN mkdir -p src/services/tee-attestation/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/tee-attestation/node_modules ./src/services/tee-attestation/node_modules
COPY . .

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

WORKDIR /app/src/shared/crypto
RUN npm run build

# Generate Prisma client
WORKDIR /app/src/services/tee-attestation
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
COPY --from=builder --chown=dat:nodejs /app/src/services/tee-attestation/node_modules ./src/services/tee-attestation/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/services/tee-attestation/dist ./src/services/tee-attestation/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/tee-attestation/package.json ./src/services/tee-attestation/
COPY --from=builder --chown=dat:nodejs /app/src/services/tee-attestation/prisma ./src/services/tee-attestation/prisma
COPY --from=builder --chown=dat:nodejs /app/src/services/tee-attestation/src/generated ./src/services/tee-attestation/src/generated

USER dat

EXPOSE 3012

WORKDIR /app/src/services/tee-attestation

CMD ["node", "dist/index.js"]
