// ============================================================================
// SIWA (Sign In With Agent) — ERC-8004/8128 Wallet Authentication
// ============================================================================
// Allows agents to authenticate using Ethereum wallet signatures (ECDSA)
// "SIWA is the passport. DAT is the border patrol."

import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { isAddress, getAddress, verifyMessage } from 'ethers';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

const router = Router();
const NONCE_TTL = 300; // 5 minutes
const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';
const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const DAT_ORG_DID = process.env.DAT_ORG_DID || '';

// ============================================================================
// POST /challenge — Generate nonce for wallet signature
// ============================================================================

const challengeSchema = z.object({
  address: z.string().min(1, 'Ethereum address required'),
});

router.post('/challenge', async (req: Request, res: Response) => {
  try {
    const parsed = challengeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid address' });
      return;
    }

    const { address } = parsed.data;

    // Validate Ethereum address format
    if (!isAddress(address)) {
      res.status(400).json({ success: false, error: 'Invalid Ethereum address format' });
      return;
    }

    // EIP-55 checksum
    const checksummed = getAddress(address);

    // Rate limit: 5 challenges per minute per address
    const rateKey = `dat:siwa:rate:${checksummed}`;
    const count = await redis.incr(rateKey);
    if (count === 1) await redis.expire(rateKey, 60);
    if (count > 5) {
      res.status(429).json({ success: false, error: 'Too many challenge requests' });
      return;
    }

    // Generate random nonce
    const nonce = crypto.randomBytes(32).toString('hex');
    const message = `Sign this message to authenticate with DAT Platform:\n\nNonce: ${nonce}\nAddress: ${checksummed}\nTimestamp: ${new Date().toISOString()}`;

    // Store in Redis with TTL
    await redis.set(
      `dat:siwa:nonce:${checksummed}`,
      JSON.stringify({ nonce, message, createdAt: Date.now() }),
      'EX', NONCE_TTL
    );

    res.json({
      success: true,
      data: { nonce, message, expiresIn: NONCE_TTL },
    });
  } catch (err: any) {
    console.error('SIWA challenge error:', err.message);
    res.status(500).json({ success: false, error: 'Challenge generation failed' });
  }
});

// ============================================================================
// POST /verify — Verify wallet signature and authenticate
// ============================================================================

const verifySchema = z.object({
  address: z.string().min(1),
  signature: z.string().min(1),
});

router.post('/verify', async (req: Request, res: Response) => {
  try {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Address and signature required' });
      return;
    }

    const { address, signature } = parsed.data;

    if (!isAddress(address)) {
      res.status(400).json({ success: false, error: 'Invalid Ethereum address format' });
      return;
    }

    const checksummed = getAddress(address);

    // Retrieve stored nonce
    const nonceKey = `dat:siwa:nonce:${checksummed}`;
    const storedData = await redis.get(nonceKey);
    if (!storedData) {
      res.status(401).json({ success: false, error: 'No pending challenge or challenge expired' });
      return;
    }

    // Delete immediately — one-time use (replay prevention)
    await redis.del(nonceKey);

    const { message } = JSON.parse(storedData);

    // Recover signer address from signature
    let recoveredAddress: string;
    try {
      recoveredAddress = verifyMessage(message, signature);
    } catch {
      res.status(401).json({ success: false, error: 'Invalid signature' });
      return;
    }

    // Verify recovered address matches claimed address
    if (getAddress(recoveredAddress) !== checksummed) {
      res.status(401).json({ success: false, error: 'Signature does not match address' });
      return;
    }

    // Look up existing agent by wallet address
    let agent = await prisma.agent.findFirst({
      where: { walletAddress: checksummed },
    });

    let isNewAgent = false;

    if (!agent) {
      // Auto-register new SIWA agent
      isNewAgent = true;
      const did = `did:dat:testnet:siwa_${checksummed.slice(2, 10).toLowerCase()}`;

      // Create agent in agent-registry
      try {
        const regResponse = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
          },
          body: JSON.stringify({
            did,
            name: `SIWA Agent ${checksummed.slice(0, 10)}`,
            description: `Agent authenticated via SIWA (wallet: ${checksummed.slice(0, 10)}...)`,
            version: '1.0.0',
            providerOrgDid: DAT_ORG_DID,
            verificationStatus: 'siwa_authenticated',
            capabilities: { actions: [], dataAccess: [], protocols: ['siwa', 'erc-8004'] },
            metadata: { walletAddress: checksummed, authMethod: 'siwa' },
          }),
        });

        if (!regResponse.ok) {
          const errBody = await regResponse.text();
          console.error('SIWA agent registration failed:', errBody);
          res.status(500).json({ success: false, error: 'Agent registration failed' });
          return;
        }

        // Update local DB with wallet fields
        agent = await prisma.agent.findUnique({ where: { did } });
        if (agent) {
          await prisma.agent.update({
            where: { did },
            data: {
              walletAddress: checksummed,
              walletVerifiedAt: new Date(),
              walletChainId: 11155111, // Sepolia default
            },
          });
        }

        // Initialize reputation at trust 0
        try {
          await fetch(`${REPUTATION_SERVICE_URL}/api/v1/reputation/${did}/initialize`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
            },
            body: JSON.stringify({ initialScore: 0 }),
            signal: AbortSignal.timeout(5000),
          });
        } catch {
          // Non-fatal — reputation will be initialized on first interaction
        }
      } catch (err: any) {
        console.error('SIWA registration error:', err.message);
        res.status(500).json({ success: false, error: 'SIWA registration failed' });
        return;
      }

      // Re-fetch agent after registration
      agent = await prisma.agent.findFirst({ where: { walletAddress: checksummed } });
    }

    if (!agent) {
      res.status(500).json({ success: false, error: 'Agent lookup failed after registration' });
      return;
    }

    // Return auth result
    res.json({
      success: true,
      data: {
        agentDid: agent.did,
        walletAddress: checksummed,
        trustScore: 0,
        sandboxLevel: 'STRICT',
        isNewAgent,
        verificationStatus: agent.verificationStatus,
        message: isNewAgent
          ? 'New SIWA agent registered. Starting at trust 0 (STRICT sandbox). Earn trust through verified interactions.'
          : 'SIWA authentication successful.',
      },
    });
  } catch (err: any) {
    console.error('SIWA verify error:', err.message);
    res.status(500).json({ success: false, error: 'SIWA verification failed' });
  }
});

