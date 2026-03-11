// ============================================================================
// Built-in MCP Server: Browser
// Provides headless Chromium browsing via Playwright
// SSRF prevention reuses validateUrl from networkSecurity.ts
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult, MAX_TOOL_OUTPUT_SIZE } from '../types';
import { validateUrl, sanitizeOutput, truncateOutput, MAX_NETWORK_OUTPUT_SIZE } from '../lib/networkSecurity';
import { isFirecrawlConfigured, firecrawlScrape } from '../lib/firecrawl';

// Lazy-load playwright to avoid import errors when not installed
let playwright: typeof import('playwright') | null = null;
let browser: import('playwright').Browser | null = null;
let page: import('playwright').Page | null = null;

const PAGE_LOAD_TIMEOUT = 30000; // 30s
const VIEWPORT = { width: 1280, height: 720 };

// ============================================================================
// Tool Definitions
// ============================================================================

export const BROWSER_TOOLS: MCPToolDefinition[] = [
  {
    name: 'browse_url',
    description: 'Navigate to a URL and return the page text content (HTML stripped). Uses a headless Chromium browser. Only http:// and https:// URLs allowed. Private/internal IPs are blocked (SSRF protection). Note: Many popular sites (Zillow, Amazon, LinkedIn, etc.) block headless browsers. If you get "Access Denied" or empty content, use web/web_search instead.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to navigate to (http:// or https://)' },
        waitFor: { type: 'string', description: 'Optional CSS selector to wait for before extracting text' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'screenshot_page',
    description: 'Take a screenshot of the current page. Returns base64-encoded JPEG image. The page must have been loaded with browse_url first.',
    inputSchema: {
      type: 'object',
      properties: {
        fullPage: { type: 'boolean', description: 'Capture full scrollable page (default: false, viewport only)' },
      },
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'extract_data',
    description: 'Extract text content or attributes from page elements using CSS selectors. The page must have been loaded with browse_url first.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector to match elements (e.g., "h1", ".price", "a[href]")' },
        attribute: { type: 'string', description: 'Element attribute to extract (e.g., "href", "src"). Default: text content' },
        limit: { type: 'number', description: 'Max elements to return (default: 20, max: 50)' },
      },
      required: ['selector'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'get_page_info',
    description: 'Get the current page URL, title, and all links on the page. The page must have been loaded with browse_url first.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'click_element',
    description: 'Click an element on the current page by CSS selector or visible text. Requires human approval. The page must have been loaded with browse_url first.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the element to click' },
        text: { type: 'string', description: 'Visible text of the element to click (alternative to selector)' },
      },
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
    approvalPolicy: { requiredApprovals: 2, requiredRoles: ['security'] },
  },
  {
    name: 'fill_form',
    description: 'Fill form fields on the current page. Requires human approval. The page must have been loaded with browse_url first.',
    inputSchema: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          description: 'Array of {selector, value} objects for each field to fill',
          items: {
            type: 'object',
            properties: {
              selector: { type: 'string', description: 'CSS selector of the input field' },
              value: { type: 'string', description: 'Value to type into the field' },
            },
            required: ['selector', 'value'],
          },
        },
        submit: { type: 'boolean', description: 'Submit the form after filling (default: false)' },
        submitSelector: { type: 'string', description: 'CSS selector of submit button (default: form submit button)' },
      },
      required: ['fields'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
    approvalPolicy: { requiredApprovals: 2, requiredRoles: ['security'] },
  },
];

// ============================================================================
// Browser Lifecycle
// ============================================================================

async function getPlaywright(): Promise<typeof import('playwright')> {
  if (!playwright) {
    try {
      playwright = await import('playwright');
    } catch (err: any) {
      throw new Error(
        'Playwright is not installed. Run: npm install playwright && npx playwright install chromium'
      );
    }
  }
  return playwright;
}

async function getBrowser(): Promise<import('playwright').Browser> {
  if (!browser || !browser.isConnected()) {
    const pw = await getPlaywright();
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
    browser = await pw.chromium.launch({
      headless: true,
      executablePath,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-extensions',
        // Stealth: hide automation indicators from bot detection
        '--disable-blink-features=AutomationControlled',
        '--disable-features=IsolateOrigins,site-per-process',
      ],
    });
    logger.info('Browser launched (headless Chromium)', { executablePath: executablePath || 'bundled' });
  }
  return browser;
}

