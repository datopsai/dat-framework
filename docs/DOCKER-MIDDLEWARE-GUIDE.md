# Docker & Express Middleware Guide

**Last Updated:** February 10, 2026
**Audience:** Beginners and fresh graduates joining the engineering team
**Prerequisites:** Basic understanding of HTTP and JavaScript

---

## Table of Contents

1. [How Docker and Middleware Work Together](#1-how-docker-and-middleware-work-together)
2. [What Is Middleware?](#2-what-is-middleware)
3. [The Request Journey — From Browser to Response](#3-the-request-journey--from-browser-to-response)
4. [The DAT Platform Middleware Pipeline](#4-the-dat-platform-middleware-pipeline)
5. [Middleware #1: Helmet (Security Headers)](#5-middleware-1-helmet-security-headers)
6. [Middleware #2: CORS (Cross-Origin Resource Sharing)](#6-middleware-2-cors-cross-origin-resource-sharing)
7. [Middleware #3: Rate Limiting](#7-middleware-3-rate-limiting)
8. [Middleware #4: Body Parsing](#8-middleware-4-body-parsing)
9. [Middleware #5: Cookie Parser](#9-middleware-5-cookie-parser)
10. [Middleware #6: Compression](#10-middleware-6-compression)
11. [Middleware #7: Custom Security Middleware](#11-middleware-7-custom-security-middleware)
12. [Middleware #8: Route Handlers](#12-middleware-8-route-handlers)
13. [Middleware #9: Error Handlers](#13-middleware-9-error-handlers)
14. [Middleware Order Matters](#14-middleware-order-matters)
15. [How Docker Runs the Middleware Stack](#15-how-docker-runs-the-middleware-stack)
16. [Nginx as the Outer Middleware Layer](#16-nginx-as-the-outer-middleware-layer)
17. [Trust Proxy — Docker and Express Working Together](#17-trust-proxy--docker-and-express-working-together)
18. [Service Startup Timing in Docker](#18-service-startup-timing-in-docker)
19. [Debugging Middleware in Docker](#19-debugging-middleware-in-docker)
20. [Summary Cheat Sheet](#20-summary-cheat-sheet)

---

## 1. How Docker and Middleware Work Together

### Non-Technical Explanation

Imagine a **shopping mall** (your server):
- The **building** is a Docker container — it's a self-contained box with everything the store needs (electricity, plumbing, walls)
- The **security checkpoints** inside the store are middleware — every customer (HTTP request) must pass through them before reaching the products (your API routes)
- **Nginx** is the mall's front entrance — it directs customers to the right store (service)

```
Customer (HTTP request)
    │
    ▼
┌─────────────────┐
│   MALL ENTRANCE  │  ← Nginx (reverse proxy)
│  "Which store?"  │     Directs to correct service
└────────┬────────┘
         │
         ▼
┌─────────────────────────────────────────────────────┐
│   STORE (Docker Container)                           │
│                                                      │
│   ┌──────────┐  ┌──────────┐  ┌──────────┐          │
│   │ Security │→ │ ID Check │→ │ Bag Check│→ ...     │
│   │  Guard   │  │ (CORS)   │  │ (Parse)  │          │
│   └──────────┘  └──────────┘  └──────────┘          │
│        ↓                                             │
│   ┌──────────┐                                       │
│   │ Products │  ← Your actual API routes             │
│   │  (APIs)  │                                       │
│   └──────────┘                                       │
│        ↓                                             │
│   ┌──────────┐                                       │
│   │ Cashier  │  ← Error handling (catches problems)  │
│   └──────────┘                                       │
└─────────────────────────────────────────────────────┘
```

### Technical Explanation

In the DAT platform, **Docker** provides the runtime environment (container) and **Express middleware** provides the request processing pipeline inside each container:

1. **Nginx** (running in its own Docker container) receives all incoming HTTP requests and routes them to the correct service container based on the URL path
2. Each **service container** (e.g., agent-registry on port 3015) runs a Node.js/Express application
3. Inside each Express app, **middleware functions** process every request in a defined order before it reaches the route handler
4. Each middleware function has the signature `(req, res, next)` and can modify the request, modify the response, end the request-response cycle, or call `next()` to pass control to the next middleware

```
Browser → Nginx (container) → Express App (container) → Middleware Stack → Route Handler → Response
```

---

## 2. What Is Middleware?

### Non-Technical Explanation

Middleware is like an **assembly line in a factory**. When a product (HTTP request) enters the factory, it passes through multiple workstations. Each workstation does ONE specific job:

- **Station 1** puts on a safety helmet (security headers)
- **Station 2** checks the visitor's ID badge (CORS)
- **Station 3** counts how many times this visitor has come today (rate limiting)
- **Station 4** opens the package to read the contents (body parsing)
- **Station 5** checks for contraband (request sanitization)
- **Final station** processes the actual order (route handler)
- **Quality control** catches any problems that happened on the line (error handler)

If any station finds a problem, it can **reject the product** (send an error response) and the product never reaches the next station.

### Technical Explanation

Middleware in Express is a function that has access to:
- `req` — the request object (incoming HTTP request)
- `res` — the response object (outgoing HTTP response)
- `next` — a function that passes control to the next middleware

```typescript
// Basic middleware structure
function myMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Do something with the request
  console.log(`${req.method} ${req.path}`);

  // Option 1: Pass to next middleware
  next();

  // Option 2: End the request (don't call next)
  // res.status(403).json({ error: 'Forbidden' });
}

// Register it with Express
app.use(myMiddleware);
```

**Key rules:**
- Middleware runs in the **order it's registered** with `app.use()`
- Each middleware MUST either call `next()` or send a response — otherwise the request hangs forever
- If a middleware sends a response, no further middleware runs
- Error-handling middleware has 4 parameters: `(err, req, res, next)`

---

## 3. The Request Journey — From Browser to Response

### Non-Technical Explanation

When you click "Register Agent" on the DAT website, here's what happens — like sending a letter through a very thorough post office:

1. Your **browser** writes a letter (HTTP request) to `https://datops.ai/api/v1/agents`
2. **Cloudflare** (our cloud security service) checks the letter isn't from a known bad sender
3. **Nginx** (the mail sorter) reads the address and sends it to the right department (agent-registry container on port 3015)
4. Inside the department, the letter goes through **10 inspection stations** (middleware)
5. The **clerk** processes your request (route handler) and writes a reply
6. The reply travels back through Nginx → Cloudflare → your browser

### Technical Explanation

Here is the complete request lifecycle for a `POST /api/v1/agents` request:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ 1. BROWSER                                                                │
│    POST https://datops.ai/api/v1/agents                              │
│    Headers: Content-Type: application/json, Authorization: Bearer xxx     │
│    Body: { "name": "my-agent", "type": "AI_ASSISTANT" }                  │
└─────────────────────────────┬────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ 2. CLOUDFLARE (WAF)                                                       │
│    - DDoS protection                                                      │
│    - Cloudflare Tunnel → forwards to VPS                                  │
└─────────────────────────────┬────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ 3. NGINX (Docker container: dat-nginx)                                    │
│    - URL matching: /api/v1/agents → proxy_pass agent-registry:3015        │
│    - Adds X-Forwarded-For, X-Real-IP headers                             │
│    - Rate limiting (100 req/s per IP)                                     │
└─────────────────────────────┬────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ 4. EXPRESS MIDDLEWARE PIPELINE (Docker container: dat-agent-registry)      │
│                                                                           │
│    ┌─────────────┐ ┌──────┐ ┌───────────┐ ┌───────────┐ ┌──────────┐    │
│    │   helmet     │→│ CORS │→│ rateLimit │→│ compress  │→│json parse│    │
│    └─────────────┘ └──────┘ └───────────┘ └───────────┘ └──────────┘    │
│           │                                                               │
│    ┌──────┴──────┐ ┌────────────────┐ ┌─────────────┐ ┌──────────────┐   │
│    │urlencoded   │→│ cookieParser   │→│blockDangerous│→│pathTraversal │   │
│    └─────────────┘ └────────────────┘ └─────────────┘ └──────────────┘   │
│           │                                                               │
│    ┌──────┴──────┐ ┌────────────────┐                                    │
│    │securityHdrs │→│sanitizeRequest │                                    │
│    └─────────────┘ └───────┬────────┘                                    │
│                            │                                              │
│                            ▼                                              │
│    ┌──────────────────────────────────────────────────────────────────┐   │
│    │ 5. ROUTE HANDLER: POST /api/v1/agents                            │   │
│    │    - Validate request body (Zod schema)                          │   │
│    │    - Create agent in database (Prisma)                           │   │
│    │    - Generate DID (did:dat:testnet:agent_xxx)                    │   │
│    │    - Return JSON response                                        │   │
│    └──────────────────────────────────────────────────────────────────┘   │
│                            │                                              │
│                            ▼                                              │
│    ┌──────────────────────────────────────────────────────────────────┐   │
│    │ 6. ERROR HANDLERS (if anything went wrong)                       │   │
│    │    - notFoundHandler (no route matched)                          │   │
│    │    - errorHandler (catches thrown errors, logs, sends 500)       │   │
│    └──────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────┬────────────────────────────────────────────┘
                              │
                              ▼
                     Response back to browser
                     { "success": true, "data": { "agentDid": "did:dat:..." } }
```

---

## 4. The DAT Platform Middleware Pipeline

### Non-Technical Explanation

Every DAT service uses the same 10-station assembly line. Think of it as a **standardized security protocol** — just like every airport in the world has the same sequence (check-in → security scan → passport control → gate), every DAT service processes requests in this exact order.

### Technical Explanation

Here is the middleware stack from `agent-registry/src/index.ts` — all 16 services follow this same order:

```typescript
// ── Security Middleware ──────────────────────────────────────
app.use(helmet({ ... }));              // 1. Security response headers
app.use(cors({ ... }));                // 2. Cross-origin access control
app.use(limiter);                      // 3. Rate limiting (1000 req / 15 min)

// ── Request Processing ───────────────────────────────────────
app.use(compression());                // 4. Gzip response compression
app.use(express.json({ limit: '10mb' }));  // 5. Parse JSON bodies
app.use(express.urlencoded({ extended: true }));  // 6. Parse form data
app.use(cookieParser(COOKIE_SECRET));  // 7. Parse signed cookies

// ── Custom Security ──────────────────────────────────────────
app.use(blockDangerousMethods);        // 8a. Block TRACE/TRACK/CONNECT
app.use(pathTraversalProtection);      // 8b. Block ../ path attacks
app.use(securityHeaders);              // 8c. Add no-cache for API routes
app.use(sanitizeRequest);              // 8d. Strip XSS from query/params

// ── Routes ───────────────────────────────────────────────────
app.use('/health', healthRoutes);      // 9a. Health check endpoint
app.use('/api/v1/agents', agentRoutes); // 9b. Business logic routes
// ... more routes

// ── Error Handling ───────────────────────────────────────────
app.use(notFoundHandler);              // 10a. 404 for unmatched routes
app.use(errorHandler);                 // 10b. Catch-all error handler
```

**Why this order?** Each middleware depends on the ones before it:
- Helmet must run first to set security headers before any response
- CORS must run before route handlers to reject unauthorized origins early
- Body parsers must run before routes so `req.body` is available
- Error handlers must be last to catch errors from everything above

---

## 5. Middleware #1: Helmet (Security Headers)

### Non-Technical Explanation

When you send a letter (HTTP response) back to someone, **Helmet** staples a set of **safety instructions** to the envelope:

- "Don't let anyone open this letter in a picture frame" (X-Frame-Options: DENY — prevents clickjacking)
- "Only load scripts from our own website" (Content-Security-Policy — prevents code injection)
- "Don't sniff the contents to guess the type" (X-Content-Type-Options: nosniff — prevents MIME attacks)
- "Don't tell the next website where this came from" (Referrer-Policy — protects privacy)

Without these instructions, a malicious website could trick your browser into doing dangerous things with our responses.

### Technical Explanation

Helmet sets HTTP response headers that tell the browser how to handle the response securely:

```typescript
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],        // Only load resources from our domain
      scriptSrc: ["'self'"],          // Only run scripts from our domain
      styleSrc: ["'self'", "'unsafe-inline'"],  // Styles from our domain + inline
      imgSrc: ["'self'", "data:", "https:"],     // Images from our domain + data URIs + HTTPS
      objectSrc: ["'none'"],          // Block all plugins (Flash, Java)
      frameSrc: ["'none'"],           // Block all iframes
    },
  },
  crossOriginEmbedderPolicy: true,    // Isolate cross-origin resources
  crossOriginOpenerPolicy: true,      // Isolate cross-origin windows
  crossOriginResourcePolicy: { policy: "same-site" },  // Block cross-site resource loading
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
}));
```

**What each header does:**

| Header | Value | Protection Against |
|--------|-------|-------------------|
| Content-Security-Policy | `default-src 'self'` | Cross-site scripting (XSS), code injection |
| X-Frame-Options | DENY | Clickjacking (embedding in iframes) |
| X-Content-Type-Options | nosniff | MIME type confusion attacks |
| Referrer-Policy | strict-origin-when-cross-origin | URL leakage in referrer headers |
| Cross-Origin-Embedder-Policy | require-corp | Spectre-type side-channel attacks |

**Express 5 note:** Helmet 8 dropped its own TypeScript types. The types now come from `@types/helmet`, which we also installed. If you see type errors with helmet, check `docs/EXPRESS-5-MIGRATION.md` Section 5.

---

## 6. Middleware #2: CORS (Cross-Origin Resource Sharing)

### Non-Technical Explanation

Imagine your API is a private club. **CORS** is the bouncer at the door with a guest list:

- `datops.ai` — "You're on the list, come in!" ✅
- `localhost:8080` — "Developer? Sure, come in!" ✅
- `evil-hacker.com` — "Not on the list. Get out." ❌

Browsers enforce this rule automatically. When `evil-hacker.com` tries to make a request to our API, the browser checks: "Did the API say this origin is allowed?" If not, the browser blocks the response.

Without CORS, any website in the world could make requests to our API using your logged-in session — stealing your data or performing actions as you.

### Technical Explanation

CORS middleware controls which domains can make cross-origin requests to our API:

```typescript
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : ['http://localhost:8080', 'http://localhost:3000'];

const allowedOriginPatterns = [
  /^https:\/\/.*\.trycloudflare\.com$/,   // Cloudflare tunnels
  /^https:\/\/.*\.ngrok\.io$/,             // ngrok tunnels
  /^https:\/\/.*\.ngrok-free\.app$/,       // ngrok free tunnels
  /^https:\/\/(www\.)?datops.ai$/,    // Production domain
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);            // Allow server-to-server (no origin)
    if (allowedOrigins.includes(origin)) return callback(null, true);  // Exact match
    for (const pattern of allowedOriginPatterns) {
      if (pattern.test(origin)) return callback(null, true);  // Pattern match
    }
    callback(new Error('Not allowed by CORS'));           // Rejected
  },
  credentials: true,                                      // Allow cookies
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],    // Allowed HTTP methods
  allowedHeaders: ['Content-Type', 'Authorization',        // Allowed request headers
                   'X-DAT-Agent-DID', 'X-DAT-Signature', 'X-CSRF-Token'],
}));
```

**How CORS works technically:**
1. Browser sends `OPTIONS` preflight request with `Origin: https://datops.ai`
2. Express CORS middleware checks origin against our whitelist
3. If allowed, responds with `Access-Control-Allow-Origin: https://datops.ai`
4. Browser sees the header matches and allows the actual request
5. If not allowed, responds without the header — browser blocks the response

**DAT platform CORS note:** CORS is configured in 3 places that must match: each service's `index.ts`, nginx.conf, and the `.env` file's `CORS_ORIGIN` variable.

---

## 7. Middleware #3: Rate Limiting

### Non-Technical Explanation

Rate limiting is like a **ticket counter** at an amusement park. Each person (IP address) gets a limited number of tickets (requests) per time period:

- "You can make 1,000 requests every 15 minutes"
- If you use all your tickets, the counter says: "Come back later" (HTTP 429)
- This prevents one person from overwhelming the ride (server) so others can't use it

This protects against:
- **DDoS attacks** — someone flooding the server with millions of requests
- **Brute force** — trying thousands of passwords to break into an account
- **Scraping** — automated bots downloading all your data

### Technical Explanation

```typescript
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,  // 15-minute window
  max: 1000,                   // 1000 requests per window per IP
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,       // Send RateLimit-* headers in responses
  legacyHeaders: false,        // Don't send X-RateLimit-* headers
});
app.use(limiter);
```

**Rate limiting happens at TWO levels in DAT:**

| Level | Tool | Limits | Protects Against |
|-------|------|--------|-----------------|
| **Nginx** (outer) | `limit_req_zone` | 100 req/s general, 5 req/min auth, 1 req/min signup | Network-level flooding |
| **Express** (inner) | `express-rate-limit` | 1000 req/15min per IP | Application-level abuse |

**Express 5 note:** Rate limiting requires `app.set('trust proxy', 1)` when behind nginx. Without it, Express 5 throws `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` because it doesn't know to trust the `X-Forwarded-For` header from nginx. See Section 17 for details.

**Response headers sent to the client:**
```
RateLimit-Limit: 1000
RateLimit-Remaining: 997
RateLimit-Reset: 1707580800
```

---

## 8. Middleware #4: Body Parsing

### Non-Technical Explanation

When someone sends you a **sealed package** (HTTP request with a body), you need to open it and understand the contents before you can process the order. Body parsing is the **mailroom worker** who:

1. Opens the package
2. Reads the packing slip (JSON data)
3. Puts everything on a tray so the clerk can read it

Without body parsing, your route handler would see the request body as raw bytes — unintelligible gibberish.

There are two types of packages we accept:
- **JSON** (`application/json`) — structured data like `{ "name": "my-agent" }` — this is what our API uses
- **Form data** (`application/x-www-form-urlencoded`) — data from HTML forms like `name=my-agent&type=AI`

### Technical Explanation

```typescript
// Parse JSON request bodies (up to 10MB)
app.use(express.json({ limit: '10mb' }));

// Parse URL-encoded form data
app.use(express.urlencoded({ extended: true }));
```

**What `express.json()` does:**
1. Checks if request has `Content-Type: application/json`
2. Reads the raw body stream
3. Parses JSON string → JavaScript object
4. Attaches result to `req.body`

```typescript
// Before body parsing: req.body is undefined
// After body parsing:
req.body = {
  name: "my-agent",
  type: "AI_ASSISTANT",
  capabilities: ["chat", "search"]
};
```

**The `limit: '10mb'` option:** Rejects requests larger than 10MB to prevent memory exhaustion attacks. An attacker could send a 1GB JSON payload to crash the server — this limit stops that.

**Why `extended: true`?** It uses the `qs` library which supports nested objects like `user[name]=John&user[age]=25` → `{ user: { name: "John", age: "25" } }`. The `extended: false` option uses `querystring` which only supports flat key-value pairs.

---

## 9. Middleware #5: Cookie Parser

### Non-Technical Explanation

Cookies are like **wristbands at a concert**. When you log in, the server gives you a wristband (cookie) that proves who you are. Every time you make a request, your browser shows the wristband so the server knows it's you without making you log in again.

**Cookie Parser** is the security guard who:
1. Reads the wristband (cookie) from the request
2. Verifies the signature (checks it hasn't been tampered with using the COOKIE_SECRET)
3. Makes the cookie data available to the route handler

The `COOKIE_SECRET` is like the invisible ink used to write the wristband — only our servers know the formula, so only our servers can verify it's genuine.

### Technical Explanation

```typescript
app.use(cookieParser(
  process.env.COOKIE_SECRET || 'CHANGE_THIS_COOKIE_SECRET'
) as any);  // @types/cookie-parser not yet updated for Express 5
```

**What cookie-parser does:**
1. Reads the `Cookie` header from the request
2. Parses it into key-value pairs on `req.cookies`
3. For signed cookies (signed with HMAC using COOKIE_SECRET), verifies the signature and places them on `req.signedCookies`

```typescript
// Request header:
// Cookie: dat_session=s%3AeyJhbGci...abc123.HMAC_SIGNATURE

// After cookieParser:
req.cookies = {};            // Unsigned cookies
req.signedCookies = {        // Signed cookies (verified)
  dat_session: "eyJhbGci...abc123"
};
```

**DAT platform note:** The `COOKIE_SECRET` is a 64-character hex string shared across identity-service, agent-registry, and org-webhook. All three services share the same `dat_identity` database and need to verify each other's session cookies. Changing this secret invalidates ALL active user sessions.

---

## 10. Middleware #6: Compression

### Non-Technical Explanation

Compression is like **vacuum-sealing a suitcase**. The response data is the same, but it takes up much less space during transport. A 100KB JSON response might compress down to 20KB. This means:
- **Faster delivery** — less data to transfer over the network
- **Lower bandwidth costs** — especially on mobile connections
- Your browser automatically "unzips" the response, so you never notice

### Technical Explanation

```typescript
app.use(compression() as any);  // @types/compression not yet updated for Express 5
```

**How compression works:**
1. Checks if the client accepts compressed responses (`Accept-Encoding: gzip, deflate`)
2. Compresses the response body using gzip
3. Sets `Content-Encoding: gzip` header so the client knows to decompress

**When compression activates:**
- Response is larger than 1KB (default threshold)
- Client sent `Accept-Encoding: gzip`
- Response content type is compressible (JSON, HTML, CSS, JavaScript — not images or already-compressed files)

**DAT platform note:** Nginx also compresses responses (`gzip on` in nginx.conf). Having compression in both places is fine — if nginx already compressed the response, Express compression sees it's already compressed and skips it. The nginx compression handles static files (website), while Express compression handles API responses.

---

## 11. Middleware #7: Custom Security Middleware

### Non-Technical Explanation

These are our **custom-built security guards** — security measures we wrote ourselves for threats specific to our platform. Think of them as specialized inspectors:

1. **Block Dangerous Methods** — "Sorry, you can't use the TRACE entrance. It's a known security hole."
2. **Path Traversal Protection** — "Nice try, but `../../etc/passwd` won't work here. We see through your disguise."
3. **Security Headers** — "Let me stamp 'NO CACHE' on this response. We don't want sensitive API data stored in browser caches."
4. **Sanitize Request** — "I'm going to remove that `<script>alert('hacked')</script>` from your search query before it goes any further."

### Technical Explanation

These four middleware functions are defined in `@dat/identity-common` (shared package) and used by all services:

#### 8a. Block Dangerous Methods
```typescript
export function blockDangerousMethods(req, res, next): void {
  const dangerousMethods = ['TRACE', 'TRACK', 'CONNECT'];
  if (dangerousMethods.includes(req.method.toUpperCase())) {
    res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: `HTTP method ${req.method} is not allowed` },
    });
    return;  // DON'T call next() — request stops here
  }
  next();
}
```

**Why block TRACE/TRACK?** The TRACE method echoes back the entire request including headers. An attacker can use this to steal authentication cookies via cross-site tracing (XST) attacks.

#### 8b. Path Traversal Protection
```typescript
export function pathTraversalProtection(req, res, next): void {
  const dangerousPatterns = [
    /\.\./,              // ../  (directory traversal)
    /\.\.%2f/i,          // ..%2f  (URL-encoded traversal)
    /%00/,               // null byte injection
    /etc\/passwd/i,      // Linux password file
    /proc\/self/i,       // Linux process info
    /windows\/system32/i // Windows system directory
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(req.path) || pattern.test(req.originalUrl)) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Invalid request path', 403);
    }
  }
  next();
}
```

**Why?** A path traversal attack like `GET /api/v1/agents/../../etc/passwd` could potentially trick the server into reading system files. This middleware blocks all known encoding variants.

#### 8c. Security Headers
```typescript
export function securityHeaders(req, res, next): void {
  // Disable caching for auth and agent API routes
  if (req.path.includes('/api/v1/auth') || req.path.includes('/api/v1/agents')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
}
```

**Why no-cache on APIs?** If authentication responses (tokens, session data) are cached by the browser or a CDN, they could be replayed by an attacker.

#### 8d. Sanitize Request
```typescript
export function sanitizeRequest(req, res, next): void {
  // Sanitize query parameters in-place
  // NOTE: req.query is read-only in Express 5 — we mutate values, not the object
  if (req.query && typeof req.query === 'object') {
    for (const key of Object.keys(req.query)) {
      const value = req.query[key];
      if (typeof value === 'string') {
        req.query[key] = sanitizeString(value);  // Strip <script> tags, null bytes
      }
    }
  }
  // Same for URL parameters
  if (req.params) {
    for (const [key, value] of Object.entries(req.params)) {
      if (typeof value === 'string') {
        req.params[key] = sanitizeString(value);
      }
    }
  }
  next();
}
```

**`sanitizeString` removes:**
- Null bytes (`\x00`) — used for null byte injection attacks
- `<script>` tags — prevents stored/reflected XSS
- Event handler attributes (`onclick=`, `onerror=`) — prevents DOM-based XSS
- Truncates to 10,000 characters — prevents memory-based DoS

**Express 5 note:** In Express 4, `req.query` could be reassigned (`req.query = newObj`). In Express 5, `req.query` is read-only (a getter). You must mutate values in-place. See `docs/EXPRESS-5-MIGRATION.md` Section 2 for the full story.

---

## 12. Middleware #8: Route Handlers

### Non-Technical Explanation

Route handlers are the **actual employees** who do the work. After all the security checks, the request finally reaches someone who knows how to process it:

- `POST /api/v1/agents` → "Create a new agent" employee
- `GET /api/v1/agents/:id` → "Look up an agent" employee
- `POST /api/v1/did/resolve` → "Find a DID" employee

Each employee (route handler) is a specialist — they only handle one type of request.

### Technical Explanation

Routes are Express routers registered with `app.use()`:

```typescript
// In index.ts
app.use('/api/v1/agents', agentRoutes);       // All /api/v1/agents/* requests
app.use('/api/v1/did', didRoutes);             // All /api/v1/did/* requests
app.use('/api/v1/verification', verificationRoutes);

// In routes/agents.ts
const router = Router();

router.post('/', authenticateAPIKey, requireScopes(SCOPES.AGENTS_WRITE), async (req, res) => {
  // 1. Validate body with Zod schema
  const parsed = AgentCreateSchema.parse(req.body);

  // 2. Create agent in database
  const agent = await prisma.agent.create({ data: { ... } });

  // 3. Send response
  res.status(201).json({ success: true, data: agent });
});

export { router as agentRoutes };
```

**Route-level middleware:** Notice `authenticateAPIKey` and `requireScopes(SCOPES.AGENTS_WRITE)` — these are middleware too, but they only run for this specific route, not for every request. This is how we protect individual endpoints:

```
Global middleware (runs for ALL requests):
  helmet → CORS → rateLimit → bodyParser → cookieParser → security

Route-level middleware (runs only for this endpoint):
  authenticateAPIKey → requireScopes → route handler
```

---

## 13. Middleware #9: Error Handlers

### Non-Technical Explanation

Error handlers are the **safety net** at the bottom of the trapeze act. If anything goes wrong anywhere in the middleware pipeline — a database is down, a request is malformed, a bug crashes a function — the error handler catches it and sends a clean, safe error response instead of exposing internal details.

There are two types:
1. **Not Found Handler** — "We don't have that product" (404). If a request passes through ALL routes and none matched, this sends a 404.
2. **Error Handler** — "Something broke in the factory" (500). If any middleware or route throws an error, this catches it, logs the details, and sends a generic error response.

### Technical Explanation

```typescript
// Must be registered AFTER all routes (last in the middleware chain)

// 404 handler — no route matched
app.use(notFoundHandler);  // Sends { error: "Not found" } with 404 status

// Error handler — catches all thrown errors
const errorHandler = createErrorHandler(logger);
app.use(errorHandler);
```

**Error handler signature** — Express recognizes error handlers by their 4-parameter signature:

```typescript
function errorHandler(err: Error, req: Request, res: Response, next: NextFunction) {
  // Log the full error (including stack trace) for debugging
  logger.error('Unhandled error:', { error: err.message, stack: err.stack, path: req.path });

  // Send a safe response (never expose internals to the client)
  res.status(err.status || 500).json({
    success: false,
    error: {
      code: err.code || 'INTERNAL_ERROR',
      message: process.env.NODE_ENV === 'production'
        ? 'An internal error occurred'  // Hide details in production
        : err.message                    // Show details in development
    }
  });
}
```

**Key rules for error handlers:**
- Must have exactly 4 parameters `(err, req, res, next)` — Express uses the parameter count to identify error handlers
- Must be registered AFTER routes with `app.use()`
- In production, never expose stack traces or internal error messages to clients

---

## 14. Middleware Order Matters

### Non-Technical Explanation

Imagine putting on clothes in the wrong order:
- Correct: underwear → pants → shoes → jacket
- Wrong: jacket → shoes → pants → underwear ❌

Middleware is the same. If you parse the request body AFTER the route handler, the route handler can't read the body. If you add security headers AFTER the error handler, error responses won't have security headers.

### Technical Explanation

Here's what goes wrong with incorrect ordering:

```
❌ WRONG ORDER                          ✅ CORRECT ORDER
─────────────────                       ──────────────────
1. routes (req.body = undefined!)       1. helmet (set headers first)
2. express.json()                       2. cors (reject early)
3. helmet                               3. rateLimit (reject early)
4. cors                                 4. express.json() (parse body)
5. errorHandler                         5. cookieParser (parse cookies)
6. notFoundHandler                      6. security middleware
                                        7. routes (req.body available!)
                                        8. notFoundHandler (after routes)
                                        9. errorHandler (last — catches all)
```

**Why this specific order?**

| Order | Middleware | Reason |
|-------|-----------|--------|
| 1st | helmet | Security headers must be on ALL responses, even errors |
| 2nd | CORS | Reject unauthorized origins before doing any work |
| 3rd | rateLimit | Reject over-limit requests before parsing their bodies |
| 4th | compression | Must be before body parsing (compresses responses, not requests) |
| 5th | json/urlencoded | Routes need `req.body` — parse before routes |
| 6th | cookieParser | Routes need `req.cookies` — parse before routes |
| 7th | custom security | Clean input before routes process it |
| 8th | routes | Business logic — after all preparation is done |
| 9th | notFoundHandler | Must be after routes — catches unmatched requests |
| 10th | errorHandler | Must be last — catches all errors from everything above |

---

## 15. How Docker Runs the Middleware Stack

### Non-Technical Explanation

Docker is the **building** that houses the store. It provides:
- **Walls** (isolation) — each service runs in its own container, can't interfere with others
- **Plumbing** (networking) — containers can talk to each other using service names like `postgres` and `redis`
- **Address** (port mapping) — external traffic reaches the right container (port 3015 → agent-registry)
- **Utility connections** (environment variables) — configuration like database URLs and secrets

The middleware stack runs INSIDE the container. Docker doesn't know or care about Express middleware — it just keeps the Node.js process running.

### Technical Explanation

Here's how a DAT service container is structured:

```
┌──────────────────────────────────────────────────────────┐
│ Docker Container: dat-agent-registry                      │
│ Image: node:20-alpine                                     │
│                                                           │
│  ┌───────────────────────────────────────────────────┐   │
│  │ Node.js Process (PID 1)                            │   │
│  │                                                    │   │
│  │  ┌─────────────────────────────────────────────┐  │   │
│  │  │ Express Application                          │  │   │
│  │  │                                              │  │   │
│  │  │  Middleware Pipeline:                         │  │   │
│  │  │  helmet → cors → rateLimit → json →          │  │   │
│  │  │  cookies → security → routes → errors        │  │   │
│  │  │                                              │  │   │
│  │  │  Listening on: 0.0.0.0:3015                  │  │   │
│  │  └─────────────────────────────────────────────┘  │   │
│  │                                                    │   │
│  │  Connections:                                      │   │
│  │  → postgres:5432 (database)                       │   │
│  │  → redis:6379 (sessions/cache)                    │   │
│  └───────────────────────────────────────────────────┘   │
│                                                           │
│  Environment Variables (from docker-compose.yml):         │
│  DATABASE_URL=postgresql://postgres:***@postgres:5432/... │
│  REDIS_URL=redis://redis:6379                            │
│  COOKIE_SECRET=64-char-hex                               │
│  PORT=3015                                               │
│  NODE_ENV=production                                     │
└──────────────────────────────────────────────────────────┘
```

**The Dockerfile creates the container in stages** (multi-stage build):

```dockerfile
# Stage 1: "deps" — Install npm packages
FROM node:20-alpine AS deps
COPY package*.json ./
RUN npm install

# Stage 2: "builder" — Compile TypeScript to JavaScript
FROM node:20-alpine AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build   # tsc → generates dist/

# Stage 3: "runner" — Production image (minimal)
FROM node:20-alpine AS runner
ENV NODE_ENV=production
RUN adduser --system --uid 1001 dat    # Non-root user (security)
COPY --from=builder /app/dist ./dist   # Only compiled JS, no source
USER dat                                # Run as non-root
EXPOSE 3015
CMD ["node", "dist/index.js"]           # Start Express app
```

**Why 3 stages?**
- **deps** stage has all npm packages (including devDependencies)
- **builder** stage has source code + compiler output
- **runner** stage has ONLY the compiled JavaScript — no TypeScript source, no dev tools, no compiler
- Final image is much smaller and more secure (smaller attack surface)

---

## 16. Nginx as the Outer Middleware Layer

### Non-Technical Explanation

If each service is a **department** in a company, Nginx is the **receptionist** at the front desk. Every visitor (request) must check in with the receptionist first, who:

1. Asks "Who are you here to see?" (reads the URL path)
2. Checks their own security list (rate limiting, IP blocking)
3. Escorts them to the right department (routes to the correct service)
4. Tells the department "This person came from IP 1.2.3.4" (X-Forwarded-For header)

```
Request: POST /api/v1/agents
    │
    ▼
Nginx reads URL path:
    /api/v1/auth/*               → identity-service:3001
    /api/v1/agents/*/webhooks/*  → org-webhook-service:3016  (regex, checked first!)
    /api/v1/agents/*             → agent-registry:3015
    /api/v1/organizations/*      → org-webhook-service:3016
    /api/v1/did/*                → agent-registry:3015
    /api/v1/reputation/*         → reputation-service:3006
    ...etc
```

### Technical Explanation

Nginx acts as a reverse proxy — it's the single entry point for all traffic and routes to the correct internal service:

```nginx
# Nginx routing (simplified from infrastructure/nginx/nginx.conf)

# IMPORTANT: Regex locations are checked before prefix locations
# This regex MUST come before the /api/v1/agents prefix
location ~ ^/api/v1/agents/[^/]+/webhooks(/|$) {
    proxy_pass http://org-webhook-service:3016;  # Webhook sub-routes
}

location /api/v1/agents {
    proxy_pass http://agent-registry-service:3015;  # Agent CRUD
}

location /api/v1/auth {
    proxy_pass http://identity-service:3001;  # Authentication
    limit_req zone=auth_limit burst=3;        # Strict rate limit (5/min)
}
```

**Nginx as middleware** — Nginx performs several middleware-like functions BEFORE the request reaches Express:

| Nginx Function | Express Equivalent | Purpose |
|---------------|-------------------|---------|
| `limit_req` | `express-rate-limit` | Rate limiting |
| `proxy_set_header X-Forwarded-For` | `trust proxy` | Real IP forwarding |
| `gzip on` | `compression()` | Response compression |
| `server_tokens off` | `helmet()` | Hide version info |
| `ssl_certificate` | N/A | TLS termination |
| `proxy_pass` | N/A | Route to correct service |

**This creates a double layer of protection** — requests must pass through BOTH nginx middleware AND Express middleware. Even if one layer fails, the other still protects the application.

---

## 17. Trust Proxy — Docker and Express Working Together

### Non-Technical Explanation

When you send mail through a friend (proxy), the post office sees the friend's address, not yours. **Trust Proxy** is Express saying: "I know I'm behind a proxy (nginx). When nginx tells me the real sender's address, I'll trust that information."

Without trust proxy:
- Express thinks every request comes from `172.18.0.5` (nginx's Docker IP)
- Rate limiting treats ALL users as one person (since they all share nginx's IP)
- Login logs show nginx's IP instead of the actual user's IP

With trust proxy:
- Express reads the `X-Forwarded-For` header that nginx adds
- Correctly identifies each user's real IP address
- Rate limiting and logging work properly

### Technical Explanation

```typescript
const app = express();
app.set('trust proxy', 1);  // Trust the first proxy (nginx)
```

**Why `1` specifically?** The value `1` means "trust the first proxy hop." In our architecture:

```
Client (real IP: 203.0.113.50)
    → Cloudflare (adds X-Forwarded-For: 203.0.113.50)
    → Nginx (adds to X-Forwarded-For: 203.0.113.50, 172.18.0.1)
    → Express (trust proxy = 1, reads last-1 = 203.0.113.50)
```

**Express 5 breaking change:** In Express 4, missing `trust proxy` was silently ignored. In Express 5 with `express-rate-limit` v8, it throws `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` — a hard error that crashes the service. This was one of the breaking changes we fixed during our Express 5 migration. See `docs/EXPRESS-5-MIGRATION.md` Section 3.

**What changes when trust proxy is set:**
| Property | Without trust proxy | With trust proxy |
|----------|-------------------|-----------------|
| `req.ip` | `172.18.0.5` (nginx container IP) | `203.0.113.50` (real client IP) |
| `req.protocol` | `http` | `https` (from X-Forwarded-Proto) |
| `req.hostname` | `172.18.0.5` | `datops.ai` (from X-Forwarded-Host) |
| `req.secure` | `false` | `true` |

---

## 18. Service Startup Timing in Docker

### Non-Technical Explanation

Imagine you're opening a restaurant. The chef (your service) needs ingredients from the grocery store (PostgreSQL) and the spice market (Redis). Docker Compose's `depends_on` is like saying "Don't open the restaurant until the grocery store opens." But there's a catch:

`depends_on: service_started` means "The grocery store's door is open" — but the shelves might not be stocked yet (the database might not be accepting connections).

`depends_on: service_healthy` means "The grocery store is open AND has confirmed its shelves are stocked" — the database has passed its health check.

Even with `service_healthy`, **other services** (like the chatbot calling the agent-registry) might start before their dependencies are fully ready. This is why we add **retry logic** — the chatbot knocks on agent-registry's door 5 times with increasing waits before giving up.

### Technical Explanation

**Docker Compose startup ordering:**

```yaml
# docker-compose.yml
services:
  agent-registry:
    depends_on:
      postgres:
        condition: service_healthy   # Waits for PostgreSQL health check
      redis:
        condition: service_healthy   # Waits for Redis health check

  chatbot:
    depends_on:
      agent-registry:
        condition: service_started   # Only waits for container to START, not be ready!
```

**Problem:** `service_started` only ensures the container process started — NOT that the Express server is listening on port 3015. The chatbot might try to connect while agent-registry is still running its initialization (importing modules, connecting to database, setting up Prisma).

**Solution: Retry logic with exponential backoff** (from `chatbot/src/services/dat-agent.ts`):

```typescript
async initialize(): Promise<void> {
  const MAX_RETRIES = 5;
  const BASE_DELAY_MS = 3000;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.post(`${AGENT_REGISTRY_URL}/api/v1/agents`, { ... });
      if (response.data.success) {
        this.ready = true;
        return;  // Success — exit retry loop
      }
    } catch (error) {
      logger.warn(`Registration attempt ${attempt} failed: ${error.message}`);
      if (attempt < MAX_RETRIES) {
        const delay = BASE_DELAY_MS * attempt;  // 3s, 6s, 9s, 12s, 15s
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  // All retries exhausted — run in degraded mode
  this.ready = true;  // Still start, but without real registration
}
```

**Docker health check** — how Docker knows if a container is healthy:

```dockerfile
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3015/health || exit 1
```

| Parameter | Value | Meaning |
|-----------|-------|---------|
| `interval` | 30s | Check every 30 seconds |
| `timeout` | 3s | Each check must complete in 3 seconds |
| `start-period` | 5s | Give the container 5s before first check |
| `retries` | 3 | Mark unhealthy after 3 consecutive failures |

---

## 19. Debugging Middleware in Docker

### Non-Technical Explanation

When something goes wrong, you need to figure out WHICH station on the assembly line caused the problem. Here are the detective tools:

1. **Check if the container is running** — "Is the store even open?"
2. **Read the logs** — "What did the security cameras record?"
3. **Test the health endpoint** — "Is the store responding to anyone?"
4. **Check nginx routing** — "Is the receptionist sending people to the right department?"

### Technical Explanation

**Common debugging commands:**

```bash
# 1. Is the container running and healthy?
docker compose ps agent-registry

# 2. Read recent logs (shows middleware errors, route handling, etc.)
docker compose logs --tail 100 agent-registry

# 3. Follow logs in real-time while making requests
docker compose logs -f agent-registry

# 4. Test health endpoint (bypasses most middleware)
curl http://localhost:3015/health

# 5. Test through nginx (full middleware stack)
curl -v https://datops.ai/api/v1/agents

# 6. Check if nginx is routing correctly
./scripts/test-route-decomposition.sh

# 7. Shell into the container for inspection
docker compose exec agent-registry sh
```

**Common middleware-related errors and their causes:**

| Error | Likely Middleware | Cause |
|-------|-----------------|-------|
| `CORS error` in browser | CORS | Origin not in `allowedOrigins` list or `CORS_ORIGIN` env var |
| `429 Too Many Requests` | Rate limiter | Exceeded 1000 req/15min (Express) or 100 req/s (nginx) |
| `403 Forbidden: Invalid request path` | pathTraversalProtection | Request URL contains `../` or null bytes |
| `405 Method Not Allowed` | blockDangerousMethods | Used TRACE, TRACK, or CONNECT HTTP method |
| `413 Payload Too Large` | express.json limit | Request body larger than 10MB |
| `502 Bad Gateway` | Nginx | Container restarted with new IP — restart nginx |
| `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` | Rate limiter | Missing `app.set('trust proxy', 1)` |
| `Cannot set property query` | sanitizeRequest | Express 5 `req.query` is read-only — use in-place mutation |

**Reading middleware logs:**

```
# Middleware errors appear in service logs:
docker compose logs agent-registry 2>&1 | grep -i "error\|warn\|forbidden\|denied"

# Nginx routing errors appear in nginx logs:
docker compose logs nginx 2>&1 | grep "502\|503\|upstream"
```

---

## 20. Summary Cheat Sheet

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                    DOCKER + MIDDLEWARE CHEAT SHEET                             │
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                               │
│  THE BIG PICTURE                                                              │
│  ─────────────────                                                            │
│  Browser → Cloudflare → Nginx (container) → Express (container) → Response   │
│                          outer middleware     inner middleware                 │
│                                                                               │
│  MIDDLEWARE ORDER (inside every Express service)                              │
│  ──────────────────────────────────────────────                               │
│  1. helmet              Security response headers                             │
│  2. cors                Cross-origin access control                           │
│  3. rateLimit           1000 req / 15 min per IP                             │
│  4. compression         Gzip response bodies                                  │
│  5. express.json        Parse JSON request bodies                             │
│  6. express.urlencoded  Parse form data                                       │
│  7. cookieParser        Parse & verify signed cookies                         │
│  8. blockDangerousMethods  Block TRACE/TRACK/CONNECT                         │
│  9. pathTraversalProtection  Block ../ attacks                               │
│  10. securityHeaders    No-cache for API routes                               │
│  11. sanitizeRequest    Strip XSS from query/params                           │
│  12. ROUTES             Business logic                                        │
│  13. notFoundHandler    404 for unmatched routes                             │
│  14. errorHandler       Catch-all error handler                               │
│                                                                               │
│  DOCKER PROVIDES                    MIDDLEWARE PROVIDES                       │
│  ────────────────                   ─────────────────────                     │
│  Container isolation                Request/response processing               │
│  Networking (service DNS)           Security enforcement                      │
│  Environment variables              Authentication & authorization            │
│  Health checks                      Input validation & sanitization           │
│  Multi-stage builds                 Error handling                            │
│  Non-root user security             CORS & rate limiting                      │
│                                                                               │
│  CRITICAL SETTINGS                                                            │
│  ─────────────────                                                            │
│  app.set('trust proxy', 1)    Required behind nginx (Express 5)              │
│  express.json({ limit: '10mb' })  Max request body size                      │
│  COOKIE_SECRET (64-char hex)  Shared across identity/agent-reg/org-webhook   │
│  depends_on: service_healthy  Wait for DB to be ready, not just started      │
│                                                                               │
│  DEBUG COMMANDS                                                               │
│  ──────────────                                                               │
│  docker compose logs -f <service>     Follow service logs                     │
│  docker compose ps                    Check container status                  │
│  curl localhost:<port>/health         Test service health                     │
│  docker compose restart nginx         Fix 502 after container recreation      │
│                                                                               │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Related Documents

- **[DOCKER-TRAINING.md](./DOCKER-TRAINING.md)** — Comprehensive Docker training (containers, images, Dockerfile, Compose, networking, volumes)
- **[EXPRESS-5-MIGRATION.md](./EXPRESS-5-MIGRATION.md)** — Express 4→5 migration guide with 8 breaking changes and fixes
- **[PROJECT-CONTEXT.md](./PROJECT-CONTEXT.md)** — Full platform architecture, service responsibilities, data flows
- **[ARCHITECTURE.md](./ARCHITECTURE.md)** — Technical architecture document (APIs, routing, security)
- **[SECURITY-AUDIT.md](./SECURITY-AUDIT.md)** — Security audit with current score (9.5/10)

---

*Document maintained by DatOps Engineering Team*
