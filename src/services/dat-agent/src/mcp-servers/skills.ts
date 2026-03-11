// ============================================================================
// Built-in MCP Server: Skills (Compound Tools)
// High-level tools that chain existing low-level functions (braveSearch,
// firecrawlScrape, safeFetch) in deterministic code — no LLM calls.
//
// See docs/SKILL-WRAPPED-MCP.md for architecture decision and security analysis.
//
// Shared helpers (SkillTrace, sanitization, search/scrape, extraction) are in
// skillHelpers.ts to allow reuse by the dynamic skill engine (skillEngine.ts).
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult } from '../types';
import { truncateOutput, MAX_NETWORK_OUTPUT_SIZE, safeFetch } from '../lib/networkSecurity';
import { getMemoryStore, getMemoryUserKey } from './memory';
import { prisma } from '../lib/prisma';
import { DATFrameworkAgent } from '../services/datAgentIdentity';

// Re-export helpers used by skill implementations from shared module
import {
  SkillTrace,
  sanitizeSkillInput,
  doSearch,
  extractUrlsFromSearch,
  scrapeUrl,
  searchAndScrape,
  callEmailMcp,
  isRapidApiConfigured,
  searchApartmentsViaAPI,
  extractApartmentListings,
  extractProductListings,
  extractPrices,
  extractHotelListings,
  extractInsuranceListings,
  extractMerchantReputation,
  parseLocation,
  chunkText,
  formatTimeAgo,
  ORG_DID,
  type ApartmentListing,
  type ProductListing,
  type HotelListing,
  type InsuranceListing,
  type MerchantReputation,
} from './skillHelpers';

// ============================================================================
// Tool Definitions (33 compound skills: 13 Phase 1 + 5 Phase 2 + 4 Phase 2 full upgrades + 3 image/social + 3 productivity + 5 Phase 3 security/finance)
// ============================================================================