// Realistic Chrome user agent to avoid bot detection on real estate / WAF-protected sites
const CHROME_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function getPage(): Promise<import('playwright').Page> {
  if (!page || page.isClosed()) {
    const b = await getBrowser();
    const context = await b.newContext({
      viewport: VIEWPORT,
      userAgent: CHROME_USER_AGENT,
      javaScriptEnabled: true,
      bypassCSP: false,
      locale: 'en-US',
      timezoneId: 'America/New_York',
      extraHTTPHeaders: {
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Sec-CH-UA': '"Chromium";v="131", "Google Chrome";v="131", "Not_A Brand";v="24"',
        'Sec-CH-UA-Mobile': '?0',
        'Sec-CH-UA-Platform': '"Linux"',
      },
    });
    page = await context.newPage();

    // Spoof navigator.webdriver to false (most common bot detection signal)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
    });

    // Block media, fonts, images for speed (keep stylesheets for layout)
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (['media', 'font', 'image'].includes(type)) {
        route.abort();
      } else {
        route.continue();
      }
    });
  }
  return page;
}

/**
 * Close the browser and release resources.
 * Called by the orchestrator after each task completes.
 */
export async function closeBrowser(): Promise<void> {
  if (page && !page.isClosed()) {
    try { await page.close(); } catch { /* ignore */ }
    page = null;
  }
  if (browser && browser.isConnected()) {
    try { await browser.close(); } catch { /* ignore */ }
    browser = null;
    logger.info('Browser closed');
  }
}

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeBrowserTool(
  toolName: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'browse_url':
        return await browseUrl(args);
      case 'screenshot_page':
        return await screenshotPage(args);
      case 'extract_data':
        return await extractData(args);
      case 'get_page_info':
        return await getPageInfo();
      case 'click_element':
        return await clickElement(args);
      case 'fill_form':
        return await fillForm(args);
      default:
        return { success: false, output: '', error: `Unknown browser tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.warn(`Browser tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: error.message };
  }
}

// ============================================================================
// Tool Implementations
// ============================================================================

async function browseUrl(args: Record<string, unknown>): Promise<ToolResult> {
  const url = String(args.url || '').trim();
  if (!url) {
    return { success: false, output: '', error: 'Missing required argument: url' };
  }

  // SSRF protection — validate URL before navigation
  const validation = await validateUrl(url);
  if (!validation.valid) {
    return { success: false, output: '', error: `BLOCKED: ${validation.error}` };
  }

  // Tier 1: Headless Chromium via Playwright
  let playwrightFailed = false;
  let playwrightError = '';

  try {
    const p = await getPage();

    await p.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: PAGE_LOAD_TIMEOUT,
    });

    // Wait for optional selector
    if (args.waitFor && typeof args.waitFor === 'string') {
      try {
        await p.waitForSelector(args.waitFor, { timeout: 10000 });
      } catch {
        // Selector not found within 10s, continue anyway
      }
    }

    // Give dynamic content time to render (SPAs, booking sites, etc.)
    await p.waitForTimeout(3000);

    // Extract text content
    const text = await p.innerText('body').catch(() => '');
    const title = await p.title().catch(() => '');
    const finalUrl = p.url();

    // Check if we got meaningful content (not a bot block or empty JS page)
    if (text.length > 200) {
      const output = [
        `URL: ${finalUrl}`,
        `Title: ${title}`,
        '',
        '--- Page Content ---',
        text,
      ].join('\n');

      return {
        success: true,
        output: truncateOutput(sanitizeOutput(output), MAX_NETWORK_OUTPUT_SIZE),
      };
    }

    // Short/empty text = probably blocked or JS challenge page — fall through
    playwrightFailed = true;
    playwrightError = `Playwright returned thin content (${text.length} chars) — likely bot-blocked`;
    logger.info('browse_url: Playwright returned thin content, trying Firecrawl fallback', {
      url, textLength: text.length, title,
    });
  } catch (error: any) {
    playwrightFailed = true;
    playwrightError = error.message;
    logger.info('browse_url: Playwright failed, trying Firecrawl fallback', {
      url, error: error.message,
    });
  }

  // Tier 2: Firecrawl fallback (proxy + stealth browser + JS rendering)
  if (isFirecrawlConfigured()) {
    const fcResult = await firecrawlScrape(url, {
      waitFor: 5000,
      onlyMainContent: true,
    });
    if (fcResult.success) {
      logger.info('browse_url: Firecrawl fallback succeeded', { url, contentLength: fcResult.content.length });
      const output = [
        `URL: ${url}`,
        `Title: ${fcResult.title || ''}`,
        '',
        '--- Page Content (via Firecrawl) ---',
        fcResult.content,
      ].join('\n');

      return {
        success: true,
        output: truncateOutput(sanitizeOutput(output), MAX_NETWORK_OUTPUT_SIZE),
      };
    }
    logger.warn('browse_url: Firecrawl fallback also failed', { url, error: fcResult.error });
  }

  // Both tiers failed
  return {
    success: false,
    output: '',
    error: `Failed to browse ${url}: ${playwrightError}. Site may have aggressive bot protection. Try web_search instead for this domain.`,
  };
}

