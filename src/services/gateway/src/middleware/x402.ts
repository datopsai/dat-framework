// ============================================================================
// x402 Payment Gate Middleware
// Requires x402 payment or API key for protected endpoints
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { createHash } from 'crypto';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
import { logger } from '../index';
import {
  isEnabled,
  getTrustScore,
  getPricingTiers,
  getPriceForTrust,
  buildPaymentRequired,
  verifyPayment,
  settlePayment,
  recordPayment,
  forwardTrustSignal,
  isReplayedPayment,
} from '../services/x402Service';

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const REDIS_URL = process.env.REDIS_URL || 'redis://redis:6379';
const SESSION_KEY_PREFIX = 'session:';

function hashAPIKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const match = header.split(';').find(c => c.trim().startsWith(name + '='));
  if (!match) return undefined;
  return decodeURIComponent(match.split('=')[1].trim());
}

// ============================================================================
// Gateway Admin Auth Middleware
// Supports:
//   1. X-Admin-Secret header (service-to-service, curl)
//   2. dat_api_key session cookie with admin role (dashboard users)
//   3. Authorization: Bearer dat_xxx header (dashboard — cookie path is /api,
//      so the browser does NOT send cookies for /gateway/* routes)
// Same pattern as reputation/src/middleware/admin.ts
// ============================================================================

export async function requireGatewayAdmin(req: Request, res: Response, next: NextFunction) {
  // Method 1: X-Admin-Secret header
  if (ADMIN_SECRET) {
    const provided = req.get('X-Admin-Secret');
    if (provided && provided === ADMIN_SECRET) {
      return next();
    }
  }

  // Method 2: Session cookie with admin role
  // Method 3: Authorization: Bearer header (fallback when cookie path doesn't match)
  let apiKey = getCookie(req, 'dat_api_key');
  if (!apiKey) {
    const authHeader = req.get('Authorization');
    if (authHeader && authHeader.startsWith('Bearer dat_')) {
      apiKey = authHeader.slice(7); // Remove 'Bearer ' prefix
    }
  }

  if (apiKey && apiKey.startsWith('dat_')) {
    let redis: any = null;
    try {
      redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true });
      await redis.connect();
      const keyHash = hashAPIKey(apiKey);
      const raw = await redis.get(`${SESSION_KEY_PREFIX}${keyHash}`);
      if (raw) {
        const session = JSON.parse(raw);
        if (session.expiresAt && new Date(session.expiresAt) > new Date()) {
          if (session.role === 'admin') {
            await redis.quit();
            return next();
          }
          logger.warn('Gateway admin auth rejected: user role is not admin', {
            userId: session.userId,
            role: session.role,
          });
        }
      }
    } catch (err) {
      logger.error('Error checking session for gateway admin auth', { error: (err as Error).message });
    } finally {
      if (redis) {
        try { await redis.quit(); } catch (_) { /* ignore */ }
      }
    }
  }

  // Neither method succeeded
  if (!ADMIN_SECRET) {
    res.status(503).json({
      success: false,
      error: { code: 'NOT_CONFIGURED', message: 'Admin operations are not configured' },
    });
  } else {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Admin authentication required' },
    });
  }
}

// ============================================================================
// x402 Payment Gate
// Applied to trust query proxy routes.
//
// Flow:
// 1. Disabled? → pass through
// 2. Has API key? → pass through (enterprise bypass)
// 3. Lookup trust → compute price
// 4. Free tier? → pass through
// 5. Has X-PAYMENT? → verify → serve → settle
// 6. No payment? → return 402
// ============================================================================

export async function x402PaymentGate(req: Request, res: Response, next: NextFunction) {
  // 1. Feature flag check
  if (!isEnabled()) {
    return next();
  }

  // 2. API key bypass — if client has a TaaS API key, skip payment
  const apiKey = req.get('X-TaaS-API-Key');
  if (apiKey) {
    // Let the request through — the downstream TaaS middleware will validate
    return next();
  }

  // 3. Extract agent DID
  const agentDid = req.get('X-DAT-Agent-DID') || null;

  // 4. Lookup trust score
  let trustScore = 50; // Default for unknown agents
  if (agentDid) {
    const score = await getTrustScore(agentDid);
    if (score !== null) {
      trustScore = score;
    }
  }

  // 5. Compute price based on trust
  const tiers = await getPricingTiers();
  const tier = getPriceForTrust(trustScore, tiers);

  // 6. Free tier — trusted agents bypass payment
  if (parseFloat(tier.priceUSD) === 0) {
    logger.debug('x402: free tier access', { agentDid, trustScore, tier: tier.label });
    return next();
  }

  // 7. Check for x402 payment header
  const paymentHeader = req.get('X-PAYMENT');

  if (!paymentHeader) {
    // No payment — return 402 Payment Required
    const { headerValue, body } = buildPaymentRequired(
      req.originalUrl,
      agentDid,
      trustScore,
      tier
    );

    res.status(402);
    res.setHeader('PAYMENT-REQUIRED', headerValue);
    return res.json(body);
  }

  // 8. Payment present — verify it

  // Check for replay
  const paymentHash = createHash('sha256').update(paymentHeader).digest('hex');
  const isReplay = await isReplayedPayment(paymentHash);
  if (isReplay) {
    return res.status(402).json({
      error: 'Payment Rejected',
      message: 'This payment has already been used',
      code: 'REPLAY_DETECTED',
    });
  }

  // Build payment requirements for verification
  const { paymentRequirements } = buildPaymentRequired(
    req.originalUrl,
    agentDid,
    trustScore,
    tier
  );

  const verification = await verifyPayment(paymentHeader, paymentRequirements);

  if (!verification.valid) {
    return res.status(402).json({
      error: 'Payment Invalid',
      message: verification.error || 'Payment verification failed',
      code: 'VERIFICATION_FAILED',
      trustScore,
      priceTier: tier.label,
      price: tier.priceUSD,
    });
  }

  // 9. Payment verified — serve the resource, then settle

  // Attach payment context for route handlers
  (req as any).x402 = {
    agentDid,
    trustScore,
    tier,
    paymentHash,
    paymentPayload: paymentHeader,
    paymentRequirements,
  };

  // After response completes, settle payment and record it
  res.on('finish', () => {
    if (res.statusCode < 400) {
      // Generate unique payment ID
      const paymentId = `x402_${Date.now()}_${paymentHash.slice(0, 8)}`;

      // Record payment
      recordPayment({
        id: paymentId,
        agentDid: agentDid || 'anonymous',
        amount: tier.priceUSD,
        currency: 'USDC',
        network: paymentRequirements.accepts[0].network,
        trustScore,
        priceTier: tier.label,
        txRef: paymentHash.slice(0, 16),
        timestamp: new Date().toISOString(),
      });

      // Settle with facilitator (fire-and-forget)
      settlePayment(paymentHeader, paymentRequirements);

      // Create positive trust signal for paying agent
      if (agentDid) {
        forwardTrustSignal(agentDid, tier.priceUSD);
      }

      logger.info('x402 payment processed', {
        agentDid,
        amount: tier.priceUSD,
        tier: tier.label,
        trustScore,
      });
    }
  });

  next();
}