export const SKILLS_TOOLS: MCPToolDefinition[] = [
  // --- Tier 1: Core Personal Assistant ---
  {
    name: 'search_apartments',
    description: 'Search for apartments/rentals in a location. Returns formatted listings with price, bedrooms, address, and links. Internally searches the web and scrapes top results — much faster than manual web_search + browse_url iterations.',
    inputSchema: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'City, neighborhood, or ZIP code (e.g. "Dublin OH", "Austin TX 78701")' },
        maxRent: { type: 'number', description: 'Maximum monthly rent in dollars (e.g. 2000)' },
        bedrooms: { type: 'number', description: 'Number of bedrooms (e.g. 2)' },
        petFriendly: { type: 'boolean', description: 'Filter for pet-friendly apartments' },
      },
      required: ['location'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'search_flights',
    description: 'Search for flights between two cities. Returns formatted flight options with airline, price, times, duration, and stops. Internally searches flight aggregators and scrapes results.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Departure city or airport code (e.g. "Columbus OH" or "CMH")' },
        to: { type: 'string', description: 'Arrival city or airport code (e.g. "Denver CO" or "DEN")' },
        departDate: { type: 'string', description: 'Departure date (e.g. "2026-03-15" or "next Friday")' },
        returnDate: { type: 'string', description: 'Return date for round trip (omit for one-way)' },
        passengers: { type: 'number', description: 'Number of passengers (default: 1)' },
        maxPrice: { type: 'number', description: 'Maximum price per person in dollars' },
      },
      required: ['from', 'to', 'departDate'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'search_products',
    description: 'Search for products and compare prices across stores. Returns formatted product listings with name, price, store, rating, and URL.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Product search query (e.g. "Sony WH-1000XM5 headphones")' },
        maxPrice: { type: 'number', description: 'Maximum price in dollars' },
        sortBy: { type: 'string', description: 'Sort by: "price" or "rating" (default: price)' },
      },
      required: ['query'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'send_formatted_email',
    description: 'Send an email via the connected email provider (Microsoft Outlook, Gmail, or IMAP). Requires human approval before sending.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address' },
        subject: { type: 'string', description: 'Email subject line' },
        body: { type: 'string', description: 'Email body text' },
        cc: { type: 'string', description: 'CC recipient email address (optional)' },
        provider: { type: 'string', description: 'Email provider: "microsoft", "google", or "imap". Defaults to "microsoft" (Outlook). Only specify if user explicitly requests a different provider.' },
      },
      required: ['to', 'subject', 'body'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
    approvalPolicy: { requiredApprovals: 2, requiredRoles: ['manager'] },
  },

  // --- Tier 2: High Value ---
  {
    name: 'search_restaurants',
    description: 'Search for restaurants in a location with optional cuisine and price filters. Returns formatted listings with name, rating, price range, address, and cuisine type.',
    inputSchema: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'City or neighborhood (e.g. "Downtown Austin TX")' },
        cuisine: { type: 'string', description: 'Cuisine type (e.g. "Italian", "Sushi", "Mexican")' },
        priceRange: { type: 'string', description: 'Price range: "$", "$$", "$$$", or "$$$$"' },
      },
      required: ['location'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'schedule_event',
    description: 'Create a calendar event via the connected email/calendar provider. Requires human approval before creating.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Event title' },
        startTime: { type: 'string', description: 'Start time in ISO 8601 format (e.g. "2026-03-15T10:00:00-05:00")' },
        endTime: { type: 'string', description: 'End time in ISO 8601 format (optional, defaults to 1 hour after start)' },
        location: { type: 'string', description: 'Event location (optional)' },
        description: { type: 'string', description: 'Event description (optional)' },
        attendees: { type: 'string', description: 'Comma-separated attendee email addresses (optional)' },
        provider: { type: 'string', description: 'Calendar provider: "microsoft" or "google" (auto-detected if omitted)' },
      },
      required: ['title', 'startTime'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
    approvalPolicy: { requiredApprovals: 1 },
  },
  {
    name: 'summarize_webpage',
    description: 'Fetch a webpage and extract its main text content. Returns clean extracted text (no HTML). Does NOT summarize — returns the full text for the agent to process. Uses Firecrawl fallback for JS-rendered or bot-protected pages.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to fetch (must be https://)' },
        maxLength: { type: 'number', description: 'Maximum characters to return (default: 10000)' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'track_price',
    description: 'Look up current prices for a product or service. Searches the web and extracts price information from results.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Product or service to price check (e.g. "iPhone 16 Pro 256GB")' },
        url: { type: 'string', description: 'Specific URL to check price on (optional, must be https://)' },
      },
      required: ['query'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'get_weather',
    description: 'Get current weather conditions for any city. Returns temperature (°F), feels-like temperature, humidity, and wind speed. Uses the free Open-Meteo API (no API key needed). Handles "city state" format (e.g. "Columbus Ohio") by automatically cleaning the input.',
    inputSchema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: 'City name, optionally with state (e.g. "Austin", "Columbus Ohio", "Denver CO")' },
      },
      required: ['city'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },

  {
    name: 'analyze_stocks',
    description: 'Analyze one or more stock tickers. Returns current price, daily change, 52-week range, market cap, P/E ratio, and volume for each ticker. Accepts standard tickers (AAPL) or exchange-prefixed (NASDAQ:AAPL). Uses TradingView data API for real-time quotes.',
    inputSchema: {
      type: 'object',
      properties: {
        tickers: {
          type: 'string',
          description: 'Comma-separated stock tickers (e.g. "AAPL,NVDA,TSLA" or "NASDAQ:AAPL,NYSE:GS")',
        },
      },
      required: ['tickers'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },

  {
    name: 'analyze_chart',
    description: 'Get technical analysis signals for a stock ticker. Returns Buy/Sell/Neutral recommendations from moving averages and oscillators. Use when asked to analyze a chart, check if a stock is bullish or bearish, weak or strong, or get TA signals.',
    inputSchema: {
      type: 'object',
      properties: {
        ticker: {
          type: 'string',
          description: 'Stock ticker symbol (e.g. "AAPL" or "NASDAQ:AAPL")',
        },
        interval: {
          type: 'string',
          description: 'Timeframe for analysis: "1m","5m","15m","30m","1h","2h","4h","1d","1W","1M". Default "1d" (daily).',
        },
      },
      required: ['ticker'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },

  // --- Tier 3: Power User ---
  {
    name: 'compare_options',
    description: 'Compare multiple items side-by-side by researching each one. Returns a comparison table with key data points for each item.',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of items to compare (2-5 items, e.g. ["MacBook Air M3", "Dell XPS 15", "ThinkPad X1 Carbon"])',
        },
        criteria: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific criteria to compare (e.g. ["price", "weight", "battery life"]). If omitted, extracts common attributes.',
        },
      },
      required: ['items'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'research_topic',
    description: 'Research a topic by searching the web and scraping top results. Returns a compiled research bundle with source attributions.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Topic to research (e.g. "best neighborhoods in Austin TX for families")' },
        maxSources: { type: 'number', description: 'Maximum sources to scrape (default: 3, max: 5)' },
      },
      required: ['topic'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'check_inbox',
    description: 'Check email inbox via the connected email provider. Returns a formatted list of recent messages with sender, subject, date, and preview.',
    inputSchema: {
      type: 'object',
      properties: {
        unreadOnly: { type: 'boolean', description: 'Only show unread messages (default: true)' },
        from: { type: 'string', description: 'Filter by sender email or domain' },
        subject: { type: 'string', description: 'Filter by subject containing text' },
        maxCount: { type: 'number', description: 'Maximum messages to return (default: 10)' },
        provider: { type: 'string', description: 'Email provider: "microsoft", "google", or "imap". Defaults to "microsoft" (Outlook). Only specify if user explicitly requests a different provider.' },
      },
      required: [],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },

  // --- Phase 2: Document Oracle, Persona Writer, Meeting Prep, Event Concierge ---
  {
    name: 'ingest_document',
    description: 'Fetch a webpage or document and store its content into long-term memory in chunks. Use this to "read" and remember documents for later recall (e.g. lease agreements, articles, reports). Internally scrapes the URL, splits into chunks, and stores each chunk with semantic embeddings.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL of the document/page to ingest (must be https://)' },
        tags: { type: 'string', description: 'Comma-separated tags for retrieval (e.g. "lease,apartment,contract")' },
        category: { type: 'string', description: 'Memory category: "document", "email", "web", "general" (default: "document")' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'query_documents',
    description: 'Search across previously ingested documents in long-term memory using semantic similarity. Returns the most relevant passages with source attribution. Use after ingest_document to ask questions about stored content (e.g. "What does my lease say about cancellation?").',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural language search query (e.g. "cancellation policy" or "monthly rent increase terms")' },
        limit: { type: 'number', description: 'Maximum results to return (default: 5, max: 20)' },
        category: { type: 'string', description: 'Filter by category (e.g. "document") — omit to search all memories' },
      },
      required: ['query'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'draft_message',
    description: 'Gather writing context to help draft a message in the user\'s voice. Fetches writing style samples from memory and recent sent emails, compiles a style profile. The orchestrator then uses this context to draft the actual message. This is a DATA GATHERING tool — it returns context, not the draft itself.',
    inputSchema: {
      type: 'object',
      properties: {
        purpose: { type: 'string', description: 'What the message should accomplish (e.g. "decline meeting request", "follow up on job application", "thank someone for dinner")' },
        recipient: { type: 'string', description: 'Recipient name or email for context (optional)' },
        tone: { type: 'string', description: 'Desired tone: "professional", "casual", "friendly", "formal" (default: "professional")' },
        provider: { type: 'string', description: 'Email provider for fetching sent messages: "microsoft", "google", or "imap" (auto-detected if omitted)' },
      },
      required: ['purpose'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'prepare_meeting_summary',
    description: 'Gather meeting data for summarization. Fetches calendar events for a given date and optionally scrapes a meeting notes/transcript URL. Returns structured meeting data (title, attendees, agenda, notes) for the orchestrator to summarize and extract action items. This is a DATA GATHERING tool.',
    inputSchema: {
      type: 'object',
      properties: {
        meetingUrl: { type: 'string', description: 'URL of meeting notes, transcript, or recording page (optional, must be https://)' },
        date: { type: 'string', description: 'Date to search calendar for meetings (ISO 8601, e.g. "2026-02-23"). Defaults to today' },
        provider: { type: 'string', description: 'Calendar provider: "microsoft" or "google" (auto-detected if omitted)' },
      },
      required: [],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'organize_event',
    description: 'Coordinate a multi-party event end-to-end: search for venues, check calendar conflicts, create calendar event with invites, and send custom invitation emails. Requires human approval before creating events and sending emails.',
    inputSchema: {
      type: 'object',
      properties: {
        eventType: { type: 'string', description: 'Type of event: "dinner", "meeting", "party", "gathering" (affects venue search)' },
        date: { type: 'string', description: 'Event date (ISO 8601, e.g. "2026-03-01")' },
        startTime: { type: 'string', description: 'Start time (e.g. "19:00" or "7:00 PM"). Defaults to "18:00"' },
        duration: { type: 'number', description: 'Duration in hours (default: 2)' },
        attendees: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of attendee email addresses',
        },
        location: { type: 'string', description: 'City or area for venue search (e.g. "Downtown Columbus OH")' },
        cuisine: { type: 'string', description: 'Cuisine preference for dinner events (e.g. "Italian", "Sushi")' },
        budget: { type: 'string', description: 'Budget per person (e.g. "$50", "$$")' },
        notes: { type: 'string', description: 'Additional details to include in invitations' },
        provider: { type: 'string', description: 'Calendar/email provider: "microsoft" or "google" (auto-detected if omitted)' },
      },
      required: ['eventType', 'date', 'attendees'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
    approvalPolicy: { requiredApprovals: 2, requiredRoles: ['manager'] },
  },
  // --- Phase 2 Full Upgrades (4 skills upgrading partial Phase 1 domains) ---
  {
    name: 'search_hotels',
    description: 'Search for hotel accommodations with structured extraction. Returns hotel name, price per night, star rating, amenities, and booking URL. Filters by max price. Use for travel planning alongside search_flights.',
    inputSchema: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'City, area, or landmark (e.g. "Dublin OH", "near Times Square NYC")' },
        checkIn: { type: 'string', description: 'Check-in date (e.g. "2026-03-15" or "next Friday")' },
        checkOut: { type: 'string', description: 'Check-out date (e.g. "2026-03-17")' },
        guests: { type: 'number', description: 'Number of guests (default: 2)' },
        maxPrice: { type: 'number', description: 'Maximum price per night in dollars' },
        amenities: { type: 'string', description: 'Desired amenities (e.g. "pool, wifi, breakfast, parking")' },
      },
      required: ['location', 'checkIn', 'checkOut'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'find_free_slots',
    description: 'Analyze your calendar and find available time slots. Returns a list of free windows for a given date or date range, filtered by minimum duration and time-of-day preference. Use before schedule_event to find when you are available.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Date or date range: "2026-03-15" for single day, or "2026-03-15 to 2026-03-21" for a range' },
        duration: { type: 'number', description: 'Minimum slot duration in minutes (default: 60)' },
        preference: { type: 'string', description: 'Time preference: "morning" (8-12), "afternoon" (12-17), or "evening" (17-21). Omit to show all' },
        provider: { type: 'string', description: 'Calendar provider: "microsoft" or "google" (auto-detected if omitted)' },
      },
      required: ['date'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'triage_inbox',
    description: 'Analyze your email inbox and categorize messages by urgency. Returns a prioritized triage report: action required, active conversations, informational, and promotional. Uses deterministic keyword rules for urgency scoring — no messages are modified.',
    inputSchema: {
      type: 'object',
      properties: {
        maxCount: { type: 'number', description: 'Maximum messages to analyze (default: 20, max: 50)' },
        provider: { type: 'string', description: 'Email provider: "microsoft", "google", or "imap". Defaults to "microsoft" (Outlook). Only specify if user explicitly requests a different provider.' },
      },
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'plan_meals',
    description: 'Generate a weekly meal plan with shopping list based on dietary preferences, protein choices, number of people, budget, and daily protein target. Returns a structured plan with breakfast/lunch/dinner for each day showing protein grams per meal, daily protein totals, and an itemized grocery list with estimated costs. Supports Indian, Asian, Mexican, and American cuisines. Supports mixed households (veg + non-veg adults, kids, infants). The agent can then email this to the user.',
    inputSchema: {
      type: 'object',
      properties: {
        adults: { type: 'number', description: 'Total number of adults (default: 2). Use vegAdults/nonVegAdults for mixed households' },
        vegAdults: { type: 'number', description: 'Number of vegetarian adults (default: 0). When set, creates separate veg meals for these adults' },
        nonVegAdults: { type: 'number', description: 'Number of non-vegetarian adults (default: 0). When set, creates non-veg meals for these adults' },
        kids: { type: 'number', description: 'Number of kids (ages 4-12) to plan for (default: 0). Kids get ~60% of adult portions and age-appropriate protein targets' },
        infants: { type: 'number', description: 'Number of infants (ages 0-2) to plan for (default: 0). Infants get soft/mashed foods, no spice, ~20% of adult portions' },
        people: { type: 'number', description: 'Total number of people (fallback if adults/kids not specified, default: 2)' },
        days: { type: 'number', description: 'Number of days to plan (default: 7)' },
        proteins: { type: 'string', description: 'Comma-separated protein preferences (e.g. "chicken, fish, tofu", "veg, chicken")' },
        budget: { type: 'number', description: 'Weekly grocery budget in dollars (e.g. 100)' },
        dietary: { type: 'string', description: 'Dietary restrictions or preferences (e.g. "gluten-free", "low-carb", "no dairy")' },
        cuisine: { type: 'string', description: 'Preferred cuisine style (e.g. "Mediterranean", "Asian", "American", "Indian")' },
        dailyProtein: { type: 'number', description: 'Daily protein target in grams per adult (e.g. 100, 150, 200). Kid/infant targets are automatically calculated. If not specified, no protein tracking.' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'watch_price',
    description: 'Set up a persistent price watch monitor for a product. Creates a background job that periodically checks a product page for changes and sends a Telegram alert when the page content changes (indicating potential price updates). Uses the existing monitoring infrastructure.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Product name to watch (e.g. "AirPods Pro 2", "Sony WH-1000XM5")' },
        targetPrice: { type: 'number', description: 'Target price — included in alert message for reference (monitoring detects any page change)' },
        url: { type: 'string', description: 'Specific product URL to monitor. If omitted, auto-discovers from web search' },
        intervalMinutes: { type: 'number', description: 'Check interval in minutes (default: 360 = every 6 hours, min: 60, max: 1440)' },
        maxAlerts: { type: 'number', description: 'Stop alerting after this many consecutive alerts (default: 5, prevents spam)' },
      },
      required: ['query'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  // --- Image Generation ---
  {
    name: 'generate_image',
    description: 'Generate an image using DALL-E 3. Returns an image URL that can be shared directly. Supports different sizes, styles, and quality levels. The revised prompt from DALL-E is included in the output.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Description of the image to generate (e.g. "a watercolor painting of a sunset over mountains")' },
        size: { type: 'string', description: 'Image size: "1024x1024" (square, default), "1024x1792" (portrait), "1792x1024" (landscape)' },
        style: { type: 'string', description: 'Image style: "vivid" (default, hyper-real and dramatic) or "natural" (more natural, less hyper-real)' },
        quality: { type: 'string', description: 'Image quality: "standard" (default, faster) or "hd" (finer details, slower)' },
      },
      required: ['prompt'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  // --- Social Media ---
  {
    name: 'draft_social_post',
    description: 'Draft a social media post for a specific platform with trending context. Searches the web for current context on the topic, then formats a platform-appropriate draft with character limits, hashtags, and posting tips. The orchestrator LLM can then refine the draft before presenting to the user.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Topic or theme for the post (e.g. "AI safety regulations", "remote work tips")' },
        platform: { type: 'string', description: 'Target platform: "twitter" (280 chars), "linkedin" (3000 chars), or "instagram" (2200 chars). Default: "twitter"' },
        tone: { type: 'string', description: 'Writing tone: "professional", "casual", or "witty". Default: "professional"' },
        includeHashtags: { type: 'boolean', description: 'Include hashtag suggestions (default: true)' },
      },
      required: ['topic'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'analyze_social_trend',
    description: 'Analyze a social media or news trend by searching the web for recent coverage, extracting key themes, sentiment direction, and suggesting content angles. Useful for understanding what people are saying about a topic before drafting posts or making decisions.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Topic to analyze (e.g. "electric vehicles 2026", "remote work policy")' },
        platform: { type: 'string', description: 'Focus on a specific platform context: "twitter", "linkedin", "reddit", or omit for general web' },
      },
      required: ['topic'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },

  // --- Personal Productivity ---
  {
    name: 'track_expense',
    description: 'Track an expense by storing it in agent memory with structured metadata. Recalls recent expenses in the same category to show a running total. Useful for personal finance tracking without external APIs.',
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number', description: 'Expense amount in USD (e.g. 45.50)' },
        category: { type: 'string', description: 'Expense category (e.g. "groceries", "dining", "transport", "utilities")' },
        description: { type: 'string', description: 'Brief description of the expense (e.g. "Trader Joe weekly groceries")' },
        date: { type: 'string', description: 'Date of expense in YYYY-MM-DD format. Defaults to today.' },
      },
      required: ['amount', 'category', 'description'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'create_todo',
    description: 'Create a to-do item by storing it in agent memory with priority and optional due date. Checks for similar existing to-dos to avoid duplicates. Returns a summary of open to-dos by priority.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Description of the task to do (e.g. "Review PR #42 for auth refactor")' },
        priority: { type: 'string', description: 'Priority level: "high", "medium", or "low". Defaults to "medium".' },
        dueDate: { type: 'string', description: 'Optional due date in YYYY-MM-DD format' },
        tags: { type: 'string', description: 'Optional comma-separated tags (e.g. "work,engineering,urgent")' },
      },
      required: ['task'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'summarize_contacts',
    description: 'Summarize recent contacts by searching email correspondence and agent memory. Returns a list of contacts with last interaction date, email, and frequency. Useful for networking and relationship management.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional filter to search contacts (e.g. "engineering team", "investors")' },
        source: { type: 'string', description: 'Where to search: "email" (recent correspondence), "memory" (stored contacts), or "both" (default)' },
      },
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },

  // --- Phase 3: Security & Finance ---
  {
    name: 'privacy_audit',
    description: 'Check if an email address or domain has been involved in data breaches. Queries HaveIBeenPwned API and searches the web for exposure reports. Returns a risk assessment with breach details, compromised data types, and recommendations.',
    inputSchema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Email address to check for breaches (e.g. "user@example.com")' },
        domain: { type: 'string', description: 'Domain to check for exposure (e.g. "example.com"). Optional — enhances the audit with domain-level breach data.' },
        checkType: { type: 'string', description: 'Type of check: "breaches" (email breaches only), "exposure" (web exposure search only), or "both" (default). Use "breaches" for quick checks, "both" for comprehensive audit.' },
      },
      required: ['email'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'security_scan',
    description: 'Scan DAT platform services or custom URLs for health status and basic security posture. In platform mode, checks all 19 internal services for health, response time, and availability. In custom mode, checks external URLs for security headers (HSTS, CSP, X-Frame-Options) and response characteristics.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Scan target: "platform" (all 19 DAT services, default) or "custom" (user-provided URLs)' },
        customUrls: { type: 'string', description: 'Comma-separated URLs to scan when target is "custom" (e.g. "https://example.com,https://api.example.com")' },
      },
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'OPEN',
  },
  {
    name: 'check_insurance',
    description: 'Research insurance options by searching the web for quotes, coverage details, and provider comparisons. Returns a formatted comparison table with estimated costs, coverage levels, and ratings. Covers auto, home, health, life, and renters insurance.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Insurance type: "auto", "home", "health", "life", or "renters"' },
        zipCode: { type: 'string', description: 'ZIP code for location-specific quotes (e.g. "43017")' },
        details: { type: 'string', description: 'Additional details for more accurate results (e.g. "age 35, $500 deductible, full coverage")' },
      },
      required: ['type', 'zipCode'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'optimize_budget',
    description: 'Analyze spending from tracked expenses stored in agent memory. Aggregates expenses by category, compares against national spending benchmarks from the web, and provides optimization suggestions. Requires prior use of track_expense to have data.',
    inputSchema: {
      type: 'object',
      properties: {
        period: { type: 'string', description: 'Analysis period: "week", "month" (default), or "quarter"' },
        focus: { type: 'string', description: 'Optional category to analyze in depth (e.g. "dining", "transport", "groceries")' },
      },
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'verify_transaction',
    description: 'Verify a transaction by researching the merchant for legitimacy. Searches for reviews, BBB ratings, scam reports, and complaints. Returns a risk assessment with evidence. Useful for checking unfamiliar charges or suspicious merchants.',
    inputSchema: {
      type: 'object',
      properties: {
        merchant: { type: 'string', description: 'Merchant name to verify (e.g. "TechGadgets LLC", "XYZ Corp")' },
        amount: { type: 'number', description: 'Transaction amount in USD for context (e.g. 499.99)' },
        date: { type: 'string', description: 'Transaction date in YYYY-MM-DD format (optional)' },
        description: { type: 'string', description: 'Transaction description from bank statement (optional, helps with identification)' },
      },
      required: ['merchant', 'amount'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeSkillsTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'search_apartments':
        return await searchApartments(args);
      case 'search_flights':
        return await searchFlights(args);
      case 'search_products':
        return await searchProducts(args);
      case 'send_formatted_email':
        return await sendFormattedEmail(args);
      case 'search_restaurants':
        return await searchRestaurants(args);
      case 'schedule_event':
        return await scheduleEvent(args);
      case 'summarize_webpage':
        return await summarizeWebpage(args);
      case 'track_price':
        return await trackPrice(args);
      case 'get_weather':
        return await getWeather(args);
      case 'analyze_stocks':
        return await analyzeStocks(args);
      case 'analyze_chart':
        return await analyzeChart(args);
      case 'compare_options':
        return await compareOptions(args);
      case 'research_topic':
        return await researchTopic(args);
      case 'check_inbox':
        return await checkInbox(args);
      // Phase 2 skills
      case 'ingest_document':
        return await ingestDocument(args);
      case 'query_documents':
        return await queryDocuments(args);
      case 'draft_message':
        return await draftMessage(args);
      case 'prepare_meeting_summary':
        return await prepareMeetingSummary(args);
      case 'organize_event':
        return await organizeEvent(args);
      // Phase 2 full upgrades
      case 'search_hotels':
        return await searchHotels(args);
      case 'find_free_slots':
        return await findFreeSlots(args);
      case 'triage_inbox':
        return await triageInbox(args);
      case 'watch_price':
        return await watchPrice(args);
      case 'plan_meals':
        return await planMeals(args);
      // Image generation + social media skills
      case 'generate_image':
        return await generateImage(args);
      case 'draft_social_post':
        return await draftSocialPost(args);
      case 'analyze_social_trend':
        return await analyzeSocialTrend(args);
      // Personal productivity skills
      case 'track_expense':
        return await trackExpense(args);
      case 'create_todo':
        return await createTodo(args);
      case 'summarize_contacts':
        return await summarizeContacts(args);
      // Phase 3 skills (security & finance)
      case 'privacy_audit':
        return await privacyAudit(args);
      case 'security_scan':
        return await securityScan(args);
      case 'check_insurance':
        return await checkInsurance(args);
      case 'optimize_budget':
        return await optimizeBudget(args);
      case 'verify_transaction':
        return await verifyTransaction(args);
      default:
        return { success: false, output: '', error: `Unknown skill: ${toolName}` };
    }
  } catch (error: any) {
    logger.error(`Skill execution error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: `Skill error: ${error.message}` };
  }
}

// ============================================================================
// Shared Helpers
// ============================================================================

// ============================================================================
// Structured API Helpers — RapidAPI Zillow
// Provides reliable apartment data without web scraping.
// Falls back gracefully when RAPIDAPI_KEY is not configured.
// ============================================================================

// Helpers (isRapidApiConfigured, searchApartmentsViaAPI, doSearch, extractUrlsFromSearch,
// scrapeUrl, searchAndScrape, callEmailMcp) are now in skillHelpers.ts

// ============================================================================
// Skill Implementations
// ============================================================================

// --- Tier 1: Core Personal Assistant ---

async function searchApartments(args: Record<string, unknown>): Promise<ToolResult> {
  const location = sanitizeSkillInput(String(args.location || ''));
  if (!location) {
    return { success: false, output: '', error: 'Missing required argument: location' };
  }

  const maxRent = args.maxRent ? Number(args.maxRent) : undefined;
  const bedrooms = args.bedrooms ? Number(args.bedrooms) : undefined;
  const petFriendly = args.petFriendly === true;

  const trace = new SkillTrace('search_apartments');
  const loc = parseLocation(location);
  let listings: ApartmentListing[] = [];
  let dataSource = '';

  // === Strategy 1: Structured API (Zumper via RapidAPI) ===
  // Rental-focused, structured data — no scraping, no IP blocks
  if (isRapidApiConfigured()) {
    listings = await searchApartmentsViaAPI(location, trace, maxRent, bedrooms, loc);
    if (listings.length > 0) {
      dataSource = 'Zumper API';
    }
  }

  // === Strategy 2: Fallback to web search + scrape + snippet extraction ===
  // Used when API is not configured or returns no results.
  // Key insight: search SNIPPETS often contain prices/addresses even when
  // scraping fails (datacenter IPs blocked by Zillow/Apartments.com).
  if (listings.length === 0) {
    const queryParts = ['apartments for rent in', location];
    if (bedrooms) queryParts.push(`${bedrooms} bedroom`);
    if (maxRent) queryParts.push(`under $${maxRent}`);
    if (petFriendly) queryParts.push('pet friendly');
    const query = queryParts.join(' ');

    // Do multiple targeted searches for better coverage
    const queries = [
      query,
      `best apartments ${location} ${maxRent ? 'rent $' + maxRent : ''} washer dryer reviews`,
      `${location} apartment complexes amenities in-unit laundry rent prices`,
    ];

    const allResults: Array<{ url: string; content: string }> = [];

    for (const q of queries) {
      // Get raw search output (includes snippets with prices, names, addresses)
      const searchResult = await doSearch(q, 8);
      if (searchResult.success && searchResult.output) {
        trace.add(`search("${q.slice(0, 60)}")`, `${extractUrlsFromSearch(searchResult.output).length} results`, 0);
        // Include search snippets as a data source — they often have prices
        allResults.push({ url: 'search_snippets', content: searchResult.output });

        // Also try scraping top 2 URLs from first query only
        if (q === query) {
          const urls = extractUrlsFromSearch(searchResult.output).slice(0, 3);
          const scrapes = await Promise.allSettled(
            urls.map(async (url) => {
              const start = Date.now();
              const result = await scrapeUrl(url);
              const domain = new URL(url).hostname;
              trace.add(`scrape(${domain})`, result.success ? `${(result.content.length / 1024).toFixed(1)}KB` : `FAILED`, Date.now() - start);
              return { url, ...result };
            })
          );
          for (const r of scrapes) {
            if (r.status === 'fulfilled' && r.value.success && r.value.content.length > 200) {
              allResults.push({ url: r.value.url, content: r.value.content });
            }
          }
        }
      }
    }

    if (allResults.length === 0) {
      return {
        success: true,
        output: trace.format() + `No apartment listings found for "${location}". Try broadening your search criteria.`,
      };
    }

    const extractStart = Date.now();
    listings = extractApartmentListings(allResults, maxRent, bedrooms, loc);
    trace.add(
      'extract_listings',
      `${listings.length} listings from ${allResults.length} sources (${allResults.filter(r => r.url !== 'search_snippets').length} scraped, ${allResults.filter(r => r.url === 'search_snippets').length} snippet sets)`,
      Date.now() - extractStart,
    );
    dataSource = 'web search';
  }

  // Format output
  let output = '';
  if (listings.length > 0) {
    const locationLabel = `${loc.city}${loc.state ? ', ' + loc.state : ''}`;
    output += `## Apartment Search Results — ${locationLabel}\n`;
    output += `Found **${listings.length}** listing${listings.length === 1 ? '' : 's'}`;
    if (maxRent) output += ` under **$${maxRent}/mo**`;
    output += ` (via ${dataSource})\n\n`;

    // Summary table for quick comparison
    if (listings.length >= 2) {
      output += '| # | Price/mo | Beds | Sqft | Address |\n';
      output += '|---|---------|------|------|---------|\n';
      for (let i = 0; i < listings.length; i++) {
        const l = listings[i];
        output += `| ${i + 1} | $${l.price} | ${l.beds || '—'} | ${l.sqft || '—'} | ${l.address || '—'} |\n`;
      }
      output += '\n';
    }

    // Detailed listings
    output += '### Detailed Listings\n\n';
    output += listings.map((l, i) => {
      let line = `**${i + 1}. $${l.price}/mo**`;
      if (l.beds) line += ` — ${l.beds}`;
      if (l.address) line += ` at ${l.address}`;
      if (l.sqft) line += ` (${l.sqft} sqft)`;
      if (l.sqft && l.price) {
        const sqftNum = parseInt(String(l.sqft).replace(/[^0-9]/g, ''));
        if (sqftNum > 0) line += ` — $${(l.price / sqftNum).toFixed(2)}/sqft`;
      }
      line += `\n   🔗 ${l.url}`;
      if (l.details) line += `\n   ${l.details}`;
      return line;
    }).join('\n\n');

    // Price analysis
    const prices = listings.map(l => l.price);
    const avgPrice = Math.round(prices.reduce((a, b) => a + b, 0) / prices.length);
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);
    output += `\n\n### Price Summary\n`;
    output += `- **Range:** $${minPrice} — $${maxPrice}/mo\n`;
    output += `- **Average:** $${avgPrice}/mo\n`;
    if (listings.length >= 3) {
      output += `- **Best value:** Listing #${prices.indexOf(minPrice) + 1} at $${minPrice}/mo\n`;
    }

    // Tips
    output += `\n### Tips\n`;
    output += `- Always verify listings directly — prices and availability change daily\n`;
    output += `- Ask about move-in specials (many complexes offer 1 month free on 12-mo leases)\n`;
    output += `- Check commute times to work/school before committing\n`;
  } else {
    output += `## Apartment Search — No Results\n`;
    output += `Searched for apartments in ${location} via ${dataSource || 'all sources'} but could not find structured listings.\n`;
    output += '**Suggestions:** Try a different city/state spelling, broaden your price range, or reduce bedroom requirements.\n';
  }

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

async function searchFlights(args: Record<string, unknown>): Promise<ToolResult> {
  const from = sanitizeSkillInput(String(args.from || ''));
  const to = sanitizeSkillInput(String(args.to || ''));
  const departDate = sanitizeSkillInput(String(args.departDate || ''));

  if (!from || !to || !departDate) {
    return { success: false, output: '', error: 'Missing required arguments: from, to, departDate' };
  }

  const returnDate = args.returnDate ? sanitizeSkillInput(String(args.returnDate)) : '';
  const maxPrice = args.maxPrice ? Number(args.maxPrice) : undefined;

  const trace = new SkillTrace('search_flights');

  // Build search query
  const queryParts = [`flights from ${from} to ${to}`, departDate];
  if (returnDate) queryParts.push(`return ${returnDate}`);
  if (maxPrice) queryParts.push(`under $${maxPrice}`);
  const query = queryParts.join(' ');

  // Search and scrape flight aggregators
  const results = await searchAndScrape(query, trace, 8, 3);

  if (results.length === 0) {
    return {
      success: true,
      output: trace.format() + `No flight information found for ${from} to ${to} on ${departDate}. Try different dates or check airline websites directly.`,
    };
  }

  // Format flight results with structured header and source content
  let output = `## Flight Search Results\n`;
  output += `**Route:** ${from} → ${to}\n`;
  output += `**Depart:** ${departDate}`;
  if (returnDate) output += ` | **Return:** ${returnDate}`;
  output += '\n\n';

  output += `Found data from **${results.length}** source${results.length === 1 ? '' : 's'}:\n\n`;

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const domain = new URL(r.url).hostname;
    output += `### Source ${i + 1}: ${domain}\n`;
    output += `🔗 ${r.url}\n\n`;
    output += r.content.slice(0, 3000) + '\n\n';
  }

  // Travel tips
  output += `### Booking Tips\n`;
  output += `- **Cheapest days:** Tuesdays and Wednesdays typically have the lowest fares\n`;
  output += `- **Timing:** Book domestic flights 1-3 months ahead, international 2-8 months ahead\n`;
  output += `- **Price alerts:** Set alerts on Google Flights or Kayak to track price drops\n`;
  output += `- **Flexibility:** ±3 days on travel dates can save 20-40%\n`;

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

async function searchProducts(args: Record<string, unknown>): Promise<ToolResult> {
  const query = sanitizeSkillInput(String(args.query || ''));
  if (!query) {
    return { success: false, output: '', error: 'Missing required argument: query' };
  }

  const maxPrice = args.maxPrice ? Number(args.maxPrice) : undefined;
  const sortBy = String(args.sortBy || 'price');

  const trace = new SkillTrace('search_products');

  // Build search query
  const searchQuery = maxPrice
    ? `${query} buy under $${maxPrice} price comparison`
    : `${query} buy price comparison`;

  const results = await searchAndScrape(searchQuery, trace, 8, 4);

  if (results.length === 0) {
    return {
      success: true,
      output: trace.format() + `No product listings found for "${query}". Try a more specific search.`,
    };
  }

  // Extract price data with query relevance filtering
  const extractStart = Date.now();
  const queryKeywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  const products = extractProductListings(results, maxPrice, queryKeywords);
  trace.add(
    'extract_products',
    `${products.length} products from ${results.length} pages`,
    Date.now() - extractStart,
  );

  let output = `## Product Search: "${query}"\n`;
  if (maxPrice) output += `Budget: under **$${maxPrice}**\n`;
  output += `Sorted by: **${sortBy || 'price'}**\n\n`;

  if (products.length > 0) {
    // Sort
    if (sortBy === 'rating') {
      products.sort((a, b) => (b.rating || 0) - (a.rating || 0));
    } else {
      products.sort((a, b) => a.price - b.price);
    }

    // Quick comparison table
    if (products.length >= 2) {
      output += '| # | Price | Rating | Product | Store |\n';
      output += '|---|-------|--------|---------|-------|\n';
      for (let i = 0; i < Math.min(products.length, 10); i++) {
        const p = products[i];
        output += `| ${i + 1} | $${p.price.toFixed(2)} | ${p.rating ? '★' + p.rating : '—'} | ${(p.name || '—').slice(0, 50)} | ${p.store || '—'} |\n`;
      }
      output += '\n';
    }

    // Detailed listings
    output += '### Detailed Results\n\n';
    output += products.map((p, i) => {
      let line = `**${i + 1}. $${p.price.toFixed(2)}**`;
      if (p.name) line += ` — ${p.name}`;
      if (p.store) line += ` (${p.store})`;
      if (p.rating) line += ` ★${p.rating}`;
      line += `\n   🔗 ${p.url}`;
      return line;
    }).join('\n\n');

    // Price analysis
    const prices = products.map(p => p.price);
    const avgPrice = prices.reduce((a, b) => a + b, 0) / prices.length;
    output += `\n\n### Price Analysis\n`;
    output += `- **Range:** $${Math.min(...prices).toFixed(2)} — $${Math.max(...prices).toFixed(2)}\n`;
    output += `- **Average:** $${avgPrice.toFixed(2)}\n`;
    output += `- **Best deal:** #${prices.indexOf(Math.min(...prices)) + 1} at $${Math.min(...prices).toFixed(2)}\n`;

    // Shopping tips
    output += `\n### Shopping Tips\n`;
    output += `- Compare prices across stores — the same product can vary 20-40%\n`;
    output += `- Check for coupon codes before checkout (RetailMeNot, Honey)\n`;
    output += `- Read recent reviews (last 3 months) for quality insights\n`;
  } else {
    output += '### No Structured Results\n';
    output += 'Could not extract structured product data. Raw results from search:\n\n';
    for (const r of results.slice(0, 2)) {
      output += `**Source:** ${r.url}\n${r.content.slice(0, 2000)}\n\n`;
    }
  }

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

async function sendFormattedEmail(args: Record<string, unknown>): Promise<ToolResult> {
  const to = String(args.to || '').trim();
  const subject = String(args.subject || '').trim();
  const body = String(args.body || '').trim();
  const provider = args.provider ? String(args.provider) : undefined;
  const cc = args.cc ? String(args.cc).trim() : undefined;

  if (!to || !subject || !body) {
    return { success: false, output: '', error: 'Missing required arguments: to, subject, body' };
  }

  // Basic email validation
  if (!to.includes('@') || !to.includes('.')) {
    return { success: false, output: '', error: `Invalid email address: ${to}` };
  }

  const trace = new SkillTrace('send_formatted_email');

  const sendStart = Date.now();
  const toolArgs: Record<string, unknown> = { to, subject, body };
  if (cc) toolArgs.cc = cc;

  const result = await callEmailMcp('send_message', toolArgs, provider);
  trace.add(
    `send_message(to=${to})`,
    result.success ? 'sent' : `FAILED: ${result.error}`,
    Date.now() - sendStart,
  );

  if (result.success) {
    return {
      success: true,
      output: trace.format() + `Email sent successfully to ${to}\nSubject: ${subject}`,
    };
  }

  return {
    success: false,
    output: trace.format(),
    error: result.error || 'Failed to send email',
  };
}

// --- Tier 2: High Value ---

async function searchRestaurants(args: Record<string, unknown>): Promise<ToolResult> {
  const location = sanitizeSkillInput(String(args.location || ''));
  if (!location) {
    return { success: false, output: '', error: 'Missing required argument: location' };
  }

  const cuisine = args.cuisine ? sanitizeSkillInput(String(args.cuisine)) : '';
  const priceRange = args.priceRange ? sanitizeSkillInput(String(args.priceRange)) : '';

  const trace = new SkillTrace('search_restaurants');

  // Build search query
  const queryParts = ['best'];
  if (cuisine) queryParts.push(cuisine);
  queryParts.push('restaurants');
  queryParts.push(location);
  if (priceRange) queryParts.push(priceRange);
  const query = queryParts.join(' ');

  const results = await searchAndScrape(query, trace, 8, 3);

  if (results.length === 0) {
    return {
      success: true,
      output: trace.format() + `No restaurant listings found for "${location}". Try a different location or cuisine.`,
    };
  }

  let output = `Restaurants in ${location}`;
  if (cuisine) output += ` (${cuisine})`;
  if (priceRange) output += ` [${priceRange}]`;
  output += ':\n\n';

  for (const r of results) {
    const domain = new URL(r.url).hostname;
    output += `Source: ${domain}\n${r.url}\n`;
    output += r.content.slice(0, 3000) + '\n\n';
  }

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

async function scheduleEvent(args: Record<string, unknown>): Promise<ToolResult> {
  const title = String(args.title || '').trim();
  const startTime = String(args.startTime || '').trim();

  if (!title || !startTime) {
    return { success: false, output: '', error: 'Missing required arguments: title, startTime' };
  }

  const provider = args.provider ? String(args.provider) : undefined;
  const trace = new SkillTrace('schedule_event');

  const createStart = Date.now();
  const toolArgs: Record<string, unknown> = {
    title,
    startTime,
  };
  if (args.endTime) toolArgs.endTime = String(args.endTime);
  if (args.location) toolArgs.location = String(args.location);
  if (args.description) toolArgs.description = String(args.description);
  if (args.attendees) {
    toolArgs.attendees = String(args.attendees).split(',').map(e => e.trim()).filter(Boolean);
  }

  const result = await callEmailMcp('create_event', toolArgs, provider);
  trace.add(
    `create_event("${title.slice(0, 50)}")`,
    result.success ? 'created' : `FAILED: ${result.error}`,
    Date.now() - createStart,
  );

  if (result.success) {
    return {
      success: true,
      output: trace.format() + `Calendar event created: "${title}"\nStart: ${startTime}\n${result.output}`,
    };
  }

  return {
    success: false,
    output: trace.format(),
    error: result.error || 'Failed to create calendar event',
  };
}

async function summarizeWebpage(args: Record<string, unknown>): Promise<ToolResult> {
  const url = String(args.url || '').trim();
  if (!url) {
    return { success: false, output: '', error: 'Missing required argument: url' };
  }
  if (!url.startsWith('https://')) {
    return { success: false, output: '', error: 'Only https:// URLs are allowed' };
  }

  const maxLength = Math.min(Math.max(500, Number(args.maxLength) || 10000), 15000);
  const trace = new SkillTrace('summarize_webpage');

  const scrapeStart = Date.now();
  const result = await scrapeUrl(url);
  const domain = new URL(url).hostname;
  trace.add(
    `scrape(${domain})`,
    result.success ? `${(result.content.length / 1024).toFixed(1)}KB` : `FAILED: ${result.error}`,
    Date.now() - scrapeStart,
  );

  if (!result.success) {
    return {
      success: false,
      output: trace.format(),
      error: result.error || `Failed to fetch ${url}`,
    };
  }

  return {
    success: true,
    output: trace.format() + truncateOutput(result.content, maxLength),
  };
}

async function trackPrice(args: Record<string, unknown>): Promise<ToolResult> {
  const query = sanitizeSkillInput(String(args.query || ''));
  if (!query) {
    return { success: false, output: '', error: 'Missing required argument: query' };
  }

  const specificUrl = args.url ? String(args.url).trim() : '';
  const trace = new SkillTrace('track_price');

  let output = `Price check: "${query}"\n\n`;

  // If specific URL provided, scrape it directly
  if (specificUrl && specificUrl.startsWith('https://')) {
    const scrapeStart = Date.now();
    const result = await scrapeUrl(specificUrl);
    const domain = new URL(specificUrl).hostname;
    trace.add(
      `scrape(${domain})`,
      result.success ? `${(result.content.length / 1024).toFixed(1)}KB` : `FAILED: ${result.error}`,
      Date.now() - scrapeStart,
    );

    if (result.success) {
      const prices = extractPrices(result.content);
      output += `From ${domain}:\n`;
      if (prices.length > 0) {
        output += prices.map(p => `  ${p}`).join('\n');
      } else {
        output += result.content.slice(0, 3000);
      }
      output += `\n${specificUrl}\n\n`;
    }
  }

  // Also search for prices
  const searchQuery = `${query} price buy`;
  const results = await searchAndScrape(searchQuery, trace, 5, 3);

  if (results.length > 0) {
    output += 'Price comparison:\n';
    for (const r of results) {
      const domain = new URL(r.url).hostname;
      const prices = extractPrices(r.content);
      if (prices.length > 0) {
        output += `\n${domain}: ${prices.slice(0, 3).join(', ')}\n  ${r.url}`;
      }
    }
  }

  if (output.trim() === `Price check: "${query}"`) {
    output += 'No price information found. Try a more specific product name.';
  }

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

async function getWeather(args: Record<string, unknown>): Promise<ToolResult> {
  const rawCity = sanitizeSkillInput(String(args.city || ''));
  if (!rawCity) {
    return { success: false, output: '', error: 'Missing required argument: city' };
  }

  const trace = new SkillTrace('get_weather');

  // Step 1: Clean city name — Open-Meteo geocoding only accepts bare city names
  // Strip state names (full + abbreviations), zip codes, and comma-separated parts
  let city = rawCity.split(/[,]/)[0].trim().replace(/\s*\d{5}\S*$/, '');
  const words = city.split(/\s+/);
  const statePattern = /^(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|Ohio|Texas|Florida|California|Georgia|Virginia|Indiana|Illinois|Oregon|Nevada|Arizona|Colorado|Michigan|Minnesota|Missouri|Montana|Idaho|Utah|Maine|Kansas|Alabama|Arkansas|Wyoming|Tennessee|Kentucky|Louisiana|Maryland|Mississippi|Nebraska|Oklahoma|Pennsylvania|Washington|Wisconsin|Connecticut|Delaware|Hawaii|Iowa|Massachusetts|NewYork|NorthCarolina|SouthCarolina|NorthDakota|SouthDakota|NewHampshire|NewJersey|NewMexico|RhodeIsland|Vermont|WestVirginia)$/i;
  if (words.length > 1 && statePattern.test(words[words.length - 1])) {
    words.pop();
  }
  city = words.join(' ') || rawCity;
  trace.add('clean_city', `"${rawCity}" → "${city}"`, 0);

  // Step 2: Geocode city → lat/lon via Open-Meteo geocoding API
  const geocodeUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`;
  const geocodeStart = Date.now();
  try {
    const geocodeResponse = await safeFetch(geocodeUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
    });
    trace.add('geocode', geocodeResponse.ok ? 'OK' : `HTTP ${geocodeResponse.status}`, Date.now() - geocodeStart);

    if (!geocodeResponse.ok) {
      return {
        success: false,
        output: trace.format(),
        error: `Geocoding failed for "${city}" (HTTP ${geocodeResponse.status})`,
      };
    }

    const geocodeData = JSON.parse(geocodeResponse.body);

    if (!geocodeData.results || !geocodeData.results[0]) {
      return {
        success: false,
        output: trace.format(),
        error: `Could not find coordinates for "${city}". Try a different city name.`,
      };
    }

    const { latitude, longitude, name: resolvedName, admin1: state } = geocodeData.results[0];
    trace.add('resolved', `${resolvedName}${state ? ', ' + state : ''} (${latitude}, ${longitude})`, 0);

    // Step 3: Fetch weather from Open-Meteo forecast API
    const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&temperature_unit=fahrenheit&wind_speed_unit=mph`;
    const weatherStart = Date.now();
    const weatherResponse = await safeFetch(weatherUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
    });
    trace.add('weather_api', weatherResponse.ok ? 'OK' : `HTTP ${weatherResponse.status}`, Date.now() - weatherStart);

    if (!weatherResponse.ok) {
      return {
        success: false,
        output: trace.format(),
        error: `Weather API failed (HTTP ${weatherResponse.status})`,
      };
    }

    const weatherData = JSON.parse(weatherResponse.body);
    const current = weatherData.current;

    // Step 4: Format output
    const locationStr = `${resolvedName}${state ? ', ' + state : ''}`;
    const weatherDesc = getWeatherDescription(current.weather_code);

    let output = `Weather for ${locationStr}:\n\n`;
    output += `Temperature: ${current.temperature_2m}°F (feels like ${current.apparent_temperature}°F)\n`;
    output += `Humidity: ${current.relative_humidity_2m}%\n`;
    output += `Wind: ${current.wind_speed_10m} mph\n`;
    if (weatherDesc) output += `Conditions: ${weatherDesc}\n`;

    return { success: true, output: trace.format() + output };
  } catch (error: any) {
    trace.add('error', error.message, Date.now() - geocodeStart);
    return {
      success: false,
      output: trace.format(),
      error: `Weather lookup failed: ${error.message}`,
    };
  }
}

/** Map WMO weather codes to human-readable descriptions */
function getWeatherDescription(code: number): string {
  const descriptions: Record<number, string> = {
    0: 'Clear sky',
    1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
    45: 'Foggy', 48: 'Depositing rime fog',
    51: 'Light drizzle', 53: 'Moderate drizzle', 55: 'Dense drizzle',
    56: 'Light freezing drizzle', 57: 'Dense freezing drizzle',
    61: 'Slight rain', 63: 'Moderate rain', 65: 'Heavy rain',
    66: 'Light freezing rain', 67: 'Heavy freezing rain',
    71: 'Slight snow', 73: 'Moderate snow', 75: 'Heavy snow',
    77: 'Snow grains',
    80: 'Slight rain showers', 81: 'Moderate rain showers', 82: 'Violent rain showers',
    85: 'Slight snow showers', 86: 'Heavy snow showers',
    95: 'Thunderstorm', 96: 'Thunderstorm with slight hail', 99: 'Thunderstorm with heavy hail',
  };
  return descriptions[code] || '';
}

// --- Stock Analysis ---

// TradingView Data API via RapidAPI
const TRADINGVIEW_HOST = 'tradingview-data1.p.rapidapi.com';

interface TradingViewQuote {
  symbol?: string;
  shortName?: string;
  close?: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  change?: number;
  changePercent?: number;
  previousClose?: number;
  marketCap?: number;
  pe?: number;
  eps?: number;
  high52?: number;
  low52?: number;
  avgVolume?: number;
  exchange?: string;
  type?: string;
}

async function analyzeStocks(args: Record<string, unknown>): Promise<ToolResult> {
  const tickersRaw = args.tickers as string | undefined;
  if (!tickersRaw) {
    return { success: false, output: '', error: 'Missing required argument: tickers' };
  }

  const trace = new SkillTrace('analyze_stocks');

  // Parse tickers — preserve exchange prefix for TradingView (NASDAQ:AAPL format)
  const rawTickers = tickersRaw
    .split(',')
    .map(t => t.trim().toUpperCase())
    .filter(t => /^(?:[A-Z]+:)?[A-Z.]{1,10}$/.test(t));

  // Extract bare symbols for fallback
  const bareSymbols = rawTickers.map(t => t.replace(/^[A-Z]+:/i, ''));

  if (bareSymbols.length === 0) {
    return { success: false, output: '', error: 'No valid tickers found. Use format: AAPL,NVDA,TSLA' };
  }
  if (bareSymbols.length > 50) {
    return { success: false, output: '', error: 'Maximum 50 tickers per request' };
  }

  trace.add('parsed', `${bareSymbols.length} tickers: ${bareSymbols.slice(0, 10).join(', ')}${bareSymbols.length > 10 ? '...' : ''}`, 0);

  // Strategy 1: TradingView Data API (requires RAPIDAPI_KEY)
  if (isRapidApiConfigured()) {
    try {
      const result = await analyzeStocksViaTradingView(rawTickers, bareSymbols, trace);
      if (result.success) return result;
      // If TradingView fails, fall through to web search
    } catch (err: any) {
      trace.add('tradingview_error', err.message || 'Unknown error', 0);
    }
  } else {
    trace.add('skip_api', 'RAPIDAPI_KEY not configured, using web search', 0);
  }

  // Strategy 2: Web search fallback
  return await analyzeStocksViaWebSearch(bareSymbols, trace);
}

/** Primary: TradingView Data API batch quote via RapidAPI */
async function analyzeStocksViaTradingView(
  rawTickers: string[],
  bareSymbols: string[],
  trace: SkillTrace,
): Promise<ToolResult> {
  const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY || '';

  // TradingView batch endpoint accepts max 10 symbols per request
  const batches: string[][] = [];
  for (let i = 0; i < rawTickers.length; i += 10) {
    batches.push(rawTickers.slice(i, i + 10));
  }

  const allQuoteItems: any[] = [];

  for (const batch of batches) {
    const fetchStart = Date.now();
    const response = await safeFetch(`https://${TRADINGVIEW_HOST}/api/quote/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-rapidapi-host': TRADINGVIEW_HOST,
        'x-rapidapi-key': RAPIDAPI_KEY,
      },
      body: JSON.stringify({ symbols: batch, session: 'regular', fields: 'all' }),
      maxResponseBytes: 200 * 1024,
    });

    trace.add('tradingview_api', `POST /api/quote/batch (${batch.length} symbols)`, Date.now() - fetchStart);

    if (!response.ok) {
      trace.add('tradingview_fail', `HTTP ${response.status}: ${response.body.slice(0, 200)}`, 0);
      return { success: false, output: trace.format(), error: `TradingView API returned ${response.status}` };
    }

    let parsed: any;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      trace.add('tradingview_parse_error', 'Invalid JSON response', 0);
      return { success: false, output: trace.format(), error: 'TradingView API returned invalid JSON' };
    }

    // TradingView returns { success: true, data: { total, successful, failed, data: [{ symbol, data: {...} }] } }
    // The quote array is at parsed.data.data (nested), or parsed.data if it's already an array
    const outerData = parsed?.data;
    const items: any[] = Array.isArray(outerData)
      ? outerData
      : Array.isArray(outerData?.data)
        ? outerData.data
        : (parsed?.quotes || parsed?.results || []);
    allQuoteItems.push(...items);
  }

  if (allQuoteItems.length === 0) {
    trace.add('tradingview_empty', 'No quotes returned', 0);
    return { success: false, output: trace.format(), error: 'TradingView API returned no data' };
  }

  trace.add('quotes', `${allQuoteItems.length} quotes received`, 0);

  // Build structured quotes — handle nested { symbol, data: { ... } } format
  const quotes: Array<{
    symbol: string; name?: string; price?: number; change?: number; changePct?: number;
    volume?: string; marketCap?: string; pe?: string; w52Low?: number; w52High?: number;
    open?: number; high?: number; low?: number; prevClose?: number;
  }> = [];

  for (const item of allQuoteItems) {
    // TradingView nests quote fields inside item.data
    const q = item.data || item;
    const sym = (item.symbol || q.symbol || q.s || q.ticker || '').replace(/^[A-Z]+:/, '');
    if (!sym) continue;

    // Field names from TradingView: lp (last price), chp (change percent), ch (change),
    // v (volume), market_cap_basic, price_earnings_ttm, price_52_week_high/low
    const price = q.lp ?? q.close ?? q.last_price ?? q.regularMarketPrice ?? q.price;
    const chg = q.ch ?? q.change ?? q.regularMarketChange;
    const chgPct = q.chp ?? q.changePercent ?? q.change_percentage ?? q.regularMarketChangePercent;
    const vol = q.volume ?? q.v ?? q.regularMarketVolume;
    const mcap = q.market_cap_basic ?? q.marketCap ?? q.market_cap;
    const peRatio = q.price_earnings_ttm ?? q.pe ?? q.trailingPE;
    const high52 = q.price_52_week_high ?? q.high52 ?? q.fiftyTwoWeekHigh;
    const low52 = q.price_52_week_low ?? q.low52 ?? q.fiftyTwoWeekLow;

    quotes.push({
      symbol: sym,
      name: q.description || q.shortName || q.name,
      price: typeof price === 'number' ? price : undefined,
      change: typeof chg === 'number' ? chg : undefined,
      changePct: typeof chgPct === 'number' ? chgPct : undefined,
      volume: typeof vol === 'number' ? formatLargeNumber(vol) : undefined,
      marketCap: typeof mcap === 'number' ? formatLargeNumber(mcap) : undefined,
      pe: typeof peRatio === 'number' ? peRatio.toFixed(2) : undefined,
      w52Low: typeof low52 === 'number' ? low52 : undefined,
      w52High: typeof high52 === 'number' ? high52 : undefined,
      open: typeof q.open === 'number' ? q.open : undefined,
      high: typeof q.high === 'number' ? q.high : undefined,
      low: typeof q.low === 'number' ? q.low : undefined,
      prevClose: typeof (q.prev_close_price ?? q.previousClose) === 'number' ? (q.prev_close_price ?? q.previousClose) : undefined,
    });
  }

  // Add missing symbols that weren't returned
  const returnedSymbols = new Set(quotes.map(q => q.symbol));
  for (const sym of bareSymbols) {
    if (!returnedSymbols.has(sym)) {
      quotes.push({ symbol: sym });
    }
  }

  // Sort to match input order
  const orderMap = new Map(bareSymbols.map((s, i) => [s, i]));
  quotes.sort((a, b) => (orderMap.get(a.symbol) ?? 999) - (orderMap.get(b.symbol) ?? 999));

  return formatStockOutput(quotes, trace, 'TradingView');
}

/** Fallback: analyze stocks via web search */
async function analyzeStocksViaWebSearch(tickers: string[], trace: SkillTrace): Promise<ToolResult> {
  trace.add('web_fallback', `Searching for ${tickers.length} tickers via web`, 0);

  const quotes: Array<{
    symbol: string; name?: string; price?: number; change?: number; changePct?: number;
    volume?: string; marketCap?: string; pe?: string; w52Low?: number; w52High?: number;
  }> = [];

  // Search each ticker individually for best extraction
  for (const ticker of tickers.slice(0, 35)) {
    const fetchStart = Date.now();
    const searchResult = await doSearch(`${ticker} stock price today`, 3);
    trace.add('search', ticker, Date.now() - fetchStart);

    if (searchResult.success && searchResult.output) {
      quotes.push(parseStockFromSearch(ticker, searchResult.output));
    } else {
      quotes.push({ symbol: ticker });
    }
  }

  if (quotes.every(q => q.price == null)) {
    return { success: false, output: trace.format(), error: 'Could not retrieve stock data from any source' };
  }

  return formatStockOutput(quotes, trace, 'web search');
}

/** Shared output formatter for stock analysis */
function formatStockOutput(
  quotes: Array<{
    symbol: string; name?: string; price?: number; change?: number; changePct?: number;
    volume?: string; marketCap?: string; pe?: string; w52Low?: number; w52High?: number;
  }>,
  trace: SkillTrace,
  source: string,
): ToolResult {
  let output = `Stock Analysis (via ${source}) — ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}\n\n`;

  output += `| Ticker | Price | Change | Change % | Volume | Market Cap | P/E | 52W Range |\n`;
  output += `|--------|-------|--------|----------|--------|------------|-----|----------|\n`;

  const gainers: { symbol: string; pct: number }[] = [];
  const losers: { symbol: string; pct: number }[] = [];

  for (const q of quotes) {
    const symbol = q.symbol || '?';
    const price = q.price != null ? `$${q.price.toFixed(2)}` : 'N/A';
    const change = q.change != null ? `${q.change >= 0 ? '+' : ''}${q.change.toFixed(2)}` : 'N/A';
    const changePct = q.changePct != null ? `${q.changePct >= 0 ? '+' : ''}${q.changePct.toFixed(2)}%` : 'N/A';
    const volume = q.volume || 'N/A';
    const marketCap = q.marketCap || 'N/A';
    const pe = q.pe || 'N/A';
    const w52 = (q.w52Low != null && q.w52High != null)
      ? `$${q.w52Low.toFixed(2)}-$${q.w52High.toFixed(2)}`
      : 'N/A';

    output += `| ${symbol} | ${price} | ${change} | ${changePct} | ${volume} | ${marketCap} | ${pe} | ${w52} |\n`;

    if (q.changePct != null) {
      if (q.changePct > 0) gainers.push({ symbol, pct: q.changePct });
      else if (q.changePct < 0) losers.push({ symbol, pct: q.changePct });
    }
  }

  // Top movers summary
  if (gainers.length > 0 || losers.length > 0) {
    output += '\n**Top Movers:**\n';
    gainers.sort((a, b) => b.pct - a.pct);
    losers.sort((a, b) => a.pct - b.pct);
    if (gainers.length > 0) {
      output += `Gainers: ${gainers.slice(0, 5).map(g => `${g.symbol} (+${g.pct.toFixed(2)}%)`).join(', ')}\n`;
    }
    if (losers.length > 0) {
      output += `Losers: ${losers.slice(0, 5).map(l => `${l.symbol} (${l.pct.toFixed(2)}%)`).join(', ')}\n`;
    }
  }

  const dataCount = quotes.filter(q => q.price != null).length;
  if (dataCount < quotes.length) {
    output += `\n*${quotes.length - dataCount} ticker(s) had no data available.*\n`;
  }

  return { success: true, output: trace.format() + output };
}

/** Parse stock data from web search results using regex extraction */
function parseStockFromSearch(ticker: string, searchOutput: string): {
  symbol: string; price?: number; change?: number; changePct?: number;
  volume?: string; marketCap?: string; pe?: string; w52Low?: number; w52High?: number;
} {
  const result: ReturnType<typeof parseStockFromSearch> = { symbol: ticker };

  // Price extraction strategy: collect ALL price candidates, then pick the best one.
  // The old approach grabbed the first $X.XX match, which often picked up irrelevant
  // prices (e.g., $1.00 from random text when searching for NVDA at $120+).
  //
  // New approach:
  // 1. Prefer prices found near the ticker symbol (within ±200 chars)
  // 2. Prefer prices labeled with "price", "last", "close", "trading at"
  // 3. Skip prices that are suspiciously low (< $5 for most stocks)
  // 4. From remaining candidates, pick the most frequently occurring price

  const allPriceCandidates: { val: number; priority: number; index: number }[] = [];

  // Pattern 1 (high priority): labeled prices near "price", "last", "close", "trading at"
  const labeledPat = /(?:price|last|close|trading at|stock price)\s*(?:[:=])?\s*\$?\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)/gi;
  for (const m of searchOutput.matchAll(labeledPat)) {
    const val = parseFloat(m[1].replace(/,/g, ''));
    if (val > 0 && val < 500000) {
      allPriceCandidates.push({ val, priority: 3, index: m.index ?? 0 });
    }
  }

  // Pattern 2 (medium priority): prices near the ticker symbol
  const tickerPat = new RegExp(`${ticker}[^$]{0,80}\\$\\s*(\\d{1,5}(?:,\\d{3})*(?:\\.\\d{1,2})?)`, 'gi');
  for (const m of searchOutput.matchAll(tickerPat)) {
    const val = parseFloat(m[1].replace(/,/g, ''));
    if (val > 0 && val < 500000) {
      allPriceCandidates.push({ val, priority: 2, index: m.index ?? 0 });
    }
  }

  // Pattern 3 (low priority): any dollar amount
  const dollarPat = /\$\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)/g;
  for (const m of searchOutput.matchAll(dollarPat)) {
    const val = parseFloat(m[1].replace(/,/g, ''));
    if (val > 0 && val < 500000) {
      allPriceCandidates.push({ val, priority: 1, index: m.index ?? 0 });
    }
  }

  if (allPriceCandidates.length > 0) {
    // Filter out suspiciously low prices (< $5) unless ALL candidates are < $5
    // (some penny stocks genuinely trade under $5)
    const highCandidates = allPriceCandidates.filter(c => c.val >= 5);
    const candidates = highCandidates.length > 0 ? highCandidates : allPriceCandidates;

    // Sort by priority (highest first), then by position (earliest first)
    candidates.sort((a, b) => b.priority - a.priority || a.index - b.index);

    // Among top-priority candidates, find the most common price (vote-based)
    const topPriority = candidates[0].priority;
    const topCandidates = candidates.filter(c => c.priority === topPriority);

    // Group by rounded price (within $0.50) and pick the most frequent
    const priceBuckets = new Map<number, { count: number; val: number }>();
    for (const c of topCandidates) {
      const bucket = Math.round(c.val * 2) / 2; // round to nearest $0.50
      const existing = priceBuckets.get(bucket);
      if (existing) {
        existing.count++;
      } else {
        priceBuckets.set(bucket, { count: 1, val: c.val });
      }
    }

    // Pick the bucket with most votes, or the highest-priority earliest match
    let bestPrice = topCandidates[0].val;
    let bestCount = 0;
    for (const [, bucket] of priceBuckets) {
      if (bucket.count > bestCount) {
        bestCount = bucket.count;
        bestPrice = bucket.val;
      }
    }

    result.price = bestPrice;
  }

  // Change percent: "+2.5%" or "-1.3%" or "(+2.5%)"
  const pctMatch = searchOutput.match(/([+-]?\d{1,3}(?:\.\d{1,2})?)\s*%/);
  if (pctMatch) {
    result.changePct = parseFloat(pctMatch[1]);
    if (result.price != null && result.changePct != null) {
      result.change = result.price * (result.changePct / 100);
    }
  }

  // Market cap: "$2.5T" or "Market Cap: $2.5 trillion"
  const mcapMatch = searchOutput.match(/(?:market\s*cap|mkt\s*cap)\s*(?:[:=])?\s*\$?\s*(\d+(?:\.\d+)?)\s*(T|B|M|trillion|billion|million)/i);
  if (mcapMatch) {
    const unit = mcapMatch[2].charAt(0).toUpperCase();
    result.marketCap = `$${mcapMatch[1]}${unit}`;
  }

  // P/E ratio
  const peMatch = searchOutput.match(/(?:P\/E|PE\s*ratio|trailing\s*P\/E)\s*(?:[:=])?\s*(\d+(?:\.\d+)?)/i);
  if (peMatch) result.pe = peMatch[1];

  // Volume: "Vol: 45.2M"
  const volMatch = searchOutput.match(/(?:volume|vol)\s*(?:[:=])?\s*(\d+(?:\.\d+)?)\s*(M|K|B)?/i);
  if (volMatch) {
    result.volume = `${volMatch[1]}${volMatch[2] || ''}`;
  }

  // 52-week range
  const w52Match = searchOutput.match(/52[\s-]*(?:week|wk)\s*(?:range|low|high)?[^$]*?\$?\s*(\d+(?:\.\d+)?)\s*[-–—to]+\s*\$?\s*(\d+(?:\.\d+)?)/i);
  if (w52Match) {
    result.w52Low = parseFloat(w52Match[1]);
    result.w52High = parseFloat(w52Match[2]);
  }

  return result;
}

// --- Technical Analysis / Chart Analysis ---

async function analyzeChart(args: Record<string, unknown>): Promise<ToolResult> {
  const tickerRaw = args.ticker as string | undefined;
  if (!tickerRaw) {
    return { success: false, output: '', error: 'Missing required argument: ticker' };
  }

  const interval = (args.interval as string | undefined) || '1d';
  const validIntervals = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1W', '1M'];
  if (!validIntervals.includes(interval)) {
    return { success: false, output: '', error: `Invalid interval. Use one of: ${validIntervals.join(', ')}` };
  }

  const ticker = tickerRaw.trim().toUpperCase();
  const trace = new SkillTrace('analyze_chart');

  // Strategy 1: TradingView Technical Analysis API (requires RAPIDAPI_KEY)
  if (isRapidApiConfigured()) {
    try {
      const result = await analyzeChartViaTradingView(ticker, interval, trace);
      if (result.success) return result;
    } catch (err: any) {
      trace.add('tradingview_ta_error', err.message || 'Unknown error', 0);
    }
  } else {
    trace.add('skip_api', 'RAPIDAPI_KEY not configured, using web search', 0);
  }

  // Strategy 2: Web search fallback
  return await analyzeChartViaWebSearch(ticker, trace);
}

/** Primary: TradingView Technical Analysis API */
async function analyzeChartViaTradingView(
  ticker: string,
  interval: string,
  trace: SkillTrace,
): Promise<ToolResult> {
  const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY || '';

  // TradingView TA endpoint REQUIRES exchange prefix (e.g., NASDAQ:AAPL).
  // Bare "AAPL" returns { data: false }. If no prefix provided, try common US exchanges.
  const symbolCandidates: string[] = [];
  if (ticker.includes(':')) {
    symbolCandidates.push(ticker);
  } else {
    // Try common US exchanges — NASDAQ covers most tech, NYSE covers blue-chips
    symbolCandidates.push(`NASDAQ:${ticker}`, `NYSE:${ticker}`, `AMEX:${ticker}`);
  }

  let ta: any = null;
  let resolvedSymbol = ticker;

  for (const candidate of symbolCandidates) {
    const fetchStart = Date.now();
    const response = await safeFetch(`https://${TRADINGVIEW_HOST}/api/ta/${encodeURIComponent(candidate)}`, {
      headers: {
        'x-rapidapi-host': TRADINGVIEW_HOST,
        'x-rapidapi-key': RAPIDAPI_KEY,
      },
      maxResponseBytes: 100 * 1024,
    });

    trace.add('tradingview_ta', `GET /api/ta/${candidate}`, Date.now() - fetchStart);

    if (!response.ok) {
      trace.add('tradingview_ta_fail', `HTTP ${response.status}: ${response.body.slice(0, 200)}`, 0);
      continue;
    }

    let parsed: any;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      trace.add('tradingview_ta_parse_error', 'Invalid JSON response', 0);
      continue;
    }

    // Check for valid data — API returns { data: false } when symbol not found
    if (parsed.data && parsed.data !== false && typeof parsed.data === 'object') {
      ta = parsed.data;
      resolvedSymbol = candidate;
      trace.add('resolved_symbol', `${ticker} → ${candidate}`, 0);
      break;
    } else {
      trace.add('tradingview_ta_skip', `${candidate} → no data`, 0);
    }
  }

  if (!ta) {
    trace.add('tradingview_ta_no_symbol', `Could not resolve ${ticker} on any exchange`, 0);
    return { success: false, output: trace.format(), error: `TradingView TA has no data for ${ticker}` };
  }

  // TradingView TA response: { "1": { Other, All, MA }, "5": {...}, "1D": {...}, ... }
  // Keys are timeframe codes: "1","5","15","60","240","1D","1W","1M"
  // Values: All (overall score), MA (moving averages score), Other (oscillators score)
  // Score range: approximately -2 to +2 where negative = sell, positive = buy

  // Map user interval to TradingView key
  const intervalMap: Record<string, string> = {
    '1m': '1', '5m': '5', '15m': '15', '30m': '15', // 30m not available, use 15m
    '1h': '60', '2h': '60', '4h': '240',
    '1d': '1D', '1D': '1D', '1W': '1W', '1M': '1M',
  };
  const tfKey = intervalMap[interval] || '1D';
  const tfData = ta[tfKey];

  if (!tfData) {
    trace.add('tradingview_ta_no_data', `No TA data for timeframe ${tfKey}`, 0);
    return { success: false, output: trace.format(), error: `No technical analysis data available for ${ticker}` };
  }

  // Convert numeric scores to recommendation labels
  const allScore = tfData.All ?? 0;
  const maScore = tfData.MA ?? 0;
  const oscScore = tfData.Other ?? 0;

  const overallRec = scoreToRecommendation(allScore);
  const maRec = scoreToRecommendation(maScore);
  const oscRec = scoreToRecommendation(oscScore);
  const strength = getStrengthLabel(overallRec);

  const displaySymbol = ticker.includes(':') ? ticker : ticker; // bare symbol for display
  let output = `Technical Analysis: ${displaySymbol} (${formatTfLabel(tfKey)} timeframe)\n`;
  output += `Source: TradingView\n\n`;
  output += `**Overall Signal: ${overallRec}** — ${strength}\n\n`;

  // Main table: selected timeframe
  output += `| Category | Signal | Score |\n`;
  output += `|----------|--------|-------|\n`;
  output += `| Overall | ${overallRec} | ${allScore.toFixed(3)} |\n`;
  output += `| Moving Averages | ${maRec} | ${maScore.toFixed(3)} |\n`;
  output += `| Oscillators | ${oscRec} | ${oscScore.toFixed(3)} |\n\n`;

  // Multi-timeframe overview
  const tfLabels: Record<string, string> = {
    '1': '1min', '5': '5min', '15': '15min', '60': '1hr', '240': '4hr',
    '1D': 'Daily', '1W': 'Weekly', '1M': 'Monthly',
  };

  output += `**Multi-Timeframe Overview:**\n`;
  output += `| Timeframe | Overall | Moving Avg | Oscillators |\n`;
  output += `|-----------|---------|------------|-------------|\n`;
  for (const [key, label] of Object.entries(tfLabels)) {
    const d = ta[key];
    if (d) {
      const marker = key === tfKey ? ' ←' : '';
      output += `| ${label}${marker} | ${scoreToRecommendation(d.All ?? 0)} | ${scoreToRecommendation(d.MA ?? 0)} | ${scoreToRecommendation(d.Other ?? 0)} |\n`;
    }
  }
  output += '\n';

  // Interpretation
  output += `**Interpretation:**\n`;
  if (allScore >= 1.0) {
    output += `The stock shows strong bullish momentum across both moving averages and oscillators. Most indicators point upward.\n`;
  } else if (allScore >= 0.3) {
    output += `The stock leans bullish with more buy signals than sell. Moving averages and oscillators generally favor upside.\n`;
  } else if (allScore <= -1.0) {
    output += `The stock shows strong bearish pressure. Most indicators are trending downward — exercise caution.\n`;
  } else if (allScore <= -0.3) {
    output += `The stock leans bearish with more sell signals than buy. Consider waiting for a clearer trend.\n`;
  } else {
    output += `The stock shows mixed signals — neither clearly bullish nor bearish. Wait for a decisive breakout before acting.\n`;
  }

  // Trend alignment check
  const shortTerm = ta['15'] || ta['5'] || ta['1'];
  const longTerm = ta['1W'] || ta['1M'];
  if (shortTerm && longTerm) {
    const stScore = shortTerm.All ?? 0;
    const ltScore = longTerm.All ?? 0;
    if ((stScore > 0.3 && ltScore > 0.3) || (stScore < -0.3 && ltScore < -0.3)) {
      output += `Short-term and long-term trends are **aligned** — higher conviction signal.\n`;
    } else if ((stScore > 0.3 && ltScore < -0.3) || (stScore < -0.3 && ltScore > 0.3)) {
      output += `⚠️ Short-term and long-term trends **diverge** — potential reversal or choppy conditions.\n`;
    }
  }

  output += `\n*This is a technical analysis summary, not financial advice. Always do your own research.*\n`;

  return { success: true, output: trace.format() + output };
}

