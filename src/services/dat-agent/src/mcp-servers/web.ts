// ============================================================================
// Built-in MCP Server: Web
// Provides web_search (Brave Search API) and fetch_url tools
// All requests go through safeFetch for SSRF protection + rate limiting
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult } from '../types';
import { safeFetch, truncateOutput, MAX_NETWORK_OUTPUT_SIZE } from '../lib/networkSecurity';
import { isFirecrawlConfigured, firecrawlScrape } from '../lib/firecrawl';

const BRAVE_SEARCH_API_KEY = process.env.AGENT_BRAVE_SEARCH_API_KEY || '';

// ============================================================================
// Tool Definitions
// ============================================================================

export const WEB_TOOLS: MCPToolDefinition[] = [
  {
    name: 'web_search',
    description: 'Search the web for information. Returns titles, URLs, and snippets for the top results. Uses Brave Search API if configured, otherwise falls back to DuckDuckGo.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search query' },
        count: { type: 'number', description: 'Number of results to return (default: 5, max: 10)' },
      },
      required: ['query'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'fetch_url',
    description: 'Fetch a web page URL and extract its text content. HTML tags are stripped. Useful for reading articles, documentation, or web pages. Only https:// URLs are allowed.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to fetch (must be https://)' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeWebTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'web_search':
        return await webSearch(args);
      case 'fetch_url':
        return await fetchUrl(args);
      default:
        return { success: false, output: '', error: `Unknown web tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.warn(`Web tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: error.message };
  }
}

// ============================================================================
// web_search — Brave Search API
// ============================================================================

async function webSearch(args: Record<string, unknown>): Promise<ToolResult> {
  const query = String(args.query || '').trim();
  if (!query) {
    return { success: false, output: '', error: 'Missing required argument: query' };
  }
  if (query.length > 400) {
    return { success: false, output: '', error: 'Query too long (max 400 characters)' };
  }

  const count = Math.min(Math.max(1, Number(args.count) || 5), 10);

  // Use Brave Search API if configured, otherwise fall back to DuckDuckGo HTML
  if (BRAVE_SEARCH_API_KEY) {
    return braveSearch(query, count);
  }
  return duckDuckGoSearch(query, count);
}

/**
 * Brave Search API — structured JSON results (preferred when API key is configured)
 */
