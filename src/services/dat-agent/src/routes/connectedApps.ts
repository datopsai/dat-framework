// ============================================================================
// Connected Apps Routes — CRUD for external MCP servers
// Mounted at /api/v1/agent/apps
// Admin: register/update/remove/discover/test
// Member+: list (read-only)
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { prisma } from '../lib/prisma';
import { requireAuthWithUser, requireAdmin } from '../middleware/auth';
import { encryptData, decryptData } from '../lib/encryption';
import { safeFetch, validateUrl, sanitizeOutput, truncateOutput } from '../lib/networkSecurity';

const router = Router();

// ============================================================================
// Validation schemas
// ============================================================================

const registerAppSchema = z.object({
  name: z.string().min(1).max(50).regex(/^[a-z0-9_-]+$/, 'Name must be lowercase alphanumeric with hyphens/underscores'),
  displayName: z.string().min(1).max(100),
  type: z.enum(['oauth', 'api_key', 'custom_mcp']).default('custom_mcp'),
  serverUrl: z.string().url().max(2000),
  authHeader: z.string().max(5000).optional(),
  minSandboxLevel: z.enum(['STRICT', 'ADAPTIVE', 'OPEN']).default('ADAPTIVE'),
});

const updateAppSchema = z.object({
  displayName: z.string().min(1).max(100).optional(),
  serverUrl: z.string().url().max(2000).optional(),
  authHeader: z.string().max(5000).optional(),
  minSandboxLevel: z.enum(['STRICT', 'ADAPTIVE', 'OPEN']).optional(),
  enabled: z.boolean().optional(),
  allowedTools: z.array(z.string().max(100)).max(100).optional(),
});

// ============================================================================
// Tool discovery response schema
// ============================================================================

const toolSchema = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.record(z.unknown()).optional(),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']).optional(),
});

const discoveryResponseSchema = z.object({
  tools: z.array(toolSchema).max(50),
});

// ============================================================================
// Helpers
// ============================================================================

/**
 * Resolve the organizationDid for the current request.
 * For session users, read from session. For admin-secret callers, require query param.
 */
function getOrgDid(auth: { organizationDid?: string }, req: Request): string | undefined {
  return auth.organizationDid || (req.query.orgDid as string);
}

/**
 * Discover tools from an external MCP server.
 */
async function discoverToolsFromServer(
  serverUrl: string,
  authHeader: string | null,
): Promise<{ success: boolean; tools?: any[]; error?: string }> {
  // Validate URL for SSRF (allow internal Docker hosts since Connected Apps are admin-registered)
  const urlCheck = await validateUrl(serverUrl, { allowInternalHosts: true });
  if (!urlCheck.valid) {
    return { success: false, error: urlCheck.error };
  }

  const headers: Record<string, string> = {
    'Accept': 'application/json',
    'User-Agent': 'DAT-Agent/1.0',
    'ngrok-skip-browser-warning': 'true', // Bypass ngrok free-tier HTML interstitial
  };
  if (authHeader) {
    headers['Authorization'] = authHeader;
  }

  const result = await safeFetch(`${serverUrl.replace(/\/$/, '')}/tools`, {
    method: 'GET',
    headers,
    timeoutMs: 15000,
    maxResponseBytes: 100 * 1024, // 100KB for tool definitions
    allowInternalHosts: true, // Connected Apps are admin-registered, allow internal Docker hosts
  });

  if (!result.ok) {
    return {
      success: false,
      error: result.error || `Discovery failed: HTTP ${result.status} ${result.statusText}`,
    };
  }

  // Detect HTML responses — the server returned a web page, not a JSON API
  const bodyTrimmed = result.body.trimStart();
  if (bodyTrimmed.startsWith('<!DOCTYPE') || bodyTrimmed.startsWith('<html') || bodyTrimmed.startsWith('<HTML')) {
    return {
      success: false,
      error: 'Server returned an HTML page instead of JSON. This URL is not an MCP server — it must implement GET /tools returning JSON. You need an MCP server wrapper (a small HTTP service) that translates between DAT\'s MCP protocol and the app\'s API.',
    };
  }

  try {
    const data = JSON.parse(result.body);

    // Accept both { tools: [...] } and raw array [...] formats
    let tools: any[];
    if (Array.isArray(data)) {
      const arrayParsed = z.array(toolSchema).max(50).safeParse(data);
      if (!arrayParsed.success) {
        return {
          success: false,
          error: `Invalid tool discovery response: ${(arrayParsed as any).error?.issues?.map((i: any) => i.message).join(', ')}`,
        };
      }
      tools = arrayParsed.data;
    } else {
      const parsed = discoveryResponseSchema.safeParse(data);
      if (!parsed.success) {
        return {
          success: false,
          error: `Invalid tool discovery response: ${(parsed as any).error?.issues?.map((i: any) => i.message).join(', ')}`,
        };
      }
      tools = parsed.data.tools;
    }
    return { success: true, tools };
  } catch (e: any) {
    // Check if response looks like HTML/XML even without DOCTYPE
    if (result.body.includes('<html') || result.body.includes('<body') || result.body.includes('<head')) {
      return {
        success: false,
        error: 'Server returned HTML instead of JSON. This URL is not an MCP-compatible server. Connected Apps require a server that exposes GET /tools (JSON) and POST /tools/execute endpoints.',
      };
    }
    return { success: false, error: `Server response is not valid JSON. Expected { "tools": [...] } from GET /tools. Got: ${result.body.slice(0, 100)}` };
  }
}