/** Convert TA numeric score (-2 to +2) to recommendation label */
function scoreToRecommendation(score: number): string {
  if (score >= 1.0) return 'STRONG BUY';
  if (score >= 0.3) return 'BUY';
  if (score <= -1.0) return 'STRONG SELL';
  if (score <= -0.3) return 'SELL';
  return 'NEUTRAL';
}

/** Format timeframe key to human-readable label */
function formatTfLabel(key: string): string {
  const labels: Record<string, string> = {
    '1': '1-minute', '5': '5-minute', '15': '15-minute', '60': '1-hour', '240': '4-hour',
    '1D': 'Daily', '1W': 'Weekly', '1M': 'Monthly',
  };
  return labels[key] || key;
}

/** Fallback: analyze chart via web search */
async function analyzeChartViaWebSearch(ticker: string, trace: SkillTrace): Promise<ToolResult> {
  const bareSymbol = ticker.replace(/^[A-Z]+:/i, '');
  const fetchStart = Date.now();

  // Search for technical analysis info
  const searchResult = await doSearch(`${bareSymbol} stock technical analysis today buy sell hold signal`, 5);
  trace.add('search', bareSymbol, Date.now() - fetchStart);

  if (!searchResult.success || !searchResult.output) {
    return { success: false, output: trace.format(), error: `Could not find technical analysis data for ${bareSymbol}` };
  }

  const text = searchResult.output;

  // Extract any TA signals from search results
  const signalPatterns = [
    /(?:overall|summary|consensus|signal|recommendation)\s*[:=]?\s*(strong\s*buy|buy|strong\s*sell|sell|neutral|hold|outperform|underperform)/gi,
    /(?:moving\s*averages?|MA)\s*[:=]?\s*(buy|sell|neutral|hold)/gi,
    /(?:oscillators?|RSI|MACD)\s*[:=]?\s*(buy|sell|neutral|overbought|oversold)/gi,
  ];

  const signals: string[] = [];
  for (const pat of signalPatterns) {
    for (const m of text.matchAll(pat)) {
      signals.push(m[0].trim());
    }
  }

  // Extract RSI if mentioned
  const rsiMatch = text.match(/RSI\s*(?:\(\d+\))?\s*[:=]?\s*(\d+(?:\.\d+)?)/i);

  // Determine overall sentiment from keywords
  const buyWords = (text.match(/\b(bullish|buy|strong buy|upgrade|outperform|uptrend|breakout)\b/gi) || []).length;
  const sellWords = (text.match(/\b(bearish|sell|strong sell|downgrade|underperform|downtrend|breakdown)\b/gi) || []).length;
  const neutralWords = (text.match(/\b(neutral|hold|sideways|range-bound|mixed|consolidat)/gi) || []).length;

  let overallSentiment: string;
  if (buyWords > sellWords + neutralWords) overallSentiment = 'BULLISH';
  else if (sellWords > buyWords + neutralWords) overallSentiment = 'BEARISH';
  else if (neutralWords > buyWords && neutralWords > sellWords) overallSentiment = 'NEUTRAL';
  else if (buyWords > sellWords) overallSentiment = 'SLIGHTLY BULLISH';
  else if (sellWords > buyWords) overallSentiment = 'SLIGHTLY BEARISH';
  else overallSentiment = 'MIXED / INCONCLUSIVE';

  let output = `Technical Analysis: ${bareSymbol} (daily timeframe)\n`;
  output += `Source: web search (limited data)\n\n`;
  output += `**Estimated Sentiment: ${overallSentiment}**\n\n`;

  output += `**Keyword Analysis:**\n`;
  output += `- Bullish mentions: ${buyWords}\n`;
  output += `- Bearish mentions: ${sellWords}\n`;
  output += `- Neutral mentions: ${neutralWords}\n\n`;

  if (rsiMatch) {
    const rsi = parseFloat(rsiMatch[1]);
    output += `**RSI (14):** ${rsi.toFixed(1)}`;
    if (rsi > 70) output += ` — Overbought territory (potential pullback)`;
    else if (rsi < 30) output += ` — Oversold territory (potential bounce)`;
    else output += ` — Neutral range`;
    output += `\n\n`;
  }

  if (signals.length > 0) {
    output += `**Extracted Signals:**\n`;
    for (const s of signals.slice(0, 10)) {
      output += `- ${s}\n`;
    }
    output += '\n';
  }

  output += `*Note: Web search-based analysis is less reliable than structured TA data. For real-time technical indicators, subscribe to the TradingView Data API on RapidAPI.*\n`;
  output += `\n*This is a technical analysis summary, not financial advice.*\n`;

  return { success: true, output: trace.format() + output };
}

/** Convert TA recommendation to human-readable strength label */
function getStrengthLabel(rec: string): string {
  const r = rec.toUpperCase().replace(/[_\s]+/g, ' ').trim();
  if (r === 'STRONG BUY') return 'Very Strong / Bullish';
  if (r === 'BUY') return 'Strong / Moderately Bullish';
  if (r === 'NEUTRAL') return 'Neutral / Sideways';
  if (r === 'SELL') return 'Weak / Moderately Bearish';
  if (r === 'STRONG SELL') return 'Very Weak / Bearish';
  return r;
}

/** Format large numbers (1500000 → "1.5M", 2300000000 → "2.3B") */
function formatLargeNumber(n: number): string {
  if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toString();
}

// --- Tier 3: Power User ---

