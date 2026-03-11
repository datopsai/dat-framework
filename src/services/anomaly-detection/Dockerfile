# ============================================================================
# DAT Anomaly Detection Service - Dockerfile
# ============================================================================

FROM node:20-alpine AS base

# Install build dependencies for native modules (TensorFlow)
RUN apk add --no-cache libc6-compat python3 make g++

WORKDIR /app

# ============================================================================
# Dependencies Stage
# ============================================================================

FROM base AS deps

COPY package*.json ./
COPY src/services/anomaly-detection/package*.json ./src/services/anomaly-detection/

RUN npm install
RUN mkdir -p src/services/anomaly-detection/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/anomaly-detection/node_modules ./src/services/anomaly-detection/node_modules
COPY . .

WORKDIR /app/src/services/anomaly-detection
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
COPY --from=builder --chown=dat:nodejs /app/src/services/anomaly-detection/node_modules ./src/services/anomaly-detection/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/anomaly-detection/dist ./src/services/anomaly-detection/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/anomaly-detection/package.json ./src/services/anomaly-detection/

USER dat

EXPOSE 3008

WORKDIR /app/src/services/anomaly-detection

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3008/health || exit 1

CMD ["node", "dist/index.js"]
