// ============================================================================
// Shared Skill Helpers — Extracted from skills.ts for reuse by:
//   1. Built-in compound skills (skills.ts)
//   2. Dynamic skill engine (skillEngine.ts)
//
// Contains: SkillTrace, sanitization, search/scrape pipeline, email-mcp
// integration, data extraction (apartments, products, hotels, prices),
// text utilities (chunking, time formatting), RapidAPI integration.
// ============================================================================

import { logger } from '../index';
import { ToolResult } from '../types';
import { safeFetch } from '../lib/networkSecurity';
import { isFirecrawlConfigured, firecrawlScrape } from '../lib/firecrawl';
import { braveSearch, duckDuckGoSearch, stripHtml } from './web';
import { getSkillOverrides } from '../routes/autotuneAdmin';

// Email MCP service config (same pattern as monitoringChecks.ts)
const EMAIL_MCP_URL = (process.env.EMAIL_MCP_URL || '') + '/tools/execute';
const EMAIL_MCP_SECRET = process.env.EMAIL_MCP_SERVICE_SECRET || '';

// Organization DID for service-to-service auth (set by orchestrator via env)
export const ORG_DID = process.env.DAT_ORG_DID || '';

// RapidAPI config for structured real estate data
// Primary: Zumper (rental-focused, apartments/houses/condos)
// Fallback: web search + scrape
// Graceful degradation: without RAPIDAPI_KEY, falls back to web search + scrape
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY || '';
const RAPIDAPI_ZUMPER_HOST = 'zumper-com-scraper.p.rapidapi.com';

// ============================================================================
// Skill Trace — Deep Logging for Auditability
// ============================================================================

export interface TraceEntry {
  step: number;
  action: string;
  result: string;
  durationMs: number;
}

export class SkillTrace {
  private entries: TraceEntry[] = [];
  private skillName: string;
  private startTime: number;

  constructor(skillName: string) {
    this.skillName = skillName;
    this.startTime = Date.now();
  }

  add(action: string, result: string, durationMs: number): void {
    this.entries.push({
      step: this.entries.length + 1,
      action,
      result,
      durationMs,
    });
  }

  format(): string {
    const totalMs = Date.now() - this.startTime;
    const lines = this.entries.map(e =>
      `  Step ${e.step}: ${e.action} -> ${e.result}, ${e.durationMs}ms`
    );
    lines.push(`  Total: ${this.entries.length} steps, ${(totalMs / 1000).toFixed(1)}s`);

    // Also log to service logger for operational debugging
    logger.info(`Skill trace: ${this.skillName}`, {
      skillName: this.skillName,
      steps: this.entries.length,
      totalMs,
      entries: this.entries,
    });

    return `[SKILL TRACE: ${this.skillName}]\n${lines.join('\n')}\n[END TRACE]\n\n`;
  }

  getEntries(): TraceEntry[] {
    return [...this.entries];
  }
}

// ============================================================================
// Input Sanitization — Defense-in-Depth
// ============================================================================

/**
 * Sanitize user-provided string params before interpolating into search queries.
 * Strips shell metacharacters (defense-in-depth), URL schemes, and excessive length.
 * Skills only make HTTP calls (no shell), but we sanitize anyway per SKILL-WRAPPED-MCP.md.
 */
