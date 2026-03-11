// ============================================================================
// DAT-Protected MCP Server
// Every tool call requires DAT authentication + trust-level enforcement
// ============================================================================

import express from 'express';
import cors from 'cors';
import { datAuth } from './middleware/dat-auth.js';
import { trustGate, TOOL_TRUST_REQUIREMENTS } from './middleware/trust-gate.js';
import { auditLogger } from './middleware/audit.js';
import { weatherTool } from './tools/weather.js';
import { calculatorTool } from './tools/calculator.js';
import { fileSearchTool } from './tools/file-search.js';
import { transferTool } from './tools/transfer.js';

const PORT = parseInt(process.env.PORT || '3020');
const app = express();

// ============================================================================
// Middleware
// ============================================================================

app.use(cors());
app.use(express.json());

// ============================================================================
// Public Routes (no auth)
// ============================================================================

/** Health check */
app.get('/health', (_req, res) => {
  res.json({
    status: 'healthy',
    service: 'dat-mcp-server-demo',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

/** MCP capabilities — lists available tools with trust requirements */
app.get('/mcp/v1/capabilities', (_req, res) => {
  const tools = Object.entries(TOOL_TRUST_REQUIREMENTS).map(([name, req]) => ({
    name,
    riskLevel: req.riskLevel,
    minTrust: req.minTrust,
    description: getToolDescription(name),
    endpoint: `/mcp/v1/tools/${name}`,
  }));

  res.json({
    protocol: 'mcp/v1',
    server: 'dat-mcp-server-demo',
    authentication: 'DAT (X-DAT-Agent-DID header required)',
    tools,
    trustInfo: {
      description: 'Each tool requires a minimum trust score. New agents start with trust 0.',
      levels: [
        { level: 'low', range: '0.0 - 0.3', note: 'Any registered agent' },
        { level: 'medium', range: '0.5+', note: 'Established agents only' },
        { level: 'critical', range: '0.9+', note: 'Highly trusted agents only' },
      ],
    },
  });
});

// ============================================================================
// Protected Routes (DAT auth + trust gating + audit)
// ============================================================================

// Apply DAT auth and audit to all tool routes
app.use('/mcp/v1/tools', datAuth, auditLogger);

// Tool routes with per-tool trust requirements
app.post('/mcp/v1/tools/weather',     trustGate('weather'),     weatherTool);
app.post('/mcp/v1/tools/calculator',  trustGate('calculator'),  calculatorTool);
app.post('/mcp/v1/tools/file_search', trustGate('file_search'), fileSearchTool);
app.post('/mcp/v1/tools/transfer',    trustGate('transfer'),    transferTool);

// Catch-all for unknown tools
app.post('/mcp/v1/tools/:toolName', (req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Tool "${req.params.toolName}" is not available`,
    availableTools: Object.keys(TOOL_TRUST_REQUIREMENTS),
  });
});

// Catch-all for requests without X-DAT-Agent-DID
app.use('/mcp/v1/tools', (_req, res) => {
  res.status(401).json({
    error: 'Unauthorized',
    message: 'DAT authentication required. Include X-DAT-Agent-DID header.',
  });
});

// ============================================================================
// Start
// ============================================================================

app.listen(PORT, () => {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════╗');
  console.log('║         DAT-Protected MCP Server                   ║');
  console.log('╚══════════════════════════════════════════════════════╝');
  console.log('');
  console.log(`  Listening on port ${PORT}`);
  console.log('');
  console.log('  Endpoints:');
  console.log(`    GET  /health                  (public)`);
  console.log(`    GET  /mcp/v1/capabilities     (public)`);
  console.log(`    POST /mcp/v1/tools/weather    (trust >= 0.0)`);
  console.log(`    POST /mcp/v1/tools/calculator (trust >= 0.0)`);
  console.log(`    POST /mcp/v1/tools/file_search(trust >= 0.5)`);
  console.log(`    POST /mcp/v1/tools/transfer   (trust >= 0.9)`);
  console.log('');
  console.log('  Authentication: X-DAT-Agent-DID header required');
  console.log('');
});

// ============================================================================
// Helpers
// ============================================================================

function getToolDescription(name: string): string {
  const descriptions: Record<string, string> = {
    weather: 'Get current weather for any city (simulated)',
    calculator: 'Evaluate math expressions or basic operations',
    file_search: 'Search organizational files by name, path, or type',
    transfer: 'Execute financial transfers (simulation)',
  };
  return descriptions[name] || '';
}