async function screenshotPage(args: Record<string, unknown>): Promise<ToolResult> {
  if (!page || page.isClosed()) {
    return { success: false, output: '', error: 'No page loaded. Use browse_url first.' };
  }

  try {
    const buffer = await page.screenshot({
      type: 'jpeg',
      quality: 50,
      fullPage: !!args.fullPage,
    });

    // Limit screenshot size (~200KB max)
    const maxSize = 200 * 1024;
    if (buffer.length > maxSize) {
      return {
        success: false,
        output: '',
        error: `Screenshot too large (${Math.round(buffer.length / 1024)}KB). Try without fullPage option.`,
      };
    }

    const base64 = buffer.toString('base64');
    const currentUrl = page.url();
    const title = await page.title().catch(() => '');

    return {
      success: true,
      output: `Screenshot captured: ${currentUrl} (${title}) — ${Math.round(buffer.length / 1024)}KB JPEG, ${VIEWPORT.width}x${VIEWPORT.height}`,
      imageData: { mediaType: 'image/jpeg', data: base64 },
    };
  } catch (error: any) {
    return { success: false, output: '', error: `Screenshot failed: ${error.message}` };
  }
}

async function extractData(args: Record<string, unknown>): Promise<ToolResult> {
  if (!page || page.isClosed()) {
    return { success: false, output: '', error: 'No page loaded. Use browse_url first.' };
  }

  const selector = String(args.selector || '').trim();
  if (!selector) {
    return { success: false, output: '', error: 'Missing required argument: selector' };
  }

  const attribute = args.attribute ? String(args.attribute) : null;
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);

  try {
    const elements = await page.$$(selector);
    if (elements.length === 0) {
      return { success: true, output: `No elements found matching selector: ${selector}` };
    }

    const results: string[] = [];
    const count = Math.min(elements.length, limit);

    for (let i = 0; i < count; i++) {
      const el = elements[i];
      let value: string;

      if (attribute) {
        value = await el.getAttribute(attribute) || '(null)';
      } else {
        value = await el.innerText().catch(() => '(no text)');
      }

      results.push(`[${i + 1}] ${value.trim()}`);
    }

    const header = attribute
      ? `Extracted "${attribute}" from ${count} element(s) matching "${selector}":`
      : `Extracted text from ${count} element(s) matching "${selector}":`;

    const footer = elements.length > limit
      ? `\n\n[Showing ${limit} of ${elements.length} matches]`
      : '';

    return {
      success: true,
      output: truncateOutput(`${header}\n\n${results.join('\n')}${footer}`),
    };
  } catch (error: any) {
    return { success: false, output: '', error: `Extraction failed: ${error.message}` };
  }
}