async function compareOptions(args: Record<string, unknown>): Promise<ToolResult> {
  const items = args.items as string[] | undefined;
  if (!items || !Array.isArray(items) || items.length < 2) {
    return { success: false, output: '', error: 'Need at least 2 items to compare' };
  }
  if (items.length > 5) {
    return { success: false, output: '', error: 'Maximum 5 items for comparison' };
  }

  const sanitizedItems = items.map(i => sanitizeSkillInput(String(i)));
  const trace = new SkillTrace('compare_options');

  // Research each item in parallel
  const itemResults = await Promise.allSettled(
    sanitizedItems.map(async (item) => {
      const searchStart = Date.now();
      const searchResult = await doSearch(`${item} review specifications price`, 3);
      trace.add(
        `search("${item.slice(0, 40)}")`,
        searchResult.success ? 'ok' : 'failed',
        Date.now() - searchStart,
      );

      if (!searchResult.success) return { item, content: '' };

      const urls = extractUrlsFromSearch(searchResult.output).slice(0, 2);
      if (urls.length === 0) return { item, content: searchResult.output };

      const scrapeResult = await scrapeUrl(urls[0]);
      const domain = urls[0] ? new URL(urls[0]).hostname : 'unknown';
      trace.add(
        `scrape(${domain}) for "${item.slice(0, 30)}"`,
        scrapeResult.success ? `${(scrapeResult.content.length / 1024).toFixed(1)}KB` : 'failed',
        Date.now() - searchStart,
      );

      return {
        item,
        content: scrapeResult.success ? scrapeResult.content : searchResult.output,
        url: urls[0],
      };
    })
  );

  let output = `Comparison: ${sanitizedItems.join(' vs ')}\n\n`;

  for (const r of itemResults) {
    if (r.status === 'fulfilled' && r.value.content) {
      output += `## ${r.value.item}\n`;
      if ((r.value as any).url) output += `Source: ${(r.value as any).url}\n`;
      output += r.value.content.slice(0, 3000) + '\n\n';
    }
  }

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

async function researchTopic(args: Record<string, unknown>): Promise<ToolResult> {
  const topic = sanitizeSkillInput(String(args.topic || ''), 300);
  if (!topic) {
    return { success: false, output: '', error: 'Missing required argument: topic' };
  }

  const maxSources = Math.min(Math.max(1, Number(args.maxSources) || 3), 5);
  const trace = new SkillTrace('research_topic');

  const results = await searchAndScrape(topic, trace, maxSources + 2, maxSources);

  if (results.length === 0) {
    return {
      success: true,
      output: trace.format() + `No information found for topic: "${topic}". Try different search terms.`,
    };
  }

  let output = `## Research: "${topic}"\n`;
  output += `**Sources found:** ${results.length}\n\n`;

  // Sources reference table
  output += '### Sources\n';
  output += '| # | Source | URL |\n';
  output += '|---|--------|-----|\n';
  for (let i = 0; i < results.length; i++) {
    const domain = new URL(results[i].url).hostname;
    output += `| ${i + 1} | ${domain} | ${results[i].url} |\n`;
  }
  output += '\n';

  // Content from each source with clear headers
  output += '### Findings\n\n';
  for (let i = 0; i < results.length; i++) {
    const domain = new URL(results[i].url).hostname;
    output += `#### Source ${i + 1}: ${domain}\n`;
    output += results[i].content.slice(0, 4000) + '\n\n';
  }

  output += '---\n';
  output += '*Synthesize the findings above into a clear answer for the user. Highlight key facts, note any conflicting information across sources, and cite source numbers when referencing specific claims.*\n';

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

async function checkInbox(args: Record<string, unknown>): Promise<ToolResult> {
  const provider = args.provider ? String(args.provider) : undefined;
  const trace = new SkillTrace('check_inbox');

  // Build tool args
  const toolArgs: Record<string, unknown> = {};
  const maxCount = Math.min(Math.max(1, Number(args.maxCount) || 10), 20);

  // Determine tool: search_messages (with filters) or list_messages (no filters)
  let tool = 'list_messages';
  if (args.from || args.subject) {
    tool = 'search_messages';
    const queryParts: string[] = [];
    if (args.from) queryParts.push(`from:${sanitizeSkillInput(String(args.from))}`);
    if (args.subject) queryParts.push(`subject:${sanitizeSkillInput(String(args.subject))}`);
    toolArgs.query = queryParts.join(' ');
    toolArgs.count = maxCount;
  } else {
    toolArgs.count = maxCount;
    toolArgs.folder = 'Inbox';
  }

  const fetchStart = Date.now();
  const result = await callEmailMcp(tool, toolArgs, provider);
  trace.add(
    `${tool}(${JSON.stringify(toolArgs).slice(0, 60)})`,
    result.success ? 'ok' : `FAILED: ${result.error}`,
    Date.now() - fetchStart,
  );

  if (!result.success) {
    return {
      success: false,
      output: trace.format(),
      error: result.error || 'Failed to check inbox',
    };
  }

  return {
    success: true,
    output: trace.format() + result.output,
  };
}

// ============================================================================
// Phase 2 Skills — Document Oracle, Persona Writer, Meeting Prep, Event Concierge
// ============================================================================

/**
 * Skill 12: ingest_document (Document_Oracle — ingestion)
 * Fetches a URL, chunks the content, stores each chunk in long-term memory.
 */
async function ingestDocument(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('ingest_document');
  const url = String(args.url || '').trim();
  const tags = String(args.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const category = String(args.category || 'document');

  if (!url) {
    return { success: false, output: '', error: 'Missing required argument: url' };
  }

  const store = getMemoryStore();
  const userKey = getMemoryUserKey();
  if (!store || !userKey) {
    return { success: false, output: '', error: 'Memory system not available (store or userKey not set)' };
  }

  // Step 1: Scrape the document
  const scrapeStart = Date.now();
  const scrapeResult = await scrapeUrl(url);
  trace.add(
    `scrape(${new URL(url).hostname})`,
    scrapeResult.success ? `${(scrapeResult.content.length / 1024).toFixed(1)}KB` : `FAILED: ${scrapeResult.error}`,
    Date.now() - scrapeStart,
  );

  if (!scrapeResult.success || !scrapeResult.content) {
    return {
      success: false,
      output: trace.format(),
      error: `Failed to fetch document: ${scrapeResult.error}`,
    };
  }

  // Step 2: Chunk the content
  const chunkStart = Date.now();
  const chunks = chunkText(scrapeResult.content);
  trace.add('chunk', `${chunks.length} chunks (~${Math.round(scrapeResult.content.length / chunks.length)} chars each)`, Date.now() - chunkStart);

  // Step 3: Store each chunk in memory
  const allTags = [...tags, 'source:' + new URL(url).hostname];
  let stored = 0;
  let failed = 0;

  for (let i = 0; i < chunks.length; i++) {
    try {
      const storeStart = Date.now();
      await store.storeMemory({
        userKey,
        goal: `Document chunk ${i + 1}/${chunks.length} from ${url}`,
        result: chunks[i],
        status: 'completed',
        category,
        tags: allTags,
        importance: 0.6,
        metadata: { sourceUrl: url, chunkIndex: i, totalChunks: chunks.length },
      });
      stored++;
      if (i === 0 || i === chunks.length - 1) {
        trace.add(`store(chunk ${i + 1})`, 'OK', Date.now() - storeStart);
      }
    } catch (err: any) {
      failed++;
      if (failed === 1) {
        trace.add(`store(chunk ${i + 1})`, `FAILED: ${err.message}`, 0);
      }
    }
  }

  if (stored > 2) {
    trace.add(`store(chunks 2-${stored - 1})`, `${stored - 2} more stored`, 0);
  }

  const output = trace.format()
    + `Ingested document from ${url}\n`
    + `- ${stored} chunks stored in memory (category: "${category}")\n`
    + `- Tags: ${allTags.join(', ')}\n`
    + (failed > 0 ? `- ${failed} chunks failed to store\n` : '')
    + `\nUse query_documents to search this content (e.g. query_documents({ query: "..." }))`;

  return { success: true, output };
}

/**
 * Skill 13: query_documents (Document_Oracle — query)
 * Semantic search across ingested documents using memory recall.
 */
async function queryDocuments(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('query_documents');
  const query = sanitizeSkillInput(String(args.query || ''));
  const limit = Math.min(Number(args.limit) || 5, 20);
  const category = args.category ? String(args.category) : undefined;

  if (!query) {
    return { success: false, output: '', error: 'Missing required argument: query' };
  }

  const store = getMemoryStore();
  const userKey = getMemoryUserKey();
  if (!store || !userKey) {
    return { success: false, output: '', error: 'Memory system not available (store or userKey not set)' };
  }

  // Step 1: Search memories
  const searchStart = Date.now();
  let results = await store.searchMemories(query, userKey, limit * 2); // fetch extra for filtering
  trace.add(`search("${query.slice(0, 60)}")`, `${results.length} results`, Date.now() - searchStart);

  // Step 2: Filter by category if specified
  if (category && results.length > 0) {
    const before = results.length;
    results = results.filter(r => r.memory.category === category);
    trace.add(`filter(category="${category}")`, `${before} -> ${results.length}`, 0);
  }

  results = results.slice(0, limit);

  if (results.length === 0) {
    return {
      success: true,
      output: trace.format() + `No documents found matching "${query}". Try different search terms or ingest documents first using ingest_document.`,
    };
  }

  // Step 3: Format results
  let output = trace.format();
  output += `Found ${results.length} relevant passage(s) for "${query}":\n\n`;

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const relevance = `${(r.combinedScore * 100).toFixed(0)}%`;
    const sourceTag = (r.memory.tags || []).find((t: string) => t.startsWith('source:'));
    const source = sourceTag ? sourceTag.replace('source:', '') : 'unknown';
    const timeAgo = r.memory.createdAt ? formatTimeAgo(new Date(r.memory.createdAt)) : 'unknown';

    output += `--- Result ${i + 1} (relevance: ${relevance}, source: ${source}, ${timeAgo}) ---\n`;
    output += `${String(r.memory.content || r.memory.result || '').slice(0, 800)}\n\n`;
  }

  return { success: true, output: truncateOutput(output, MAX_NETWORK_OUTPUT_SIZE) };
}

/**
 * Skill 14: draft_message (Persona_Writer — data gathering)
 * Gathers writing style context from memory and recent emails.
 * Returns structured context for the orchestrator LLM to draft the message.
 */
async function draftMessage(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('draft_message');
  const purpose = sanitizeSkillInput(String(args.purpose || ''), 500);
  const recipient = args.recipient ? sanitizeSkillInput(String(args.recipient)) : undefined;
  const tone = String(args.tone || 'professional');
  const provider = args.provider ? String(args.provider) : undefined;

  if (!purpose) {
    return { success: false, output: '', error: 'Missing required argument: purpose' };
  }

  let output = trace.format(); // Will be prepended after all steps

  // Step 1: Search memory for writing style samples
  const store = getMemoryStore();
  const userKey = getMemoryUserKey();
  let styleExamples: string[] = [];

  if (store && userKey) {
    const memStart = Date.now();
    try {
      const memories = await store.searchMemories(
        'writing style email samples sent messages',
        userKey,
        3,
      );
      styleExamples = memories
        .map(m => String(m.memory.content || m.memory.result || '').slice(0, 500))
        .filter(Boolean);
      trace.add('memory_search', `${styleExamples.length} style samples`, Date.now() - memStart);
    } catch (err: any) {
      trace.add('memory_search', `FAILED: ${err.message}`, Date.now() - memStart);
    }
  } else {
    trace.add('memory_search', 'SKIPPED (memory not available)', 0);
  }

  // Step 2: Fetch recent sent emails for reference
  let recentEmails = '';
  const emailStart = Date.now();
  const emailResult = await callEmailMcp('search_messages', {
    query: 'from:me',
    count: 5,
  }, provider);
  if (emailResult.success && emailResult.output) {
    recentEmails = emailResult.output;
    trace.add('fetch_sent_emails', `${recentEmails.length} chars`, Date.now() - emailStart);
  } else {
    trace.add('fetch_sent_emails', emailResult.error || 'no results', Date.now() - emailStart);
  }

  // Step 3: Compile context for the orchestrator
  output = trace.format();
  output += '## Message Drafting Context\n\n';
  output += `**Purpose**: ${purpose}\n`;
  if (recipient) output += `**Recipient**: ${recipient}\n`;
  output += `**Desired Tone**: ${tone}\n\n`;

  if (styleExamples.length > 0) {
    output += '### Writing Style Samples (from memory)\n';
    for (let i = 0; i < styleExamples.length; i++) {
      output += `\nSample ${i + 1}:\n${styleExamples[i]}\n`;
    }
    output += '\n';
  }

  if (recentEmails) {
    output += '### Recent Sent Emails (for reference)\n';
    output += recentEmails.slice(0, 3000) + '\n\n';
  }

  output += '### Instructions for Drafting\n';
  output += `Based on the context above, draft a ${tone} message that accomplishes: "${purpose}".\n`;
  output += 'Match the writing style from the samples if available. ';
  output += 'After drafting, use send_formatted_email to send it (requires approval).\n';

  return { success: true, output: truncateOutput(output, MAX_NETWORK_OUTPUT_SIZE) };
}

/**
 * Skill 15: prepare_meeting_summary (Meeting_Summarizer — data gathering)
 * Fetches calendar events and optional meeting notes URL.
 * Returns structured meeting data for the orchestrator to summarize.
 */
async function prepareMeetingSummary(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('prepare_meeting_summary');
  const meetingUrl = args.meetingUrl ? String(args.meetingUrl).trim() : undefined;
  const provider = args.provider ? String(args.provider) : undefined;

  // Determine date range
  const dateStr = args.date ? String(args.date) : new Date().toISOString().split('T')[0];
  const startDate = `${dateStr}T00:00:00`;
  const endDate = `${dateStr}T23:59:59`;

  let output = '';

  // Step 1: Fetch calendar events for the date
  const calStart = Date.now();
  const calResult = await callEmailMcp('list_events', {
    startDate,
    endDate,
    count: 20,
  }, provider);

  if (calResult.success && calResult.output) {
    trace.add(`list_events(${dateStr})`, `${calResult.output.length} chars`, Date.now() - calStart);
    output += `## Calendar Events for ${dateStr}\n\n`;
    output += calResult.output + '\n\n';
  } else {
    trace.add(`list_events(${dateStr})`, calResult.error || 'no events', Date.now() - calStart);
    output += `## Calendar Events for ${dateStr}\n\nNo calendar events found (${calResult.error || 'no connected calendar'}).\n\n`;
  }

  // Step 2: Scrape meeting notes if URL provided
  if (meetingUrl) {
    const scrapeStart = Date.now();
    const scrapeResult = await scrapeUrl(meetingUrl);
    if (scrapeResult.success && scrapeResult.content) {
      trace.add(`scrape(${new URL(meetingUrl).hostname})`, `${(scrapeResult.content.length / 1024).toFixed(1)}KB`, Date.now() - scrapeStart);
      output += '## Meeting Notes / Transcript\n\n';
      output += scrapeResult.content.slice(0, 8000) + '\n\n';
    } else {
      trace.add(`scrape(${meetingUrl.slice(0, 50)})`, `FAILED: ${scrapeResult.error}`, Date.now() - scrapeStart);
      output += `## Meeting Notes\n\nFailed to fetch meeting notes from ${meetingUrl}: ${scrapeResult.error}\n\n`;
    }
  }

  // Step 3: Add instructions for the orchestrator
  output += '## Summary Instructions\n\n';
  output += 'Based on the calendar events and meeting notes above:\n';
  output += '1. Identify the key meeting(s) and their participants\n';
  output += '2. Summarize key discussion points and decisions made\n';
  output += '3. Extract action items with owners and deadlines\n';
  output += '4. After summarizing, consider using send_formatted_email to share the summary with attendees\n';
  output += '5. Optionally use schedule_event to create follow-up calendar events for action items\n';

  return { success: true, output: trace.format() + output };
}

/**
 * Skill 16: organize_event (Event_Concierge — multi-step coordination)
 * Searches venue, checks calendar, creates event with invites, sends emails.
 */
async function organizeEvent(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('organize_event');
  const eventType = sanitizeSkillInput(String(args.eventType || 'meeting'));
  const date = String(args.date || '');
  const startTime = String(args.startTime || '18:00');
  const duration = Math.min(Number(args.duration) || 2, 12);
  const attendees = (Array.isArray(args.attendees) ? args.attendees : []).map(String).filter(Boolean);
  const location = args.location ? sanitizeSkillInput(String(args.location)) : '';
  const cuisine = args.cuisine ? sanitizeSkillInput(String(args.cuisine)) : '';
  const budget = args.budget ? sanitizeSkillInput(String(args.budget)) : '';
  const notes = args.notes ? sanitizeSkillInput(String(args.notes), 500) : '';
  const provider = args.provider ? String(args.provider) : undefined;

  if (!date) {
    return { success: false, output: '', error: 'Missing required argument: date' };
  }
  if (attendees.length === 0) {
    return { success: false, output: '', error: 'Missing required argument: attendees (array of email addresses)' };
  }

  let output = '';
  let venueInfo = '';

  // Step 1: Search for venue (for dining events)
  const isDining = ['dinner', 'lunch', 'brunch', 'party', 'gathering'].includes(eventType.toLowerCase());
  if (isDining && location) {
    const searchQuery = `best ${cuisine || ''} restaurants ${location} ${budget || ''} ${eventType}`.trim();
    const venueStart = Date.now();
    const venueResults = await searchAndScrape(searchQuery, trace, 5, 2);
    trace.add('venue_search', `${venueResults.length} results`, Date.now() - venueStart);

    if (venueResults.length > 0) {
      venueInfo = '## Venue Options\n\n';
      for (let i = 0; i < Math.min(venueResults.length, 3); i++) {
        const v = venueResults[i];
        const domain = new URL(v.url).hostname;
        venueInfo += `${i + 1}. ${domain}: ${v.content.slice(0, 300).replace(/\s+/g, ' ')}\n`;
        venueInfo += `   Source: ${v.url}\n\n`;
      }
    }
  }

  // Step 2: Check calendar for conflicts
  const calStart = Date.now();
  const startIso = `${date}T${startTime.includes(':') ? startTime : startTime + ':00'}`;
  const calResult = await callEmailMcp('list_events', {
    startDate: `${date}T00:00:00`,
    endDate: `${date}T23:59:59`,
    count: 10,
  }, provider);

  if (calResult.success && calResult.output) {
    trace.add(`check_conflicts(${date})`, `${calResult.output.length} chars`, Date.now() - calStart);
  } else {
    trace.add(`check_conflicts(${date})`, calResult.error || 'no calendar', Date.now() - calStart);
  }

  // Step 3: Create calendar event
  const endHour = parseInt(startTime.split(':')[0]) + duration;
  const endIso = `${date}T${String(endHour).padStart(2, '0')}:${startTime.split(':')[1] || '00'}`;
  const eventTitle = `${eventType.charAt(0).toUpperCase() + eventType.slice(1)}${location ? ' at ' + location : ''}`;
  const eventBody = [
    `Event organized by your DAT agent.`,
    location ? `Location: ${location}` : '',
    cuisine ? `Cuisine: ${cuisine}` : '',
    budget ? `Budget: ${budget} per person` : '',
    notes ? `Notes: ${notes}` : '',
    `Attendees: ${attendees.length} people`,
  ].filter(Boolean).join('\n');

  const createStart = Date.now();
  const createResult = await callEmailMcp('create_event', {
    subject: eventTitle,
    start: startIso,
    end: endIso,
    location: location || undefined,
    body: eventBody,
    attendees,
  }, provider);

  if (createResult.success) {
    trace.add('create_event', 'OK — invites sent to attendees', Date.now() - createStart);
  } else {
    trace.add('create_event', `FAILED: ${createResult.error}`, Date.now() - createStart);
  }

  // Step 4: Send custom invitation email with details
  const emailBody = [
    `You're invited to a ${eventType}!`,
    '',
    `Date: ${date}`,
    `Time: ${startTime}`,
    `Duration: ${duration} hour(s)`,
    location ? `Location: ${location}` : '',
    cuisine ? `Cuisine: ${cuisine}` : '',
    notes ? `\nDetails: ${notes}` : '',
    '',
    venueInfo ? 'Top venue suggestions have been identified — see calendar invite for details.' : '',
    '',
    'This invitation was organized by your DAT agent.',
  ].filter(Boolean).join('\n');

  const emailStart = Date.now();
  const emailResult = await callEmailMcp('send_message', {
    to: attendees,
    subject: `${eventType.charAt(0).toUpperCase() + eventType.slice(1)} Invitation - ${date}`,
    body: emailBody,
  }, provider);

  if (emailResult.success) {
    trace.add('send_invitations', `sent to ${attendees.length} people`, Date.now() - emailStart);
  } else {
    trace.add('send_invitations', `FAILED: ${emailResult.error}`, Date.now() - emailStart);
  }

  // Compile output
  output = trace.format();
  output += `## Event Organized\n\n`;
  output += `**Type**: ${eventType}\n`;
  output += `**Date**: ${date} at ${startTime}\n`;
  output += `**Duration**: ${duration} hour(s)\n`;
  output += `**Attendees**: ${attendees.join(', ')}\n`;
  if (location) output += `**Location**: ${location}\n`;
  output += '\n';

  if (venueInfo) output += venueInfo + '\n';

  if (calResult.success && calResult.output) {
    output += `## Existing Events on ${date}\n\n${calResult.output}\n\n`;
  }

  output += '## Status\n';
  output += createResult.success ? '- ✅ Calendar event created with invites\n' : `- ❌ Calendar event failed: ${createResult.error}\n`;
  output += emailResult.success ? '- ✅ Invitation emails sent\n' : `- ❌ Invitation emails failed: ${emailResult.error}\n`;

  return { success: createResult.success || emailResult.success, output };
}

// ============================================================================
// Phase 2 Full Upgrades — Hotels, Calendar Slots, Inbox Triage, Price Watch
// ============================================================================

/**
 * Skill 17: search_hotels (Travel_Architect — full upgrade)
 * Structured hotel search with price/rating/amenity extraction.
 */
async function searchHotels(args: Record<string, unknown>): Promise<ToolResult> {
  const location = sanitizeSkillInput(String(args.location || ''));
  const checkIn = sanitizeSkillInput(String(args.checkIn || ''));
  const checkOut = sanitizeSkillInput(String(args.checkOut || ''));

  if (!location || !checkIn || !checkOut) {
    return { success: false, output: '', error: 'Missing required arguments: location, checkIn, checkOut' };
  }

  const maxPrice = args.maxPrice ? Number(args.maxPrice) : undefined;
  const amenities = args.amenities ? sanitizeSkillInput(String(args.amenities)) : '';

  const trace = new SkillTrace('search_hotels');
  const loc = parseLocation(location);

  // Build search query
  const queryParts = ['hotels in', location, checkIn, 'to', checkOut];
  if (maxPrice) queryParts.push(`under $${maxPrice}/night`);
  if (amenities) queryParts.push(amenities);
  const query = queryParts.join(' ');

  // Search and scrape hotel aggregators
  const results = await searchAndScrape(query, trace, 8, 4);

  if (results.length === 0) {
    return {
      success: true,
      output: trace.format() + `No hotel listings found for "${location}". Try broadening your search criteria.`,
    };
  }

  // Extract structured hotel data
  const extractStart = Date.now();
  const listings = extractHotelListings(results, maxPrice, loc);
  trace.add(
    'extract_hotels',
    `${listings.length} hotels from ${results.length} pages`,
    Date.now() - extractStart,
  );

  // Format output
  let output = '';
  if (listings.length > 0) {
    // Calculate stay duration
    let nights = 1;
    try {
      const d1 = new Date(checkIn);
      const d2 = new Date(checkOut);
      nights = Math.max(1, Math.round((d2.getTime() - d1.getTime()) / 86400000));
    } catch { /* ignore */ }

    output += `## Hotel Search Results — ${location}\n`;
    output += `**Dates:** ${checkIn} to ${checkOut} (${nights} night${nights > 1 ? 's' : ''})\n`;
    output += `Found **${listings.length}** option${listings.length === 1 ? '' : 's'}`;
    if (maxPrice) output += ` under **$${maxPrice}/night**`;
    output += '\n\n';

    // Quick comparison table
    if (listings.length >= 2) {
      output += '| # | Price/Night | Total Est. | Rating | Hotel |\n';
      output += '|---|-----------|-----------|--------|-------|\n';
      for (let i = 0; i < listings.length; i++) {
        const h = listings[i];
        const total = h.pricePerNight * nights;
        output += `| ${i + 1} | $${h.pricePerNight} | $${total} | ${h.rating || '—'} | ${h.name.slice(0, 40)} |\n`;
      }
      output += '\n';
    }

    // Detailed listings
    output += '### Detailed Options\n\n';
    output += listings.map((h, i) => {
      const totalCost = h.pricePerNight * nights;
      let line = `**${i + 1}. $${h.pricePerNight}/night** ($${totalCost} total for ${nights} nights) — ${h.name}`;
      if (h.rating) line += ` (${h.rating})`;
      if (h.amenities) line += `\n   🏨 Amenities: ${h.amenities}`;
      line += `\n   🔗 ${h.url}`;
      if (h.details) line += `\n   ${h.details}`;
      return line;
    }).join('\n\n');

    // Price analysis
    const prices = listings.map(h => h.pricePerNight);
    const avgPrice = Math.round(prices.reduce((a, b) => a + b, 0) / prices.length);
    output += `\n\n### Price Summary\n`;
    output += `- **Range:** $${Math.min(...prices)} — $${Math.max(...prices)}/night\n`;
    output += `- **Average:** $${avgPrice}/night ($${avgPrice * nights} total)\n`;
    output += `- **Best rate:** #${prices.indexOf(Math.min(...prices)) + 1} at $${Math.min(...prices)}/night\n`;

    // Booking tips
    output += `\n### Booking Tips\n`;
    output += `- **Book direct** for free cancellation and loyalty points (vs. third-party OTAs)\n`;
    output += `- **Price match:** Many hotels match lower OTA prices when called directly\n`;
    output += `- **Check taxes:** Listed prices often exclude 10-15% taxes and resort fees\n`;
    output += `- **Flexibility:** Rates can drop 10-25% closer to the date for unsold rooms\n`;
  } else {
    output += `## Hotel Search — No Results\n`;
    output += `Searched ${results.length} sites for hotels in ${location} but could not extract structured listings.\n`;
    output += '**Suggestions:** Try different dates, broader location, or higher price range.\n\n';
    output += 'Raw content from search results:\n\n';
    for (const r of results.slice(0, 2)) {
      output += `**Source:** ${r.url}\n${r.content.slice(0, 2000)}\n\n`;
    }
  }

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

/**
 * Skill 18: find_free_slots (Temporal_Planner — full upgrade)
 * Calendar gap analysis — returns available time windows.
 */
async function findFreeSlots(args: Record<string, unknown>): Promise<ToolResult> {
  const dateInput = sanitizeSkillInput(String(args.date || ''));
  if (!dateInput) {
    return { success: false, output: '', error: 'Missing required argument: date' };
  }

  const duration = Math.max(15, Math.min(Number(args.duration) || 60, 480)); // 15 min to 8 hours
  const preference = args.preference ? String(args.preference).toLowerCase() : '';
  const provider = args.provider ? String(args.provider) : undefined;

  const trace = new SkillTrace('find_free_slots');

  // Parse date or date range
  const rangeMatch = dateInput.match(/(\d{4}-\d{2}-\d{2})\s*(?:to|-)\s*(\d{4}-\d{2}-\d{2})/);
  let startDate: string;
  let endDate: string;
  if (rangeMatch) {
    startDate = rangeMatch[1];
    endDate = rangeMatch[2];
  } else {
    // Try to extract a single date
    const singleMatch = dateInput.match(/\d{4}-\d{2}-\d{2}/);
    startDate = singleMatch ? singleMatch[0] : dateInput;
    endDate = startDate;
  }

  // Fetch calendar events for the date range
  const calStart = Date.now();
  const calResult = await callEmailMcp('list_events', {
    startDate: `${startDate}T00:00:00`,
    endDate: `${endDate}T23:59:59`,
    count: 50,
  }, provider);
  trace.add('fetch_calendar', calResult.success ? 'ok' : `FAILED: ${calResult.error}`, Date.now() - calStart);

  if (!calResult.success) {
    return {
      success: false,
      output: trace.format(),
      error: `Failed to fetch calendar: ${calResult.error}`,
    };
  }

  // Parse events from email-mcp output format:
  // [1] Meeting Title
  //     2026-03-15T10:00:00 — 2026-03-15T11:00:00
  interface CalEvent {
    title: string;
    start: Date;
    end: Date;
  }

  const events: CalEvent[] = [];
  const eventRegex = /\[\d+\]\s+(.+)\n\s+(\S+)\s+[—–-]\s+(\S+)/g;
  let eventMatch;
  while ((eventMatch = eventRegex.exec(calResult.output)) !== null) {
    const start = new Date(eventMatch[2]);
    const end = new Date(eventMatch[3]);
    if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
      events.push({ title: eventMatch[1].trim(), start, end });
    }
  }

  trace.add('parse_events', `${events.length} events parsed`, 0);

  // Preference windows (hours)
  const prefWindows: Record<string, [number, number]> = {
    morning: [8, 12],
    afternoon: [12, 17],
    evening: [17, 21],
  };
  const workStart = preference && prefWindows[preference] ? prefWindows[preference][0] : 8;
  const workEnd = preference && prefWindows[preference] ? prefWindows[preference][1] : 18;

  // Generate free slots for each day in range
  interface FreeSlot {
    date: string;
    dayLabel: string;
    startTime: string;
    endTime: string;
    durationMin: number;
  }

  const slots: FreeSlot[] = [];
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const current = new Date(startDate + 'T00:00:00');
  const last = new Date(endDate + 'T00:00:00');

  while (current <= last) {
    const dateStr = current.toISOString().slice(0, 10);
    const dayLabel = days[current.getDay()];

    // Get events for this day, sorted by start time
    const dayEvents = events
      .filter(e => e.start.toISOString().slice(0, 10) === dateStr)
      .sort((a, b) => a.start.getTime() - b.start.getTime());

    // Walk through the day finding gaps
    const dayStart = new Date(`${dateStr}T${String(workStart).padStart(2, '0')}:00:00`);
    const dayEnd = new Date(`${dateStr}T${String(workEnd).padStart(2, '0')}:00:00`);

    let cursor = dayStart;

    for (const evt of dayEvents) {
      // If event starts after cursor, there's a gap
      if (evt.start > cursor && evt.start <= dayEnd) {
        const gapEnd = evt.start < dayEnd ? evt.start : dayEnd;
        const gapMin = (gapEnd.getTime() - cursor.getTime()) / 60000;
        if (gapMin >= duration) {
          slots.push({
            date: dateStr,
            dayLabel,
            startTime: cursor.toTimeString().slice(0, 5),
            endTime: gapEnd.toTimeString().slice(0, 5),
            durationMin: Math.round(gapMin),
          });
        }
      }
      // Advance cursor past the event
      if (evt.end > cursor) {
        cursor = evt.end;
      }
    }

    // Gap after last event until end of day
    if (cursor < dayEnd) {
      const gapMin = (dayEnd.getTime() - cursor.getTime()) / 60000;
      if (gapMin >= duration) {
        slots.push({
          date: dateStr,
          dayLabel,
          startTime: cursor.toTimeString().slice(0, 5),
          endTime: dayEnd.toTimeString().slice(0, 5),
          durationMin: Math.round(gapMin),
        });
      }
    }

    current.setDate(current.getDate() + 1);
  }

  trace.add('find_gaps', `${slots.length} free slots found (>= ${duration}min)`, 0);

  // Format output
  let output = '';
  if (slots.length === 0) {
    output += `No free slots of ${duration}+ minutes found`;
    output += startDate === endDate ? ` on ${startDate}` : ` from ${startDate} to ${endDate}`;
    if (preference) output += ` (${preference} preference)`;
    output += `.\n\n${events.length} events occupy the calendar. Consider widening the date range or reducing duration.`;
  } else {
    output += `Found ${slots.length} available slot${slots.length === 1 ? '' : 's'}`;
    output += ` (${duration}+ minutes)`;
    output += startDate === endDate ? ` on ${startDate}` : ` from ${startDate} to ${endDate}`;
    if (preference) output += ` [${preference}]`;
    output += ':\n\n';

    output += slots.map((s, i) => {
      const hrs = Math.floor(s.durationMin / 60);
      const mins = s.durationMin % 60;
      const durLabel = hrs > 0
        ? (mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`)
        : `${mins}m`;
      const fullDay = s.startTime === `${String(workStart).padStart(2, '0')}:00` &&
                       s.endTime === `${String(workEnd).padStart(2, '0')}:00`;
      return `${i + 1}. ${s.dayLabel} ${s.date}: ${s.startTime} - ${s.endTime} (${durLabel})${fullDay ? ' — full day free' : ''}`;
    }).join('\n');

    output += '\n\nTip: Use schedule_event to book one of these slots.';
  }

  return {
    success: true,
    output: trace.format() + output,
  };
}

/**
 * Skill 19: triage_inbox (Inbox_Gatekeeper — full upgrade)
 * Urgency scoring + categorization of inbox messages.
 */
async function triageInbox(args: Record<string, unknown>): Promise<ToolResult> {
  const maxCount = Math.min(Math.max(Number(args.maxCount) || 20, 5), 50);
  const provider = args.provider ? String(args.provider) : undefined;

  const trace = new SkillTrace('triage_inbox');

  // Fetch inbox messages
  const fetchStart = Date.now();
  const inboxResult = await callEmailMcp('list_messages', {
    folder: 'Inbox',
    count: maxCount,
  }, provider);
  trace.add('fetch_inbox', inboxResult.success ? 'ok' : `FAILED: ${inboxResult.error}`, Date.now() - fetchStart);

  if (!inboxResult.success) {
    return {
      success: false,
      output: trace.format(),
      error: `Failed to fetch inbox: ${inboxResult.error}`,
    };
  }

  // Parse email-mcp output format:
  // [1] Subject Line [UNREAD] 📎
  //     From: sender@email.com
  //     Date: 2026-02-23T10:00:00
  //     Preview: First 120 chars...
  //     ID: AAMk...
  interface ParsedMessage {
    index: number;
    subject: string;
    isUnread: boolean;
    hasAttachment: boolean;
    from: string;
    date: string;
    preview: string;
    id: string;
    urgency: number;    // 1=low, 2=medium, 3=high
    category: string;
  }

  const messages: ParsedMessage[] = [];
  const msgRegex = /\[(\d+)\]\s+(.+?)\n\s+From:\s+(.+)\n\s+Date:\s+(.+)\n\s+Preview:\s+(.+)\n\s+ID:\s+(.+)/g;
  let msgMatch;

  while ((msgMatch = msgRegex.exec(inboxResult.output)) !== null) {
    const rawSubject = msgMatch[2].trim();
    const isUnread = rawSubject.includes('[UNREAD]');
    const hasAttachment = rawSubject.includes('📎');
    const subject = rawSubject.replace(/\s*\[UNREAD\]\s*/g, '').replace(/\s*📎\s*/g, '').trim();
    const from = msgMatch[3].trim();
    const date = msgMatch[4].trim();
    const preview = msgMatch[5].trim();
    const id = msgMatch[6].trim();

    // Urgency scoring (deterministic rules)
    const subjectLower = subject.toLowerCase();
    const fromLower = from.toLowerCase();
    let urgency = 2; // default medium
    let category = 'other';

    // HIGH priority keywords
    const highKeywords = /\b(urgent|asap|deadline|overdue|action\s*required|expiring|critical|emergency|immediately|time[\s-]*sensitive)\b/i;
    if (highKeywords.test(subject)) {
      urgency = 3;
      category = 'action_required';
    }

    // Stale unread (unread + older than 24h)
    const msgDate = new Date(date);
    const ageHours = isNaN(msgDate.getTime()) ? 0 : (Date.now() - msgDate.getTime()) / 3600000;
    if (isUnread && ageHours > 24 && urgency < 3) {
      urgency = 3;
      if (category === 'other') category = 'action_required';
    }

    // LOW priority keywords (only if not already high)
    const lowKeywords = /\b(newsletter|unsubscribe|promo|notification|digest|automated|noreply|no-reply|marketing|updates?\sfrom)\b/i;
    if (lowKeywords.test(subject) || lowKeywords.test(fromLower)) {
      if (urgency < 3) {
        urgency = 1;
        category = /\b(promo|deal|offer|sale|discount|coupon|save)\b/i.test(subject) ? 'promotional' : 'informational';
      }
    }

    // MEDIUM: active conversations
    if (/^(Re|Fwd|FW):/i.test(subject) && urgency === 2) {
      category = 'conversation';
    }

    // MEDIUM: calendar-related
    if (/\b(meeting|invite|calendar|schedule|call|standup|sync)\b/i.test(subject) && urgency === 2) {
      category = category === 'other' ? 'conversation' : category;
    }

    // Attachment bump (if not already low)
    if (hasAttachment && urgency === 2) {
      // Attachments suggest something actionable
    }

    messages.push({ index: parseInt(msgMatch[1]), subject, isUnread, hasAttachment, from, date, preview, id, urgency, category });
  }

  trace.add('score_messages', `${messages.length} messages scored`, 0);

  if (messages.length === 0) {
    return {
      success: true,
      output: trace.format() + 'No messages found in inbox to triage.\n\nRaw inbox response:\n' + inboxResult.output.slice(0, 2000),
    };
  }

  // Sort: urgency desc, then unread first, then newest first
  messages.sort((a, b) => {
    if (b.urgency !== a.urgency) return b.urgency - a.urgency;
    if (a.isUnread !== b.isUnread) return a.isUnread ? -1 : 1;
    return new Date(b.date).getTime() - new Date(a.date).getTime();
  });

  // Group by category
  const groups: Record<string, ParsedMessage[]> = {
    action_required: [],
    conversation: [],
    informational: [],
    promotional: [],
    other: [],
  };
  for (const msg of messages) {
    groups[msg.category].push(msg);
  }

  // Format triage report
  let output = `## Inbox Triage — ${messages.length} messages analyzed\n\n`;

  const formatMsg = (msg: ParsedMessage, idx: number) => {
    const unread = msg.isUnread ? '[UNREAD] ' : '';
    const attach = msg.hasAttachment ? ' 📎' : '';
    const ago = formatTimeAgo(new Date(msg.date));
    return `${idx}. ${unread}"${msg.subject}"${attach} from ${msg.from} (${ago})`;
  };

  let globalIdx = 1;

  if (groups.action_required.length > 0) {
    output += `### Action Required (${groups.action_required.length})\n`;
    for (const msg of groups.action_required) {
      output += formatMsg(msg, globalIdx++) + '\n';
    }
    output += '\n';
  }

  if (groups.conversation.length > 0) {
    output += `### Active Conversations (${groups.conversation.length})\n`;
    for (const msg of groups.conversation) {
      output += formatMsg(msg, globalIdx++) + '\n';
    }
    output += '\n';
  }

  if (groups.informational.length > 0) {
    output += `### Informational (${groups.informational.length})\n`;
    for (const msg of groups.informational) {
      output += formatMsg(msg, globalIdx++) + '\n';
    }
    output += '\n';
  }

  if (groups.promotional.length > 0) {
    output += `### Promotional (${groups.promotional.length})\n`;
    for (const msg of groups.promotional) {
      output += formatMsg(msg, globalIdx++) + '\n';
    }
    output += '\n';
  }

  if (groups.other.length > 0) {
    output += `### Other (${groups.other.length})\n`;
    for (const msg of groups.other) {
      output += formatMsg(msg, globalIdx++) + '\n';
    }
    output += '\n';
  }

  // Summary stats
  output += '### Summary\n';
  const counts = Object.entries(groups)
    .filter(([, msgs]) => msgs.length > 0)
    .map(([cat, msgs]) => `**${msgs.length}** ${cat.replace(/_/g, ' ')}`)
    .join(' | ');
  output += `${counts}\n\n`;

  // Suggested actions based on triage results
  output += '### Suggested Next Steps\n';
  if (groups.action_required.length > 0) {
    output += `- **${groups.action_required.length} message${groups.action_required.length > 1 ? 's' : ''} need${groups.action_required.length === 1 ? 's' : ''} your response** — say "reply to #1" or "draft a response to the first email"\n`;
  }
  if (groups.conversation.length > 0) {
    output += `- **${groups.conversation.length} active conversation${groups.conversation.length > 1 ? 's' : ''}** — say "read message #X" for details, or "reply to #X"\n`;
  }
  if (groups.promotional.length > 0 && groups.promotional.length >= 3) {
    output += `- **${groups.promotional.length} promotional emails** — consider unsubscribing from newsletters you don't read\n`;
  }
  output += `- Say "check inbox" again later to see what's new\n`;

  return {
    success: true,
    output: trace.format() + truncateOutput(output, 15000),
  };
}

/**
 * Skill 20: watch_price (Trend_Analyst — full upgrade)
 * Creates a persistent MonitoringJob for price change detection.
 */
async function watchPrice(args: Record<string, unknown>): Promise<ToolResult> {
  const query = sanitizeSkillInput(String(args.query || ''));
  if (!query) {
    return { success: false, output: '', error: 'Missing required argument: query (product name)' };
  }

  const targetPrice = args.targetPrice ? Number(args.targetPrice) : undefined;
  const intervalMinutes = Math.max(60, Math.min(Number(args.intervalMinutes) || 360, 1440));
  const maxAlerts = Math.max(1, Math.min(Number(args.maxAlerts) || 5, 20));
  let watchUrl = args.url ? String(args.url).trim() : '';

  const trace = new SkillTrace('watch_price');

  // If no URL provided, search for a product page
  if (!watchUrl) {
    const searchStart = Date.now();
    const searchResult = await doSearch(`${query} price buy`, 3);
    trace.add('search_product_url', searchResult.success ? 'ok' : 'failed', Date.now() - searchStart);

    if (searchResult.success) {
      const urls = extractUrlsFromSearch(searchResult.output);
      if (urls.length > 0) {
        watchUrl = urls[0];
        trace.add('auto_detect_url', watchUrl, 0);
      }
    }
  }

  if (!watchUrl || !watchUrl.startsWith('https://')) {
    return {
      success: false,
      output: trace.format(),
      error: `Could not find a valid product URL for "${query}". Provide a specific URL with the "url" parameter.`,
    };
  }

  // Create MonitoringJob via Prisma
  const createStart = Date.now();
  try {
    const agent = DATFrameworkAgent.getInstance();
    const agentDid = agent.isReady() ? agent.getDID() : '';

    const monitor = await prisma.monitoringJob.create({
      data: {
        name: `Price Watch: ${query.slice(0, 100)}`,
        type: 'web_scrape',
        target: watchUrl,
        intervalMinutes,
        // conditions omitted — web_scrape uses SHA-256 hash diff to detect ANY content change
        enabled: true,
        maxConsecutiveAlerts: maxAlerts,
        createdBy: '__skill__',
        organizationDid: ORG_DID,
        agentDid,
        nextRunAt: new Date(), // First check on next worker cycle
      },
    });

    trace.add('create_monitor', `ID: ${monitor.id}`, Date.now() - createStart);

    const domain = new URL(watchUrl).hostname;
    let output = `## Price Watch Created\n\n`;
    output += `**Product**: ${query}\n`;
    output += `**Watching**: ${domain}\n`;
    output += `**URL**: ${watchUrl}\n`;
    output += `**Check interval**: Every ${intervalMinutes} minutes`;
    if (intervalMinutes >= 60) {
      const hrs = Math.round(intervalMinutes / 60 * 10) / 10;
      output += ` (${hrs}h)`;
    }
    output += '\n';
    if (targetPrice) {
      output += `**Target price**: $${targetPrice} (for reference in alerts)\n`;
    }
    output += `**Max alerts**: ${maxAlerts} consecutive (then auto-pauses)\n`;
    output += `**Monitor ID**: ${monitor.id}\n\n`;
    output += `The background monitoring worker will check this URL periodically. `;
    output += `When the page content changes (indicating potential price updates), you'll receive a Telegram alert.\n`;
    output += `Use track_price to check the current price at any time.`;

    return { success: true, output: trace.format() + output };
  } catch (error: any) {
    trace.add('create_monitor', `FAILED: ${error.message}`, Date.now() - createStart);
    return {
      success: false,
      output: trace.format(),
      error: `Failed to create price watch: ${error.message}`,
    };
  }
}

// ============================================================================
// Plan Meals — Structured weekly meal plan with shopping list
// Pure computation skill — no web scraping or API calls needed
// ============================================================================

interface Meal {
  name: string;
  proteinG: number; // grams of protein per serving (1 person)
}

interface MealPlanDay {
  day: string;
  breakfast: Meal;
  lunch: Meal;
  dinner: Meal;
  dailyProtein: number; // total protein grams for non-veg adult
  // Veg alternatives for mixed-diet households
  vegLunch?: Meal;
  vegDinner?: Meal;
  vegDailyProtein?: number; // total protein grams for veg adult
}

interface GroceryItem {
  item: string;
  quantity: string;
  estimatedCost: number;
  category: string;
}

// Meal databases organized by protein type — each meal includes protein grams per serving (1 person)
type MealList = Meal[];
type MealCategory = { breakfasts: MealList; lunches: MealList; dinners: MealList };
type CuisineMealDB = Record<string, MealCategory>;

// Default (American/Western) meal database
const DEFAULT_MEAL_DB: CuisineMealDB = {
  chicken: {
    breakfasts: [
      { name: 'Chicken sausage breakfast burrito with eggs and peppers', proteinG: 32 },
      { name: 'Chicken and veggie egg muffins (3 pieces)', proteinG: 28 },
      { name: 'Chicken congee with ginger, scallions, and egg', proteinG: 26 },
    ],
    lunches: [
      { name: 'Grilled chicken Caesar salad with Parmesan', proteinG: 42 },
      { name: 'Chicken quesadillas with black beans and cheese', proteinG: 38 },
      { name: 'Chicken stir-fry rice bowl with broccoli and egg', proteinG: 40 },
      { name: 'BBQ chicken wraps with coleslaw', proteinG: 35 },
      { name: 'Chicken noodle soup with crusty bread', proteinG: 30 },
      { name: 'Chicken and avocado grain bowl with chickpeas', proteinG: 44 },
    ],
    dinners: [
      { name: 'Baked lemon herb chicken thighs with roasted potatoes and green beans', proteinG: 45 },
      { name: 'Chicken tikka masala with basmati rice and naan', proteinG: 40 },
      { name: 'One-pot chicken pasta with garlic and spinach', proteinG: 38 },
      { name: 'Chicken fajitas with bell peppers, onions, and tortillas', proteinG: 42 },
      { name: 'Honey garlic chicken with steamed broccoli and rice', proteinG: 40 },
      { name: 'Chicken parmesan with spaghetti and side salad', proteinG: 48 },
      { name: 'Slow cooker chicken tacos with salsa and cilantro', proteinG: 36 },
    ],
  },
  fish: {
    breakfasts: [
      { name: 'Smoked salmon toast with cream cheese and capers', proteinG: 25 },
      { name: 'Tuna egg scramble with herbs', proteinG: 30 },
    ],
    lunches: [
      { name: 'Tuna salad sandwich on whole wheat', proteinG: 32 },
      { name: 'Salmon poke bowl with rice and edamame', proteinG: 38 },
      { name: 'Fish tacos with cabbage slaw', proteinG: 28 },
      { name: 'Shrimp and avocado salad with quinoa', proteinG: 34 },
    ],
    dinners: [
      { name: 'Pan-seared salmon with asparagus and quinoa', proteinG: 45 },
      { name: 'Baked tilapia with lemon butter, rice, and steamed veggies', proteinG: 38 },
      { name: 'Shrimp stir-fry with noodles and vegetables', proteinG: 32 },
      { name: 'Fish and chips with tartar sauce and coleslaw', proteinG: 35 },
      { name: 'Garlic butter shrimp pasta with Parmesan', proteinG: 36 },
    ],
  },
  veg: {
    breakfasts: [
      { name: 'Vegetable frittata with bell peppers, onions, and cheese (3 eggs)', proteinG: 24 },
      { name: 'Overnight oats with Greek yogurt, nuts, and berries', proteinG: 20 },
      { name: 'Avocado toast on whole wheat with 2 fried eggs', proteinG: 22 },
      { name: 'Banana protein pancakes (with Greek yogurt)', proteinG: 18 },
      { name: 'Greek yogurt parfait with granola, nuts, and seeds', proteinG: 22 },
      { name: 'Spinach and mushroom scrambled eggs (3 eggs) with cheese', proteinG: 26 },
      { name: 'Smoothie bowl with protein powder, banana, and granola', proteinG: 24 },
    ],
    lunches: [
      { name: 'Caprese sandwich with fresh mozzarella and basil', proteinG: 18 },
      { name: 'Black bean and corn burrito bowl with cheese and Greek yogurt', proteinG: 22 },
      { name: 'Vegetable stir-fry with tofu and rice', proteinG: 20 },
      { name: 'Mediterranean hummus wrap with chickpeas and feta', proteinG: 18 },
      { name: 'Grilled cheese with lentil soup', proteinG: 22 },
      { name: 'Spinach and feta stuffed pita with bean salad', proteinG: 20 },
      { name: 'Pasta primavera with chickpeas and Parmesan', proteinG: 22 },
    ],
    dinners: [
      { name: 'Vegetable curry with chickpeas and basmati rice', proteinG: 18 },
      { name: 'Stuffed bell peppers with rice, beans, and cheese', proteinG: 20 },
      { name: 'Eggplant parmesan with garlic bread and side salad', proteinG: 18 },
      { name: 'Mushroom risotto with Parmesan and side of roasted chickpeas', proteinG: 22 },
      { name: 'Bean and cheese enchiladas with Spanish rice', proteinG: 24 },
      { name: 'Vegetable pad Thai with tofu and peanuts', proteinG: 20 },
      { name: 'Lentil soup with crusty bread and side salad', proteinG: 20 },
      { name: 'Pasta with marinara, white beans, and mozzarella', proteinG: 22 },
    ],
  },
  beef: {
    breakfasts: [
      { name: 'Breakfast steak and eggs with hash browns', proteinG: 45 },
    ],
    lunches: [
      { name: 'Classic cheeseburger with fries', proteinG: 38 },
      { name: 'Beef and broccoli rice bowl', proteinG: 36 },
      { name: 'Steak quesadillas with peppers and cheese', proteinG: 40 },
    ],
    dinners: [
      { name: 'Spaghetti Bolognese with garlic bread', proteinG: 38 },
      { name: 'Beef stew with potatoes and carrots', proteinG: 40 },
      { name: 'Korean beef bulgogi with steamed rice', proteinG: 42 },
      { name: 'Beef tacos with lettuce, cheese, and salsa', proteinG: 36 },
      { name: 'Meatloaf with mashed potatoes and green beans', proteinG: 42 },
    ],
  },
  pork: {
    breakfasts: [
      { name: 'Bacon and egg breakfast sandwich (3 eggs, 4 strips)', proteinG: 32 },
      { name: 'Sausage and cheese breakfast casserole', proteinG: 28 },
    ],
    lunches: [
      { name: 'Pulled pork sandwich with coleslaw', proteinG: 35 },
      { name: 'Ham and cheese panini with soup', proteinG: 30 },
      { name: 'BLT wraps with ranch', proteinG: 22 },
    ],
    dinners: [
      { name: 'Pork chops with mashed potatoes and steamed broccoli', proteinG: 42 },
      { name: 'Pork fried rice with vegetables and egg', proteinG: 35 },
      { name: 'BBQ pulled pork sliders with coleslaw', proteinG: 38 },
      { name: 'Pork tenderloin with roasted sweet potatoes', proteinG: 40 },
    ],
  },
  tofu: {
    breakfasts: [
      { name: 'Tofu scramble with spinach, mushrooms, and nutritional yeast', proteinG: 22 },
      { name: 'Silken tofu smoothie with protein powder and berries', proteinG: 24 },
    ],
    lunches: [
      { name: 'Crispy tofu banh mi sandwich with edamame', proteinG: 24 },
      { name: 'Tofu and vegetable fried rice with edamame', proteinG: 22 },
      { name: 'Marinated tofu salad bowl with quinoa and chickpeas', proteinG: 26 },
    ],
    dinners: [
      { name: 'General Tso tofu with steamed rice and broccoli', proteinG: 22 },
      { name: 'Tofu tikka masala with rice and naan', proteinG: 20 },
      { name: 'Sesame tofu stir-fry with noodles and edamame', proteinG: 24 },
      { name: 'Tofu and chickpea curry with coconut rice', proteinG: 24 },
    ],
  },
};

// Indian cuisine meal database — authentic dishes with protein estimates per serving
const INDIAN_MEAL_DB: CuisineMealDB = {
  chicken: {
    breakfasts: [
      { name: 'Chicken keema paratha with raita', proteinG: 28 },
      { name: 'Chicken egg roll (Kolkata style) with chai', proteinG: 24 },
      { name: 'Masala chicken omelette with toast', proteinG: 30 },
    ],
    lunches: [
      { name: 'Chicken biryani with raita and salad', proteinG: 42 },
      { name: 'Chicken curry with roti (2 pieces)', proteinG: 38 },
      { name: 'Tandoori chicken wrap with mint chutney', proteinG: 35 },
      { name: 'Chicken fried rice with manchurian', proteinG: 32 },
      { name: 'Chicken tikka plate with dal and rice', proteinG: 40 },
      { name: 'Butter chicken with jeera rice', proteinG: 38 },
    ],
    dinners: [
      { name: 'Butter chicken with naan (2 pieces) and onion salad', proteinG: 48 },
      { name: 'Chicken tikka masala with basmati rice and raita', proteinG: 45 },
      { name: 'Chicken korma with roti (2) and dal fry', proteinG: 44 },
      { name: 'Chicken chettinad with steamed rice and papad', proteinG: 42 },
      { name: 'Kadhai chicken with roti (2) and boondi raita', proteinG: 40 },
      { name: 'Chicken do pyaza with jeera rice and salad', proteinG: 42 },
      { name: 'Tandoori chicken with mint chutney, naan, and dal', proteinG: 50 },
    ],
  },
  fish: {
    breakfasts: [
      { name: 'Fish cutlet with bread and chutney', proteinG: 22 },
      { name: 'Masala scrambled eggs with smoked fish', proteinG: 28 },
    ],
    lunches: [
      { name: 'Fish curry (machher jhol) with steamed rice', proteinG: 32 },
      { name: 'Goan fish curry with rice', proteinG: 30 },
      { name: 'Fish fry with dal rice', proteinG: 34 },
      { name: 'Prawn masala with roti', proteinG: 28 },
    ],
    dinners: [
      { name: 'Kerala fish curry with appam', proteinG: 38 },
      { name: 'Tandoori fish with mint rice and raita', proteinG: 40 },
      { name: 'Prawn biryani with raita', proteinG: 36 },
      { name: 'Fish tikka with dal makhani and naan', proteinG: 42 },
      { name: 'Pomfret fry with rasam rice and papad', proteinG: 38 },
    ],
  },
  veg: {
    breakfasts: [
      { name: 'Aloo paratha (2) with curd and pickle', proteinG: 14 },
      { name: 'Poha with peanuts, sev, and lemon', proteinG: 10 },
      { name: 'Idli (4) with sambar and coconut chutney', proteinG: 16 },
      { name: 'Moong dal cheela (2) with green chutney', proteinG: 18 },
      { name: 'Besan cheela (2) with curd and pickle', proteinG: 16 },
      { name: 'Upma with vegetables, peanuts, and coconut', proteinG: 12 },
      { name: 'Masala dosa with sambar and chutney', proteinG: 14 },
      { name: 'Paneer paratha (2) with curd', proteinG: 22 },
      { name: 'Chole bhature (2) with onion salad', proteinG: 18 },
    ],
    lunches: [
      { name: 'Rajma chawal (kidney beans with rice) and salad', proteinG: 22 },
      { name: 'Chole with rice and raita', proteinG: 20 },
      { name: 'Dal tadka with jeera rice and papad', proteinG: 18 },
      { name: 'Paneer tikka wrap with mint chutney', proteinG: 24 },
      { name: 'Vegetable biryani with raita and papad', proteinG: 16 },
      { name: 'Paneer butter masala with roti (2)', proteinG: 26 },
      { name: 'Sambar rice with poriyal and papad', proteinG: 16 },
      { name: 'Dal makhani with naan (2)', proteinG: 22 },
    ],
    dinners: [
      { name: 'Palak paneer with roti (2) and dal', proteinG: 28 },
      { name: 'Chana masala with jeera rice and raita', proteinG: 22 },
      { name: 'Paneer tikka masala with naan (2) and onion salad', proteinG: 30 },
      { name: 'Dal fry with roti (2), sabzi, and papad', proteinG: 20 },
      { name: 'Malai kofta with rice and boondi raita', proteinG: 22 },
      { name: 'Kadai paneer with roti (2) and dal tadka', proteinG: 28 },
      { name: 'Mixed dal khichdi with ghee, papad, and pickle', proteinG: 20 },
      { name: 'Aloo gobi with roti (2), dal, and salad', proteinG: 18 },
    ],
  },
  tofu: {
    breakfasts: [
      { name: 'Tofu bhurji (scramble) with paratha', proteinG: 22 },
      { name: 'Tofu dosa with sambar', proteinG: 18 },
    ],
    lunches: [
      { name: 'Tofu tikka with dal rice', proteinG: 24 },
      { name: 'Tofu stir-fry with roti and raita', proteinG: 22 },
      { name: 'Tofu biryani with raita', proteinG: 20 },
    ],
    dinners: [
      { name: 'Tofu makhani with jeera rice and naan', proteinG: 24 },
      { name: 'Tofu palak with roti (2) and dal', proteinG: 26 },
      { name: 'Tofu kadai masala with rice and papad', proteinG: 22 },
      { name: 'Tofu keema with roti (2) and salad', proteinG: 24 },
    ],
  },
};

// Mexican cuisine meal database
const MEXICAN_MEAL_DB: CuisineMealDB = {
  chicken: {
    breakfasts: [
      { name: 'Chilaquiles with shredded chicken, eggs, and salsa verde', proteinG: 34 },
      { name: 'Chicken breakfast burrito with eggs, beans, and cheese', proteinG: 36 },
      { name: 'Huevos rancheros with chicken tinga', proteinG: 30 },
    ],
    lunches: [
      { name: 'Chicken burrito bowl with rice, beans, and guacamole', proteinG: 42 },
      { name: 'Chicken enchiladas with rice and refried beans', proteinG: 38 },
      { name: 'Pollo asado tacos (3) with cilantro and onion', proteinG: 36 },
      { name: 'Chicken tostadas with beans, lettuce, and crema', proteinG: 34 },
      { name: 'Chicken pozole with tostadas', proteinG: 35 },
      { name: 'Chicken quesadillas with pico de gallo and beans', proteinG: 38 },
    ],
    dinners: [
      { name: 'Chicken mole with Mexican rice and tortillas', proteinG: 45 },
      { name: 'Chicken fajitas with bell peppers, rice, and beans', proteinG: 44 },
      { name: 'Pollo en salsa roja with rice and refried beans', proteinG: 42 },
      { name: 'Chicken tamales (3) with salsa and beans', proteinG: 38 },
      { name: 'Chicken flautas with guacamole, crema, and rice', proteinG: 40 },
      { name: 'Arroz con pollo (chicken rice) with salad', proteinG: 42 },
      { name: 'Chicken tinga tacos (4) with beans and cheese', proteinG: 44 },
    ],
  },
  beef: {
    breakfasts: [
      { name: 'Machaca con huevo (dried beef with eggs) and tortillas', proteinG: 38 },
    ],
    lunches: [
      { name: 'Carne asada tacos (3) with guacamole and beans', proteinG: 40 },
      { name: 'Beef barbacoa burrito with rice and beans', proteinG: 42 },
      { name: 'Beef tostadas with beans and salsa', proteinG: 36 },
    ],
    dinners: [
      { name: 'Carne asada with elote, rice, and beans', proteinG: 48 },
      { name: 'Birria tacos (4) with consomé', proteinG: 44 },
      { name: 'Beef enchiladas suizas with rice', proteinG: 40 },
      { name: 'Picadillo with rice and tortillas', proteinG: 38 },
      { name: 'Chile relleno stuffed with beef and cheese, rice and beans', proteinG: 42 },
    ],
  },
  pork: {
    breakfasts: [
      { name: 'Chorizo con huevo with warm tortillas', proteinG: 30 },
      { name: 'Breakfast torta with ham, egg, and beans', proteinG: 28 },
    ],
    lunches: [
      { name: 'Carnitas tacos (3) with salsa and onion', proteinG: 36 },
      { name: 'Al pastor burrito with pineapple and beans', proteinG: 38 },
      { name: 'Pork tamales (3) with beans', proteinG: 32 },
    ],
    dinners: [
      { name: 'Carnitas plate with rice, beans, and tortillas', proteinG: 44 },
      { name: 'Cochinita pibil tacos (4) with pickled onion', proteinG: 40 },
      { name: 'Chile verde (pork green chile) with rice and tortillas', proteinG: 42 },
      { name: 'Pork enchiladas with mole and beans', proteinG: 38 },
    ],
  },
  fish: {
    breakfasts: [
      { name: 'Shrimp scramble with tortillas and salsa', proteinG: 28 },
    ],
    lunches: [
      { name: 'Fish tacos (3) with cabbage slaw and lime crema', proteinG: 30 },
      { name: 'Shrimp ceviche tostadas with avocado', proteinG: 26 },
      { name: 'Camarones a la diabla with rice', proteinG: 32 },
    ],
    dinners: [
      { name: 'Pescado a la Veracruzana with rice', proteinG: 38 },
      { name: 'Shrimp fajitas with rice, beans, and tortillas', proteinG: 36 },
      { name: 'Grilled fish tacos (4) with mango salsa and beans', proteinG: 34 },
      { name: 'Camarones al mojo de ajo with rice and salad', proteinG: 36 },
    ],
  },
  veg: {
    breakfasts: [
      { name: 'Chilaquiles verdes with eggs, crema, and beans', proteinG: 22 },
      { name: 'Huevos rancheros with beans and tortillas', proteinG: 20 },
      { name: 'Breakfast quesadilla with eggs, cheese, and salsa', proteinG: 22 },
      { name: 'Molletes (beans and cheese on bolillo) with pico', proteinG: 18 },
      { name: 'Scrambled eggs with nopales and tortillas', proteinG: 20 },
      { name: 'Enfrijoladas with cheese and crema', proteinG: 18 },
    ],
    lunches: [
      { name: 'Bean and cheese burrito with rice and guacamole', proteinG: 22 },
      { name: 'Cheese enchiladas with rice and beans', proteinG: 20 },
      { name: 'Veggie fajita bowl with beans and rice', proteinG: 18 },
      { name: 'Black bean tostadas with cheese and salsa', proteinG: 20 },
      { name: 'Quesadillas with mushrooms, cheese, and beans', proteinG: 22 },
      { name: 'Sopes with beans, cheese, lettuce, and crema', proteinG: 18 },
    ],
    dinners: [
      { name: 'Chile relleno with cheese, rice, and beans', proteinG: 22 },
      { name: 'Vegetable enchiladas with mole and beans', proteinG: 20 },
      { name: 'Rajas con crema with rice and tortillas', proteinG: 16 },
      { name: 'Bean and cheese tamales (3) with salsa roja', proteinG: 22 },
      { name: 'Nopales salad with queso fresco, rice, and beans', proteinG: 18 },
      { name: 'Veggie burrito with beans, rice, and guacamole', proteinG: 22 },
    ],
  },
  tofu: {
    breakfasts: [
      { name: 'Tofu scramble ranchero with tortillas and beans', proteinG: 22 },
    ],
    lunches: [
      { name: 'Tofu burrito bowl with beans, rice, and salsa', proteinG: 24 },
      { name: 'Crispy tofu tacos (3) with guacamole', proteinG: 22 },
    ],
    dinners: [
      { name: 'Tofu al pastor bowl with rice and beans', proteinG: 24 },
      { name: 'Tofu enchiladas with beans and rice', proteinG: 22 },
      { name: 'Tofu fajitas with peppers, rice, and beans', proteinG: 24 },
    ],
  },
};

// Asian cuisine meal database (Chinese, Japanese, Thai, Korean, Vietnamese)
const ASIAN_MEAL_DB: CuisineMealDB = {
  chicken: {
    breakfasts: [
      { name: 'Chicken congee with ginger, scallions, and soy egg', proteinG: 28 },
      { name: 'Chicken banh mi breakfast sandwich', proteinG: 26 },
      { name: 'Chicken fried rice with scrambled egg', proteinG: 30 },
    ],
    lunches: [
      { name: 'Chicken teriyaki with steamed rice and edamame', proteinG: 40 },
      { name: 'Thai basil chicken (pad krapow) with rice and fried egg', proteinG: 42 },
      { name: 'Chicken pho with herbs and bean sprouts', proteinG: 35 },
      { name: 'Kung pao chicken with steamed rice', proteinG: 38 },
      { name: 'Chicken katsu curry with rice', proteinG: 40 },
      { name: 'Korean chicken bibimbap with egg and vegetables', proteinG: 38 },
    ],
    dinners: [
      { name: 'Orange chicken with fried rice and egg drop soup', proteinG: 42 },
      { name: 'Thai green curry chicken with jasmine rice', proteinG: 40 },
      { name: 'Korean dakgalbi (spicy chicken) with rice and kimchi', proteinG: 44 },
      { name: 'Chicken chow mein with vegetables', proteinG: 38 },
      { name: 'Vietnamese chicken lemongrass with rice and salad', proteinG: 42 },
      { name: 'Japanese chicken yakitori with rice and miso soup', proteinG: 40 },
      { name: 'Sweet and sour chicken with steamed rice', proteinG: 36 },
    ],
  },
  fish: {
    breakfasts: [
      { name: 'Salmon onigiri (2) with miso soup', proteinG: 24 },
      { name: 'Fish congee with ginger and cilantro', proteinG: 22 },
    ],
    lunches: [
      { name: 'Salmon teriyaki bowl with rice and edamame', proteinG: 40 },
      { name: 'Shrimp pad Thai with peanuts', proteinG: 30 },
      { name: 'Sushi bowl (chirashi) with mixed fish', proteinG: 35 },
      { name: 'Thai shrimp red curry with rice', proteinG: 32 },
    ],
    dinners: [
      { name: 'Miso-glazed salmon with rice and steamed vegetables', proteinG: 42 },
      { name: 'Vietnamese caramelized fish in clay pot with rice', proteinG: 38 },
      { name: 'Korean spicy shrimp stir-fry with rice and kimchi', proteinG: 34 },
      { name: 'Thai fish cakes with sweet chili dipping sauce and rice', proteinG: 36 },
      { name: 'Shrimp tempura with soba noodles and dipping sauce', proteinG: 32 },
    ],
  },
  beef: {
    breakfasts: [
      { name: 'Beef pho for breakfast with herbs and bean sprouts', proteinG: 32 },
    ],
    lunches: [
      { name: 'Beef bulgogi with rice, kimchi, and egg', proteinG: 42 },
      { name: 'Thai beef salad (larb) with sticky rice', proteinG: 36 },
      { name: 'Beef ramen with soft-boiled egg', proteinG: 38 },
    ],
    dinners: [
      { name: 'Mongolian beef with steamed rice and bok choy', proteinG: 42 },
      { name: 'Korean beef short ribs (galbi) with rice and banchan', proteinG: 46 },
      { name: 'Beef and broccoli stir-fry with noodles', proteinG: 40 },
      { name: 'Thai massaman beef curry with jasmine rice', proteinG: 42 },
      { name: 'Vietnamese beef stew (bo kho) with bread', proteinG: 40 },
    ],
  },
  pork: {
    breakfasts: [
      { name: 'Char siu pork bao (2) with soy milk', proteinG: 24 },
      { name: 'Japanese tamagoyaki with rice and miso soup', proteinG: 18 },
    ],
    lunches: [
      { name: 'Tonkotsu ramen with chashu pork and soft egg', proteinG: 38 },
      { name: 'Char siu pork rice bowl with bok choy', proteinG: 36 },
      { name: 'Vietnamese banh mi with pork and pate', proteinG: 30 },
    ],
    dinners: [
      { name: 'Korean pork belly (samgyeopsal) with rice and banchan', proteinG: 40 },
      { name: 'Mapo tofu with minced pork and rice', proteinG: 35 },
      { name: 'Thai red curry with pork and vegetables', proteinG: 38 },
      { name: 'Sweet and sour pork with fried rice', proteinG: 36 },
    ],
  },
  veg: {
    breakfasts: [
      { name: 'Miso soup with tofu, rice, and pickled vegetables', proteinG: 14 },
      { name: 'Vegetable congee with peanuts and scallions', proteinG: 10 },
      { name: 'Tamagoyaki (Japanese egg roll) with rice and natto', proteinG: 22 },
      { name: 'Thai omelette with rice and chili sauce', proteinG: 18 },
      { name: 'Dim sum: vegetable dumplings (6) with soy dip', proteinG: 14 },
      { name: 'Korean egg toast (gyeranppang) with kimchi', proteinG: 16 },
    ],
    lunches: [
      { name: 'Vegetable pad Thai with tofu and peanuts', proteinG: 20 },
      { name: 'Vegetable fried rice with egg and edamame', proteinG: 18 },
      { name: 'Tofu bibimbap with vegetables and gochujang', proteinG: 22 },
      { name: 'Vegetable sushi rolls (8 pieces) with miso soup', proteinG: 14 },
      { name: 'Thai vegetable green curry with rice', proteinG: 16 },
      { name: 'Mapo tofu (no meat) with rice', proteinG: 20 },
    ],
    dinners: [
      { name: 'Vegetable chow mein with tofu and egg', proteinG: 20 },
      { name: 'Thai massaman vegetable curry with rice', proteinG: 16 },
      { name: 'Japanese vegetable curry with rice and pickles', proteinG: 16 },
      { name: 'Tofu and vegetable stir-fry with rice and egg drop soup', proteinG: 22 },
      { name: 'Korean kimchi jjigae (stew) with tofu and rice', proteinG: 20 },
      { name: 'Vegetable spring rolls with peanut sauce and rice', proteinG: 14 },
    ],
  },
  tofu: {
    breakfasts: [
      { name: 'Silken tofu with soy sauce, ginger, and congee', proteinG: 18 },
      { name: 'Tofu scramble with vegetables and rice', proteinG: 20 },
    ],
    lunches: [
      { name: 'Agedashi tofu with rice and miso soup', proteinG: 22 },
      { name: 'Tofu pad Thai with bean sprouts and peanuts', proteinG: 22 },
      { name: 'Korean sundubu jjigae (soft tofu stew) with rice', proteinG: 24 },
    ],
    dinners: [
      { name: 'General Tso tofu with steamed rice and bok choy', proteinG: 22 },
      { name: 'Thai tofu panang curry with jasmine rice', proteinG: 20 },
      { name: 'Tofu teriyaki with noodles and edamame', proteinG: 26 },
      { name: 'Mapo tofu with rice and cucumber salad', proteinG: 24 },
    ],
  },
};

// Mediterranean cuisine meal database (Greek, Italian, Middle Eastern, Spanish)
const MEDITERRANEAN_MEAL_DB: CuisineMealDB = {
  chicken: {
    breakfasts: [
      { name: 'Shakshuka with chicken sausage and pita bread', proteinG: 30 },
      { name: 'Greek omelette with chicken, feta, and olives', proteinG: 28 },
      { name: 'Chicken and halloumi breakfast wrap', proteinG: 32 },
    ],
    lunches: [
      { name: 'Greek chicken souvlaki plate with tzatziki, pita, and salad', proteinG: 42 },
      { name: 'Chicken shawarma wrap with hummus and vegetables', proteinG: 38 },
      { name: 'Grilled chicken with tabbouleh and hummus', proteinG: 40 },
      { name: 'Italian chicken panzanella salad with white beans', proteinG: 36 },
      { name: 'Chicken gyro with tzatziki and Greek salad', proteinG: 38 },
      { name: 'Spanish chicken and rice (arroz con pollo)', proteinG: 40 },
    ],
    dinners: [
      { name: 'Chicken kebab plate with rice pilaf, hummus, and salad', proteinG: 46 },
      { name: 'Lemon herb roasted chicken with roasted potatoes and Greek salad', proteinG: 48 },
      { name: 'Chicken tagine with couscous and vegetables', proteinG: 42 },
      { name: 'Italian chicken Milanese with arugula and lemon', proteinG: 44 },
      { name: 'Chicken moussaka with side salad', proteinG: 40 },
      { name: 'Chicken piccata with pasta and steamed vegetables', proteinG: 42 },
    ],
  },
  fish: {
    breakfasts: [
      { name: 'Smoked salmon with labneh, capers, and pita', proteinG: 26 },
      { name: 'Sardines on toast with tomato and herbs', proteinG: 24 },
    ],
    lunches: [
      { name: 'Grilled fish with tabbouleh and tahini sauce', proteinG: 36 },
      { name: 'Tuna Niçoise salad with olives and eggs', proteinG: 34 },
      { name: 'Shrimp risotto with Parmesan and lemon', proteinG: 32 },
      { name: 'Fish pita sandwich with tahini and pickled vegetables', proteinG: 30 },
    ],
    dinners: [
      { name: 'Grilled whole sea bass with roasted vegetables and rice', proteinG: 42 },
      { name: 'Shrimp saganaki with feta, tomatoes, and crusty bread', proteinG: 36 },
      { name: 'Italian seafood pasta (frutti di mare)', proteinG: 38 },
      { name: 'Baked salmon with lemon dill sauce, couscous, and salad', proteinG: 44 },
      { name: 'Spanish garlic shrimp (gambas al ajillo) with rice', proteinG: 36 },
    ],
  },
  beef: {
    breakfasts: [
      { name: 'Lamb kofta with eggs and pita', proteinG: 35 },
    ],
    lunches: [
      { name: 'Beef kofta kebab with hummus and pita', proteinG: 40 },
      { name: 'Italian meatball sub with provolone', proteinG: 38 },
      { name: 'Greek beef gyro with tzatziki and fries', proteinG: 36 },
    ],
    dinners: [
      { name: 'Lamb moussaka with Greek salad', proteinG: 42 },
      { name: 'Italian beef ragu with pappardelle pasta', proteinG: 40 },
      { name: 'Beef shawarma plate with rice, hummus, and fattoush', proteinG: 44 },
      { name: 'Spanish beef stew with potatoes and bread', proteinG: 40 },
      { name: 'Grilled lamb chops with roasted vegetables and couscous', proteinG: 46 },
    ],
  },
  pork: {
    breakfasts: [
      { name: 'Italian frittata with sausage, peppers, and cheese', proteinG: 28 },
      { name: 'Spanish tortilla with chorizo', proteinG: 24 },
    ],
    lunches: [
      { name: 'Greek pork souvlaki with pita and tzatziki', proteinG: 36 },
      { name: 'Italian porchetta sandwich with arugula', proteinG: 34 },
      { name: 'Prosciutto and mozzarella panini with pesto', proteinG: 30 },
    ],
    dinners: [
      { name: 'Spanish pork tenderloin with patatas bravas', proteinG: 42 },
      { name: 'Italian pork ragu with polenta', proteinG: 38 },
      { name: 'Greek pork chops with lemon potatoes and salad', proteinG: 40 },
      { name: 'Spanish chorizo paella with vegetables', proteinG: 36 },
    ],
  },
  veg: {
    breakfasts: [
      { name: 'Shakshuka (eggs in tomato sauce) with pita bread', proteinG: 20 },
      { name: 'Greek yogurt with honey, walnuts, and fruit', proteinG: 18 },
      { name: 'Ful medames (fava beans) with eggs and pita', proteinG: 22 },
      { name: 'Italian caprese eggs with toast', proteinG: 18 },
      { name: 'Labneh with olive oil, za\'atar, and pita', proteinG: 14 },
      { name: 'Spanish tortilla (potato omelette) with bread', proteinG: 18 },
    ],
    lunches: [
      { name: 'Falafel wrap with hummus, tahini, and vegetables', proteinG: 20 },
      { name: 'Greek salad with feta, olives, and warm pita', proteinG: 16 },
      { name: 'Caprese pasta salad with mozzarella and basil', proteinG: 18 },
      { name: 'Spanakopita with lentil soup', proteinG: 20 },
      { name: 'Hummus and falafel plate with tabbouleh', proteinG: 22 },
      { name: 'Italian minestrone with bread and Parmesan', proteinG: 16 },
    ],
    dinners: [
      { name: 'Vegetable moussaka with Greek salad', proteinG: 18 },
      { name: 'Pasta alla Norma (eggplant) with ricotta salata', proteinG: 18 },
      { name: 'Stuffed grape leaves with rice, lentil soup, and pita', proteinG: 18 },
      { name: 'Italian eggplant Parmesan with pasta', proteinG: 22 },
      { name: 'Falafel plate with hummus, rice, and salad', proteinG: 22 },
      { name: 'Spanish vegetable paella with bread', proteinG: 14 },
      { name: 'Mushroom risotto with Parmesan and side salad', proteinG: 18 },
    ],
  },
  tofu: {
    breakfasts: [
      { name: 'Tofu shakshuka with pita bread', proteinG: 20 },
    ],
    lunches: [
      { name: 'Mediterranean tofu bowl with hummus and tabbouleh', proteinG: 22 },
      { name: 'Tofu gyro with tzatziki and salad', proteinG: 20 },
    ],
    dinners: [
      { name: 'Tofu and vegetable tagine with couscous', proteinG: 22 },
      { name: 'Tofu souvlaki with rice pilaf and salad', proteinG: 24 },
      { name: 'Italian tofu cacciatore with pasta', proteinG: 22 },
    ],
  },
};

// Cuisine selector — returns the appropriate meal database
function getCuisineMealDB(cuisine: string): CuisineMealDB {
  const c = cuisine.toLowerCase();
  if (/indian|south\s*asian|desi|curry|punjabi|gujarati|bengali/.test(c)) return INDIAN_MEAL_DB;
  if (/mexican|latin|tex.?mex|hispanic/.test(c)) return MEXICAN_MEAL_DB;
  if (/asian|chinese|japanese|thai|korean|vietnamese/.test(c)) return ASIAN_MEAL_DB;
  if (/mediterranean|greek|italian|middle\s*east|arab|turkish|spanish|lebanese/.test(c)) return MEDITERRANEAN_MEAL_DB;
  return DEFAULT_MEAL_DB;
}

// Grocery items with average costs (USD) — budget-realistic per-person-per-day estimates.
// Target: ~$4-5/person/day (achievable for budget-conscious families cooking at home).
// Previous estimates (~$8/person/day) were inflated and impossible to fit under $100/week for 3 people.
const GROCERY_COSTS: Record<string, { unitCost: number; perPersonPerDay: number }> = {
  'Chicken breast (boneless)': { unitCost: 3.99, perPersonPerDay: 0.45 },
  'Chicken thighs': { unitCost: 2.99, perPersonPerDay: 0.35 },
  'Ground beef': { unitCost: 5.49, perPersonPerDay: 0.55 },
  'Pork chops': { unitCost: 3.99, perPersonPerDay: 0.45 },
  'Salmon fillets': { unitCost: 8.99, perPersonPerDay: 0.70 },
  'Tilapia fillets': { unitCost: 5.99, perPersonPerDay: 0.50 },
  'Shrimp (frozen)': { unitCost: 7.99, perPersonPerDay: 0.60 },
  'Tofu (firm)': { unitCost: 2.49, perPersonPerDay: 0.25 },
  'Eggs (dozen)': { unitCost: 3.49, perPersonPerDay: 0.20 },
  'Rice (5 lb bag)': { unitCost: 4.99, perPersonPerDay: 0.12 },
  'Pasta (1 lb)': { unitCost: 1.49, perPersonPerDay: 0.08 },
  'Bread (loaf)': { unitCost: 3.49, perPersonPerDay: 0.12 },
  'Tortillas (pack of 10)': { unitCost: 3.29, perPersonPerDay: 0.10 },
  'Milk (gallon)': { unitCost: 3.79, perPersonPerDay: 0.15 },
  'Cheese (block)': { unitCost: 4.49, perPersonPerDay: 0.12 },
  'Greek yogurt (32 oz)': { unitCost: 5.49, perPersonPerDay: 0.12 },
  'Butter': { unitCost: 4.49, perPersonPerDay: 0.06 },
  'Fresh vegetables (mixed)': { unitCost: 2.99, perPersonPerDay: 0.45 },
  'Fresh fruit (mixed)': { unitCost: 3.99, perPersonPerDay: 0.30 },
  'Onions (3 lb bag)': { unitCost: 2.99, perPersonPerDay: 0.06 },
  'Garlic (head)': { unitCost: 0.50, perPersonPerDay: 0.03 },
  'Canned beans (15 oz)': { unitCost: 1.19, perPersonPerDay: 0.08 },
  'Canned tomatoes (28 oz)': { unitCost: 1.49, perPersonPerDay: 0.06 },
  'Cooking oil': { unitCost: 4.99, perPersonPerDay: 0.04 },
  'Spices and seasonings': { unitCost: 2.99, perPersonPerDay: 0.06 },
  'Soy sauce': { unitCost: 2.99, perPersonPerDay: 0.02 },
  'Salad greens (bag)': { unitCost: 3.49, perPersonPerDay: 0.15 },
  'Potatoes (5 lb bag)': { unitCost: 3.99, perPersonPerDay: 0.10 },
  'Frozen vegetables': { unitCost: 2.49, perPersonPerDay: 0.10 },
  'Granola/cereal': { unitCost: 4.49, perPersonPerDay: 0.12 },
  'Peanut butter': { unitCost: 3.99, perPersonPerDay: 0.05 },
  'Honey/maple syrup': { unitCost: 5.99, perPersonPerDay: 0.03 },
  'Naan/flatbread': { unitCost: 3.49, perPersonPerDay: 0.08 },
  'Avocados (each)': { unitCost: 1.50, perPersonPerDay: 0.10 },
  // Indian staples
  'Paneer (400g block)': { unitCost: 4.99, perPersonPerDay: 0.25 },
  'Lentils/dal (2 lb bag)': { unitCost: 3.49, perPersonPerDay: 0.10 },
  'Chickpeas (dried, 2 lb)': { unitCost: 2.99, perPersonPerDay: 0.08 },
  'Indian spice pack (turmeric, cumin, coriander, garam masala)': { unitCost: 5.99, perPersonPerDay: 0.08 },
  'Curd/yogurt (32 oz)': { unitCost: 3.49, perPersonPerDay: 0.12 },
  'Atta/wheat flour (10 lb)': { unitCost: 6.99, perPersonPerDay: 0.10 },
  'Ghee (16 oz)': { unitCost: 7.99, perPersonPerDay: 0.06 },
  'Papad/appalam (pack)': { unitCost: 2.49, perPersonPerDay: 0.04 },
  // Mexican staples
  'Corn tortillas (30 pack)': { unitCost: 3.49, perPersonPerDay: 0.10 },
  'Refried beans (can)': { unitCost: 1.49, perPersonPerDay: 0.08 },
  'Salsa (jar)': { unitCost: 3.49, perPersonPerDay: 0.06 },
  'Avocados (bag of 4)': { unitCost: 3.99, perPersonPerDay: 0.12 },
  'Mexican cheese blend': { unitCost: 3.99, perPersonPerDay: 0.10 },
  'Sour cream/crema': { unitCost: 2.49, perPersonPerDay: 0.06 },
  'Mexican spices (cumin, chili, oregano)': { unitCost: 4.99, perPersonPerDay: 0.06 },
  // Mediterranean/Middle Eastern staples
  'Pita bread (pack of 6)': { unitCost: 3.49, perPersonPerDay: 0.10 },
  'Hummus (tub)': { unitCost: 3.99, perPersonPerDay: 0.10 },
  'Feta cheese (block)': { unitCost: 4.99, perPersonPerDay: 0.10 },
  'Olive oil (extra virgin)': { unitCost: 7.99, perPersonPerDay: 0.06 },
  'Couscous/bulgur (1 lb)': { unitCost: 2.99, perPersonPerDay: 0.08 },
  'Tahini': { unitCost: 5.99, perPersonPerDay: 0.04 },
  'Olives (jar)': { unitCost: 3.99, perPersonPerDay: 0.04 },
  // Asian staples
  'Jasmine rice (5 lb)': { unitCost: 5.99, perPersonPerDay: 0.12 },
  'Noodles (rice/egg)': { unitCost: 2.49, perPersonPerDay: 0.08 },
  'Fish sauce': { unitCost: 3.99, perPersonPerDay: 0.02 },
  'Coconut milk (can)': { unitCost: 1.99, perPersonPerDay: 0.06 },
  'Kimchi/pickled vegetables': { unitCost: 4.99, perPersonPerDay: 0.08 },
  'Edamame (frozen)': { unitCost: 2.99, perPersonPerDay: 0.08 },
};

// Unit weight info for real quantity display in shopping list
const UNIT_WEIGHTS: Record<string, { grams: number; label: string }> = {
  'Chicken breast (boneless)': { grams: 450, label: 'lb' },
  'Chicken thighs': { grams: 450, label: 'lb' },
  'Ground beef': { grams: 450, label: 'lb' },
  'Pork chops': { grams: 450, label: 'lb' },
  'Salmon fillets': { grams: 450, label: 'lb' },
  'Tilapia fillets': { grams: 450, label: 'lb' },
  'Shrimp (frozen)': { grams: 450, label: 'lb' },
  'Tofu (firm)': { grams: 400, label: 'block' },
  'Paneer (400g block)': { grams: 400, label: 'block' },
  'Eggs (dozen)': { grams: 12, label: 'eggs' }, // count, not weight
};

function formatRealQty(item: string, qty: number): string {
  const w = UNIT_WEIGHTS[item];
  if (!w) return qty === 1 ? '1' : `${qty}`;

  if (w.label === 'lb') {
    const totalGrams = qty * w.grams;
    const kg = totalGrams / 1000;
    const lbs = totalGrams / 454;
    if (kg >= 1) return `${kg.toFixed(1)} kg (${lbs.toFixed(1)} lbs)`;
    return `${totalGrams}g (${lbs.toFixed(1)} lbs)`;
  }
  if (w.label === 'eggs') {
    const totalEggs = qty * 12;
    return `${qty} dozen (${totalEggs} eggs)`;
  }
  if (w.label === 'block') {
    const totalGrams = qty * w.grams;
    if (totalGrams >= 1000) return `${(totalGrams / 1000).toFixed(1)} kg (${qty} block${qty > 1 ? 's' : ''})`;
    return `${totalGrams}g (${qty} block${qty > 1 ? 's' : ''})`;
  }
  return `${qty}`;
}

function getShoppingNote(item: string, _cuisine: string): string {
  const notes: Record<string, string> = {
    'Chicken breast (boneless)': 'Buy whole chicken to save 40-50%',
    'Chicken thighs': 'Budget-friendly, more flavor than breast',
    'Salmon fillets': 'Frozen is cheaper and equally nutritious',
    'Shrimp (frozen)': 'Buy deveined to save prep time',
    'Tofu (firm)': 'Press 20 min before cooking for better texture',
    'Paneer (400g block)': 'Homemade: 1 gallon milk = ~400g paneer, cheaper',
    'Lentils/dal (2 lb bag)': 'Cook large batch — freezes well for 3 months',
    'Chickpeas (dried, 2 lb)': 'Soak overnight — cheaper than canned',
    'Eggs (dozen)': 'Versatile — boiled snacks, omelettes, curry',
    'Rice (5 lb bag)': 'Buy 10-20 lb bag from Indian store for bulk savings',
    'Atta/wheat flour (10 lb)': 'Store in airtight container, lasts months',
    'Indian spice pack (turmeric, cumin, coriander, garam masala)': 'Buy from Indian grocery — 60% cheaper',
    'Greek yogurt (32 oz)': 'High protein snack — 18g per cup',
    'Fresh vegetables (mixed)': 'Buy seasonal for best prices',
    'Frozen vegetables': 'Flash-frozen retains nutrients, always handy',
    'Corn tortillas (30 pack)': 'Freeze half — thaw as needed',
    'Coconut milk (can)': 'Buy in bulk — long shelf life',
    'Olive oil (extra virgin)': 'Buy large tins from Mediterranean stores',
    'Jasmine rice (5 lb)': 'Buy from Asian grocery for better price',
  };
  return notes[item] || '';
}

function getMealPlanCookingTips(cuisine: string, kids: number, infants: number, budget: number, proteins: string[]): string {
  let tips = '## Cooking & Budget Tips\n\n';

  tips += '- **Batch cooking:** Cook grains and proteins in large batches — saves time and energy\n';
  if (proteins.includes('chicken')) {
    tips += '- **Buy whole chicken:** A whole chicken ($5-6) yields 40-50% more meat than buying cuts\n';
  }
  tips += '- **Seasonal produce:** Buy seasonal vegetables for better prices and freshness\n';
  tips += '- **Store brands:** Save 15-20% by choosing store-brand staples over name brands\n';

  if (kids > 0) {
    tips += '- **Kid portions:** Serve kids 50-60% of adult portions — they need fewer calories but similar nutrition density\n';
    tips += '- **Mild first:** For spicy dishes, set aside kid portions before adding final spice/heat\n';
    tips += '- **Calcium:** Ensure kids get 2-3 servings of dairy daily (milk, yogurt, paneer) for bone growth\n';
  }

  if (infants > 0) {
    tips += '- **Infant meals:** Mash or puree adult meals (dal, rice, vegetables) — no added salt, sugar, or spice\n';
    tips += '- **No honey:** Never give honey to infants under 1 year (botulism risk)\n';
    tips += '- **Soft textures:** Cook vegetables until very soft, mash dal thoroughly, use well-cooked rice porridge\n';
    tips += '- **Allergen intro:** Introduce one new food at a time, wait 3 days before the next\n';
  }

  if (cuisine === 'Indian') {
    tips += '- **Dal tip:** Add 1 tbsp peanut butter or cashew paste to dal for extra protein and creaminess\n';
    tips += '- **Roti dough:** Make large batch and refrigerate — lasts 2-3 days covered\n';
    tips += '- **Spice buying:** Indian grocery stores sell spices at 50-70% less than supermarkets\n';
    tips += '- **Paneer hack:** Homemade paneer from 1 gallon milk yields ~400g — fresher and cheaper\n';
  } else if (cuisine === 'Mexican') {
    tips += '- **Beans prep:** Soak dried beans overnight — cheaper and better texture than canned\n';
    tips += '- **Fresh salsa:** Make large batch of salsa fresca — cheaper and tastier than jarred\n';
    tips += '- **Tortilla press:** A press ($15) pays for itself in 2 weeks of homemade tortillas\n';
  } else if (cuisine === 'Asian') {
    tips += '- **Rice cooker:** Invest in a rice cooker — perfect rice every time, frees up stove\n';
    tips += '- **Sauce base:** Make stir-fry base (soy + ginger + garlic + sesame) in advance\n';
    tips += '- **Tofu marinade:** Press tofu 20 min, then marinate overnight for maximum flavor\n';
  } else if (cuisine === 'Mediterranean') {
    tips += '- **Olive oil:** Buy large tins from Mediterranean/Middle Eastern stores for best value\n';
    tips += '- **Hummus:** Homemade hummus costs 70% less than store-bought — keeps 5 days\n';
    tips += '- **Grain prep:** Cook a large batch of bulgur/couscous — reheats perfectly all week\n';
  }

  tips += '- **Freezer meals:** Portion and freeze extra cooked meals — microwave-ready on busy nights\n';

  if (budget > 0 && budget <= 80) {
    tips += '- **Tight budget strategy:** Focus on eggs, lentils, and chicken thighs — highest protein per dollar\n';
  }

  return tips;
}

async function planMeals(args: Record<string, unknown>): Promise<ToolResult> {
  // Parse adults/kids/infants with veg/non-veg differentiation
  const rawAdults = Number(args.adults) || 0;
  const rawKids = Number(args.kids) || 0;
  const rawInfants = Number(args.infants) || 0;
  const rawVegAdults = Number(args.vegAdults) || 0;
  const rawNonVegAdults = Number(args.nonVegAdults) || 0;

  let actualAdults: number;
  let actualKids: number;
  let actualInfants: number;
  let vegAdults: number;
  let nonVegAdults: number;

  if (rawVegAdults > 0 || rawNonVegAdults > 0) {
    // Explicit veg/non-veg split
    vegAdults = Math.max(0, Math.min(10, rawVegAdults));
    nonVegAdults = Math.max(0, Math.min(10, rawNonVegAdults));
    actualAdults = Math.max(1, vegAdults + nonVegAdults);
  } else if (rawAdults > 0 || rawKids > 0) {
    actualAdults = Math.max(1, Math.min(10, rawAdults || 1));
    vegAdults = 0;
    nonVegAdults = 0; // no differentiation
  } else {
    actualAdults = Math.max(1, Math.min(20, Number(args.people) || 2));
    vegAdults = 0;
    nonVegAdults = 0;
  }
  actualKids = Math.max(0, Math.min(10, rawKids));
  actualInfants = Math.max(0, Math.min(5, rawInfants));
  const hasMixedDiet = vegAdults > 0 && nonVegAdults > 0;
  const totalPeople = actualAdults + actualKids + actualInfants;

  const days = Math.max(1, Math.min(14, Number(args.days) || 7));
  const budget = Number(args.budget) || 0;
  const dietary = String(args.dietary || '').trim().toLowerCase();
  const cuisine = String(args.cuisine || '').trim();
  const proteinsRaw = String(args.proteins || 'veg, chicken').trim().toLowerCase();
  const dailyProteinTarget = Number(args.dailyProtein) || 0;

  // Portion factors
  const KID_PORTION_FACTOR = 0.6;
  const INFANT_PORTION_FACTOR = 0.2;
  const adultDailyProtein = dailyProteinTarget;
  const kidDailyProtein = dailyProteinTarget > 0
    ? Math.min(60, Math.max(30, Math.round(dailyProteinTarget * 0.25)))
    : 0;
  const infantDailyProtein = dailyProteinTarget > 0 ? 15 : 0; // ~15g/day for infants
  // Effective people for cost calculations
  const effectivePeople = actualAdults + actualKids * KID_PORTION_FACTOR + actualInfants * INFANT_PORTION_FACTOR;

  const trace = new SkillTrace('plan_meals');
  trace.add('params', `${hasMixedDiet ? `${vegAdults}veg+${nonVegAdults}nv` : `${actualAdults}A`}+${actualKids}K+${actualInfants}I, ${days}d, proteins: ${proteinsRaw}, budget: $${budget || 'none'}, protein: ${adultDailyProtein || 'none'}g/adult/day, cuisine: ${cuisine || 'default'}`, 0);

  // Select cuisine-appropriate meal database
  const mealDB = getCuisineMealDB(cuisine);
  const cuisineLabel = mealDB === INDIAN_MEAL_DB ? 'Indian'
    : mealDB === MEXICAN_MEAL_DB ? 'Mexican'
    : mealDB === ASIAN_MEAL_DB ? 'Asian'
    : mealDB === MEDITERRANEAN_MEAL_DB ? 'Mediterranean'
    : 'American/Western';
  trace.add('cuisine_db', cuisineLabel, 0);

  // Parse protein preferences — filter against available keys in the selected DB
  const proteinChoices = proteinsRaw
    .split(/[,;]+/)
    .map(p => p.trim().replace(/\s+/g, ''))
    .filter(Boolean)
    .map(p => {
      if (/vegetarian|veggie|vegetables?|paneer/.test(p)) return 'veg';
      if (/chickens?|poultry/.test(p)) return 'chicken';
      if (/fish|salmon|tilapia|shrimp|seafood|prawn/.test(p)) return 'fish';
      if (/beef|steak|ground/.test(p)) return 'beef';
      if (/pork|bacon|ham|sausage/.test(p)) return 'pork';
      if (/tofu|tempeh|soy/.test(p)) return 'tofu';
      return p;
    })
    .filter(p => mealDB[p]);

  if (proteinChoices.length === 0) {
    if (mealDB.chicken) proteinChoices.push('chicken');
    proteinChoices.push('veg');
  }
  if (!proteinChoices.includes('veg')) {
    proteinChoices.unshift('veg');
  }
  trace.add('proteins_resolved', proteinChoices.join(', '), 0);

  // Build meal plan
  const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
    'Monday (Week 2)', 'Tuesday (Week 2)', 'Wednesday (Week 2)', 'Thursday (Week 2)',
    'Friday (Week 2)', 'Saturday (Week 2)', 'Sunday (Week 2)'];

  const mealPlan: MealPlanDay[] = [];
  const usedMeals = new Set<string>();

  function pickMeal(meals: Meal[], preferHighProtein: boolean = false): Meal {
    const available = meals.filter(m => !usedMeals.has(m.name));
    let pool = available.length > 0 ? available : meals;
    if (preferHighProtein && pool.length > 1) {
      const sorted = [...pool].sort((a, b) => b.proteinG - a.proteinG);
      pool = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.6)));
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    usedMeals.add(pick.name);
    return pick;
  }

  const needHighProtein = dailyProteinTarget > 0;
  // Non-veg protein choices (exclude 'veg' for cycling through non-veg options)
  const nonVegProteins = proteinChoices.filter(p => p !== 'veg');

  for (let d = 0; d < days; d++) {
    const dayName = dayNames[d] || `Day ${d + 1}`;
    const bfast = pickMeal(mealDB.veg.breakfasts, needHighProtein);

    if (hasMixedDiet && nonVegProteins.length > 0) {
      // Mixed diet: non-veg adults get meat meals, veg adults get veg alternatives
      const lunchProtein = nonVegProteins[d % nonVegProteins.length];
      const dinnerProtein = nonVegProteins[(d + 1) % nonVegProteins.length];
      const lunch = pickMeal(mealDB[lunchProtein].lunches, needHighProtein);
      const dinner = pickMeal(mealDB[dinnerProtein].dinners, needHighProtein);
      const vegLunch = pickMeal(mealDB.veg.lunches, needHighProtein);
      const vegDinner = pickMeal(mealDB.veg.dinners, needHighProtein);
      const dailyProtein = bfast.proteinG + lunch.proteinG + dinner.proteinG;
      const vegDailyProtein = bfast.proteinG + vegLunch.proteinG + vegDinner.proteinG;
      mealPlan.push({ day: dayName, breakfast: bfast, lunch, dinner, dailyProtein, vegLunch, vegDinner, vegDailyProtein });
    } else {
      // Single diet: rotate all protein choices as before
      const lunchProtein = proteinChoices[d % proteinChoices.length];
      const dinnerProtein = proteinChoices[(d + 1) % proteinChoices.length];
      const lunch = pickMeal(mealDB[lunchProtein].lunches, needHighProtein);
      const dinner = pickMeal(mealDB[dinnerProtein].dinners, needHighProtein);
      const dailyProtein = bfast.proteinG + lunch.proteinG + dinner.proteinG;
      mealPlan.push({ day: dayName, breakfast: bfast, lunch, dinner, dailyProtein });
    }
  }

  // Build shopping list with real quantities
  const groceryItems: GroceryItem[] = [];
  const proteinItems: Record<string, string[]> = {
    chicken: ['Chicken breast (boneless)', 'Chicken thighs'],
    fish: ['Salmon fillets', 'Tilapia fillets', 'Shrimp (frozen)'],
    beef: ['Ground beef'],
    pork: ['Pork chops'],
    tofu: ['Tofu (firm)'],
    veg: [],
  };

  // Add protein items (using effectivePeople for portion-adjusted quantities)
  for (const p of proteinChoices) {
    if (p === 'veg') continue;
    const items = proteinItems[p] || [];
    for (const item of items) {
      const cost = GROCERY_COSTS[item];
      if (cost) {
        const qty = Math.ceil(effectivePeople * days * cost.perPersonPerDay / cost.unitCost);
        groceryItems.push({
          item,
          quantity: formatRealQty(item, qty),
          estimatedCost: Math.round(qty * cost.unitCost * 100) / 100,
          category: 'Protein',
        });
      }
    }
  }

  // Cuisine-aware staple selection
  const cuisineLower = cuisine.toLowerCase();
  const isIndian = /indian|south asian|desi|curry/.test(cuisineLower);
  const isAsian = /asian|chinese|japanese|thai|korean|vietnamese/.test(cuisineLower);
  const isMexican = /mexican|latin|tex-mex/.test(cuisineLower);
  const isMediterranean = /mediterranean|greek|italian|middle east|arab|turkish|spanish|lebanese/.test(cuisineLower);

  let dairyEggs: string[];
  let grainsBread: string[];
  let pantryItems: string[];
  let breakfastItems: string[];

  if (isIndian) {
    dairyEggs = ['Eggs (dozen)', 'Milk (gallon)', 'Curd/yogurt (32 oz)', 'Ghee (16 oz)', 'Paneer (400g block)'];
    grainsBread = ['Rice (5 lb bag)', 'Atta/wheat flour (10 lb)', 'Naan/flatbread'];
    pantryItems = ['Lentils/dal (2 lb bag)', 'Chickpeas (dried, 2 lb)', 'Canned tomatoes (28 oz)', 'Cooking oil', 'Indian spice pack (turmeric, cumin, coriander, garam masala)', 'Papad/appalam (pack)'];
    breakfastItems = [];
  } else if (isMexican) {
    dairyEggs = ['Eggs (dozen)', 'Milk (gallon)', 'Mexican cheese blend', 'Sour cream/crema', 'Butter'];
    grainsBread = ['Rice (5 lb bag)', 'Corn tortillas (30 pack)', 'Tortillas (pack of 10)'];
    pantryItems = ['Refried beans (can)', 'Canned beans (15 oz)', 'Canned tomatoes (28 oz)', 'Salsa (jar)', 'Cooking oil', 'Mexican spices (cumin, chili, oregano)', 'Avocados (bag of 4)'];
    breakfastItems = [];
  } else if (isAsian) {
    dairyEggs = ['Eggs (dozen)', 'Milk (gallon)', 'Butter'];
    grainsBread = ['Jasmine rice (5 lb)', 'Noodles (rice/egg)'];
    pantryItems = ['Cooking oil', 'Soy sauce', 'Fish sauce', 'Coconut milk (can)', 'Spices and seasonings', 'Kimchi/pickled vegetables'];
    breakfastItems = [];
  } else if (isMediterranean) {
    dairyEggs = ['Eggs (dozen)', 'Milk (gallon)', 'Feta cheese (block)', 'Greek yogurt (32 oz)', 'Butter'];
    grainsBread = ['Rice (5 lb bag)', 'Pita bread (pack of 6)', 'Pasta (1 lb)', 'Couscous/bulgur (1 lb)'];
    pantryItems = ['Hummus (tub)', 'Canned beans (15 oz)', 'Canned tomatoes (28 oz)', 'Olive oil (extra virgin)', 'Tahini', 'Olives (jar)', 'Spices and seasonings'];
    breakfastItems = [];
  } else {
    dairyEggs = ['Eggs (dozen)', 'Milk (gallon)', 'Cheese (block)', 'Greek yogurt (32 oz)', 'Butter'];
    grainsBread = ['Rice (5 lb bag)', 'Pasta (1 lb)', 'Bread (loaf)', 'Tortillas (pack of 10)'];
    pantryItems = ['Canned beans (15 oz)', 'Canned tomatoes (28 oz)', 'Cooking oil', 'Spices and seasonings', 'Peanut butter'];
    breakfastItems = ['Granola/cereal'];
  }

  const stapleCategories: Record<string, string[]> = {
    'Dairy & Eggs': dairyEggs,
    'Grains & Bread': grainsBread,
    'Produce': ['Fresh vegetables (mixed)', 'Onions (3 lb bag)', 'Garlic (head)', 'Potatoes (5 lb bag)'],
    'Pantry': pantryItems,
    'Frozen': isAsian ? ['Frozen vegetables', 'Edamame (frozen)'] : ['Frozen vegetables'],
    'Breakfast': breakfastItems,
  };

  for (const [cat, items] of Object.entries(stapleCategories)) {
    for (const item of items) {
      const cost = GROCERY_COSTS[item];
      if (!cost) continue;
      if (dietary.includes('dairy') && ['Milk (gallon)', 'Cheese (block)', 'Greek yogurt (32 oz)', 'Butter'].includes(item)) continue;
      if (dietary.includes('gluten') && ['Pasta (1 lb)', 'Bread (loaf)', 'Tortillas (pack of 10)', 'Naan/flatbread', 'Granola/cereal'].includes(item)) continue;

      const totalCost = effectivePeople * days * cost.perPersonPerDay;
      const qty = Math.ceil(totalCost / cost.unitCost);
      if (qty <= 0) continue;

      groceryItems.push({
        item,
        quantity: formatRealQty(item, qty),
        estimatedCost: Math.round(qty * cost.unitCost * 100) / 100,
        category: cat,
      });
    }
  }

  // Calculate total estimated cost
  let totalCost = groceryItems.reduce((sum, g) => sum + g.estimatedCost, 0);
  let roundedTotal = Math.round(totalCost * 100) / 100;

  // Budget scaling: if over budget, scale quantities down proportionally
  let budgetNote = '';
  if (budget > 0 && roundedTotal > budget) {
    const luxuryItems = new Set(['Avocados (each)', 'Honey/maple syrup', 'Greek yogurt (32 oz)', 'Fresh fruit (mixed)', 'Salad greens (bag)']);
    const expensiveProteins = new Set(['Salmon fillets', 'Shrimp (frozen)']);

    let filtered = groceryItems.filter(g => !luxuryItems.has(g.item));
    let filteredTotal = filtered.reduce((s, g) => s + g.estimatedCost, 0);

    if (filteredTotal > budget) {
      const proteinCount = filtered.filter(g => g.category === 'Protein').length;
      if (proteinCount > 1) {
        filtered = filtered.filter(g => !expensiveProteins.has(g.item));
        filteredTotal = filtered.reduce((s, g) => s + g.estimatedCost, 0);
      }
    }

    if (filteredTotal > budget) {
      const scaleFactor = (budget * 0.95) / filteredTotal;
      for (const g of filtered) {
        g.estimatedCost = Math.round(g.estimatedCost * scaleFactor * 100) / 100;
        const costInfo = GROCERY_COSTS[g.item];
        if (costInfo) {
          const scaledQty = Math.max(1, Math.ceil(g.estimatedCost / costInfo.unitCost));
          g.quantity = formatRealQty(g.item, scaledQty);
          g.estimatedCost = Math.round(scaledQty * costInfo.unitCost * 100) / 100;
        }
      }
    }

    groceryItems.length = 0;
    groceryItems.push(...filtered);
    totalCost = groceryItems.reduce((sum, g) => sum + g.estimatedCost, 0);
    roundedTotal = Math.round(totalCost * 100) / 100;

    if (roundedTotal <= budget) {
      const underBy = Math.round((budget - roundedTotal) * 100) / 100;
      budgetNote = `\n**Budget-Fitted:** Adjusted to $${roundedTotal.toFixed(2)} ($${underBy.toFixed(2)} under your $${budget} budget).\n`;
    } else {
      const overBy = Math.round((roundedTotal - budget) * 100) / 100;
      budgetNote = `\n**Near Budget:** Estimated $${roundedTotal.toFixed(2)} (over by $${overBy.toFixed(2)}). Buy store brands to close the gap.\n`;
    }
  } else if (budget > 0) {
    const underBy = Math.round((budget - roundedTotal) * 100) / 100;
    budgetNote = `\n**Under Budget:** Estimated total ($${roundedTotal.toFixed(2)}) is $${underBy.toFixed(2)} under your $${budget} budget.\n`;
  }

  // Compute protein summary
  const avgDailyProteinNonVeg = mealPlan.length > 0
    ? Math.round(mealPlan.reduce((sum, d) => sum + d.dailyProtein, 0) / mealPlan.length)
    : 0;
  const avgDailyProteinVeg = hasMixedDiet && mealPlan.length > 0
    ? Math.round(mealPlan.reduce((sum, d) => sum + (d.vegDailyProtein || d.dailyProtein), 0) / mealPlan.length)
    : avgDailyProteinNonVeg;
  const avgDailyProteinAdult = hasMixedDiet ? avgDailyProteinNonVeg : avgDailyProteinNonVeg; // use non-veg for supplement calc
  const avgDailyProteinKid = Math.round(avgDailyProteinAdult * KID_PORTION_FACTOR);

  // ===== FORMAT OUTPUT =====
  let output = `# Weekly Meal Plan — ${cuisineLabel} Cuisine\n\n`;

  // Household summary
  const householdParts: string[] = [];
  if (hasMixedDiet) {
    householdParts.push(`${nonVegAdults} Non-Veg Adult${nonVegAdults > 1 ? 's' : ''}`);
    householdParts.push(`${vegAdults} Veg Adult${vegAdults > 1 ? 's' : ''}`);
  } else if (actualAdults > 0) {
    householdParts.push(`${actualAdults} Adult${actualAdults > 1 ? 's' : ''}`);
  }
  if (actualKids > 0) householdParts.push(`${actualKids} Kid${actualKids > 1 ? 's' : ''} (4-12 yrs)`);
  if (actualInfants > 0) householdParts.push(`${actualInfants} Infant${actualInfants > 1 ? 's' : ''} (0-2 yrs)`);
  output += `**Household:** ${householdParts.join(' + ')} (${totalPeople} people)`;
  output += ` | **${days} Days**`;
  output += ` | Proteins: **${proteinChoices.filter(p => p !== 'veg').join(', ') || 'vegetarian'}**`;
  if (dietary) output += ` | Dietary: **${dietary}**`;
  if (budget > 0) output += ` | Budget: **$${budget}**`;
  output += '\n\n';

  // Protein targets section
  if (dailyProteinTarget > 0) {
    output += '## Protein Targets\n\n';
    if (actualKids > 0 || actualInfants > 0 || hasMixedDiet) {
      output += `| Person | Daily Target | Weekly Target | From Meals (avg) |\n`;
      output += `|--------|-------------|---------------|------------------|\n`;
      if (hasMixedDiet) {
        output += `| Non-Veg Adult (x${nonVegAdults}) | ${adultDailyProtein}g/day | ${adultDailyProtein * 7}g/week | ~${avgDailyProteinNonVeg}g/day |\n`;
        output += `| Veg Adult (x${vegAdults}) | ${adultDailyProtein}g/day | ${adultDailyProtein * 7}g/week | ~${avgDailyProteinVeg}g/day |\n`;
      } else {
        output += `| Adult (x${actualAdults}) | ${adultDailyProtein}g/day | ${adultDailyProtein * 7}g/week | ~${avgDailyProteinAdult}g/day |\n`;
      }
      if (actualKids > 0) {
        output += `| Kid (x${actualKids}) | ${kidDailyProtein}g/day | ${kidDailyProtein * 7}g/week | ~${avgDailyProteinKid}g/day |\n`;
      }
      if (actualInfants > 0) {
        output += `| Infant (x${actualInfants}) | ${infantDailyProtein}g/day | ${infantDailyProtein * 7}g/week | from mashed adult meals |\n`;
      }
      const householdDaily = actualAdults * adultDailyProtein + actualKids * kidDailyProtein + actualInfants * infantDailyProtein;
      const householdWeekly = householdDaily * 7;
      output += `| **Household Total** | **${householdDaily}g/day** | **${householdWeekly}g/week** | |\n\n`;
      output += `_Adults: ${adultDailyProtein}g is ${adultDailyProtein >= 150 ? 'a high-performance athletic' : adultDailyProtein >= 100 ? 'an active fitness' : 'a standard'} target.`;
      if (actualKids > 0) output += ` Kids (4-12): ${kidDailyProtein}g for growth.`;
      if (actualInfants > 0) output += ` Infants (0-2): ~${infantDailyProtein}g from mashed/pureed adult foods — breast milk/formula provides additional protein.`;
      output += '_\n\n';
    } else {
      output += `**Target:** ${adultDailyProtein}g/person/day (${adultDailyProtein * 7}g/week)\n`;
      output += `**Average from meals:** ${avgDailyProteinAdult}g/person/day`;
      if (avgDailyProteinAdult < adultDailyProtein) {
        output += ` (${adultDailyProtein - avgDailyProteinAdult}g gap — see supplement tips below)`;
      }
      output += '\n\n';
    }
  }

  // Meal plan with per-person protein
  output += '## Meal Plan\n\n';
  for (const day of mealPlan) {
    output += `### ${day.day}`;
    if (hasMixedDiet) {
      output += ` — Non-Veg: ${day.dailyProtein}g | Veg: ${day.vegDailyProtein || day.dailyProtein}g protein/adult`;
    } else {
      output += ` — ${day.dailyProtein}g protein/adult`;
    }
    if (actualKids > 0) {
      output += ` | ~${Math.round(day.dailyProtein * KID_PORTION_FACTOR)}g/kid`;
    }
    if (dailyProteinTarget > 0 && day.dailyProtein < adultDailyProtein) {
      output += ` (need +${adultDailyProtein - day.dailyProtein}g)`;
    }
    output += '\n';

    // Breakfast is always shared (veg-friendly)
    output += `- **Breakfast:** ${day.breakfast.name} *(${day.breakfast.proteinG}g protein)*\n`;

    if (hasMixedDiet && day.vegLunch) {
      // Dual-track: show non-veg and veg alternatives
      output += `- **Lunch (Non-Veg):** ${day.lunch.name} *(${day.lunch.proteinG}g protein)*\n`;
      output += `- **Lunch (Veg):** ${day.vegLunch.name} *(${day.vegLunch.proteinG}g protein)*\n`;
    } else {
      output += `- **Lunch:** ${day.lunch.name} *(${day.lunch.proteinG}g protein)*\n`;
    }

    if (hasMixedDiet && day.vegDinner) {
      output += `- **Dinner (Non-Veg):** ${day.dinner.name} *(${day.dinner.proteinG}g protein)*\n`;
      output += `- **Dinner (Veg):** ${day.vegDinner.name} *(${day.vegDinner.proteinG}g protein)*\n`;
    } else {
      output += `- **Dinner:** ${day.dinner.name} *(${day.dinner.proteinG}g protein)*\n`;
    }
    output += '\n';
  }

  // Kid & infant portion notes
  if (actualKids > 0 || actualInfants > 0) {
    if (actualKids > 0) {
      output += `> **Kid Portions (4-12 yrs):** Serve approximately 50-60% of adult serving sizes. Supplement with milk, yogurt, or cheese for extra calcium and protein.\n\n`;
    }
    if (actualInfants > 0) {
      output += `> **Infant Meals (0-2 yrs):** Mash or puree the adult meals — dal, rice, cooked vegetables work well. **No added salt, sugar, or spice.** No honey under 1 year (botulism risk). Cook veggies until very soft. Breast milk or formula provides the bulk of their nutrition; these meals supplement it.\n\n`;
    }
  }

  // Protein supplement tips
  if (dailyProteinTarget > 0 && avgDailyProteinAdult < adultDailyProtein) {
    const deficitNonVeg = adultDailyProtein - avgDailyProteinNonVeg;
    const deficitVeg = adultDailyProtein - avgDailyProteinVeg;
    output += `## Protein Supplement Tips\n\n`;

    if (hasMixedDiet) {
      // Separate tips for non-veg and veg adults
      output += `### Non-Veg Adults (${avgDailyProteinNonVeg}g from meals — ${deficitNonVeg}g gap)\n`;
      if (deficitNonVeg <= 30) {
        output += `- 2 hard-boiled eggs (+14g) + handful of almonds (+6g)\n`;
        output += `- 1 glass of milk with 1 scoop whey protein (+30g)\n`;
        output += `- Greek yogurt (200g) with nuts (+18g)\n`;
      } else if (deficitNonVeg <= 60) {
        output += `- 2 protein shakes (whey) per day (+50-60g)\n`;
        output += `- 4 hard-boiled eggs (+28g) + protein shake (+25g)\n`;
        output += `- Chicken breast snack 150g (+45g) — grill extra during dinner prep\n`;
      } else {
        output += `- 2-3 whey protein shakes throughout the day (+60-90g)\n`;
        output += `- 4-6 eggs as snacks (+28-42g) + 2 protein shakes (+50g)\n`;
        output += `- Increase portion sizes of chicken/fish at lunch and dinner\n`;
      }
      output += '\n';

      output += `### Veg Adults (${avgDailyProteinVeg}g from meals — ${deficitVeg}g gap)\n`;
      if (deficitVeg <= 30) {
        output += `- Paneer tikka snack 100g (+18g) + glass of milk (+8g)\n`;
        output += `- 1 scoop plant protein/whey in milk (+25-30g)\n`;
        output += `- Greek yogurt (200g) + mixed nuts (+22g)\n`;
      } else if (deficitVeg <= 60) {
        output += `- 2 protein shakes (plant-based/whey) per day (+50-60g)\n`;
        output += `- Paneer/cottage cheese snack 200g (+36g) + yogurt 200g (+18g)\n`;
        output += `- 2 glasses of milk (+16g) + handful of nuts & seeds (+12g) + protein shake (+25g)\n`;
      } else {
        output += `- 2-3 protein shakes (plant-based/whey) throughout the day (+60-90g)\n`;
        output += `- Paneer 200g (+36g) + 4 eggs (+28g) + protein shake (+25g)\n`;
        output += `- Add extra dal/lentils, chickpeas, and tofu to meals — double portions where possible\n`;
      }
      output += '\n';
    } else {
      // Single diet type
      const deficit = deficitNonVeg;
      const isVegOnly = proteinChoices.length === 1 && proteinChoices[0] === 'veg';
      output += `Meals average **${avgDailyProteinAdult}g protein/day** per adult vs **${adultDailyProtein}g target** (${deficit}g gap).\n`;
      output += `Close the gap with these additions per adult daily:\n\n`;
      if (isVegOnly) {
        if (deficit <= 30) {
          output += `- Paneer tikka snack 100g (+18g) + glass of milk (+8g)\n`;
          output += `- 1 scoop plant protein/whey in milk (+25-30g)\n`;
          output += `- Greek yogurt (200g) + mixed nuts (+22g)\n`;
        } else if (deficit <= 60) {
          output += `- 2 protein shakes (plant-based/whey) per day (+50-60g)\n`;
          output += `- Paneer/cottage cheese snack 200g (+36g) + yogurt 200g (+18g)\n`;
          output += `- Extra dal/lentils serving (+12g) + 2 glasses of milk (+16g) + nuts (+8g)\n`;
        } else {
          output += `- 2-3 protein shakes throughout the day (+60-90g)\n`;
          output += `- Paneer 200g (+36g) + 4 eggs (+28g) + protein shake (+25g)\n`;
          output += `- Double dal/lentil portions at meals + tofu/tempeh additions\n`;
        }
      } else {
        if (deficit <= 30) {
          output += `- 2 hard-boiled eggs (+14g) and a handful of almonds (+6g)\n`;
          output += `- 1 glass of milk with 1 scoop whey protein (+30g)\n`;
          output += `- Greek yogurt (200g) with nuts (+18g)\n`;
        } else if (deficit <= 60) {
          output += `- 2 protein shakes (whey/plant) per day (+50-60g)\n`;
          output += `- 4 hard-boiled eggs (+28g) + protein shake (+25g)\n`;
          output += `- Paneer/cottage cheese snack 200g (+36g) + yogurt 200g (+18g)\n`;
        } else {
          output += `- 2-3 protein shakes throughout the day (+60-90g)\n`;
          output += `- 4-6 eggs as snacks (+28-42g) + 2 protein shakes (+50g)\n`;
          output += `- Increase portion sizes of chicken/fish at lunch and dinner\n`;
        }
      }
    }
    if (actualKids > 0) {
      output += `\n_Kids need ~${kidDailyProtein}g/day — meals provide ~${avgDailyProteinKid}g. ${avgDailyProteinKid >= kidDailyProtein ? 'This meets their target.' : 'Add a glass of milk or yogurt snack to close the gap.'}_\n`;
    }
    if (actualInfants > 0) {
      output += `\n_Infants (0-2 yrs) need ~${infantDailyProtein}g/day — this comes from mashed adult meals + breast milk/formula. No supplements needed._\n`;
    }
    output += `\n_Note: ${adultDailyProtein}g/day is ${adultDailyProtein >= 150 ? 'a high athletic target — supplements are essential' : 'achievable with strategic snacking'}. The meal plan maximizes whole-food protein._\n\n`;
  }

  // Shopping list with real quantities and notes
  output += '## Shopping List\n\n';
  const byCategory = new Map<string, GroceryItem[]>();
  for (const g of groceryItems) {
    if (!byCategory.has(g.category)) byCategory.set(g.category, []);
    byCategory.get(g.category)!.push(g);
  }

  for (const [cat, items] of byCategory) {
    const catTotal = items.reduce((s, i) => s + i.estimatedCost, 0);
    output += `**${cat}** (~$${catTotal.toFixed(2)})\n`;
    for (const item of items) {
      const note = getShoppingNote(item.item, cuisineLabel);
      output += `- ${item.item} — ${item.quantity} — $${item.estimatedCost.toFixed(2)}`;
      if (note) output += ` | _${note}_`;
      output += '\n';
    }
    output += '\n';
  }

  output += `---\n**Estimated Total: $${roundedTotal.toFixed(2)}**`;
  if (budget > 0 && roundedTotal <= budget) output += ` (within budget)`;
  output += '\n';
  output += budgetNote;
  output += '\n';

  // Cooking & Budget Tips
  output += getMealPlanCookingTips(cuisineLabel, actualKids, actualInfants, budget, proteinChoices);

  output += '\n_Prices based on average US grocery costs. Buy store brands and seasonal produce for best value._\n';

  trace.add('plan_generated', `${actualAdults}A+${actualKids}K+${actualInfants}I, ${days}d, ${groceryItems.length} items, $${roundedTotal.toFixed(2)}, ${avgDailyProteinNonVeg}g protein/adult/day${hasMixedDiet ? ` (veg: ${avgDailyProteinVeg}g)` : ''}`, 0);

  return { success: true, output: trace.format() + output };
}


// ============================================================================
// Image Generation — DALL-E 3 via OpenAI API
// ============================================================================

async function generateImage(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('generate_image');
  const prompt = sanitizeSkillInput(String(args.prompt || ''), 4000);

  if (!prompt) {
    return { success: false, output: '', error: 'Image prompt is required' };
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return { success: false, output: '', error: 'Image generation not configured — OPENAI_API_KEY not set' };
  }

  const validSizes = ['1024x1024', '1024x1792', '1792x1024'];
  const validStyles = ['vivid', 'natural'];
  const validQualities = ['standard', 'hd'];

  const size = validSizes.includes(String(args.size)) ? String(args.size) : '1024x1024';
  const style = validStyles.includes(String(args.style)) ? String(args.style) : 'vivid';
  const quality = validQualities.includes(String(args.quality)) ? String(args.quality) : 'standard';

  trace.add('request', `prompt="${prompt.substring(0, 80)}..." size=${size} style=${style} quality=${quality}`, 0);

  try {
    const response = await safeFetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'dall-e-3',
        prompt,
        n: 1,
        size,
        style,
        quality,
        response_format: 'url',
      }),
      timeoutMs: 60000, // DALL-E 3 can take up to 60s
      maxResponseBytes: 10 * 1024, // Response is small (just URL + metadata)
    });

    if (!response.ok) {
      const errorBody = response.body ? String(response.body).substring(0, 500) : '';
      trace.add('api_error', `HTTP ${response.status}: ${errorBody}`, 0);
      return { success: false, output: trace.format(), error: `Image generation failed: HTTP ${response.status}` };
    }

    const data = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
    const imageData = data?.data?.[0];

    if (!imageData?.url) {
      trace.add('parse_error', 'No image URL in response', 0);
      return { success: false, output: trace.format(), error: 'Image generation returned no image URL' };
    }

    const imageUrl = imageData.url;
    const revisedPrompt = imageData.revised_prompt || prompt;

    trace.add('generated', `url_length=${imageUrl.length}, revised_prompt="${revisedPrompt.substring(0, 80)}..."`, 0);

    let output = `## Generated Image\n\n`;
    output += `**Image URL:** ${imageUrl}\n\n`;
    output += `**Settings:** ${size}, ${style} style, ${quality} quality\n\n`;
    output += `**DALL-E Revised Prompt:** ${revisedPrompt}\n\n`;
    output += `_Image URL expires after ~1 hour. Download or share promptly._\n`;

    return { success: true, output: trace.format() + output };
  } catch (error: any) {
    trace.add('error', error.message, 0);
    return { success: false, output: trace.format(), error: `Image generation failed: ${error.message}` };
  }
}


