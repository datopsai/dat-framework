# ============================================================================
# DAT GraphQL Service - Dockerfile
# ============================================================================

FROM node:20-alpine AS base

RUN apk add --no-cache libc6-compat

WORKDIR /app

# ============================================================================
# Dependencies Stage
# ============================================================================

FROM base AS deps

COPY package*.json ./
COPY src/services/graphql/package*.json ./src/services/graphql/

RUN npm install
RUN mkdir -p src/services/graphql/node_modules

# ============================================================================
# Builder Stage
# ============================================================================

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/graphql/node_modules ./src/services/graphql/node_modules
COPY . .

WORKDIR /app/src/services/graphql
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
COPY --from=builder --chown=dat:nodejs /app/src/services/graphql/node_modules ./src/services/graphql/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/graphql/dist ./src/services/graphql/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/graphql/package.json ./src/services/graphql/

USER dat

EXPOSE 3007

WORKDIR /app/src/services/graphql

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3007/health || exit 1

CMD ["node", "dist/index.js"]
