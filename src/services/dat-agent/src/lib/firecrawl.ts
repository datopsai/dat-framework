// ============================================================================
// Firecrawl API Client — Fallback web scraper with proxy + stealth
// Used when direct fetch/browse fails (bot detection, JS rendering)
// Graceful degradation: without FIRECRAWL_API_KEY, all calls return null
// ============================================================================

import { logger } from '../index';

const FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || '';
const FIRECRAWL_API_URL = 'https://api.firecrawl.dev/v2/scrape';
const FIRECRAWL_TIMEOUT_MS = 12000;

/**
 * Check if Firecrawl is configured. Without an API key, all scrape calls
 * will be skipped and the caller should use its primary extraction method.
 */
export function isFirecrawlConfigured(): boolean {
  return !!FIRECRAWL_API_KEY;
}

export interface FirecrawlResult {
  success: boolean;
  content: string;
  title?: string;
  statusCode?: number;
  error?: string;
}

/**
 * Scrape a URL using Firecrawl's cloud API.
 * Returns markdown content extracted from the page.
 * Handles: JS rendering, residential proxy rotation, anti-bot stealth.
 */
export async function firecrawlScrape(
  url: string,
  options?: {
    waitFor?: number;
    onlyMainContent?: boolean;
    timeoutMs?: number;
  },
): Promise<FirecrawlResult> {
  if (!FIRECRAWL_API_KEY) {
    return { success: false, content: '', error: 'Firecrawl not configured' };
  }

  try {
    const effectiveTimeout = options?.timeoutMs ?? FIRECRAWL_TIMEOUT_MS;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), effectiveTimeout);

    const response = await fetch(FIRECRAWL_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${FIRECRAWL_API_KEY}`,
      },
      body: JSON.stringify({
        url,
        formats: ['markdown'],
        onlyMainContent: options?.onlyMainContent ?? true,
        waitFor: options?.waitFor ?? 1000,
        timeout: effectiveTimeout,
        location: { country: 'US', languages: ['en-US'] },
        removeBase64Images: true,
        blockAds: true,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      logger.warn('Firecrawl API error', {
        url,
        status: response.status,
        error: errorText.slice(0, 200),
      });

      if (response.status === 402) {
        return { success: false, content: '', error: 'Firecrawl credit limit reached' };
      }
      if (response.status === 429) {
        return { success: false, content: '', error: 'Firecrawl rate limit exceeded' };
      }
      return { success: false, content: '', error: `Firecrawl HTTP ${response.status}` };
    }

    const data = await response.json() as any;

    if (!data.success) {
      return { success: false, content: '', error: data.error || 'Firecrawl scrape failed' };
    }

    const markdown = data.data?.markdown || '';
    const title = data.data?.metadata?.title || '';
    const statusCode = data.data?.metadata?.statusCode;

    if (!markdown || markdown.length < 50) {
      return { success: false, content: '', error: 'Firecrawl returned empty content' };
    }

    logger.info('Firecrawl scrape succeeded', {
      url,
      contentLength: markdown.length,
      title: title.slice(0, 80),
      statusCode,
    });

    return {
      success: true,
      content: markdown,
      title,
      statusCode,
    };
  } catch (err: any) {
    if (err.name === 'AbortError') {
      return { success: false, content: '', error: 'Firecrawl request timed out' };
    }
    logger.warn('Firecrawl request failed', { url, error: err.message });
    return { success: false, content: '', error: err.message };
  }
}