// ============================================================================
// Routes
// ============================================================================

/**
 * GET / — List org's connected apps (member+ access)
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const orgDid = getOrgDid(auth, req);
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const apps = await prisma.connectedApp.findMany({
      where: { organizationDid: orgDid },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: apps.map(app => ({
        id: app.id,
        name: app.name,
        displayName: app.displayName,
        type: app.type,
        serverUrl: app.serverUrl,
        hasAuth: !!app.authHeader,
        tools: app.tools,
        toolCount: Array.isArray(app.tools) ? (app.tools as any[]).length : 0,
        lastDiscoveredAt: app.lastDiscoveredAt,
        minSandboxLevel: app.minSandboxLevel,
        allowedTools: app.allowedTools || [],
        enabled: app.enabled,
        createdAt: app.createdAt,
        updatedAt: app.updatedAt,
      })),
    });
  } catch (error: any) {
    logger.error('List connected apps error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to list connected apps' });
  }
});

/**
 * POST / — Register a new connected app (admin only)
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!auth.isAdmin) {
      res.status(403).json({ success: false, error: 'Admin access required to register apps' });
      return;
    }

    const orgDid = getOrgDid(auth, req);
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = registerAppSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const { name, displayName, type, serverUrl, authHeader, minSandboxLevel } = parsed.data;

    // Check for duplicate name
    const existing = await prisma.connectedApp.findUnique({
      where: { organizationDid_name: { organizationDid: orgDid, name } },
    });
    if (existing) {
      res.status(409).json({ success: false, error: `App "${name}" is already connected` });
      return;
    }

    // Encrypt auth header if provided
    let encryptedAuth: string | null = null;
    if (authHeader) {
      encryptedAuth = encryptData(authHeader);
    }

    // Discover tools from the server
    const decryptedAuth = authHeader || null;
    const discovery = await discoverToolsFromServer(serverUrl, decryptedAuth);

    const app = await prisma.connectedApp.create({
      data: {
        organizationDid: orgDid,
        name,
        displayName,
        type,
        serverUrl,
        authHeader: encryptedAuth,
        tools: discovery.success ? (discovery.tools as any) : [],
        lastDiscoveredAt: discovery.success ? new Date() : null,
        minSandboxLevel,
      },
    });

    logger.info('Connected app registered', { appId: app.id, name, orgDid, toolCount: discovery.tools?.length || 0 });

    res.status(201).json({
      success: true,
      data: {
        id: app.id,
        name: app.name,
        displayName: app.displayName,
        type: app.type,
        serverUrl: app.serverUrl,
        hasAuth: !!app.authHeader,
        tools: app.tools,
        toolCount: Array.isArray(app.tools) ? (app.tools as any[]).length : 0,
        lastDiscoveredAt: app.lastDiscoveredAt,
        minSandboxLevel: app.minSandboxLevel,
        enabled: app.enabled,
        createdAt: app.createdAt,
      },
      discovery: discovery.success
        ? { status: 'ok', toolCount: discovery.tools?.length || 0 }
        : { status: 'failed', error: discovery.error },
    });
  } catch (error: any) {
    logger.error('Register connected app error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to register connected app' });
  }
});

/**
 * PUT /:id — Update a connected app (admin only)
 */