// ============================================================================
// Social Media — Draft Post
// ============================================================================

async function draftSocialPost(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('draft_social_post');
  const topic = sanitizeSkillInput(String(args.topic || ''), 200);

  if (!topic) {
    return { success: false, output: '', error: 'Topic is required' };
  }

  const validPlatforms = ['twitter', 'linkedin', 'instagram'];
  const validTones = ['professional', 'casual', 'witty'];

  const platform = validPlatforms.includes(String(args.platform)) ? String(args.platform) : 'twitter';
  const tone = validTones.includes(String(args.tone)) ? String(args.tone) : 'professional';
  const includeHashtags = args.includeHashtags !== false;

  const charLimits: Record<string, number> = { twitter: 280, linkedin: 3000, instagram: 2200 };
  const charLimit = charLimits[platform];

  trace.add('params', `topic="${topic}", platform=${platform}, tone=${tone}`, 0);

  // Search for trending context
  const searchQuery = `${topic} ${platform === 'linkedin' ? 'professional insights' : 'trending'} 2026`;
  const scrapeResults = await searchAndScrape(searchQuery, trace, 3, 2);
  const searchResults = scrapeResults.map(r => r.content).join('\n\n');

  // Extract key themes from search results for context
  const themes: string[] = [];
  const hashtags: string[] = [];

  if (searchResults) {
    // Extract common phrases/themes
    const words = searchResults.toLowerCase().split(/\s+/);
    const wordFreq: Record<string, number> = {};
    for (const word of words) {
      if (word.length > 4 && !/^(https?|about|would|could|should|their|these|those|which|where|there|being|after|before|other|first|every)$/.test(word)) {
        wordFreq[word] = (wordFreq[word] || 0) + 1;
      }
    }
    // Top keywords as themes
    const sorted = Object.entries(wordFreq).sort((a, b) => b[1] - a[1]).slice(0, 5);
    for (const [word] of sorted) {
      themes.push(word);
    }

    // Generate hashtag suggestions from topic words + themes
    if (includeHashtags) {
      const topicWords = topic.split(/\s+/).filter(w => w.length > 2);
      for (const w of topicWords.slice(0, 3)) {
        hashtags.push(`#${w.replace(/[^a-zA-Z0-9]/g, '')}`);
      }
      for (const theme of themes.slice(0, 3)) {
        const tag = `#${theme.replace(/[^a-zA-Z0-9]/g, '')}`;
        if (!hashtags.includes(tag)) hashtags.push(tag);
      }
    }
  }

  trace.add('context', `${themes.length} themes, ${hashtags.length} hashtags`, 0);

  // Build platform-specific draft
  let output = `## Social Media Draft — ${platform.charAt(0).toUpperCase() + platform.slice(1)}\n\n`;
  output += `**Topic:** ${topic}\n`;
  output += `**Tone:** ${tone}\n`;
  output += `**Character Limit:** ${charLimit}\n\n`;

  // Draft content (the LLM will refine this)
  output += `### Draft Content\n\n`;
  output += `_Below is context and structure for the orchestrator LLM to compose the actual post:_\n\n`;
  output += `**Key context from web search:**\n`;
  if (themes.length > 0) {
    output += `- Trending themes: ${themes.join(', ')}\n`;
  }
  if (searchResults) {
    // Extract a few key snippets (first 3 sentences from search results)
    const sentences = searchResults.split(/[.!?]\s+/).filter(s => s.length > 20 && s.length < 200).slice(0, 3);
    for (const s of sentences) {
      output += `- ${s.trim().substring(0, 150)}\n`;
    }
  }
  output += '\n';

  if (includeHashtags && hashtags.length > 0) {
    output += `**Suggested Hashtags:** ${hashtags.join(' ')}\n\n`;
  }

  // Platform-specific tips
  output += `### Platform Tips (${platform})\n\n`;
  switch (platform) {
    case 'twitter':
      output += `- Max 280 characters (leave room for hashtags)\n`;
      output += `- Use a hook in the first line\n`;
      output += `- Thread format works for longer thoughts\n`;
      output += `- Tag relevant accounts for visibility\n`;
      break;
    case 'linkedin':
      output += `- First 2-3 lines must hook (shown before "see more")\n`;
      output += `- Use line breaks for readability\n`;
      output += `- End with a question to encourage engagement\n`;
      output += `- ${tone === 'professional' ? 'Share a personal insight or lesson learned' : 'Be authentic — personal stories perform well'}\n`;
      break;
    case 'instagram':
      output += `- First line is the caption hook\n`;
      output += `- Use emoji sparingly for visual breaks\n`;
      output += `- Put hashtags at the end or in first comment\n`;
      output += `- Include a call-to-action (save, share, comment)\n`;
      break;
  }

  return { success: true, output: trace.format() + output };
}