export function sanitizeSkillInput(input: string, maxLength: number = 200): string {
  return input
    .replace(/[;&|`$(){}[\]\\<>!#]/g, '')  // Shell metacharacters
    .replace(/https?:\/\//gi, '')            // URL scheme injection
    .replace(/\n|\r/g, ' ')                  // Newline injection
    .trim()
    .slice(0, maxLength);
}

// ============================================================================
// Location Parsing & Matching — City-Level Filtering
// ============================================================================

export interface ParsedLocation {
  city: string;       // "Dublin"
  state?: string;     // "OH" (2-letter abbreviation)
  zip?: string;       // "43017"
  raw: string;        // Original input
}

// US state full names → 2-letter codes
const STATE_ABBREVS: Record<string, string> = {
  'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR',
  'california': 'CA', 'colorado': 'CO', 'connecticut': 'CT', 'delaware': 'DE',
  'florida': 'FL', 'georgia': 'GA', 'hawaii': 'HI', 'idaho': 'ID',
  'illinois': 'IL', 'indiana': 'IN', 'iowa': 'IA', 'kansas': 'KS',
  'kentucky': 'KY', 'louisiana': 'LA', 'maine': 'ME', 'maryland': 'MD',
  'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN', 'mississippi': 'MS',
  'missouri': 'MO', 'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH', 'oklahoma': 'OK',
  'oregon': 'OR', 'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', 'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT',
  'vermont': 'VT', 'virginia': 'VA', 'washington': 'WA', 'west virginia': 'WV',
  'wisconsin': 'WI', 'wyoming': 'WY', 'district of columbia': 'DC',
};

// Valid 2-letter state codes for validation
const VALID_STATE_CODES = new Set(Object.values(STATE_ABBREVS));

/**
 * Parse a location string into structured city/state/zip.
 *   "Dublin OH"          → { city: "Dublin", state: "OH" }
 *   "Dublin, Ohio"       → { city: "Dublin", state: "OH" }
 *   "Austin TX 78701"    → { city: "Austin", state: "TX", zip: "78701" }
 *   "New York NY"        → { city: "New York", state: "NY" }
 *   "Denver"             → { city: "Denver" }
 */
export function parseLocation(raw: string): ParsedLocation {
  const trimmed = raw.trim();
  const result: ParsedLocation = { city: trimmed, raw: trimmed };

  // 1. Extract ZIP (5-digit) if present at end
  const zipMatch = trimmed.match(/\b(\d{5})(?:\s*-\s*\d{4})?\s*$/);
  if (zipMatch) {
    result.zip = zipMatch[1];
  }
  // Remove ZIP from working string
  let working = trimmed.replace(/\s*\b\d{5}(?:\s*-\s*\d{4})?\s*$/, '').trim();

  // 2. Try "City, ST" or "City ST" → extract 2-letter state code at end
  const stateCodeMatch = working.match(/^(.+?)[\s,]+([A-Za-z]{2})\s*$/);
  if (stateCodeMatch) {
    const candidate = stateCodeMatch[2].toUpperCase();
    if (VALID_STATE_CODES.has(candidate)) {
      result.city = stateCodeMatch[1].replace(/,\s*$/, '').trim();
      result.state = candidate;
      return result;
    }
  }

  // 3. Try "City, Full State Name" → lookup in STATE_ABBREVS
  const fullStateMatch = working.match(/^(.+?),\s+(.+)$/);
  if (fullStateMatch) {
    const stateName = fullStateMatch[2].toLowerCase().trim();
    if (STATE_ABBREVS[stateName]) {
      result.city = fullStateMatch[1].trim();
      result.state = STATE_ABBREVS[stateName];
      return result;
    }
  }

  // 4. Try "City Full State Name" without comma (e.g. "Columbus Ohio")
  for (const [fullName, code] of Object.entries(STATE_ABBREVS)) {
    const pattern = new RegExp(`^(.+?)\\s+${fullName}\\s*$`, 'i');
    const m = working.match(pattern);
    if (m) {
      result.city = m[1].trim();
      result.state = code;
      return result;
    }
  }

  // 5. Fallback: entire working string is city name
  result.city = working || trimmed;
  return result;
}

/**
 * Check if scraped text content matches a parsed location.
 * - City name must appear (case-insensitive substring)
 * - If state was requested, reject if a DIFFERENT state is clearly present
 *   (e.g. "Dublin, CA" when searching for "Dublin, OH" → reject)
 * - Accept if city found + (correct state OR no state info in text)
 */
export function matchesLocation(text: string, loc: ParsedLocation): boolean {
  const lower = text.toLowerCase();
  const cityLower = loc.city.toLowerCase();

  // City name must appear somewhere in the text
  if (!lower.includes(cityLower)) return false;

  // If no state was specified, city match is enough
  if (!loc.state) return true;

  // Look for state codes near the city name in the text
  // Find all 2-letter state codes that appear near the city mention
  const cityIdx = lower.indexOf(cityLower);
  // Check a window around the city mention (200 chars before and after)
  const windowStart = Math.max(0, cityIdx - 200);
  const windowEnd = Math.min(lower.length, cityIdx + cityLower.length + 200);
  const window = text.slice(windowStart, windowEnd);

  // Look for state codes in the window: ", XX" or " XX " patterns
  const statePattern = /[,\s]([A-Z]{2})(?:\s|,|\.|\d|\b)/g;
  let stateMatch;
  let foundCorrectState = false;
  let foundWrongState = false;

  while ((stateMatch = statePattern.exec(window)) !== null) {
    const code = stateMatch[1];
    if (VALID_STATE_CODES.has(code)) {
      if (code === loc.state) {
        foundCorrectState = true;
      } else {
        foundWrongState = true;
      }
    }
  }

  // If the correct state is present, accept
  if (foundCorrectState) return true;

  // If a wrong state is present (and correct state is not), reject
  if (foundWrongState) return false;

  // No state info found in text — accept (city match is sufficient)
  return true;
}

/**
 * Lightweight query relevance check for product extraction.
 * At least 1 keyword from the search query must appear in the text.
 * Filters noise like warranty prices, shipping costs, unrelated products.
 */
export function matchesQuery(text: string, queryKeywords: string[]): boolean {
  if (queryKeywords.length === 0) return true;
  const lower = text.toLowerCase();
  return queryKeywords.some(kw => lower.includes(kw));
}

// ============================================================================
// Core Pipeline Helpers — Search, Scrape, URL Extraction
// ============================================================================

/**
 * Search the web using Brave Search API or DuckDuckGo fallback.
 * Returns raw ToolResult from the search.
 */
export async function doSearch(query: string, count: number = 5): Promise<ToolResult> {
  const BRAVE_KEY = process.env.AGENT_BRAVE_SEARCH_API_KEY || '';
  if (BRAVE_KEY) {
    return braveSearch(query, count);
  }
  return duckDuckGoSearch(query, count);
}

/**
 * Extract URLs from search result output.
 * Search results are formatted as "[N] Title\n    URL\n    Description"
 */
export function extractUrlsFromSearch(searchOutput: string): string[] {
  const urls: string[] = [];
  const lines = searchOutput.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      urls.push(trimmed);
    }
  }
  return urls;
}

/**
 * Scrape a URL with tiered fallback: safeFetch -> Firecrawl.
 * Returns extracted text content.
 */
export async function scrapeUrl(
  url: string,
  overrides?: Record<string, number>,
): Promise<{ success: boolean; content: string; error?: string }> {
  // Hard per-URL budget: 12s total across all tiers (overridable by autotune)
  const SCRAPE_BUDGET_MS = overrides?.totalPerUrlBudgetMs ?? 12000;

  return Promise.race([
    scrapeUrlInner(url, overrides),
    new Promise<{ success: boolean; content: string; error?: string }>((resolve) =>
      setTimeout(() => resolve({ success: false, content: '', error: `Scrape budget exceeded (${SCRAPE_BUDGET_MS}ms)` }), SCRAPE_BUDGET_MS),
    ),
  ]);
}

async function scrapeUrlInner(
  url: string,
  overrides?: Record<string, number>,
): Promise<{ success: boolean; content: string; error?: string }> {
  // Tier 1: Direct HTTP fetch (fast — 5s timeout, overridable by autotune)
  const fetchTimeout = overrides?.safeFetchTimeoutMs ?? 5000;
  const result = await safeFetch(url, {
    headers: {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
    timeoutMs: fetchTimeout,
    maxResponseBytes: 100 * 1024,
  });

  if (result.ok) {
    let text = stripHtml(result.body);
    text = text.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+/g, ' ').trim();
    if (text.length > 200) {
      return { success: true, content: text };
    }
  }

  // Tier 2: Firecrawl fallback (JS rendering, timeout overridable by autotune)
  if (isFirecrawlConfigured()) {
    const fcTimeout = overrides?.firecrawlTimeoutMs;
    const fcResult = await firecrawlScrape(url, { onlyMainContent: true, ...(fcTimeout ? { timeoutMs: fcTimeout } : {}) });
    if (fcResult.success && fcResult.content.length > 50) {
      return { success: true, content: fcResult.content };
    }
  }

  // Return whatever we have
  if (result.ok) {
    const text = stripHtml(result.body).replace(/\n{3,}/g, '\n\n').replace(/[ \t]+/g, ' ').trim();
    if (text.length > 0) {
      return { success: true, content: text };
    }
  }

  return { success: false, content: '', error: result.error || 'Failed to scrape URL' };
}

/**
 * Search + scrape pipeline used by most skills.
 * 1. Search via Brave/DuckDuckGo
 * 2. Take top N URLs
 * 3. Scrape each via safeFetch/Firecrawl (parallel)
 * 4. Return array of { url, content } with trace
 */
export async function searchAndScrape(
  query: string,
  trace: SkillTrace,
  maxResults: number = 5,
  maxScrapes: number = 3,
): Promise<Array<{ url: string; content: string }>> {
  // Read autotune overrides for search/scrape params
  const overrides = await getSkillOverrides();
  const effectiveMaxResults = overrides.searchMaxResults ?? maxResults;
  const effectiveMaxScrapes = overrides.scrapeMaxUrls ?? maxScrapes;

  // Step 1: Search
  const searchStart = Date.now();
  const searchResult = await doSearch(query, effectiveMaxResults);
  trace.add(
    `search("${query.slice(0, 80)}")`,
    searchResult.success ? `${extractUrlsFromSearch(searchResult.output).length} results` : `FAILED: ${searchResult.error}`,
    Date.now() - searchStart,
  );

  if (!searchResult.success || !searchResult.output) {
    return [];
  }

  // Step 2: Extract URLs
  const urls = extractUrlsFromSearch(searchResult.output).slice(0, effectiveMaxScrapes);
  if (urls.length === 0) return [];

  // Step 3: Scrape in parallel
  const scrapeResults = await Promise.allSettled(
    urls.map(async (url) => {
      const start = Date.now();
      const result = await scrapeUrl(url, overrides);
      const duration = Date.now() - start;
      const domain = new URL(url).hostname;
      trace.add(
        `scrape(${domain})`,
        result.success ? `${(result.content.length / 1024).toFixed(1)}KB` : `FAILED: ${result.error}`,
        duration,
      );
      return { url, ...result };
    })
  );

  return scrapeResults
    .filter((r): r is PromiseFulfilledResult<{ url: string; success: boolean; content: string }> =>
      r.status === 'fulfilled' && r.value.success
    )
    .map(r => ({ url: r.value.url, content: r.value.content }));
}

// ============================================================================
// Email MCP Integration
// ============================================================================

/**
 * Call email-mcp service for email/calendar operations.
 * Same pattern as monitoringChecks.ts executeEmailCheck().
 */
export async function callEmailMcp(
  toolName: string,
  toolArgs: Record<string, unknown>,
  provider?: string,
): Promise<ToolResult> {
  if (!EMAIL_MCP_SECRET) {
    return { success: false, output: '', error: 'Email service not configured (EMAIL_MCP_SERVICE_SECRET missing)' };
  }

  const orgDid = ORG_DID;
  if (!orgDid) {
    return { success: false, output: '', error: 'Organization DID not configured (DAT_ORG_DID missing)' };
  }

  // Auto-detect provider if not specified (try microsoft first, then google, then imap)
  const resolvedProvider = provider || 'microsoft';
  const authHeader = `Bearer email-mcp:${orgDid}:${resolvedProvider}:${EMAIL_MCP_SECRET}`;

  const result = await safeFetch(EMAIL_MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': authHeader,
    },
    body: JSON.stringify({ tool: toolName, arguments: toolArgs }),
    timeoutMs: 15000,
    maxResponseBytes: 50 * 1024,
    allowInternalHosts: true,
  });

  if (!result.ok) {
    return { success: false, output: '', error: result.error || `Email service error: HTTP ${result.status}` };
  }

  try {
    const parsed = JSON.parse(result.body);
    if (parsed.success) {
      return { success: true, output: parsed.output || 'OK' };
    }
    return { success: false, output: '', error: parsed.error || 'Email operation failed' };
  } catch {
    return { success: false, output: '', error: 'Failed to parse email service response' };
  }
}

// ============================================================================
// RapidAPI Integration (Zillow)
// ============================================================================

/**
 * Check if RapidAPI Zillow is configured.
 * Without a key, apartment search falls back to web search + scrape.
 */
export function isRapidApiConfigured(): boolean {
  return !!RAPIDAPI_KEY;
}

/**
 * Search apartments via RapidAPI Zumper scraper.
 * Returns structured ApartmentListing[] directly from API data.
 *
 * 2-step workflow:
 *   1. POST /location_suggestion → get location URL
 *   2. POST /properties/search   → get rental listings
 *
 * Zumper is rental-focused — all results are for-rent listings.
 */
export async function searchApartmentsViaAPI(
  location: string,
  trace: SkillTrace,
  maxRent?: number,
  bedrooms?: number,
  loc?: ParsedLocation,
): Promise<ApartmentListing[]> {
  if (!RAPIDAPI_KEY) return [];

  const apiStart = Date.now();
  const headers = {
    'Content-Type': 'application/json',
    'x-rapidapi-key': RAPIDAPI_KEY,
    'x-rapidapi-host': RAPIDAPI_ZUMPER_HOST,
  };

  try {
    // Step 1: Get location suggestion URL
    const suggestResponse = await fetch(`https://${RAPIDAPI_ZUMPER_HOST}/location_suggestion`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: location }),
      signal: AbortSignal.timeout(15000),
    });

    if (!suggestResponse.ok) {
      const errText = await suggestResponse.text().catch(() => '');
      trace.add('zumper_location', `FAILED: HTTP ${suggestResponse.status} ${errText.slice(0, 100)}`, Date.now() - apiStart);
      logger.warn('Zumper location_suggestion error', { status: suggestResponse.status, location, error: errText.slice(0, 200) });
      return [];
    }

    const suggestData = await suggestResponse.json() as any;

    // Extract location URL from response — the API returns suggestions
    // Try common response patterns: array of suggestions or object with url
    let locationUrl = '';
    if (typeof suggestData === 'string') {
      locationUrl = suggestData;
    } else if (Array.isArray(suggestData) && suggestData.length > 0) {
      // Array of suggestions — take first match
      const first = suggestData[0];
      locationUrl = first?.url || first?.link || first?.location_url || first?.zumper_url || '';
      // If the suggestion is just a string, use it directly
      if (!locationUrl && typeof first === 'string') locationUrl = first;
    } else if (suggestData?.url) {
      locationUrl = suggestData.url;
    } else if (suggestData?.suggestions && Array.isArray(suggestData.suggestions)) {
      const first = suggestData.suggestions[0];
      locationUrl = first?.url || first?.link || '';
    } else if (suggestData?.data && Array.isArray(suggestData.data)) {
      const first = suggestData.data[0];
      locationUrl = first?.url || first?.link || '';
    }

    // Log the raw response structure for debugging (first integration)
    logger.info('Zumper location_suggestion response', {
      location,
      responseType: typeof suggestData,
      isArray: Array.isArray(suggestData),
      keys: suggestData && typeof suggestData === 'object' ? Object.keys(suggestData).slice(0, 10) : [],
      firstItem: Array.isArray(suggestData) ? JSON.stringify(suggestData[0])?.slice(0, 300) : undefined,
      resolvedUrl: locationUrl,
    });

    if (!locationUrl) {
      // Construct a Zumper URL manually as fallback
      const citySlug = (loc?.city || location.split(',')[0]).toLowerCase().replace(/\s+/g, '-');
      const stateSlug = (loc?.state || '').toLowerCase();
      locationUrl = `https://www.zumper.com/apartments-for-rent/${citySlug}${stateSlug ? '-' + stateSlug : ''}`;
      logger.info('Zumper: using constructed URL fallback', { locationUrl });
    }

    trace.add('zumper_location', `resolved: ${locationUrl}`, Date.now() - apiStart);

    // Step 2: Search properties
    const searchStart = Date.now();
    const searchResponse = await fetch(`https://${RAPIDAPI_ZUMPER_HOST}/properties/search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url: locationUrl,
        offset: 0,
        type: 'longTerm',
      }),
      signal: AbortSignal.timeout(20000),
    });

    if (!searchResponse.ok) {
      const errText = await searchResponse.text().catch(() => '');
      trace.add('zumper_search', `FAILED: HTTP ${searchResponse.status} ${errText.slice(0, 100)}`, Date.now() - searchStart);
      logger.warn('Zumper properties/search error', { status: searchResponse.status, locationUrl, error: errText.slice(0, 200) });
      return [];
    }

    const searchData = await searchResponse.json() as any;

    // Log raw response structure for debugging
    logger.info('Zumper properties/search response', {
      location,
      responseType: typeof searchData,
      isArray: Array.isArray(searchData),
      keys: searchData && typeof searchData === 'object' && !Array.isArray(searchData) ? Object.keys(searchData).slice(0, 15) : [],
      arrayLength: Array.isArray(searchData) ? searchData.length : undefined,
      firstItem: Array.isArray(searchData) && searchData[0]
        ? JSON.stringify(searchData[0]).slice(0, 500)
        : searchData?.results?.[0] ? JSON.stringify(searchData.results[0]).slice(0, 500)
        : searchData?.listings?.[0] ? JSON.stringify(searchData.listings[0]).slice(0, 500)
        : searchData?.data?.[0] ? JSON.stringify(searchData.data[0]).slice(0, 500)
        : undefined,
    });

    // Extract listings from response — try common response envelope patterns
    let rawListings: any[] = [];
    if (Array.isArray(searchData)) {
      rawListings = searchData;
    } else if (searchData?.results && Array.isArray(searchData.results)) {
      rawListings = searchData.results;
    } else if (searchData?.listings && Array.isArray(searchData.listings)) {
      rawListings = searchData.listings;
    } else if (searchData?.data && Array.isArray(searchData.data)) {
      rawListings = searchData.data;
    } else if (searchData?.properties && Array.isArray(searchData.properties)) {
      rawListings = searchData.properties;
    }

    if (rawListings.length === 0) {
      trace.add('zumper_search', `0 results for "${location}"`, Date.now() - searchStart);
      return [];
    }

    // Map Zumper response to ApartmentListing format
    // Flexible field resolution — Zumper's scraper may use various field names
    const listings: ApartmentListing[] = [];
    const seen = new Set<string>();

    for (const item of rawListings) {
      // Price: try multiple field names
      const price = resolveNumber(item, ['price', 'rent', 'monthly_rent', 'min_price', 'rental_price']);
      if (!price || price < 400 || price > 10000) continue;
      if (maxRent && price > maxRent) continue;

      // Bedrooms
      const propBeds = resolveNumber(item, ['bedrooms', 'beds', 'num_bedrooms', 'bedroom_count']);
      if (bedrooms && propBeds && propBeds !== bedrooms) continue;

      // Address
      const address = resolveString(item, ['address', 'full_address', 'formatted_address', 'street_address', 'location']);

      // City filter
      if (loc?.city && address) {
        const addrLower = address.toLowerCase();
        const cityField = resolveString(item, ['city', 'locality'])?.toLowerCase() || '';
        const target = loc.city.toLowerCase();
        if (!addrLower.includes(target) && !cityField.includes(target)) continue;
      }

      const key = `${price}-${address || propBeds || listings.length}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const beds = propBeds ? `${propBeds}BR` : undefined;
      const sqft = resolveNumber(item, ['sqft', 'square_footage', 'square_feet', 'living_area', 'area']);
      const baths = resolveNumber(item, ['bathrooms', 'baths', 'num_bathrooms', 'bathroom_count']);

      // URL
      const listingUrl = resolveString(item, ['url', 'listing_url', 'link', 'detail_url', 'zumper_url'])
        || `https://www.zumper.com/apartments-for-rent/${encodeURIComponent(location)}`;

      // Details
      const detailParts: string[] = [];
      if (baths) detailParts.push(`${baths} bath`);
      const propType = resolveString(item, ['type', 'property_type', 'building_type', 'category']);
      if (propType) detailParts.push(propType);
      const petPolicy = resolveString(item, ['pet_policy', 'pets']);
      const dogOk = item.dog_ok || item.dogs_allowed || item.pet_friendly;
      const catOk = item.cat_ok || item.cats_allowed;
      if (petPolicy) detailParts.push(petPolicy);
      else if (dogOk || catOk) detailParts.push('pet friendly');

      // Amenities
      const amenities = item.amenities || item.unit_amenities || item.building_amenities;
      if (Array.isArray(amenities) && amenities.length > 0) {
        detailParts.push(amenities.slice(0, 5).join(', '));
      }

      // Available date
      const availDate = resolveString(item, ['available_date', 'move_in_date', 'availability']);
      if (availDate) detailParts.push(`available ${availDate}`);

      listings.push({
        price,
        beds,
        address: address || undefined,
        sqft: sqft ? String(sqft) : undefined,
        url: listingUrl,
        details: detailParts.join(', ') || undefined,
      });
    }

    // Sort by price
    listings.sort((a, b) => a.price - b.price);
    const capped = listings.slice(0, 20);

    trace.add(
      'zumper_search',
      `${capped.length} listings from ${rawListings.length} properties (via Zumper API)`,
      Date.now() - searchStart,
    );

    return capped;
  } catch (err: any) {
    trace.add(
      'zumper_api',
      `FAILED: ${err.message}`,
      Date.now() - apiStart,
    );
    logger.warn('Zumper API request failed', { location, error: err.message });
    return [];
  }
}