router.put('/:id', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!auth.isAdmin) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const orgDid = getOrgDid(auth, req);
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const app = await prisma.connectedApp.findFirst({
      where: { id: req.params.id, organizationDid: orgDid },
    });
    if (!app) {
      res.status(404).json({ success: false, error: 'Connected app not found' });
      return;
    }

    const parsed = updateAppSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const updateData: any = {};
    if (parsed.data.displayName !== undefined) updateData.displayName = parsed.data.displayName;
    if (parsed.data.serverUrl !== undefined) updateData.serverUrl = parsed.data.serverUrl;
    if (parsed.data.minSandboxLevel !== undefined) updateData.minSandboxLevel = parsed.data.minSandboxLevel;
    if (parsed.data.enabled !== undefined) updateData.enabled = parsed.data.enabled;
    if (parsed.data.allowedTools !== undefined) updateData.allowedTools = parsed.data.allowedTools;

    if (parsed.data.authHeader !== undefined) {
      updateData.authHeader = parsed.data.authHeader ? encryptData(parsed.data.authHeader) : null;
    }

    // If serverUrl changed, re-discover tools
    if (parsed.data.serverUrl) {
      const decryptedAuth = parsed.data.authHeader
        || (app.authHeader ? decryptData(app.authHeader) : null);
      const discovery = await discoverToolsFromServer(parsed.data.serverUrl, decryptedAuth);
      if (discovery.success) {
        updateData.tools = discovery.tools;
        updateData.lastDiscoveredAt = new Date();
      }
    }

    const updated = await prisma.connectedApp.update({
      where: { id: app.id },
      data: updateData,
    });

    // Invalidate Redis cache
    try {
      const { redis } = require('../lib/redis');
      await redis.del(`dat:agent:apps:${orgDid}`);
    } catch { /* non-critical */ }

    logger.info('Connected app updated', { appId: app.id, name: app.name });

    res.json({
      success: true,
      data: {
        id: updated.id,
        name: updated.name,
        displayName: updated.displayName,
        type: updated.type,
        serverUrl: updated.serverUrl,
        hasAuth: !!updated.authHeader,
        tools: updated.tools,
        toolCount: Array.isArray(updated.tools) ? (updated.tools as any[]).length : 0,
        lastDiscoveredAt: updated.lastDiscoveredAt,
        minSandboxLevel: updated.minSandboxLevel,
        allowedTools: updated.allowedTools || [],
        enabled: updated.enabled,
        updatedAt: updated.updatedAt,
      },
    });
  } catch (error: any) {
    logger.error('Update connected app error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to update connected app' });
  }
});

/**
 * DELETE /:id — Remove a connected app (admin only)
 */
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const isAdmin = await requireAdmin(req, res);
    if (!isAdmin) return;

    const auth = await requireAuthWithUser(req, res);
    const orgDid = auth ? getOrgDid(auth, req) : (req.query.orgDid as string);

    const app = orgDid
      ? await prisma.connectedApp.findFirst({ where: { id: req.params.id, organizationDid: orgDid } })
      : await prisma.connectedApp.findUnique({ where: { id: req.params.id } });

    if (!app) {
      res.status(404).json({ success: false, error: 'Connected app not found' });
      return;
    }

    await prisma.connectedApp.delete({ where: { id: app.id } });

    // Invalidate Redis cache
    try {
      const { redis } = require('../lib/redis');
      await redis.del(`dat:agent:apps:${app.organizationDid}`);
    } catch { /* non-critical */ }

    logger.info('Connected app removed', { appId: app.id, name: app.name });

    res.json({ success: true, data: { id: app.id, name: app.name } });
  } catch (error: any) {
    logger.error('Remove connected app error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to remove connected app' });
  }
});

/**
 * POST /:id/discover — Re-discover tools from the server (admin only)
 */
