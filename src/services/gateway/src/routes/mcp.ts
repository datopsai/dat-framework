// ============================================================================
// MCP Protocol Routes
// Model Context Protocol Gateway
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { checkAuthorization } from '../middleware/identity';
import { logger } from '../index';

const router = Router();

// ============================================================================
// MCP Tool Call Proxy
// ============================================================================

router.post('/v1/tools/:toolName', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { toolName } = req.params;
    const { id, params } = req.body;

    // Check authorization
    const authResult = await checkAuthorization(req, 'tool_call', toolName);

    if (!authResult.allowed) {
      res.status(403).json({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: authResult.reason || 'Not authorized',
          data: {
            datError: 'AUTHORIZATION_DENIED',
            requiresStepUp: authResult.requiresStepUp,
          },
        },
      });
      return;
    }

    // Get tool endpoint from agent card
    const targetUrl = await resolveToolEndpoint(req.datContext?.agentDid, toolName);

    if (!targetUrl) {
      res.status(404).json({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: 'Tool not found',
        },
      });
      return;
    }

    // Inject DAT identity headers
    const datHeaders = {
      'X-DAT-Agent-DID': req.datContext?.agentDid,
      'X-DAT-Human-DID': req.datContext?.humanDid,
      'X-DAT-Binding-ID': req.datContext?.bindingId,
      'X-DAT-Session-ID': req.datContext?.sessionId,
      'X-DAT-Auth-Level': req.datContext?.verificationLevel,
      'X-DAT-Trust-Score': req.datContext?.trustScore?.toString(),
    };

    // Forward request to target
    const response = await axios.post(targetUrl, {
      jsonrpc: '2.0',
      id,
      method: toolName,
      params,
    }, {
      headers: {
        'Content-Type': 'application/json',
        ...datHeaders,
      },
      timeout: 30000,
    });

    // Return response with audit headers
    res.json({
      ...response.data,
      _dat: {
        verified: true,
        agentDid: req.datContext?.agentDid,
        humanDid: req.datContext?.humanDid,
      },
    });
  } catch (error: any) {
    logger.error('MCP tool call error:', error);
    res.status(500).json({
      jsonrpc: '2.0',
      id: req.body?.id,
      error: {
        code: -32603,
        message: error.message || 'Internal error',
      },
    });
  }
});

// ============================================================================
// MCP Resource Access
// ============================================================================

router.get('/v1/resources/:resourceUri', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { resourceUri } = req.params;

    // Check authorization
    const authResult = await checkAuthorization(req, 'data_access', resourceUri);

    if (!authResult.allowed) {
      res.status(403).json({
        error: {
          code: 'AUTHORIZATION_DENIED',
          message: authResult.reason || 'Not authorized',
        },
      });
      return;
    }

    // Forward to resource provider
    // Implementation depends on resource type
    res.json({
      uri: resourceUri,
      verified: true,
      _dat: {
        agentDid: req.datContext?.agentDid,
      },
    });
  } catch (error: any) {
    next(error);
  }
});

// ============================================================================
// MCP Capabilities Discovery
// ============================================================================

router.get('/v1/capabilities', async (req: Request, res: Response) => {
  res.json({
    datVersion: '1.0.0',
    mcpVersion: '1.0',
    capabilities: {
      tools: true,
      resources: true,
      prompts: true,
      identityVerification: true,
      auditLogging: true,
    },
    agentDid: req.datContext?.agentDid,
    verified: !!req.datContext?.agentDid,
  });
});

// ============================================================================
// Helper Functions
// ============================================================================

async function resolveToolEndpoint(agentDid: string | undefined, toolName: string): Promise<string | null> {
  // In production, this would query the Identity Service for the agent's
  // registered tool endpoints from their Agent Card

  // For now, return a mock endpoint
  const baseUrl = process.env.GATEWAY_SERVICE_URL || '';
  return `${baseUrl}/tools/${toolName}`;
}

export { router as mcpRoutes };