// Helper: resolve a numeric field from multiple possible property names
function resolveNumber(obj: any, fields: string[]): number | undefined {
  for (const field of fields) {
    const val = obj[field];
    if (val !== undefined && val !== null) {
      const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/[$,]/g, ''));
      if (!isNaN(num)) return num;
    }
  }
  return undefined;
}

// Helper: resolve a string field from multiple possible property names
function resolveString(obj: any, fields: string[]): string | undefined {
  for (const field of fields) {
    const val = obj[field];
    if (val !== undefined && val !== null && String(val).trim()) {
      return String(val).trim();
    }
  }
  return undefined;
}

// ============================================================================
// Data Extraction Helpers
// ============================================================================

export interface ApartmentListing {
  price: number;
  beds?: string;
  address?: string;
  sqft?: string;
  url: string;
  details?: string;
}

/**
 * Extract apartment listings from scraped page content.
 * Looks for price patterns ($X,XXX or $XXX) near bedroom/address text.
 */
export function extractApartmentListings(
  pages: Array<{ url: string; content: string }>,
  maxRent?: number,
  bedrooms?: number,
  location?: ParsedLocation,
): ApartmentListing[] {
  const listings: ApartmentListing[] = [];
  const seen = new Set<string>(); // Deduplicate by price+address

  for (const page of pages) {
    // Find price patterns in content
    const priceMatches = page.content.matchAll(/\$[\d,]+(?:\s*\/\s*mo(?:nth)?|\s*per\s+month)?/gi);

    for (const match of priceMatches) {
      const priceStr = match[0].replace(/[,$\/moenth\s]/gi, '').trim();
      const price = parseInt(priceStr);

      // Filter: must be in rental price range ($400-$10,000)
      if (isNaN(price) || price < 400 || price > 10000) continue;
      if (maxRent && price > maxRent) continue;

      // Look for bedroom info near the price (within 200 chars)
      const idx = match.index || 0;
      const context = page.content.slice(Math.max(0, idx - 100), idx + 200);

      // Location filter: reject listings not in the requested city/state
      if (location && !matchesLocation(context, location)) continue;

      const bedMatch = context.match(/(\d)\s*(?:bed(?:room)?s?|BR|bd)/i);
      const beds = bedMatch ? `${bedMatch[1]}BR` : undefined;

      if (bedrooms && beds && !beds.startsWith(String(bedrooms))) continue;

      // Look for address-like text
      const addrMatch = context.match(/\d+\s+[A-Z][a-zA-Z]+\s+(?:St|Ave|Blvd|Dr|Rd|Ct|Ln|Way|Pl|Cir)[.]?/);
      const address = addrMatch ? addrMatch[0] : undefined;

      // Sqft
      const sqftMatch = context.match(/([\d,]+)\s*(?:sq\.?\s*ft|sqft|SF)/i);
      const sqft = sqftMatch ? sqftMatch[1] : undefined;

      // Dedup
      const key = `${price}-${address || beds || idx}`;
      if (seen.has(key)) continue;
      seen.add(key);

      listings.push({
        price,
        beds,
        address,
        sqft,
        url: page.url,
        details: context.replace(/\s+/g, ' ').trim().slice(0, 150),
      });
    }
  }

  // Sort by price
  listings.sort((a, b) => a.price - b.price);
  return listings.slice(0, 20); // Cap at 20 listings
}