export async function braveSearch(query: string, count: number): Promise<ToolResult> {
  const searchUrl = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;

  const result = await safeFetch(searchUrl, {
    headers: {
      'Accept': 'application/json',
      'Accept-Encoding': 'gzip',
      'X-Subscription-Token': BRAVE_SEARCH_API_KEY,
    },
    timeoutMs: 10000,
    maxResponseBytes: 200 * 1024, // Brave API JSON can be 50-120KB for rich real estate queries
  });

  if (!result.ok) {
    if (result.status === 429) {
      return { success: false, output: '', error: 'Brave Search API rate limit exceeded. Try again later.' };
    }
    if (result.status === 401 || result.status === 403) {
      return { success: false, output: '', error: 'Brave Search API authentication failed. Check AGENT_BRAVE_SEARCH_API_KEY.' };
    }
    return { success: false, output: '', error: result.error || `Search request failed: HTTP ${result.status}` };
  }

  try {
    // Strip control characters that break JSON.parse (Brave API sometimes includes \x00-\x1F in descriptions)
    const cleanBody = result.body.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');

    let data: any;
    try {
      data = JSON.parse(cleanBody);
    } catch (parseErr: any) {
      // JSON truncated by safeFetch size limit — salvage complete result objects.
      // Use indexOf (not regex) for reliability on 100KB+ strings.
      let arrayStart = cleanBody.indexOf('"results":[');
      if (arrayStart === -1) arrayStart = cleanBody.indexOf('"results": [');
      if (arrayStart === -1) throw parseErr;
      arrayStart = cleanBody.indexOf('[', arrayStart);
      if (arrayStart === -1) throw parseErr;

      const partialResults: any[] = [];
      let depth = 0, objStart = -1;
      for (let i = arrayStart + 1; i < cleanBody.length; i++) {
        if (cleanBody[i] === '{') { if (depth === 0) objStart = i; depth++; }
        else if (cleanBody[i] === '}') {
          depth--;
          if (depth === 0 && objStart >= 0) {
            try {
              partialResults.push(JSON.parse(cleanBody.slice(objStart, i + 1)));
            } catch { /* skip truncated last object */ }
            objStart = -1;
          }
        }
      }
      if (partialResults.length > 0) {
        const formatted = partialResults.map((r: any, i: number) => {
          const title = r.title || '(no title)';
          const url = r.url || '';
          const description = r.description || r.meta_url?.hostname || '';
          return `[${i + 1}] ${title}\n    ${url}\n    ${description}`;
        }).join('\n\n');
        logger.info('Brave Search: recovered partial results from truncated JSON', {
          recovered: partialResults.length, parseError: parseErr.message,
        });
        return { success: true, output: truncateOutput(formatted, MAX_NETWORK_OUTPUT_SIZE) };
      }
      throw parseErr;
    }

    const webResults = data.web?.results || [];

    if (webResults.length === 0) {
      return { success: true, output: `No results found for "${query}"` };
    }

    const formatted = webResults.map((r: any, i: number) => {
      const title = r.title || '(no title)';
      const url = r.url || '';
      const description = r.description || r.meta_url?.hostname || '';
      return `[${i + 1}] ${title}\n    ${url}\n    ${description}`;
    }).join('\n\n');

    return { success: true, output: truncateOutput(formatted, MAX_NETWORK_OUTPUT_SIZE) };
  } catch (error: any) {
    return { success: false, output: '', error: `Failed to parse search results: ${error.message}` };
  }
}

/**
 * DuckDuckGo HTML fallback — no API key required.
 * Fetches the DuckDuckGo HTML results page and extracts links + snippets.
 */