// ============================================================================
// Social Media — Analyze Trend
// ============================================================================

async function analyzeSocialTrend(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('analyze_social_trend');
  const topic = sanitizeSkillInput(String(args.topic || ''), 200);

  if (!topic) {
    return { success: false, output: '', error: 'Topic is required' };
  }

  const platform = args.platform ? sanitizeSkillInput(String(args.platform), 50) : '';

  trace.add('params', `topic="${topic}"${platform ? `, platform=${platform}` : ''}`, 0);

  // Multi-query search for comprehensive coverage
  const queries = [
    `${topic} ${platform || ''} trending 2026`.trim(),
    `${topic} latest news analysis`,
    `${topic} ${platform || 'social media'} discussion opinions`.trim(),
  ];

  let allContent = '';
  for (const query of queries) {
    const results = await searchAndScrape(query, trace, 3, 2);
    if (results.length > 0) {
      allContent += results.map(r => r.content).join('\n\n') + '\n\n';
    }
  }

  if (!allContent.trim()) {
    trace.add('no_results', 'No web content found for trend analysis', 0);
    return { success: true, output: trace.format() + `## Trend Analysis: ${topic}\n\nNo recent web content found for this topic. The topic may be too niche or not currently trending.\n` };
  }

  // Extract sentiment indicators
  const positiveWords = ['growth', 'success', 'innovation', 'improve', 'benefit', 'opportunity', 'breakthrough', 'exciting', 'strong', 'leading', 'momentum', 'popular', 'rising'];
  const negativeWords = ['concern', 'risk', 'decline', 'problem', 'challenge', 'controversy', 'criticism', 'struggle', 'fail', 'drop', 'issue', 'backlash', 'worried'];

  const lowerContent = allContent.toLowerCase();
  let positiveCount = 0;
  let negativeCount = 0;
  for (const w of positiveWords) {
    const matches = lowerContent.match(new RegExp(`\\b${w}\\w*\\b`, 'g'));
    if (matches) positiveCount += matches.length;
  }
  for (const w of negativeWords) {
    const matches = lowerContent.match(new RegExp(`\\b${w}\\w*\\b`, 'g'));
    if (matches) negativeCount += matches.length;
  }
  const totalSentiment = positiveCount + negativeCount;
  const sentimentRatio = totalSentiment > 0 ? positiveCount / totalSentiment : 0.5;
  const sentimentLabel = sentimentRatio > 0.65 ? 'Predominantly Positive' :
                          sentimentRatio > 0.45 ? 'Mixed / Neutral' : 'Predominantly Negative';

  // Extract key themes (frequent significant words)
  const words = lowerContent.split(/\s+/).filter(w => w.length > 4);
  const stopWords = new Set(['about', 'would', 'could', 'should', 'their', 'these', 'those', 'which', 'where', 'there', 'being', 'after', 'before', 'other', 'first', 'every', 'https', 'based', 'using', 'years', 'since', 'still', 'while', 'under', 'given', 'today', 'might', 'going', 'right', 'think', 'point', 'through', 'between', 'without', 'against', 'during', 'around', 'people', 'really', 'world', 'things', 'never', 'great', 'something', 'another', 'company', 'companies']);
  const wordFreq: Record<string, number> = {};
  for (const word of words) {
    const clean = word.replace(/[^a-z]/g, '');
    if (clean.length > 4 && !stopWords.has(clean) && !topic.toLowerCase().includes(clean)) {
      wordFreq[clean] = (wordFreq[clean] || 0) + 1;
    }
  }
  const topThemes = Object.entries(wordFreq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([word, count]) => ({ word, count }));

  // Extract hashtag suggestions
  const hashtagCandidates = new Set<string>();
  const topicWords = topic.split(/\s+/).filter(w => w.length > 2);
  for (const w of topicWords) {
    hashtagCandidates.add(`#${w.replace(/[^a-zA-Z0-9]/g, '')}`);
  }
  for (const theme of topThemes.slice(0, 4)) {
    hashtagCandidates.add(`#${theme.word}`);
  }

  // Extract key sentences as representative quotes
  const sentences = allContent.split(/[.!?]\s+/)
    .filter(s => s.length > 30 && s.length < 200)
    .filter(s => {
      const lower = s.toLowerCase();
      return topThemes.some(t => lower.includes(t.word));
    })
    .slice(0, 5);

  trace.add('analysis', `sentiment=${sentimentLabel} (${(sentimentRatio * 100).toFixed(0)}% positive), ${topThemes.length} themes, ${sentences.length} key quotes`, 0);

  // Build output
  let output = `## Trend Analysis: ${topic}\n\n`;

  output += `### Sentiment\n`;
  output += `- **Direction:** ${sentimentLabel}\n`;
  output += `- **Positive signals:** ${positiveCount} | **Negative signals:** ${negativeCount}\n`;
  const sentimentBar = sentimentRatio > 0.65 ? '🟢' : sentimentRatio > 0.45 ? '🟡' : '🔴';
  output += `- **Indicator:** ${sentimentBar} ${(sentimentRatio * 100).toFixed(0)}% positive\n\n`;

  output += `### Key Themes\n`;
  for (const theme of topThemes) {
    output += `- **${theme.word}** (mentioned ${theme.count}x)\n`;
  }
  output += '\n';

  if (sentences.length > 0) {
    output += `### Key Excerpts\n`;
    for (const s of sentences) {
      output += `> ${s.trim().substring(0, 180)}\n\n`;
    }
  }

  output += `### Content Angles\n`;
  output += `Based on the trend analysis, potential content angles:\n`;
  if (sentimentRatio > 0.6) {
    output += `- Share success stories or case studies related to ${topic}\n`;
    output += `- Provide expert commentary on the positive momentum\n`;
  } else if (sentimentRatio < 0.4) {
    output += `- Offer solutions or alternative perspectives on the challenges\n`;
    output += `- Share contrarian positive takes (stands out in negative sentiment)\n`;
  } else {
    output += `- Provide balanced analysis comparing both sides\n`;
    output += `- Ask your audience for their perspective (engagement driver)\n`;
  }
  output += `- Use data or statistics to support your position\n`;
  output += `- Connect ${topic} to a broader industry trend\n\n`;

  if (hashtagCandidates.size > 0) {
    output += `### Suggested Hashtags\n`;
    output += `${Array.from(hashtagCandidates).join(' ')}\n`;
  }

  return { success: true, output: trace.format() + output };
}

