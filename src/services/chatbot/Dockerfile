# ============================================================================
# DAT Chatbot Service - Dockerfile
# ============================================================================

FROM node:20-alpine AS base
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

# ============================================================================
# Dependencies
# ============================================================================

FROM base AS deps
COPY package*.json ./
COPY src/shared/types/package*.json ./src/shared/types/
COPY src/shared/crypto/package*.json ./src/shared/crypto/
COPY src/services/chatbot/package*.json ./src/services/chatbot/
RUN npm install
RUN mkdir -p src/services/chatbot/node_modules

# ============================================================================
# Builder
# ============================================================================

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/chatbot/node_modules ./src/services/chatbot/node_modules
COPY . .

# Build shared packages
WORKDIR /app/src/shared/types
RUN npm run build

WORKDIR /app/src/shared/crypto
RUN npm run build

# Build the chatbot service
WORKDIR /app/src/services/chatbot
RUN npm run build

# ============================================================================
# Production
# ============================================================================

FROM base AS runner
ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 dat

WORKDIR /app

COPY --from=builder --chown=dat:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/chatbot/node_modules ./src/services/chatbot/node_modules
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/dist ./src/shared/types/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/types/package.json ./src/shared/types/
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/dist ./src/shared/crypto/dist
COPY --from=builder --chown=dat:nodejs /app/src/shared/crypto/package.json ./src/shared/crypto/
COPY --from=builder --chown=dat:nodejs /app/src/services/chatbot/dist ./src/services/chatbot/dist
COPY --from=builder --chown=dat:nodejs /app/src/services/chatbot/package.json ./src/services/chatbot/

USER dat

EXPOSE 3014

WORKDIR /app/src/services/chatbot

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3014/health || exit 1

CMD ["node", "dist/index.js"]
