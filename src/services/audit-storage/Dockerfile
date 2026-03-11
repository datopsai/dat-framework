# ============================================================================
# DAT Audit Storage Service - Dockerfile
# ============================================================================

FROM node:20-alpine AS base

RUN apk add --no-cache libc6-compat

WORKDIR /app

# ============================================================================
# Dependencies Stage
# ============================================================================

FROM base AS deps

COPY package*.json ./
COPY src/services/audit-storage/package*.json ./src/services/audit-storage/

RUN npm install
RUN mkdir -p src/services/audit-storage/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/audit-storage/node_modules ./src/services/audit-storage/node_modules
COPY . .

WORKDIR /app/src/services/audit-storage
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
COPY --from=builder --chown=dat:nodejs /app/src/services/audit-storage/node_modules ./src/services/audit-storage/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/audit-storage/dist ./src/services/audit-storage/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/audit-storage/package.json ./src/services/audit-storage/

USER dat

EXPOSE 3009

WORKDIR /app/src/services/audit-storage

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3009/health || exit 1

CMD ["node", "dist/index.js"]
