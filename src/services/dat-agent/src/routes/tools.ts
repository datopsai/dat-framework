// ============================================================================
// Tools Routes — Available tools listing endpoints
// Mounted at /api/v1/agent/tools
// Now supports per-org connected app tools via session auth
// ============================================================================

import { Router, Request, Response } from 'express';
import { TrustGate } from '../services/trustGate';
import { ToolRegistry } from '../services/toolRegistry';
import { Orchestrator } from '../services/orchestrator';
import { requireAuth, requireAuthWithUser } from '../middleware/auth';

const router = Router();

// Lazy references (set during route mounting)
let trustGate: TrustGate | null = null;
let toolRegistry: ToolRegistry | null = null;
let orchestrator: Orchestrator | null = null;

export function setToolsDeps(tg: TrustGate, tr: ToolRegistry, orch?: Orchestrator): void {
  trustGate = tg;
  toolRegistry = tr;
  if (orch) orchestrator = orch;
}

/**
 * GET / — All tools filtered by current sandbox level (authenticated)
 * If the user has an org context, includes connected app tools.
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!trustGate || !toolRegistry) {
      res.status(503).json({ success: false, error: 'Agent not ready' });
      return;
    }

    // Load org's connected apps into registry if user has org context
    if (auth.organizationDid && orchestrator) {
      await orchestrator.loadExternalAppsForOrg(auth.organizationDid);
    }

    const { trustScore, sandboxLevel } = await trustGate.getCurrentSandboxLevel();
    const availableTools = toolRegistry.getAvailableTools(sandboxLevel);
    const externalServers = toolRegistry.getExternalServerNames();

    res.json({
      success: true,
      data: {
        trustScore,
        sandboxLevel,
        servers: groupByServer(availableTools, new Set(externalServers)),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: 'Failed to list tools' });
  }
});

/**
 * GET /:serverName — Tools from a specific server (authenticated)
 */
router.get('/:serverName', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!trustGate || !toolRegistry) {
      res.status(503).json({ success: false, error: 'Agent not ready' });
      return;
    }

    // Load org's connected apps
    if (auth.organizationDid && orchestrator) {
      await orchestrator.loadExternalAppsForOrg(auth.organizationDid);
    }

    const serverName = req.params.serverName;
    const serverTools = toolRegistry.getServerTools(serverName);

    if (serverTools.length === 0) {
      res.status(404).json({
        success: false,
        error: `Server '${serverName}' not found. Available servers: ${toolRegistry.getServerNames().join(', ')}`,
      });
      return;
    }

    const { trustScore, sandboxLevel } = await trustGate.getCurrentSandboxLevel();

    res.json({
      success: true,
      data: {
        serverName,
        trustScore,
        sandboxLevel,
        external: toolRegistry.isExternalServer(serverName),
        tools: serverTools.map(tool => ({
          name: tool.name,
          description: tool.description,
          riskLevel: tool.riskLevel,
          requiresApproval: tool.requiresApproval,
          minSandboxLevel: tool.minSandboxLevel,
          available: toolRegistry!.isToolAvailable(serverName, tool.name, sandboxLevel),
          parameters: tool.inputSchema?.properties || {},
        })),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: 'Failed to get server tools' });
  }
});

/**
 * Group tools by server name for the listing endpoint.
 */
function groupByServer(
  tools: Array<{ server: string; tool: any }>,
  externalServers: Set<string>,
): Record<string, any> {
  const grouped: Record<string, any> = {};
  for (const { server, tool } of tools) {
    if (!grouped[server]) {
      grouped[server] = {
        external: externalServers.has(server),
        tools: [],
      };
    }
    grouped[server].tools.push({
      name: tool.name,
      description: tool.description,
      riskLevel: tool.riskLevel,
      requiresApproval: tool.requiresApproval,
      minSandboxLevel: tool.minSandboxLevel,
      parameters: tool.inputSchema?.properties || {},
    });
  }
  return grouped;
}

export { router as toolRoutes };