// ============================================================================
// GET /status/:address — Check if wallet address is linked
// ============================================================================

router.get('/status/:address', async (req: Request, res: Response) => {
  try {
    const { address } = req.params;
    if (!isAddress(address)) {
      res.status(400).json({ success: false, error: 'Invalid Ethereum address' });
      return;
    }

    const checksummed = getAddress(address);

    const agent = await prisma.agent.findFirst({
      where: { walletAddress: checksummed },
    });

    if (!agent) {
      res.json({ success: true, data: { linked: false } });
      return;
    }

    res.json({
      success: true,
      data: {
        linked: true,
        agentDid: agent.did,
        verificationStatus: agent.verificationStatus,
        walletVerifiedAt: agent.walletVerifiedAt,
      },
    });
  } catch (err: any) {
    console.error('SIWA status error:', err.message);
    res.status(500).json({ success: false, error: 'Status check failed' });
  }
});

// ============================================================================
// POST /link — Link wallet to existing agent
// ============================================================================

const linkSchema = z.object({
  agentDid: z.string().min(1),
  address: z.string().min(1),
  signature: z.string().min(1),
});

router.post('/link', async (req: Request, res: Response) => {
  try {
    const parsed = linkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'agentDid, address, and signature required' });
      return;
    }

    const { agentDid, address, signature } = parsed.data;

    if (!isAddress(address)) {
      res.status(400).json({ success: false, error: 'Invalid Ethereum address format' });
      return;
    }

    const checksummed = getAddress(address);

    // Retrieve stored nonce
    const nonceKey = `dat:siwa:nonce:${checksummed}`;
    const storedData = await redis.get(nonceKey);
    if (!storedData) {
      res.status(401).json({ success: false, error: 'No pending challenge or challenge expired' });
      return;
    }

    await redis.del(nonceKey);
    const { message } = JSON.parse(storedData);

    // Verify signature
    let recoveredAddress: string;
    try {
      recoveredAddress = verifyMessage(message, signature);
    } catch {
      res.status(401).json({ success: false, error: 'Invalid signature' });
      return;
    }

    if (getAddress(recoveredAddress) !== checksummed) {
      res.status(401).json({ success: false, error: 'Signature does not match address' });
      return;
    }

    // Check agent exists
    const agent = await prisma.agent.findUnique({ where: { did: agentDid } });
    if (!agent) {
      res.status(404).json({ success: false, error: 'Agent not found' });
      return;
    }

    // Check wallet not already linked to another agent
    const existing = await prisma.agent.findFirst({ where: { walletAddress: checksummed } });
    if (existing && existing.did !== agentDid) {
      res.status(409).json({ success: false, error: 'Wallet already linked to another agent' });
      return;
    }

    // Link wallet
    await prisma.agent.update({
      where: { did: agentDid },
      data: {
        walletAddress: checksummed,
        walletVerifiedAt: new Date(),
        walletChainId: 11155111,
      },
    });

    res.json({
      success: true,
      data: { agentDid, walletAddress: checksummed, linked: true },
    });
  } catch (err: any) {
    console.error('SIWA link error:', err.message);
    res.status(500).json({ success: false, error: 'Wallet linking failed' });
  }
});

export { router as siwaRoutes };