// ============================================================================
// Personal Productivity Skills
// ============================================================================

/**
 * Track an expense by storing it in agent memory with structured metadata.
 * Recalls recent expenses in the same category for a running total.
 */
async function trackExpense(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('track_expense');
  const amount = Number(args.amount);
  const category = sanitizeSkillInput(String(args.category || 'general')).toLowerCase();
  const description = sanitizeSkillInput(String(args.description || ''));
  const date = sanitizeSkillInput(String(args.date || new Date().toISOString().split('T')[0]));

  if (isNaN(amount) || amount <= 0) {
    return { success: false, output: '', error: 'Amount must be a positive number' };
  }
  if (!description) {
    return { success: false, output: '', error: 'Missing required argument: description' };
  }

  const store = getMemoryStore();
  const userKey = getMemoryUserKey();
  if (!store || !userKey) {
    return { success: false, output: '', error: 'Memory system not available' };
  }

  // Store the expense in memory
  const storeStart = Date.now();
  try {
    await store.storeMemory({
      userKey,
      goal: `Expense: $${amount.toFixed(2)} — ${description}`,
      result: JSON.stringify({ amount, category, description, date, type: 'expense' }),
      status: 'completed',
      category: 'expense',
      tags: ['expense', category, `date:${date}`],
      importance: 0.5,
      metadata: { amount, category, description, date, type: 'expense' },
    });
    trace.add('store', 'OK', Date.now() - storeStart);
  } catch (err: any) {
    trace.add('store', `FAILED: ${err.message}`, Date.now() - storeStart);
    return { success: false, output: trace.format(), error: `Failed to store expense: ${err.message}` };
  }

  // Recall recent expenses in the same category
  const recallStart = Date.now();
  let categoryTotal = amount;
  let categoryCount = 1;
  let monthlyTotal = amount;
  try {
    const recentExpenses = await store.searchMemories(`expense ${category}`, userKey, 50);
    const currentMonth = new Date().toISOString().slice(0, 7); // YYYY-MM

    for (const mem of recentExpenses) {
      if (!mem.memory.tags?.includes('expense') || !mem.memory.tags?.includes(category)) continue;
      try {
        const data = JSON.parse(mem.memory.result || '{}');
        if (data.type === 'expense' && typeof data.amount === 'number') {
          categoryTotal += data.amount;
          categoryCount++;
          if (data.date && data.date.startsWith(currentMonth)) {
            monthlyTotal += data.amount;
          }
        }
      } catch { /* skip bad entries */ }
    }
    trace.add('recall', `${recentExpenses.length} memories searched`, Date.now() - recallStart);
  } catch (err: any) {
    trace.add('recall', `FAILED: ${err.message}`, Date.now() - recallStart);
  }

  const output = trace.format()
    + `### Expense Tracked\n`
    + `- **Amount**: $${amount.toFixed(2)}\n`
    + `- **Category**: ${category}\n`
    + `- **Description**: ${description}\n`
    + `- **Date**: ${date}\n\n`
    + `### ${category} Summary\n`
    + `- Category total (${categoryCount} entries): **$${categoryTotal.toFixed(2)}**\n`
    + `- This month: **$${monthlyTotal.toFixed(2)}**\n`;

  return { success: true, output };
}

/**
 * Create a to-do item by storing in agent memory.
 * Checks for similar existing to-dos to avoid duplicates.
 */
async function createTodo(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('create_todo');
  const task = sanitizeSkillInput(String(args.task || ''));
  const priority = sanitizeSkillInput(String(args.priority || 'medium')).toLowerCase();
  const dueDate = args.dueDate ? sanitizeSkillInput(String(args.dueDate)) : undefined;
  const tagInput = args.tags ? sanitizeSkillInput(String(args.tags)) : '';
  const tags = tagInput.split(',').map(t => t.trim()).filter(Boolean);

  if (!task) {
    return { success: false, output: '', error: 'Missing required argument: task' };
  }
  if (!['high', 'medium', 'low'].includes(priority)) {
    return { success: false, output: '', error: 'Priority must be "high", "medium", or "low"' };
  }

  const store = getMemoryStore();
  const userKey = getMemoryUserKey();
  if (!store || !userKey) {
    return { success: false, output: '', error: 'Memory system not available' };
  }

  // Check for duplicates
  const dupStart = Date.now();
  let duplicateWarning = '';
  try {
    const existing = await store.searchMemories(`todo ${task}`, userKey, 10);
    for (const mem of existing) {
      if (!mem.memory.tags?.includes('todo')) continue;
      try {
        const data = JSON.parse(mem.memory.result || '{}');
        if (data.type === 'todo' && data.status !== 'done') {
          // Simple similarity check using word overlap
          const existingWords = new Set(data.task?.toLowerCase().split(/\s+/) || []);
          const newWords = task.toLowerCase().split(/\s+/);
          const overlap = newWords.filter(w => existingWords.has(w) && w.length > 3).length;
          if (overlap >= 3 || (newWords.length <= 5 && overlap >= 2)) {
            duplicateWarning = `\n⚠️ Possible duplicate: "${data.task}" (priority: ${data.priority})\n`;
            break;
          }
        }
      } catch { /* skip */ }
    }
    trace.add('dedup_check', `${existing.length} existing todos checked`, Date.now() - dupStart);
  } catch (err: any) {
    trace.add('dedup_check', `FAILED: ${err.message}`, Date.now() - dupStart);
  }

  // Store the to-do
  const storeStart = Date.now();
  const allTags = ['todo', priority, ...tags];
  if (dueDate) allTags.push(`due:${dueDate}`);

  try {
    await store.storeMemory({
      userKey,
      goal: `Todo: ${task}`,
      result: JSON.stringify({
        type: 'todo',
        task,
        priority,
        dueDate: dueDate || null,
        tags,
        status: 'open',
        createdAt: new Date().toISOString(),
      }),
      status: 'completed',
      category: 'todo',
      tags: allTags,
      importance: priority === 'high' ? 0.8 : priority === 'medium' ? 0.6 : 0.4,
      metadata: { type: 'todo', priority, dueDate, tags },
    });
    trace.add('store', 'OK', Date.now() - storeStart);
  } catch (err: any) {
    trace.add('store', `FAILED: ${err.message}`, Date.now() - storeStart);
    return { success: false, output: trace.format(), error: `Failed to create todo: ${err.message}` };
  }

  // Count open todos by priority
  const countStart = Date.now();
  const counts = { high: 0, medium: 0, low: 0 };
  try {
    const allTodos = await store.searchMemories('todo', userKey, 50);
    for (const mem of allTodos) {
      if (!mem.memory.tags?.includes('todo')) continue;
      try {
        const data = JSON.parse(mem.memory.result || '{}');
        if (data.type === 'todo' && data.status !== 'done' && data.priority in counts) {
          counts[data.priority as keyof typeof counts]++;
        }
      } catch { /* skip */ }
    }
    trace.add('count', `${allTodos.length} memories searched`, Date.now() - countStart);
  } catch (err: any) {
    trace.add('count', `FAILED: ${err.message}`, Date.now() - countStart);
  }

  const output = trace.format()
    + `### To-Do Created\n`
    + `- **Task**: ${task}\n`
    + `- **Priority**: ${priority}\n`
    + (dueDate ? `- **Due**: ${dueDate}\n` : '')
    + (tags.length > 0 ? `- **Tags**: ${tags.join(', ')}\n` : '')
    + duplicateWarning
    + `\n### Open To-Dos\n`
    + `- 🔴 High: ${counts.high}\n`
    + `- 🟡 Medium: ${counts.medium}\n`
    + `- 🟢 Low: ${counts.low}\n`
    + `- **Total**: ${counts.high + counts.medium + counts.low}\n`;

  return { success: true, output };
}

/**
 * Summarize contacts by searching email correspondence and agent memory.
 */