async function getPageInfo(): Promise<ToolResult> {
  if (!page || page.isClosed()) {
    return { success: false, output: '', error: 'No page loaded. Use browse_url first.' };
  }

  try {
    const url = page.url();
    const title = await page.title().catch(() => '');

    // Extract all links
    const links = await page.$$eval('a[href]', (anchors) =>
      anchors.slice(0, 100).map((a) => ({
        text: (a.textContent || '').trim().slice(0, 80),
        href: a.getAttribute('href') || '',
      }))
    );

    const lines = [
      `URL: ${url}`,
      `Title: ${title}`,
      `Links: ${links.length} found`,
      '',
      '--- Links ---',
    ];

    for (const link of links) {
      const label = link.text || '(no text)';
      lines.push(`  ${label} → ${link.href}`);
    }

    return {
      success: true,
      output: truncateOutput(sanitizeOutput(lines.join('\n'))),
    };
  } catch (error: any) {
    return { success: false, output: '', error: `Failed to get page info: ${error.message}` };
  }
}

async function clickElement(args: Record<string, unknown>): Promise<ToolResult> {
  if (!page || page.isClosed()) {
    return { success: false, output: '', error: 'No page loaded. Use browse_url first.' };
  }

  const selector = args.selector ? String(args.selector).trim() : '';
  const text = args.text ? String(args.text).trim() : '';

  if (!selector && !text) {
    return { success: false, output: '', error: 'Provide either "selector" (CSS) or "text" (visible text) to identify the element.' };
  }

  try {
    if (text) {
      // Click by visible text
      const locator = page.getByText(text, { exact: false });
      await locator.first().click({ timeout: 10000 });
    } else {
      // Click by CSS selector
      await page.click(selector, { timeout: 10000 });
    }

    // Wait for navigation or network idle after click
    await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(1000);

    const newUrl = page.url();
    const newTitle = await page.title().catch(() => '');

    return {
      success: true,
      output: [
        `Clicked: ${text ? `text "${text}"` : `selector "${selector}"`}`,
        `Current URL: ${newUrl}`,
        `Current Title: ${newTitle}`,
      ].join('\n'),
    };
  } catch (error: any) {
    return {
      success: false,
      output: '',
      error: `Click failed: ${error.message}. Element may not exist or may not be visible.`,
    };
  }
}

async function fillForm(args: Record<string, unknown>): Promise<ToolResult> {
  if (!page || page.isClosed()) {
    return { success: false, output: '', error: 'No page loaded. Use browse_url first.' };
  }

  const fields = args.fields;
  if (!Array.isArray(fields) || fields.length === 0) {
    return { success: false, output: '', error: 'Missing required argument: fields (array of {selector, value})' };
  }

  if (fields.length > 20) {
    return { success: false, output: '', error: 'Maximum 20 fields per fill_form call' };
  }

  const results: string[] = [];

  try {
    for (const field of fields) {
      const sel = String(field.selector || '').trim();
      const val = String(field.value || '');

      if (!sel) {
        results.push(`Skipped: missing selector`);
        continue;
      }

      try {
        // Clear existing value and type new one
        await page.fill(sel, val, { timeout: 5000 });
        results.push(`Filled: ${sel} = "${val.slice(0, 50)}${val.length > 50 ? '...' : ''}"`);
      } catch (err: any) {
        results.push(`Failed: ${sel} — ${err.message}`);
      }
    }

    // Optional form submission
    if (args.submit) {
      try {
        if (args.submitSelector && typeof args.submitSelector === 'string') {
          await page.click(String(args.submitSelector), { timeout: 5000 });
        } else {
          // Try to find and click a submit button
          const submitBtn = await page.$('button[type="submit"], input[type="submit"]');
          if (submitBtn) {
            await submitBtn.click();
          } else {
            results.push('Warning: No submit button found. Form not submitted.');
          }
        }

        // Wait for navigation after submit
        await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
        await page.waitForTimeout(1000);
        results.push(`Submitted! Current URL: ${page.url()}`);
      } catch (err: any) {
        results.push(`Submit failed: ${err.message}`);
      }
    }

    return {
      success: true,
      output: results.join('\n'),
    };
  } catch (error: any) {
    return { success: false, output: '', error: `Form fill failed: ${error.message}` };
  }
}
