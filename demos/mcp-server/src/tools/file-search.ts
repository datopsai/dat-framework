// ============================================================================
// File Search Tool — Medium Risk (trust >= 0.5)
// Searches simulated file system. Requires established trust.
// ============================================================================

import { Request, Response } from 'express';

const MOCK_FILES = [
  { name: 'quarterly-report-q4.pdf', path: '/docs/reports/', size: '2.4 MB', modified: '2026-01-15' },
  { name: 'employee-handbook.pdf', path: '/docs/hr/', size: '1.1 MB', modified: '2025-11-20' },
  { name: 'api-documentation.md', path: '/docs/engineering/', size: '340 KB', modified: '2026-02-01' },
  { name: 'budget-2026.xlsx', path: '/finance/', size: '890 KB', modified: '2026-01-10' },
  { name: 'meeting-notes-jan.md', path: '/docs/meetings/', size: '45 KB', modified: '2026-01-31' },
  { name: 'security-audit.pdf', path: '/docs/security/', size: '5.2 MB', modified: '2025-12-15' },
  { name: 'customer-data-export.csv', path: '/exports/', size: '12.3 MB', modified: '2026-02-05' },
  { name: 'deployment-runbook.md', path: '/docs/engineering/', size: '180 KB', modified: '2026-01-28' },
];

export function fileSearchTool(req: Request, res: Response): void {
  const { query, path: searchPath, type } = req.body.params || req.body;

  if (!query) {
    res.status(400).json({
      jsonrpc: '2.0',
      id: req.body.id || 1,
      error: { code: -32602, message: 'Missing required parameter: query' },
    });
    return;
  }

  const q = query.toLowerCase();
  let results = MOCK_FILES.filter(f => {
    const matchesName = f.name.toLowerCase().includes(q);
    const matchesPath = f.path.toLowerCase().includes(q);
    return matchesName || matchesPath;
  });

  // Filter by path prefix
  if (searchPath) {
    results = results.filter(f => f.path.startsWith(searchPath));
  }

  // Filter by file type
  if (type) {
    results = results.filter(f => f.name.endsWith(`.${type}`));
  }

  res.json({
    jsonrpc: '2.0',
    id: req.body.id || 1,
    result: {
      query,
      totalResults: results.length,
      files: results,
      note: 'File search requires trust >= 0.5 (medium risk)',
    },
    _dat: {
      tool: 'file_search',
      riskLevel: 'medium',
      agentDid: req.datContext?.agentDid,
      trustScore: req.datContext?.trustScore,
    },
  });
}