async function summarizeContacts(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('summarize_contacts');
  const query = sanitizeSkillInput(String(args.query || ''));
  const source = sanitizeSkillInput(String(args.source || 'both')).toLowerCase();

  const contacts = new Map<string, { name: string; email: string; lastSeen: string; count: number; source: string }>();

  // Search email if requested
  if (source === 'email' || source === 'both') {
    const emailStart = Date.now();
    try {
      const searchArgs: Record<string, unknown> = { limit: 50 };
      if (query) searchArgs.query = query;

      const emailResult = await callEmailMcp('list_messages', searchArgs);
      if (emailResult.success && emailResult.output) {
        // Parse email results — extract sender names and emails
        const lines = emailResult.output.split('\n');
        for (const line of lines) {
          // Match "From: Name <email>" or "From: email" patterns
          const fromMatch = line.match(/From:\s*(.+?)\s*(?:<(.+?)>)?$/i);
          if (fromMatch) {
            const name = fromMatch[2] ? fromMatch[1].trim() : '';
            const email = (fromMatch[2] || fromMatch[1]).trim().toLowerCase();
            if (email && email.includes('@')) {
              const existing = contacts.get(email);
              if (existing) {
                existing.count++;
              } else {
                contacts.set(email, { name: name || email.split('@')[0], email, lastSeen: 'recent', count: 1, source: 'email' });
              }
            }
          }
          // Also try "To:" for outgoing
          const toMatch = line.match(/To:\s*(.+?)\s*(?:<(.+?)>)?$/i);
          if (toMatch) {
            const name = toMatch[2] ? toMatch[1].trim() : '';
            const email = (toMatch[2] || toMatch[1]).trim().toLowerCase();
            if (email && email.includes('@')) {
              const existing = contacts.get(email);
              if (existing) {
                existing.count++;
              } else {
                contacts.set(email, { name: name || email.split('@')[0], email, lastSeen: 'recent', count: 1, source: 'email' });
              }
            }
          }
        }
        trace.add('email_search', `${contacts.size} contacts found`, Date.now() - emailStart);
      } else {
        trace.add('email_search', emailResult.error || 'No results', Date.now() - emailStart);
      }
    } catch (err: any) {
      trace.add('email_search', `FAILED: ${err.message}`, Date.now() - emailStart);
    }
  }

  // Search memory if requested
  if (source === 'memory' || source === 'both') {
    const memStart = Date.now();
    const store = getMemoryStore();
    const userKey = getMemoryUserKey();
    if (store && userKey) {
      try {
        const searchQuery = query ? `contact ${query}` : 'contact person email';
        const memories = await store.searchMemories(searchQuery, userKey, 30);
        for (const mem of memories) {
          if (mem.memory.tags?.includes('contact')) {
            try {
              const data = JSON.parse(mem.memory.result || '{}');
              if (data.email) {
                const email = data.email.toLowerCase();
                if (!contacts.has(email)) {
                  contacts.set(email, {
                    name: data.name || email.split('@')[0],
                    email,
                    lastSeen: mem.memory.updatedAt ? new Date(mem.memory.updatedAt).toLocaleDateString() : 'unknown',
                    count: data.interactionCount || 1,
                    source: 'memory',
                  });
                }
              }
            } catch { /* skip */ }
          }
        }
        trace.add('memory_search', `${memories.length} memories searched`, Date.now() - memStart);
      } catch (err: any) {
        trace.add('memory_search', `FAILED: ${err.message}`, Date.now() - memStart);
      }
    } else {
      trace.add('memory_search', 'Memory not available', Date.now() - memStart);
    }
  }

  // Sort contacts by interaction frequency
  const sorted = Array.from(contacts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 30);

  let output = trace.format();
  if (sorted.length === 0) {
    output += `No contacts found` + (query ? ` matching "${query}"` : '') + `.\n`;
    output += `Try connecting an email provider in Settings to search email contacts.\n`;
  } else {
    output += `### Contacts (${sorted.length})\n\n`;
    output += `| Name | Email | Interactions | Last Seen | Source |\n`;
    output += `|------|-------|-------------|-----------|--------|\n`;
    for (const c of sorted) {
      output += `| ${c.name} | ${c.email} | ${c.count} | ${c.lastSeen} | ${c.source} |\n`;
    }
    output += `\n_${sorted.length} contact(s) found from ${source === 'both' ? 'email + memory' : source}_\n`;
  }

  return { success: true, output };
}

// ============================================================================
// Phase 3: Security & Finance Skills
// ============================================================================

/**
 * Privacy audit — check if an email/domain has been in data breaches.
 * Uses HaveIBeenPwned API (free for breach search) + web search for exposure.
 */
async function privacyAudit(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('privacy_audit');
  const email = sanitizeSkillInput(String(args.email || '')).toLowerCase().trim();
  const domain = args.domain ? sanitizeSkillInput(String(args.domain)).toLowerCase().trim() : '';
  const checkType = sanitizeSkillInput(String(args.checkType || 'both')).toLowerCase();

  if (!email || !email.includes('@')) {
    return { success: false, output: '', error: 'A valid email address is required' };
  }

  const breaches: Array<{ name: string; date: string; dataClasses: string[]; description: string }> = [];
  let hibpStatus = 'unknown';

  // Step 1: Query HaveIBeenPwned API for breach data
  if (checkType === 'breaches' || checkType === 'both') {
    const hibpStart = Date.now();
    try {
      const resp = await safeFetch(`https://haveibeenpwned.com/api/v3/breachedaccount/${encodeURIComponent(email)}?truncateResponse=false`, {
        headers: {
          'hibp-api-key': process.env.HIBP_API_KEY || '',
          'User-Agent': 'DAT-Platform-PrivacyAudit',
        },
      });
      if (resp.ok) {
        const data = JSON.parse(resp.body);
        if (Array.isArray(data)) {
          for (const breach of data) {
            breaches.push({
              name: breach.Name || breach.Title || 'Unknown',
              date: breach.BreachDate || 'Unknown',
              dataClasses: Array.isArray(breach.DataClasses) ? breach.DataClasses : [],
              description: (breach.Description || '').replace(/<[^>]*>/g, '').slice(0, 200),
            });
          }
        }
        hibpStatus = breaches.length > 0 ? `${breaches.length} breaches found` : 'no breaches';
        trace.add('hibp_api', hibpStatus, Date.now() - hibpStart);
      } else if (resp.status === 404) {
        hibpStatus = 'no breaches (clean)';
        trace.add('hibp_api', 'No breaches found (404)', Date.now() - hibpStart);
      } else if (resp.status === 401) {
        // API key required for v3 — fall back to web search
        hibpStatus = 'api_key_required';
        trace.add('hibp_api', 'API key required, falling back to web search', Date.now() - hibpStart);
      } else {
        hibpStatus = `error (${resp.status})`;
        trace.add('hibp_api', `HTTP ${resp.status}`, Date.now() - hibpStart);
      }
    } catch (err: any) {
      hibpStatus = 'error';
      trace.add('hibp_api', `FAILED: ${err.message}`, Date.now() - hibpStart);
    }

    // Fallback: web search for breach data if HIBP API not available
    if (hibpStatus === 'api_key_required' || hibpStatus === 'error' || hibpStatus === 'unknown') {
      const searchStart = Date.now();
      try {
        const searchResult = await doSearch(`"${email}" data breach compromised leaked`);
        const resultsText = searchResult.output || '';
        trace.add('breach_search', `${resultsText.length} chars`, Date.now() - searchStart);

        // Parse breach mentions from search results
        const breachNames = resultsText.match(/(?:breach|hack|leak)\s+(?:at|of|from)\s+([A-Z][A-Za-z0-9 &.]+)/gi);
        if (breachNames) {
          for (const match of breachNames.slice(0, 5)) {
            const name = match.replace(/^(?:breach|hack|leak)\s+(?:at|of|from)\s+/i, '').trim();
            if (name.length > 2 && !breaches.some(b => b.name.toLowerCase() === name.toLowerCase())) {
              breaches.push({ name, date: 'Unknown', dataClasses: ['Unknown'], description: 'Found via web search' });
            }
          }
          hibpStatus = `${breaches.length} breach(es) found via web search`;
        }
      } catch (err: any) {
        trace.add('breach_search', `FAILED: ${err.message}`, Date.now() - searchStart);
      }
    }
  }

  // Step 2: Web exposure search (domain and email presence on the open web)
  const exposureFindings: string[] = [];
  if (checkType === 'exposure' || checkType === 'both') {
    const expStart = Date.now();
    try {
      const searchQuery = domain
        ? `"${email}" OR "${domain}" data breach exposure leak`
        : `"${email}" data breach exposure leak`;
      const results = await searchAndScrape(searchQuery, trace, 5, 3);
      trace.add('exposure_search', `${results.length} pages scraped`, Date.now() - expStart);

      for (const page of results) {
        const contentLower = page.content.toLowerCase();
        if (contentLower.includes(email) || (domain && contentLower.includes(domain))) {
          // Check for concerning contexts
          const concerns = ['password', 'credential', 'leaked', 'exposed', 'compromised', 'breach', 'dump'];
          const found = concerns.filter(c => contentLower.includes(c));
          if (found.length > 0) {
            const pageDomain = new URL(page.url).hostname;
            exposureFindings.push(`${pageDomain}: mentions ${found.join(', ')}`);
          }
        }
      }
    } catch (err: any) {
      trace.add('exposure_search', `FAILED: ${err.message}`, Date.now() - expStart);
    }
  }

  // Step 3: Format output
  let riskLevel: string;
  if (breaches.length >= 5 || exposureFindings.length >= 3) {
    riskLevel = 'HIGH';
  } else if (breaches.length >= 2 || exposureFindings.length >= 1) {
    riskLevel = 'MEDIUM';
  } else if (breaches.length === 1) {
    riskLevel = 'LOW-MEDIUM';
  } else {
    riskLevel = 'LOW';
  }

  let output = trace.format();
  output += `### Privacy Audit Report\n\n`;
  output += `- **Email**: ${email}\n`;
  if (domain) output += `- **Domain**: ${domain}\n`;
  output += `- **Risk Level**: ${riskLevel}\n`;
  output += `- **HIBP Status**: ${hibpStatus}\n\n`;

  if (breaches.length > 0) {
    output += `### Data Breaches (${breaches.length})\n\n`;
    output += `| Breach | Date | Compromised Data |\n`;
    output += `|--------|------|------------------|\n`;
    for (const b of breaches) {
      const dataTypes = b.dataClasses.slice(0, 5).join(', ') || 'Unknown';
      output += `| ${b.name} | ${b.date} | ${dataTypes} |\n`;
    }
    output += `\n`;
  } else {
    output += `### Data Breaches\nNo known breaches found for this email.\n\n`;
  }

  if (exposureFindings.length > 0) {
    output += `### Web Exposure\n`;
    for (const finding of exposureFindings.slice(0, 5)) {
      output += `- ${finding}\n`;
    }
    output += `\n`;
  }

  output += `### Recommendations\n`;
  if (breaches.length > 0) {
    output += `- Change passwords for accounts associated with breached services\n`;
    output += `- Enable two-factor authentication (2FA) wherever possible\n`;
    output += `- Check for unauthorized account access\n`;
  }
  if (exposureFindings.length > 0) {
    output += `- Review where your email appears publicly online\n`;
    output += `- Consider using email aliases for signups\n`;
  }
  if (breaches.length === 0 && exposureFindings.length === 0) {
    output += `- No immediate concerns found. Continue monitoring periodically.\n`;
    output += `- Consider using a password manager and unique passwords per site.\n`;
  }

  return { success: true, output: truncateOutput(output, 15000) };
}

/**
 * Security scan — check DAT platform services or custom URLs for health and security posture.
 */
async function securityScan(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('security_scan');
  const target = sanitizeSkillInput(String(args.target || 'platform')).toLowerCase();
  const customUrls = args.customUrls ? sanitizeSkillInput(String(args.customUrls)) : '';

  interface ScanResult {
    name: string;
    url: string;
    status: string;
    statusCode: number;
    responseTimeMs: number;
    notes: string[];
  }

  const results: ScanResult[] = [];

  if (target === 'platform') {
    // Scan all 19 DAT platform services
    const services: Array<{ name: string; port: number }> = [
      { name: 'identity', port: 3001 },
      { name: 'binding', port: 3002 },
      { name: 'authorization', port: 3003 },
      { name: 'gateway', port: 3004 },
      { name: 'monitoring', port: 3005 },
      { name: 'reputation', port: 3006 },
      { name: 'graphql', port: 3007 },
      { name: 'anomaly-detection', port: 3008 },
      { name: 'audit-storage', port: 3009 },
      { name: 'verifier', port: 3010 },
      { name: 'zk', port: 3011 },
      { name: 'tee-attestation', port: 3012 },
      { name: 'escrow', port: 3013 },
      { name: 'chatbot', port: 3014 },
      { name: 'agent-registry', port: 3015 },
      { name: 'org-webhook', port: 3016 },
      { name: 'erc8004-bridge', port: 3017 },
      { name: 'dat-agent', port: 3018 },
      { name: 'email-mcp', port: 3019 },
    ];

    const scanStart = Date.now();
    const promises = services.map(async (svc) => {
      const url = `http://${svc.name}-service:${svc.port}/health`;
      const start = Date.now();
      try {
        const resp = await safeFetch(url, { allowInternalHosts: true });
        const responseTimeMs = Date.now() - start;
        const notes: string[] = [];

        if (responseTimeMs > 2000) notes.push('Slow response (>2s)');
        if (resp.status >= 500) notes.push('Server error');

        results.push({
          name: svc.name,
          url,
          status: resp.ok ? 'Healthy' : `HTTP ${resp.status}`,
          statusCode: resp.status,
          responseTimeMs,
          notes,
        });
      } catch (err: any) {
        results.push({
          name: svc.name,
          url,
          status: 'Unreachable',
          statusCode: 0,
          responseTimeMs: Date.now() - start,
          notes: [`Error: ${err.message?.slice(0, 80)}`],
        });
      }
    });

    await Promise.all(promises);
    trace.add('platform_scan', `${results.length} services checked`, Date.now() - scanStart);

  } else if (target === 'custom' && customUrls) {
    // Scan custom URLs for security headers
    const urls = customUrls.split(',').map(u => u.trim()).filter(u => u.length > 0).slice(0, 10);

    const scanStart = Date.now();
    for (const url of urls) {
      const start = Date.now();
      try {
        const fullUrl = url.startsWith('http') ? url : `https://${url}`;
        const resp = await safeFetch(fullUrl);
        const responseTimeMs = Date.now() - start;
        const notes: string[] = [];

        // Check security headers from response
        const bodyLower = (resp.body || '').toLowerCase();
        if (!bodyLower.includes('strict-transport-security')) notes.push('Missing HSTS');
        if (!bodyLower.includes('content-security-policy')) notes.push('Missing CSP');
        if (!bodyLower.includes('x-frame-options')) notes.push('Missing X-Frame-Options');
        if (responseTimeMs > 3000) notes.push('Slow response');

        const hostname = new URL(fullUrl).hostname;
        results.push({
          name: hostname,
          url: fullUrl,
          status: resp.ok ? 'OK' : `HTTP ${resp.status}`,
          statusCode: resp.status,
          responseTimeMs,
          notes,
        });
      } catch (err: any) {
        results.push({
          name: url,
          url,
          status: 'Error',
          statusCode: 0,
          responseTimeMs: Date.now() - start,
          notes: [`Error: ${err.message?.slice(0, 80)}`],
        });
      }
    }
    trace.add('custom_scan', `${urls.length} URLs checked`, Date.now() - scanStart);
  } else {
    return { success: false, output: '', error: 'Set target to "platform" or "custom" (with customUrls)' };
  }

  // Format output
  const healthy = results.filter(r => r.statusCode >= 200 && r.statusCode < 300).length;
  const warnings = results.filter(r => r.statusCode >= 300 && r.statusCode < 500).length;
  const errors = results.filter(r => r.statusCode === 0 || r.statusCode >= 500).length;
  const avgTime = results.length > 0
    ? Math.round(results.reduce((sum, r) => sum + r.responseTimeMs, 0) / results.length)
    : 0;

  let output = trace.format();
  output += `### Security Scan Report\n\n`;
  output += `- **Mode**: ${target}\n`;
  output += `- **Services checked**: ${results.length}\n`;
  output += `- **Healthy**: ${healthy} | **Warnings**: ${warnings} | **Errors**: ${errors}\n`;
  output += `- **Avg response time**: ${avgTime}ms\n\n`;

  output += `| Service | Status | Response | Notes |\n`;
  output += `|---------|--------|----------|-------|\n`;

  // Sort: errors first, then warnings, then healthy
  results.sort((a, b) => {
    const order = (r: ScanResult) => r.statusCode === 0 ? 0 : r.statusCode >= 500 ? 1 : r.statusCode >= 300 ? 2 : 3;
    return order(a) - order(b);
  });

  for (const r of results) {
    const notes = r.notes.length > 0 ? r.notes.join(', ') : '';
    output += `| ${r.name} | ${r.status} | ${r.responseTimeMs}ms | ${notes} |\n`;
  }

  if (errors > 0) {
    output += `\n### Issues Found\n`;
    for (const r of results.filter(r => r.statusCode === 0 || r.statusCode >= 500)) {
      output += `- **${r.name}**: ${r.notes.join(', ')}\n`;
    }
  }

  return { success: true, output: truncateOutput(output, 15000) };
}

/**
 * Check insurance — research insurance options via web search.
 */
async function checkInsurance(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('check_insurance');
  const insuranceType = sanitizeSkillInput(String(args.type || '')).toLowerCase();
  const zipCode = sanitizeSkillInput(String(args.zipCode || ''));
  const details = args.details ? sanitizeSkillInput(String(args.details)) : '';

  const validTypes = ['auto', 'home', 'health', 'life', 'renters'];
  if (!validTypes.includes(insuranceType)) {
    return { success: false, output: '', error: `Insurance type must be one of: ${validTypes.join(', ')}` };
  }
  if (!zipCode || !/^\d{5}$/.test(zipCode)) {
    return { success: false, output: '', error: 'A valid 5-digit ZIP code is required' };
  }

  const year = new Date().getFullYear();

  // Step 1: Multi-query search
  const searchStart = Date.now();
  const queries = [
    `best ${insuranceType} insurance ${zipCode} ${year} rates quotes`,
    `${insuranceType} insurance comparison ${zipCode} reviews ${year}`,
  ];
  if (details) {
    queries.push(`${insuranceType} insurance ${details} ${zipCode} ${year}`);
  }

  let allPages: Array<{ url: string; content: string }> = [];
  for (const query of queries) {
    try {
      const pages = await searchAndScrape(query, trace, 5, 3);
      allPages = allPages.concat(pages);
    } catch (err: any) {
      trace.add('search', `Query failed: ${err.message}`, Date.now() - searchStart);
    }
  }
  trace.add('search', `${allPages.length} pages scraped from ${queries.length} queries`, Date.now() - searchStart);

  // Step 2: Extract insurance listings
  const extractStart = Date.now();
  const listings = extractInsuranceListings(allPages, insuranceType);
  trace.add('extract', `${listings.length} providers found`, Date.now() - extractStart);

  // Step 3: Also get raw search snippets for additional context
  let snippetContext = '';
  const snippetStart = Date.now();
  try {
    const rawResult = await doSearch(`cheapest ${insuranceType} insurance ${zipCode} ${year} average cost`);
    snippetContext = (rawResult.output || '').slice(0, 2000);
    trace.add('snippet_search', `${snippetContext.length} chars`, Date.now() - snippetStart);
  } catch (err: any) {
    trace.add('snippet_search', `FAILED: ${err.message}`, Date.now() - snippetStart);
  }

  // Step 4: Format output
  let output = trace.format();
  output += `### ${insuranceType.charAt(0).toUpperCase() + insuranceType.slice(1)} Insurance Research\n\n`;
  output += `- **Type**: ${insuranceType}\n`;
  output += `- **Location**: ZIP ${zipCode}\n`;
  if (details) output += `- **Details**: ${details}\n`;
  output += `\n`;

  if (listings.length > 0) {
    output += `### Providers Found (${listings.length})\n\n`;
    output += `| Provider | Est. Monthly | Rating | Coverage |\n`;
    output += `|----------|-------------|--------|----------|\n`;
    for (const l of listings) {
      const price = l.monthlyPremium ? `$${l.monthlyPremium.toFixed(0)}/mo` : 'N/A';
      const rating = l.rating ? `${l.rating}/5` : 'N/A';
      const coverage = l.coverage ? l.coverage.slice(0, 40) : 'See details';
      output += `| ${l.provider} | ${price} | ${rating} | ${coverage} |\n`;
    }
    output += `\n`;
  } else {
    output += `No structured provider data extracted. See search context below for general information.\n\n`;
  }

  if (snippetContext) {
    output += `### Additional Context\n`;
    output += snippetContext.slice(0, 1500) + `\n\n`;
  }

  output += `### Notes\n`;
  output += `- Prices are estimates from web research and may not reflect actual quotes\n`;
  output += `- Visit provider websites directly for accurate personalized quotes\n`;
  output += `- Compare at least 3 providers before choosing\n`;

  return { success: true, output: truncateOutput(output, 15000) };
}

/**
 * Optimize budget — analyze tracked expenses from memory and compare to benchmarks.
 */
async function optimizeBudget(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('optimize_budget');
  const period = sanitizeSkillInput(String(args.period || 'month')).toLowerCase();
  const focus = args.focus ? sanitizeSkillInput(String(args.focus)).toLowerCase() : '';

  const store = getMemoryStore();
  const userKey = getMemoryUserKey();
  if (!store || !userKey) {
    return { success: false, output: '', error: 'Memory system not available. Track some expenses first using track_expense.' };
  }

  // Step 1: Recall all expenses from memory
  const recallStart = Date.now();
  interface ExpenseEntry {
    amount: number;
    category: string;
    description: string;
    date: string;
  }
  const expenses: ExpenseEntry[] = [];
  try {
    const memories = await store.searchMemories('expense', userKey, 500);
    for (const mem of memories) {
      if (!mem.memory.tags?.includes('expense')) continue;
      try {
        const data = JSON.parse(mem.memory.result || '{}');
        if (data.type === 'expense' && typeof data.amount === 'number') {
          expenses.push({
            amount: data.amount,
            category: data.category || 'uncategorized',
            description: data.description || '',
            date: data.date || '',
          });
        }
      } catch { /* skip bad entries */ }
    }
    trace.add('recall', `${expenses.length} expenses found from ${memories.length} memories`, Date.now() - recallStart);
  } catch (err: any) {
    trace.add('recall', `FAILED: ${err.message}`, Date.now() - recallStart);
    return { success: false, output: trace.format(), error: `Failed to recall expenses: ${err.message}` };
  }

  if (expenses.length === 0) {
    return {
      success: true,
      output: trace.format() + `### Budget Analysis\n\nNo tracked expenses found. Use the **track_expense** tool to start tracking your spending, then run optimize_budget again.\n`,
    };
  }

  // Step 2: Filter by period
  const now = new Date();
  const periodDays = period === 'week' ? 7 : period === 'quarter' ? 90 : 30;
  const cutoff = new Date(now.getTime() - periodDays * 24 * 60 * 60 * 1000);
  const cutoffStr = cutoff.toISOString().split('T')[0];
  const periodExpenses = expenses.filter(e => !e.date || e.date >= cutoffStr);

  // Step 3: Aggregate by category
  const categories: Record<string, { total: number; count: number; items: string[] }> = {};
  let totalSpending = 0;
  for (const exp of periodExpenses) {
    const cat = exp.category;
    if (!categories[cat]) categories[cat] = { total: 0, count: 0, items: [] };
    categories[cat].total += exp.amount;
    categories[cat].count++;
    categories[cat].items.push(exp.description.slice(0, 30));
    totalSpending += exp.amount;
  }

  const sortedCategories = Object.entries(categories)
    .sort(([, a], [, b]) => b.total - a.total);

  trace.add('aggregate', `${sortedCategories.length} categories, $${totalSpending.toFixed(2)} total`, 0);

  // Step 4: Search for spending benchmarks
  let benchmarkContext = '';
  const benchStart = Date.now();
  try {
    const focusQuery = focus || sortedCategories[0]?.[0] || 'household';
    const benchResult = await doSearch(`average monthly spending ${focusQuery} USA ${now.getFullYear()} budget`);
    benchmarkContext = (benchResult.output || '').slice(0, 1500);
    trace.add('benchmark_search', `${benchmarkContext.length} chars`, Date.now() - benchStart);
  } catch (err: any) {
    trace.add('benchmark_search', `FAILED: ${err.message}`, Date.now() - benchStart);
  }

  // Step 5: Format output
  let output = trace.format();
  output += `### Budget Analysis — ${period.charAt(0).toUpperCase() + period.slice(1)}ly\n\n`;
  output += `- **Period**: Last ${periodDays} days\n`;
  output += `- **Total tracked expenses**: ${periodExpenses.length}\n`;
  output += `- **Total spending**: **$${totalSpending.toFixed(2)}**\n`;
  if (focus) output += `- **Focus area**: ${focus}\n`;
  output += `\n`;

  output += `### Spending by Category\n\n`;
  output += `| Category | Amount | % of Total | Count |\n`;
  output += `|----------|--------|-----------|-------|\n`;
  for (const [cat, data] of sortedCategories) {
    const pct = totalSpending > 0 ? ((data.total / totalSpending) * 100).toFixed(1) : '0';
    output += `| ${cat} | $${data.total.toFixed(2)} | ${pct}% | ${data.count} |\n`;
  }
  output += `\n`;

  // Top spending items
  const topItems = periodExpenses
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);
  if (topItems.length > 0) {
    output += `### Top 5 Expenses\n`;
    for (const item of topItems) {
      output += `- $${item.amount.toFixed(2)} — ${item.description} (${item.category}, ${item.date || 'no date'})\n`;
    }
    output += `\n`;
  }

  if (benchmarkContext) {
    output += `### Benchmark Context\n`;
    output += benchmarkContext.slice(0, 1000) + `\n\n`;
  }

  output += `### Suggestions\n`;
  if (sortedCategories.length > 0) {
    const [topCat, topData] = sortedCategories[0];
    const topPct = totalSpending > 0 ? ((topData.total / totalSpending) * 100).toFixed(0) : '0';
    output += `- Your largest category is **${topCat}** at ${topPct}% of total spending ($${topData.total.toFixed(2)})\n`;
    if (parseFloat(topPct) > 40) {
      output += `- Consider reviewing ${topCat} expenses — it represents over 40% of your budget\n`;
    }
  }
  output += `- Track expenses consistently for more accurate analysis\n`;
  output += `- Set budget limits per category using the create_todo tool\n`;

  return { success: true, output: truncateOutput(output, 15000) };
}

/**
 * Verify transaction — research a merchant for legitimacy.
 */
async function verifyTransaction(args: Record<string, unknown>): Promise<ToolResult> {
  const trace = new SkillTrace('verify_transaction');
  const merchant = sanitizeSkillInput(String(args.merchant || ''));
  const amount = Number(args.amount);
  const date = args.date ? sanitizeSkillInput(String(args.date)) : '';
  const description = args.description ? sanitizeSkillInput(String(args.description)) : '';

  if (!merchant) {
    return { success: false, output: '', error: 'Merchant name is required' };
  }
  if (isNaN(amount) || amount <= 0) {
    return { success: false, output: '', error: 'A positive transaction amount is required' };
  }

  // Step 1: Multi-query web search
  const searchStart = Date.now();
  const queries = [
    `"${merchant}" reviews legitimate company`,
    `"${merchant}" scam complaints BBB rating`,
  ];
  if (description) {
    queries.push(`"${merchant}" ${description} reviews`);
  }

  let allPages: Array<{ url: string; content: string }> = [];
  for (const query of queries) {
    try {
      const pages = await searchAndScrape(query, trace, 5, 3);
      allPages = allPages.concat(pages);
    } catch (err: any) {
      trace.add('search', `Query failed: ${err.message}`, Date.now() - searchStart);
    }
  }
  trace.add('search', `${allPages.length} pages from ${queries.length} queries`, Date.now() - searchStart);

  // Step 2: Extract merchant reputation data
  const extractStart = Date.now();
  const reputationData = extractMerchantReputation(allPages, merchant);
  trace.add('extract', `${reputationData.length} reputation sources`, Date.now() - extractStart);

  // Step 3: Get additional search snippets for context
  let snippetContext = '';
  const snippetStart = Date.now();
  try {
    const rawResult = await doSearch(`"${merchant}" company information website`);
    snippetContext = (rawResult.output || '').slice(0, 1500);
    trace.add('snippet_search', `${snippetContext.length} chars`, Date.now() - snippetStart);
  } catch (err: any) {
    trace.add('snippet_search', `FAILED: ${err.message}`, Date.now() - snippetStart);
  }

  // Step 4: Risk assessment
  let riskScore = 50; // Start neutral
  let riskLevel: string;
  const evidence: string[] = [];

  for (const rep of reputationData) {
    if (rep.bbbRating) {
      const grade = rep.bbbRating.charAt(0);
      if (grade === 'A') { riskScore -= 15; evidence.push(`BBB rating: ${rep.bbbRating}`); }
      else if (grade === 'B') { riskScore -= 5; evidence.push(`BBB rating: ${rep.bbbRating}`); }
      else if (grade === 'C') { riskScore += 5; evidence.push(`BBB rating: ${rep.bbbRating}`); }
      else if (grade === 'D' || grade === 'F') { riskScore += 20; evidence.push(`BBB rating: ${rep.bbbRating}`); }
    }
    if (rep.rating) {
      const val = parseFloat(rep.rating);
      if (val >= 4.0) { riskScore -= 10; evidence.push(`Rating: ${rep.rating} on ${rep.source}`); }
      else if (val >= 3.0) { evidence.push(`Rating: ${rep.rating} on ${rep.source}`); }
      else { riskScore += 10; evidence.push(`Low rating: ${rep.rating} on ${rep.source}`); }
    }
    if (rep.scamReports) {
      riskScore += 25;
      evidence.push(`Scam reports found on ${rep.source}`);
    }
    if (rep.complaints && rep.complaints > 50) {
      riskScore += 10;
      evidence.push(`${rep.complaints} complaints on ${rep.source}`);
    }
    if (rep.reviewCount && rep.reviewCount > 100) {
      riskScore -= 5; // Established presence
    }
  }

  // If we found very little data, that's suspicious for high amounts
  if (reputationData.length === 0) {
    riskScore += 15;
    evidence.push('No reputation data found — merchant may be new or obscure');
  }
  if (amount > 500 && reputationData.length < 2) {
    riskScore += 10;
    evidence.push(`Large transaction ($${amount.toFixed(2)}) with limited merchant data`);
  }

  // Clamp risk score
  riskScore = Math.max(0, Math.min(100, riskScore));

  if (riskScore <= 25) riskLevel = 'LOW RISK';
  else if (riskScore <= 50) riskLevel = 'MEDIUM RISK';
  else if (riskScore <= 75) riskLevel = 'HIGH RISK';
  else riskLevel = 'VERY HIGH RISK';

  // Step 5: Format output
  let output = trace.format();
  output += `### Transaction Verification Report\n\n`;
  output += `- **Merchant**: ${merchant}\n`;
  output += `- **Amount**: $${amount.toFixed(2)}\n`;
  if (date) output += `- **Date**: ${date}\n`;
  if (description) output += `- **Description**: ${description}\n`;
  output += `- **Risk Assessment**: ${riskLevel} (score: ${riskScore}/100)\n\n`;

  if (evidence.length > 0) {
    output += `### Evidence\n`;
    for (const e of evidence) {
      output += `- ${e}\n`;
    }
    output += `\n`;
  }

  if (reputationData.length > 0) {
    output += `### Source Details\n\n`;
    output += `| Source | Summary |\n`;
    output += `|--------|--------|\n`;
    for (const rep of reputationData) {
      output += `| ${rep.source} | ${rep.summary} |\n`;
    }
    output += `\n`;
  }

  output += `### Recommendations\n`;
  if (riskScore > 50) {
    output += `- Exercise caution — consider contacting your bank before proceeding\n`;
    output += `- Verify the merchant's website and contact information independently\n`;
    output += `- Check your bank statement for unauthorized charges\n`;
  } else if (riskScore > 25) {
    output += `- The merchant appears moderately established — standard caution advised\n`;
    output += `- Keep records of the transaction for your reference\n`;
  } else {
    output += `- The merchant appears legitimate based on available data\n`;
    output += `- Standard transaction monitoring is sufficient\n`;
  }
  output += `- Report suspicious activity to your bank immediately\n`;

  return { success: true, output: truncateOutput(output, 15000) };
}