export async function duckDuckGoSearch(query: string, count: number): Promise<ToolResult> {
  const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

  const result = await safeFetch(searchUrl, {
    headers: {
      'Accept': 'text/html',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    timeoutMs: 10000,
    maxResponseBytes: 200 * 1024,
  });

  if (!result.ok) {
    return { success: false, output: '', error: result.error || `DuckDuckGo search failed: HTTP ${result.status}` };
  }

  try {
    const results = parseDuckDuckGoHtml(result.body, count);

    if (results.length === 0) {
      return { success: true, output: `No results found for "${query}"` };
    }

    const formatted = results.map((r, i) =>
      `[${i + 1}] ${r.title}\n    ${r.url}\n    ${r.snippet}`
    ).join('\n\n');

    return { success: true, output: truncateOutput(formatted, MAX_NETWORK_OUTPUT_SIZE) };
  } catch (error: any) {
    return { success: false, output: '', error: `Failed to parse search results: ${error.message}` };
  }
}

/**
 * Parse DuckDuckGo HTML search results page.
 * Extracts titles, URLs, and snippets from the result blocks.
 */
function parseDuckDuckGoHtml(html: string, maxResults: number): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  // DuckDuckGo HTML results are in <div class="result"> blocks
  // Each has an <a class="result__a"> for title/URL and <a class="result__snippet"> for description
  const resultBlocks = html.split(/class="result\s/);

  for (let i = 1; i < resultBlocks.length && results.length < maxResults; i++) {
    const block = resultBlocks[i];

    // Skip ad blocks — ads have class "result--ad" and use duckduckgo.com/y.js redirect URLs
    if (block.startsWith('result--ad') || block.includes('result--ad')) continue;

    // Extract title and URL from result__a link
    const titleMatch = block.match(/class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/);
    if (!titleMatch) continue;

    let url = titleMatch[1] || '';
    const titleHtml = titleMatch[2] || '';
    const title = titleHtml.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

    // DuckDuckGo wraps URLs through a redirect — extract the actual URL
    const uddgMatch = url.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch) {
      url = decodeURIComponent(uddgMatch[1]);
    }

    // Skip DuckDuckGo internal URLs (ads, tracking redirects)
    if (url.includes('duckduckgo.com/y.js') || url.includes('duckduckgo.com/l/')) continue;

    // Extract snippet
    const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    const snippet = snippetMatch
      ? snippetMatch[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim()
      : '';

    if (title && url && url.startsWith('http')) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

// ============================================================================
// fetch_url — Fetch and extract text from a URL
// ============================================================================

async function fetchUrl(args: Record<string, unknown>): Promise<ToolResult> {
  const url = String(args.url || '').trim();
  if (!url) {
    return { success: false, output: '', error: 'Missing required argument: url' };
  }

  // Enforce HTTPS only
  if (!url.startsWith('https://')) {
    return { success: false, output: '', error: 'Only https:// URLs are allowed. Please provide an https URL.' };
  }

  // Tier 1: Direct HTTP fetch (fast, free)
  const result = await safeFetch(url, {
    headers: {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
    timeoutMs: 15000,
    maxResponseBytes: 100 * 1024, // 100KB raw, will be truncated after stripping
  });

  if (result.ok) {
    let text = stripHtml(result.body);
    text = text.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+/g, ' ').trim();

    // If we got meaningful content, return it
    if (text.length > 200) {
      return { success: true, output: truncateOutput(text, MAX_NETWORK_OUTPUT_SIZE) };
    }
    // Short/empty text = page might be JS-rendered or bot-blocked — fall through to Tier 2
    logger.info('fetch_url: direct fetch returned thin content, trying Firecrawl fallback', {
      url, textLength: text.length,
    });
  } else {
    logger.info('fetch_url: direct fetch failed, trying Firecrawl fallback', {
      url, status: result.status, error: result.error?.slice(0, 100),
    });
  }

  // Tier 2: Firecrawl fallback (handles JS rendering + bot protection + residential proxies)
  if (isFirecrawlConfigured()) {
    const fcResult = await firecrawlScrape(url, { onlyMainContent: true });
    if (fcResult.success) {
      logger.info('fetch_url: Firecrawl fallback succeeded', { url, contentLength: fcResult.content.length });
      return { success: true, output: truncateOutput(fcResult.content, MAX_NETWORK_OUTPUT_SIZE) };
    }
    logger.warn('fetch_url: Firecrawl fallback also failed', { url, error: fcResult.error });
  }

  // Both tiers failed
  if (!result.ok) {
    return { success: false, output: '', error: result.error || `Fetch failed: HTTP ${result.status} ${result.statusText}` };
  }

  // Direct fetch succeeded but returned thin content, and Firecrawl wasn't available or failed
  const text = stripHtml(result.body).replace(/\n{3,}/g, '\n\n').replace(/[ \t]+/g, ' ').trim();
  if (!text) {
    return { success: true, output: '(page returned no text content — may be JavaScript-rendered or bot-protected. Try web_search instead.)' };
  }
  return { success: true, output: truncateOutput(text, MAX_NETWORK_OUTPUT_SIZE) };
}

/**
 * Strip HTML tags and decode common entities.
 * Simple regex-based approach — no DOM parsing dependency needed.
 */
export function stripHtml(html: string): string {
  // Remove script and style blocks entirely
  let text = html.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  text = text.replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '');

  // Replace block-level tags with newlines
  text = text.replace(/<\/(p|div|li|tr|br|h[1-6]|section|article|header|footer|blockquote)[^>]*>/gi, '\n');
  text = text.replace(/<br\s*\/?>/gi, '\n');

  // Remove all remaining tags
  text = text.replace(/<[^>]+>/g, ' ');

  // Decode common HTML entities
  text = text.replace(/&amp;/g, '&');
  text = text.replace(/&lt;/g, '<');
  text = text.replace(/&gt;/g, '>');
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");
  text = text.replace(/&nbsp;/g, ' ');
  text = text.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code)));

  return text;
}
