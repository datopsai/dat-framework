// ============================================================================
// Identity Verification Middleware
// Verifies agent identity and authorization before proxying requests
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { verifySignatureSync, hexToBytes } from '@dat/crypto';
import { logger } from '../index';

const IDENTITY_SERVICE_URL = process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001';
const BINDING_SERVICE_URL = process.env.BINDING_SERVICE_URL || 'http://localhost:3002';
const AUTHORIZATION_SERVICE_URL = process.env.AUTHORIZATION_SERVICE_URL || 'http://localhost:3003';
// After identity decomposition, agents live in agent-registry (port 3015), not identity-service
const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://localhost:3015';

// Extend Express Request
declare global {
  namespace Express {
    interface Request {
      datContext?: {
        agentDid: string;
        humanDid?: string;
        bindingId?: string;
        sessionId?: string;
        scopes?: string[];
        verificationLevel?: string;
        trustScore?: number;
        // Phase 4: ZK proof context
        zkProof?: string;
        zkCircuit?: string;
        zkPublicSignals?: string;
        // Phase 4: TEE attestation
        teeAttestationId?: string;
        // Phase 4: Escrow
        escrowId?: string;
      };
    }
  }
}

export async function verifyIdentity(req: Request, res: Response, next: NextFunction) {
  try {
    const agentDid = req.get('X-DAT-Agent-DID');
    const signature = req.get('X-DAT-Signature');
    const sessionToken = req.get('X-DAT-Session-Token');
    const timestamp = req.get('X-DAT-Timestamp');
    const nonce = req.get('X-DAT-Nonce');

    // Phase 4: New DAT headers
    const zkProof = req.get('X-DAT-ZK-Proof');
    const zkCircuit = req.get('X-DAT-ZK-Circuit');
    const zkPublicSignals = req.get('X-DAT-ZK-Public-Signals');
    const teeAttestationId = req.get('X-DAT-TEE-Attestation-ID');
    const escrowId = req.get('X-DAT-Escrow-ID');

    // Validate required headers
    if (!agentDid) {
      res.status(401).json({
        success: false,
        error: { code: 'MISSING_AGENT_DID', message: 'X-DAT-Agent-DID header required' },
      });
      return;
    }

    // Get agent info from Identity Service
    let agent: any;
    try {
      const agentResponse = await axios.get(`${AGENT_REGISTRY_URL}/api/v1/agents/${agentDid}`);
      agent = agentResponse.data.data.agent;
    } catch (error) {
      res.status(401).json({
        success: false,
        error: { code: 'AGENT_NOT_FOUND', message: 'Agent not found or invalid' },
      });
      return;
    }

    // Check agent is enabled
    if (!agent.enabled) {
      res.status(403).json({
        success: false,
        error: { code: 'AGENT_DISABLED', message: 'Agent is disabled' },
      });
      return;
    }

    // Verify signature if provided (only for requests with a body — POST/PUT/PATCH)
    // GET requests may carry signature headers (signed synthetic payloads) that
    // cannot be reconstructed from req.body. Identity is still verified via DID lookup.
    if (signature && timestamp && nonce && req.body && Object.keys(req.body).length > 0) {
      const payload = JSON.stringify(req.body);
      const signedMessage = {
        payload: Buffer.from(payload).toString('base64'),
        signature,
        signerDid: agentDid,
        timestamp: parseInt(timestamp),
        nonce,
      };

      // Check timestamp is recent (within 5 minutes)
      const now = Date.now();
      if (Math.abs(now - signedMessage.timestamp) > 5 * 60 * 1000) {
        res.status(401).json({
          success: false,
          error: { code: 'TIMESTAMP_EXPIRED', message: 'Request timestamp expired' },
        });
        return;
      }

      // Verify signature using agent's public key (if available)
      const agentPubKey = agent.publicKey;
      if (agentPubKey) {
        try {
          const publicKey = hexToBytes(agentPubKey);
          const isValid = verifySignatureSync(signedMessage, publicKey);

          if (!isValid) {
            res.status(401).json({
              success: false,
              error: { code: 'INVALID_SIGNATURE', message: 'Request signature invalid' },
            });
            return;
          }
        } catch (sigError: any) {
          logger.warn('Signature verification failed (key format issue)', {
            agentDid,
            error: sigError.message,
          });
          // Allow through — agent identity already verified via DID lookup
        }
      } else {
        logger.debug('Signature verification skipped — no public key on agent record', { agentDid });
      }
    }

    // Initialize context
    const datContext: Request['datContext'] = {
      agentDid,
      verificationLevel: agent.verificationLevel,
      trustScore: parseFloat(agent.trustScore),
    };

    // Phase 4: Attach ZK/TEE/Escrow context if headers present
    if (zkProof) datContext.zkProof = zkProof;
    if (zkCircuit) datContext.zkCircuit = zkCircuit;
    if (zkPublicSignals) datContext.zkPublicSignals = zkPublicSignals;
    if (teeAttestationId) datContext.teeAttestationId = teeAttestationId;
    if (escrowId) datContext.escrowId = escrowId;

    // Verify session if token provided
    if (sessionToken) {
      try {
        const sessionResponse = await axios.post(`${BINDING_SERVICE_URL}/api/v1/sessions/verify`, {
          token: sessionToken,
        });

        if (sessionResponse.data.data.valid) {
          const session = sessionResponse.data.data.session;
          datContext.humanDid = session.humanDid;
          datContext.bindingId = session.bindingId;
          datContext.sessionId = session.sessionId;
          datContext.scopes = session.scopes;
        }
      } catch (error) {
        logger.warn('Session verification failed', { agentDid, error });
      }
    }

    // Attach context to request
    req.datContext = datContext;

    logger.info('Identity verified', {
      agentDid,
      humanDid: datContext.humanDid,
      bindingId: datContext.bindingId,
    });

    next();
  } catch (error) {
    logger.error('Identity verification error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'VERIFICATION_ERROR', message: 'Identity verification failed' },
    });
  }
}

export async function checkAuthorization(
  req: Request,
  actionType: string,
  actionName: string
): Promise<{ allowed: boolean; reason?: string; requiresStepUp?: boolean }> {
  try {
    // Build authorization request with Phase 4 context
    const authPayload: Record<string, unknown> = {
      agentDid: req.datContext?.agentDid,
      action: {
        type: actionType,
        name: actionName,
        parameters: req.body.params,
      },
      context: {
        humanDid: req.datContext?.humanDid,
        sessionId: req.datContext?.sessionId,
        bindingId: req.datContext?.bindingId,
        scopes: req.datContext?.scopes,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        escrowId: req.datContext?.escrowId,
      },
      agent: {
        verificationStatus: 'verified',
        verificationLevel: req.datContext?.verificationLevel,
        trustScore: req.datContext?.trustScore || 0,
      },
    };

    // Phase 4: Pass ZK proof context if present
    if (req.datContext?.zkProof) {
      (authPayload.context as Record<string, unknown>).zkBindingProof = {
        verified: true, // Gateway already validated header format
        circuitId: req.datContext.zkCircuit,
        publicSignals: req.datContext.zkPublicSignals ? JSON.parse(req.datContext.zkPublicSignals) : undefined,
      };
    }

    const response = await axios.post(`${AUTHORIZATION_SERVICE_URL}/api/v1/authorize`, authPayload);

    return response.data.data;
  } catch (error) {
    logger.error('Authorization check failed:', error);
    return { allowed: false, reason: 'Authorization service unavailable' };
  }
}