export interface ProductListing {
  name: string;
  price: number;
  store?: string;
  rating?: number;
  url: string;
}

/**
 * Extract product listings from scraped page content.
 */
export function extractProductListings(
  pages: Array<{ url: string; content: string }>,
  maxPrice?: number,
  queryKeywords?: string[],
): ProductListing[] {
  const listings: ProductListing[] = [];

  for (const page of pages) {
    const domain = new URL(page.url).hostname.replace('www.', '');

    // Find price patterns
    const priceMatches = page.content.matchAll(/\$[\d,]+(?:\.\d{2})?/g);

    for (const match of priceMatches) {
      const priceStr = match[0].replace(/[$,]/g, '');
      const price = parseFloat(priceStr);

      if (isNaN(price) || price < 0.01 || price > 100000) continue;
      if (maxPrice && price > maxPrice) continue;

      // Context around price
      const idx = match.index || 0;
      const context = page.content.slice(Math.max(0, idx - 150), idx + 50);

      // Try to extract product name (text before the price)
      const name = context.replace(/\s+/g, ' ').trim().slice(0, 100);

      // Query relevance filter: reject prices not related to the searched product
      if (queryKeywords && queryKeywords.length > 0 && !matchesQuery(name, queryKeywords)) continue;

      // Rating
      const ratingMatch = context.match(/([\d.]+)\s*(?:out of 5|\/5|stars?|★)/i);
      const rating = ratingMatch ? parseFloat(ratingMatch[1]) : undefined;

      listings.push({ name, price, store: domain, rating, url: page.url });
    }
  }

  return listings.slice(0, 15);
}