router.post('/:id/discover', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!auth.isAdmin) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const orgDid = getOrgDid(auth, req);
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const app = await prisma.connectedApp.findFirst({
      where: { id: req.params.id, organizationDid: orgDid },
    });
    if (!app) {
      res.status(404).json({ success: false, error: 'Connected app not found' });
      return;
    }

    // Decrypt auth header for the request
    let decryptedAuth: string | null = null;
    if (app.authHeader) {
      try {
        decryptedAuth = decryptData(app.authHeader);
      } catch (e: any) {
        res.status(500).json({ success: false, error: 'Failed to decrypt auth header' });
        return;
      }
    }

    const discovery = await discoverToolsFromServer(app.serverUrl, decryptedAuth);

    if (discovery.success) {
      await prisma.connectedApp.update({
        where: { id: app.id },
        data: {
          tools: discovery.tools as any,
          lastDiscoveredAt: new Date(),
        },
      });

      // Invalidate Redis cache
      try {
        const { redis } = require('../lib/redis');
        await redis.del(`dat:agent:apps:${orgDid}`);
      } catch { /* non-critical */ }

      res.json({
        success: true,
        data: {
          appId: app.id,
          name: app.name,
          toolCount: discovery.tools?.length || 0,
          tools: discovery.tools,
          lastDiscoveredAt: new Date().toISOString(),
        },
      });
    } else {
      // Provide user-friendly error messages based on failure type
      const rawError = discovery.error || 'Unknown error';
      let userMessage = `Tool discovery failed: ${rawError}`;
      let statusCode = 502;

      if (rawError.includes('HTTP 502') || rawError.includes('Bad Gateway')) {
        userMessage = 'Bridge is not reachable. Make sure the Local Bridge is running on your laptop and the tunnel is active. If you restarted the bridge, the tunnel URL may have changed — restart the bridge to auto-update.';
        statusCode = 422;
      } else if (rawError.includes('timed out') || rawError.includes('TimeoutError')) {
        userMessage = 'Bridge did not respond within 15 seconds. Check that the tunnel URL is correct and the bridge process is running.';
        statusCode = 422;
      } else if (rawError.includes('ECONNREFUSED') || rawError.includes('ENOTFOUND')) {
        userMessage = 'Cannot connect to the bridge server. The tunnel URL may be expired or the bridge is not running.';
        statusCode = 422;
      }

      res.status(statusCode).json({
        success: false,
        error: userMessage,
      });
    }
  } catch (error: any) {
    logger.error('Discover tools error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to discover tools' });
  }
});

/**
 * POST /:id/test — Test connectivity + discover tools (admin only)
 */
router.post('/:id/test', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!auth.isAdmin) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const orgDid = getOrgDid(auth, req);
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const app = await prisma.connectedApp.findFirst({
      where: { id: req.params.id, organizationDid: orgDid },
    });
    if (!app) {
      res.status(404).json({ success: false, error: 'Connected app not found' });
      return;
    }

    // Decrypt auth header
    let decryptedAuth: string | null = null;
    if (app.authHeader) {
      try {
        decryptedAuth = decryptData(app.authHeader);
      } catch {
        res.json({
          success: true,
          data: {
            connectivity: false,
            error: 'Failed to decrypt stored auth header',
            discovery: null,
          },
        });
        return;
      }
    }

    // Test 1: URL validation
    const urlCheck = await validateUrl(app.serverUrl);
    if (!urlCheck.valid) {
      res.json({
        success: true,
        data: {
          connectivity: false,
          error: urlCheck.error,
          discovery: null,
        },
      });
      return;
    }

    // Test 2: Tool discovery
    const startMs = Date.now();
    const discovery = await discoverToolsFromServer(app.serverUrl, decryptedAuth);
    const latencyMs = Date.now() - startMs;

    res.json({
      success: true,
      data: {
        connectivity: discovery.success,
        latencyMs,
        discovery: discovery.success
          ? { toolCount: discovery.tools?.length || 0, tools: discovery.tools }
          : { error: discovery.error },
      },
    });
  } catch (error: any) {
    logger.error('Test connected app error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to test connected app' });
  }
});

export { router as connectedAppRoutes };