/**
 * Extract price-like strings from text content.
 */
export function extractPrices(content: string): string[] {
  const prices: string[] = [];
  const matches = content.matchAll(/\$[\d,]+(?:\.\d{2})?(?:\s*[-–]\s*\$[\d,]+(?:\.\d{2})?)?/g);

  for (const match of matches) {
    const price = match[0].trim();
    // Filter out clearly non-product prices
    const numericPart = parseFloat(price.replace(/[$,]/g, ''));
    if (numericPart >= 0.99 && numericPart <= 100000) {
      prices.push(price);
    }
  }

  // Deduplicate
  return [...new Set(prices)].slice(0, 10);
}

export interface HotelListing {
  name: string;
  pricePerNight: number;
  rating?: string;
  amenities?: string;
  url: string;
  details: string;
}

/**
 * Extract hotel listings from scraped page content.
 * Mirrors extractApartmentListings() pattern but for hotel pricing.
 */
export function extractHotelListings(
  pages: Array<{ url: string; content: string }>,
  maxPrice?: number,
  location?: ParsedLocation,
): HotelListing[] {
  const listings: HotelListing[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    // Find hotel price patterns: $XXX/night, $XXX per night, $XXX/nt, $XXX avg
    const priceMatches = page.content.matchAll(/\$[\d,]+(?:\.\d{2})?\s*(?:\/?\s*(?:night|nt|per\s+night|avg(?:\.\s*per\s+night)?|nightly))/gi);

    for (const match of priceMatches) {
      const priceStr = match[0].replace(/[^0-9.]/g, '');
      const pricePerNight = parseFloat(priceStr);

      // Filter: must be in hotel price range ($30-$2000)
      if (isNaN(pricePerNight) || pricePerNight < 30 || pricePerNight > 2000) continue;
      if (maxPrice && pricePerNight > maxPrice) continue;

      // Context around price (200 chars before, 200 after)
      const idx = match.index || 0;
      const context = page.content.slice(Math.max(0, idx - 200), idx + 200);

      // Location filter: reject hotels not in the requested city/state
      if (location && !matchesLocation(context, location)) continue;

      // Extract hotel name: look for capitalized words before the price
      const beforePrice = page.content.slice(Math.max(0, idx - 200), idx);
      const nameMatch = beforePrice.match(/([A-Z][A-Za-z\s&'.-]{3,50}(?:Hotel|Inn|Suites?|Resort|Lodge|Motel|B&B|Hostel|Place|House|Stay)?)\s*$/);
      const name = nameMatch ? nameMatch[1].trim() : context.replace(/\s+/g, ' ').trim().slice(0, 60);

      // Star rating
      const ratingMatch = context.match(/([\d.]+)\s*(?:out\s+of\s+5|\/\s*5|stars?|★)/i)
        || context.match(/(\d)\s*-?\s*star/i);
      const rating = ratingMatch ? ratingMatch[1] + (ratingMatch[0].includes('star') ? '-star' : '/5') : undefined;

      // Amenities
      const amenityPatterns = context.match(/(?:free\s+)?(?:wifi|wi-fi|pool|parking|breakfast|gym|fitness|spa|restaurant|bar|air\s*conditioning|ac|kitchen|laundry|shuttle|pet[\s-]?friendly)/gi);
      const amenities = amenityPatterns ? [...new Set(amenityPatterns.map(a => a.toLowerCase()))].join(', ') : undefined;

      // Dedup by name+price
      const key = `${name.slice(0, 30).toLowerCase()}-${pricePerNight}`;
      if (seen.has(key)) continue;
      seen.add(key);

      listings.push({
        name,
        pricePerNight,
        rating,
        amenities,
        url: page.url,
        details: context.replace(/\s+/g, ' ').trim().slice(0, 150),
      });
    }
  }

  listings.sort((a, b) => a.pricePerNight - b.pricePerNight);
  return listings.slice(0, 15);
}

// ============================================================================
// Text Utilities
// ============================================================================

/**
 * Split text into chunks at paragraph boundaries (~500 chars each).
 */
export function chunkText(text: string, targetSize: number = 500): string[] {
  const paragraphs = text.split(/\n\s*\n/);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    const trimmed = para.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;

    if (current.length + trimmed.length > targetSize && current.length > 0) {
      chunks.push(current.trim());
      current = trimmed;
    } else {
      current += (current ? '\n\n' : '') + trimmed;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  // If no paragraph breaks, split by sentences
  if (chunks.length === 0 && text.length > targetSize) {
    const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
    let chunk = '';
    for (const sentence of sentences) {
      if (chunk.length + sentence.length > targetSize && chunk.length > 0) {
        chunks.push(chunk.trim());
        chunk = sentence;
      } else {
        chunk += sentence;
      }
    }
    if (chunk.trim()) chunks.push(chunk.trim());
  } else if (chunks.length === 0) {
    chunks.push(text.trim());
  }

  return chunks;
}

/**
 * Format a date as relative time (e.g. "2 hours ago", "3 days ago").
 */
export function formatTimeAgo(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

// ============================================================================
// Phase 3 Extraction Helpers — Insurance & Merchant Reputation
// ============================================================================

export interface InsuranceListing {
  provider: string;
  monthlyPremium?: number;
  coverage?: string;
  rating?: number;
  url: string;
}

/**
 * Extract insurance provider listings from scraped web pages.
 * Looks for provider names, monthly premiums, coverage info, and ratings.
 */
export function extractInsuranceListings(
  pages: Array<{ url: string; content: string }>,
  insuranceType?: string,
): InsuranceListing[] {
  const listings: InsuranceListing[] = [];
  const seenProviders = new Set<string>();

  // Known major insurance providers
  const knownProviders = [
    'State Farm', 'GEICO', 'Progressive', 'Allstate', 'USAA',
    'Liberty Mutual', 'Farmers', 'Nationwide', 'Travelers', 'American Family',
    'Erie Insurance', 'Auto-Owners', 'Hartford', 'MetLife', 'Aetna',
    'UnitedHealthcare', 'Blue Cross', 'Cigna', 'Humana', 'Kaiser',
    'Lemonade', 'Root', 'Hippo', 'Haven Life', 'Ladder',
    'Prudential', 'New York Life', 'Northwestern Mutual', 'MassMutual',
  ];

  for (const page of pages) {
    const content = page.content;

    for (const provider of knownProviders) {
      if (seenProviders.has(provider.toLowerCase())) continue;

      const providerIdx = content.toLowerCase().indexOf(provider.toLowerCase());
      if (providerIdx === -1) continue;

      // Look for price near the provider name (within 300 chars)
      const context = content.slice(providerIdx, providerIdx + 400);

      // Monthly premium patterns: $XX/mo, $XX per month, $XX/month, $XX monthly
      const premiumMatch = context.match(/\$\s*([\d,]+(?:\.\d{2})?)\s*(?:\/\s*(?:mo|month)|per\s+month|monthly|a\s+month)/i);
      const monthlyPremium = premiumMatch ? parseFloat(premiumMatch[1].replace(/,/g, '')) : undefined;

      // Also check for annual-to-monthly pattern: $X,XXX/year or $X,XXX annually
      let annualPremium: number | undefined;
      if (!monthlyPremium) {
        const annualMatch = context.match(/\$\s*([\d,]+(?:\.\d{2})?)\s*(?:\/\s*(?:yr|year)|per\s+year|annually|a\s+year)/i);
        annualPremium = annualMatch ? parseFloat(annualMatch[1].replace(/,/g, '')) / 12 : undefined;
      }

      // Rating
      const ratingMatch = context.match(/([\d.]+)\s*(?:out of 5|\/5|stars?|★)/i);
      const rating = ratingMatch ? parseFloat(ratingMatch[1]) : undefined;

      // Coverage keywords
      const coveragePatterns = [
        /(?:coverage|covers?|includes?)[:\s]+([^.]{10,80})/i,
        /(?:liability|comprehensive|collision|deductible)[:\s]*([^.]{5,60})/i,
      ];
      let coverage: string | undefined;
      for (const pat of coveragePatterns) {
        const m = context.match(pat);
        if (m) { coverage = m[1].trim(); break; }
      }

      const finalPremium = monthlyPremium || annualPremium;

      // Only add if we found something useful
      if (finalPremium || rating || coverage) {
        seenProviders.add(provider.toLowerCase());
        listings.push({
          provider,
          monthlyPremium: finalPremium,
          coverage,
          rating,
          url: page.url,
        });
      }
    }
  }

  return listings.slice(0, 15);
}

export interface MerchantReputation {
  source: string;
  rating?: string;
  reviewCount?: number;
  complaints?: number;
  bbbRating?: string;
  scamReports: boolean;
  summary: string;
  url: string;
}

/**
 * Extract merchant reputation data from scraped web pages.
 * Looks for BBB ratings, review scores, complaint counts, and scam reports.
 */
export function extractMerchantReputation(
  pages: Array<{ url: string; content: string }>,
  merchantName: string,
): MerchantReputation[] {
  const results: MerchantReputation[] = [];
  const merchantLower = merchantName.toLowerCase();

  for (const page of pages) {
    const content = page.content;
    const contentLower = content.toLowerCase();
    const domain = new URL(page.url).hostname.replace('www.', '');

    // Skip if merchant not mentioned at all
    if (!contentLower.includes(merchantLower.split(' ')[0].toLowerCase())) continue;

    let rating: string | undefined;
    let reviewCount: number | undefined;
    let complaints: number | undefined;
    let bbbRating: string | undefined;
    let scamReports = false;
    const summaryParts: string[] = [];

    // BBB rating (A+, A, A-, B+, B, B-, C+, C, C-, D+, D, D-, F)
    const bbbMatch = content.match(/BBB\s+(?:rating|grade|score)[:\s]*([A-F][+-]?)/i)
      || content.match(/(?:rating|grade|score)\s*:?\s*([A-F][+-]?)\s*(?:on|with|from|by)?\s*BBB/i)
      || content.match(/([A-F][+-]?)\s+(?:BBB|Better Business Bureau)\s+rating/i);
    if (bbbMatch) {
      bbbRating = bbbMatch[1].toUpperCase();
      summaryParts.push(`BBB: ${bbbRating}`);
    }

    // Star rating (X.X out of 5, X/5, X stars)
    const ratingMatch = content.match(/([\d.]+)\s*(?:out of 5|\/\s*5|stars?)/i);
    if (ratingMatch) {
      const val = parseFloat(ratingMatch[1]);
      if (val >= 0 && val <= 5) {
        rating = `${val}/5`;
        summaryParts.push(`Rating: ${rating}`);
      }
    }

    // Review count
    const reviewMatch = content.match(/([\d,]+)\s*(?:reviews?|ratings?|customer reviews?)/i);
    if (reviewMatch) {
      reviewCount = parseInt(reviewMatch[1].replace(/,/g, ''), 10);
      summaryParts.push(`${reviewCount.toLocaleString()} reviews`);
    }

    // Complaint count
    const complaintMatch = content.match(/([\d,]+)\s*(?:complaints?|issues?|problems?)\s+(?:filed|reported|in)/i);
    if (complaintMatch) {
      complaints = parseInt(complaintMatch[1].replace(/,/g, ''), 10);
      summaryParts.push(`${complaints} complaints`);
    }

    // Scam indicators
    const scamKeywords = [
      /\bscam\b/i, /\bfraud(?:ulent)?\b/i, /\bfake\b/i, /\bphishing\b/i,
      /\brip[- ]?off\b/i, /\bdeceptive\b/i, /\bunauthorized charges?\b/i,
      /\bdo not (?:buy|trust|order)\b/i,
    ];
    for (const pattern of scamKeywords) {
      if (pattern.test(content)) {
        scamReports = true;
        summaryParts.push('⚠️ Scam reports found');
        break;
      }
    }

    if (summaryParts.length > 0) {
      results.push({
        source: domain,
        rating,
        reviewCount,
        complaints,
        bbbRating,
        scamReports,
        summary: summaryParts.join(' | '),
        url: page.url,
      });
    }
  }

  return results.slice(0, 10);
}
