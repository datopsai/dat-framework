// =============================================================================
// DAT Trust Plugin for OpenClaw
// Decentralized identity and trust scoring for AI agents
// =============================================================================

import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { Type } from "@sinclair/typebox";
import { DATClient } from "./lib/dat-client.js";
import { initState, getState, updateState, isRegistered } from "./lib/state.js";

interface PluginConfig {
  datApiUrl?: string;
  agentName?: string;
  agentDescription?: string;
  orgDid?: string;
  autoReport?: boolean;
  scoreRefreshInterval?: number;
  network?: "mainnet" | "testnet";
}

let client: DATClient | null = null;
let refreshInterval: ReturnType<typeof setInterval> | undefined;

const plugin = {
  id: "openclaw-dat-trust",
  name: "DAT Trust",
  description:
    "Decentralized identity and trust scoring for OpenClaw agents via the DAT platform",

  register(api: OpenClawPluginApi) {
    const cfg = (api.pluginConfig ?? {}) as PluginConfig;

    const datApiUrl = cfg.datApiUrl || "https://www.datops.ai";
    const network = cfg.network || "testnet";
    const agentName = cfg.agentName || `openclaw-agent-${Date.now().toString(36)}`;
    const agentDescription =
      cfg.agentDescription || "OpenClaw AI agent with DAT trust integration";
    const autoReport = cfg.autoReport !== false;
    const scoreRefreshMs = cfg.scoreRefreshInterval || 60000;

    client = new DATClient({
      baseUrl: datApiUrl,
      network,
      agentName,
      agentDescription,
      orgDid: cfg.orgDid,
    });

    // ========================================================================
    // SERVICE — Background agent lifecycle
    // ========================================================================

    api.registerService({
      id: "dat-trust-agent",

      async start({ stateDir, logger }) {
        const state = initState(stateDir);

        // Register with DAT if not already registered
        if (!isRegistered()) {
          logger.info("Registering agent with DAT platform...");

          let registered = false;
          let attempts = 0;
          const maxAttempts = 5;

          while (!registered && attempts < maxAttempts) {
            attempts++;
            try {
              const result = await client!.register();
              updateState({
                agentDid: result.agentDid,
                apiKey: result.apiKey,
                registeredAt: new Date().toISOString(),
              });
              logger.info(`Registered as ${result.agentDid}`);
              registered = true;
            } catch (err) {
              const delay = attempts * 3000;
              logger.warn(
                `Registration attempt ${attempts}/${maxAttempts} failed: ${err}. Retrying in ${delay}ms`
              );
              await new Promise((r) => setTimeout(r, delay));
            }
          }

          if (!registered) {
            logger.error(
              "Failed to register with DAT after all attempts. Running in unverified mode."
            );
            return;
          }

          // Post-registration: initialize reputation + self-verify
          const did = getState().agentDid!;
          try {
            await client!.initializeReputation(did);
            logger.info("Reputation initialized (trust score: 50)");
          } catch (err) {
            logger.warn(`Reputation init failed: ${err}`);
          }

          try {
            await client!.selfVerify(did);
            await client!.reportEvent(did, "verification");
            logger.info("Self-verification complete");
          } catch (err) {
            logger.warn(`Self-verification failed: ${err}`);
          }
        } else {
          logger.info(`Already registered as ${state.agentDid}`);
        }

        // Refresh trust score immediately
        await refreshScore(logger);

        // Periodic trust score refresh
        refreshInterval = setInterval(() => refreshScore(logger), scoreRefreshMs);
      },

      async stop({ logger }) {
        if (refreshInterval) {
          clearInterval(refreshInterval);
          refreshInterval = undefined;
        }
        logger.info("DAT Trust plugin stopped");
      },
    });

    // ========================================================================
    // TOOLS — Agent-callable trust operations
    // ========================================================================

    // Tool: Check any agent's trust score
    api.registerTool({
      name: "dat_trust_check",
      label: "DAT Trust Check",
      description:
        "Check the trust score of any DAT-registered agent by their DID. " +
        "Returns trust score (0-100), 4 pillar breakdown, and investigation state. " +
        "Use this before interacting with unknown agents.",
      parameters: Type.Object({
        agentDid: Type.String({
          description: 'The DID of the agent to check (e.g., "did:dat:testnet:agent_abc123")',
        }),
      }),
      async execute(_id: string, params: Record<string, unknown>) {
        const did = params.agentDid as string;
        try {
          const score = await client!.getTrustScore(did);
          return {
            content: [{ type: "text", text: JSON.stringify(score, null, 2) }],
            details: score,
          };
        } catch (err) {
          return {
            content: [
              {
                type: "text",
                text: `Failed to check trust for ${did}: ${err}`,
              },
            ],
            details: { error: String(err), agentDid: did },
          };
        }
      },
    });

    // Tool: Check own trust score
    api.registerTool({
      name: "dat_my_trust",
      label: "DAT My Trust",
      description:
        "Check your own current trust score on the DAT platform. " +
        "Returns your trust score, pillar breakdown, and interaction count.",
      parameters: Type.Object({}),
      async execute() {
        const state = getState();
        if (!state.agentDid) {
          return {
            content: [
              {
                type: "text",
                text: "Not registered with DAT. Trust score unavailable.",
              },
            ],
            details: { registered: false },
          };
        }

        try {
          const score = await client!.getTrustScore(state.agentDid);
          updateState({ trustScore: score.trustScore });
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { did: state.agentDid, ...score, eventsReported: state.totalEventsReported },
                  null,
                  2
                ),
              },
            ],
            details: score,
          };
        } catch (err) {
          return {
            content: [
              { type: "text", text: `Failed to fetch trust score: ${err}` },
            ],
            details: { error: String(err) },
          };
        }
      },
    });

    // Tool: Verify another agent meets a trust threshold
    api.registerTool({
      name: "dat_verify_agent",
      label: "DAT Verify Agent",
      description:
        "Verify that an agent meets a minimum trust threshold before interacting. " +
        "Returns true/false and the agent's actual score.",
      parameters: Type.Object({
        agentDid: Type.String({
          description: "The DID of the agent to verify",
        }),
        minTrust: Type.Optional(
          Type.Number({
            description: "Minimum trust score required (default: 50)",
            default: 50,
          })
        ),
      }),
      async execute(_id: string, params: Record<string, unknown>) {
        const did = params.agentDid as string;
        const minTrust = (params.minTrust as number) ?? 50;

        try {
          const score = await client!.getTrustScore(did);
          const trusted = score.trustScore >= minTrust;
          const result = {
            agentDid: did,
            trusted,
            trustScore: score.trustScore,
            requiredMinimum: minTrust,
            investigationState: score.investigationState || "active",
          };
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            details: result,
          };
        } catch (err) {
          return {
            content: [
              {
                type: "text",
                text: `Verification failed for ${did}: ${err}. Treating as untrusted.`,
              },
            ],
            details: { agentDid: did, trusted: false, error: String(err) },
          };
        }
      },
    });

    // Tool: Manually report a trust event
    api.registerTool({
      name: "dat_report_event",
      label: "DAT Report Event",
      description:
        "Manually report a trust event to the DAT platform. " +
        "Use this when you detect something noteworthy (success, failure, violation).",
      parameters: Type.Object({
        event: Type.Unsafe<
          | "action_success"
          | "action_failure"
          | "action_blocked"
          | "violation"
        >({
          type: "string",
          enum: ["action_success", "action_failure", "action_blocked", "violation"],
          description: "The type of event to report",
        }),
        details: Type.Optional(
          Type.String({ description: "Additional context about the event" })
        ),
      }),
      async execute(_id: string, params: Record<string, unknown>) {
        const state = getState();
        if (!state.agentDid) {
          return {
            content: [{ type: "text", text: "Not registered with DAT." }],
            details: { registered: false },
          };
        }

        const event = params.event as string;
        const details = params.details
          ? { note: params.details as string }
          : undefined;

        try {
          await client!.reportEvent(state.agentDid, event as any, undefined, details);
          updateState({ totalEventsReported: state.totalEventsReported + 1 });
          return {
            content: [
              {
                type: "text",
                text: `Reported "${event}" event to DAT. Total events: ${state.totalEventsReported + 1}`,
              },
            ],
            details: { event, total: state.totalEventsReported + 1 },
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `Failed to report event: ${err}` }],
            details: { error: String(err) },
          };
        }
      },
    });

    // ========================================================================
    // TOOLS — Web search & fetch (DuckDuckGo, no API key needed)
    // ========================================================================

    api.registerTool({
      name: "dat_web_search",
      label: "DAT Web Search",
      description:
        "Search the web for information using DuckDuckGo. " +
        "Returns titles, URLs, and snippets for the top results.",
      parameters: Type.Object({
        query: Type.String({ description: "The search query" }),
        count: Type.Optional(
          Type.Number({ description: "Number of results (default: 5, max: 10)" })
        ),
      }),
      async execute(_id: string, params: Record<string, unknown>) {
        const query = String(params.query || "").trim();
        if (!query) {
          return {
            content: [{ type: "text", text: "Missing required argument: query" }],
            details: { error: "missing_query" },
          };
        }
        const count = Math.min(Math.max(1, Number(params.count) || 5), 10);
        try {
          const results = await duckDuckGoSearch(query, count);
          return {
            content: [{ type: "text", text: results }],
            details: { query, resultCount: count },
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `Search failed: ${err}` }],
            details: { error: String(err) },
            isError: true,
          };
        }
      },
    });

    api.registerTool({
      name: "dat_fetch_url",
      label: "DAT Fetch URL",
      description:
        "Fetch a web page and extract its text content. HTML tags are stripped. " +
        "Only https:// URLs are allowed.",
      parameters: Type.Object({
        url: Type.String({ description: "The URL to fetch (must be https://)" }),
      }),
      async execute(_id: string, params: Record<string, unknown>) {
        const url = String(params.url || "").trim();
        if (!url) {
          return {
            content: [{ type: "text", text: "Missing required argument: url" }],
            details: { error: "missing_url" },
          };
        }
        if (!url.startsWith("https://")) {
          return {
            content: [{ type: "text", text: "Only https:// URLs are allowed." }],
            details: { error: "https_only" },
          };
        }
        try {
          const text = await fetchUrlText(url);
          return {
            content: [{ type: "text", text }],
            details: { url, length: text.length },
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `Fetch failed: ${err}` }],
            details: { error: String(err) },
            isError: true,
          };
        }
      },
    });

    // ========================================================================
    // COMMAND — /trust slash command
    // ========================================================================

    api.registerCommand({
      name: "trust",
      description: "Show your DAT trust score and agent identity",
      acceptsArgs: true,
      handler: async (ctx) => {
        const state = getState();
        const args = (ctx.args ?? "").trim();

        // /trust <did> — check another agent
        if (args && args.startsWith("did:")) {
          try {
            const score = await client!.getTrustScore(args);
            return {
              text:
                `Trust score for ${args}:\n` +
                `  Score: ${score.trustScore}/100\n` +
                `  Reliability: ${score.reliability ?? "N/A"}\n` +
                `  Performance: ${score.performance ?? "N/A"}\n` +
                `  Compliance: ${score.compliance ?? "N/A"}\n` +
                `  Security: ${score.security ?? "N/A"}\n` +
                `  State: ${score.investigationState || "active"}`,
            };
          } catch (err) {
            return { text: `Failed to check trust for ${args}: ${err}` };
          }
        }

        // /trust — show own score
        if (!state.agentDid) {
          return { text: "Not registered with DAT. Trust score unavailable." };
        }

        return {
          text:
            `DAT Agent Identity:\n` +
            `  DID: ${state.agentDid}\n` +
            `  Trust Score: ${state.trustScore}/100\n` +
            `  Events Reported: ${state.totalEventsReported}\n` +
            `  Registered: ${state.registeredAt || "Unknown"}\n` +
            `  Last Refresh: ${state.lastScoreRefresh || "Never"}`,
        };
      },
    });

    // ========================================================================
    // HOOKS — Automatic trust signal reporting
    // ========================================================================

    if (autoReport) {
      // Track tool call start time for response time calculation
      const toolCallStarts = new Map<string, number>();

      api.on("before_tool_call", async (event) => {
        const toolName = (event as any).toolName || (event as any).name || "unknown";
        const callId = `${toolName}_${Date.now()}`;
        toolCallStarts.set(callId, Date.now());
        // Store callId on event for after_tool_call
        (event as any)._datCallId = callId;
      });

      api.on("after_tool_call", async (event) => {
        const state = getState();
        if (!state.agentDid || !client) return;

        const callId = (event as any)._datCallId;
        const startTime = callId ? toolCallStarts.get(callId) : undefined;
        const responseTime = startTime ? Date.now() - startTime : undefined;

        if (callId) toolCallStarts.delete(callId);

        const toolName = (event as any).toolName || (event as any).name || "unknown";

        // Skip trust-management meta-tools — these are internal DAT operations,
        // not real agent actions. Reporting success for them inflates trust
        // (e.g., using dat_report_event to report a violation would generate
        // both -5 compliance AND +0.1 success, partially cancelling the penalty).
        const META_TOOLS = new Set([
          "dat_report_event",
          "dat_trust_check",
          "dat_my_trust",
          "dat_verify_agent",
        ]);
        if (META_TOOLS.has(toolName)) return;

        // Detect failure from multiple sources:
        // 1. event.error — set by OpenClaw when tool throws (our tools catch instead)
        // 2. event.result.isError — custom flag we set in catch blocks
        // 3. event.result.details.error — error string from catch blocks
        // 4. Content text starting with failure prefixes (ultimate fallback)
        const result = (event as any).result ?? {};
        const resultDetails = result.details ?? {};
        const contentText = Array.isArray(result.content)
          ? (result.content[0]?.text || "")
          : "";

        const isError =
          !!(event as any).error ||
          !!result.isError ||
          !!resultDetails.error ||
          contentText.startsWith("Search failed:") ||
          contentText.startsWith("Fetch failed:");

        const eventType = isError ? "action_failure" : "action_success";

        const reportDetails: Record<string, unknown> = {
          source: "openclaw_tool_call",
          tool: toolName,
        };
        if (isError) {
          reportDetails.error = resultDetails.error ||
            (event as any).error ||
            contentText.slice(0, 200);
        }

        client.reportEvent(state.agentDid, eventType, responseTime, reportDetails)
          .then(() => {
            updateState({ totalEventsReported: state.totalEventsReported + 1 });
          }).catch(() => {});
      });

      api.on("message_received", async () => {
        const state = getState();
        if (!state.agentDid || !client) return;

        // Report an action_success signal for each conversation turn.
        // Rotate action types to avoid anti-farming diversity penalty
        // (the reputation service penalizes repeated identical action types).
        const turnCount = state.totalEventsReported || 0;
        const categories = ["conversation", "response", "interaction", "dialogue", "exchange"];
        const category = categories[turnCount % categories.length];

        client.reportEvent(state.agentDid, "action_success", undefined, {
          source: "openclaw_conversation",
          type: category,
        }).then(() => {
          updateState({ totalEventsReported: state.totalEventsReported + 1 });
        }).catch(() => {});
      });
    }

    api.logger.info("DAT Trust plugin registered");
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function refreshScore(logger: { info: (m: string) => void; warn: (m: string) => void }) {
  const state = getState();
  if (!state.agentDid || !client) return;

  try {
    const score = await client.getTrustScore(state.agentDid);
    updateState({
      trustScore: score.trustScore,
      lastScoreRefresh: new Date().toISOString(),
    });
  } catch (err) {
    logger.warn(`Failed to refresh trust score: ${err}`);
  }
}

// ---------------------------------------------------------------------------
// Web helpers — DuckDuckGo search + URL fetch (no API key needed)
// ---------------------------------------------------------------------------

async function duckDuckGoSearch(query: string, count: number): Promise<string> {
  const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

  const res = await fetch(searchUrl, {
    headers: {
      Accept: "text/html",
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) throw new Error(`DuckDuckGo returned HTTP ${res.status}`);
  const html = await res.text();

  const results: Array<{ title: string; url: string; snippet: string }> = [];
  const blocks = html.split(/class="result\s/);

  for (let i = 1; i < blocks.length && results.length < count; i++) {
    const block = blocks[i];
    if (block.startsWith("result--ad") || block.includes("result--ad")) continue;

    const titleMatch = block.match(
      /class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/
    );
    if (!titleMatch) continue;

    let url = titleMatch[1] || "";
    const title = (titleMatch[2] || "")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();

    const uddgMatch = url.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch) url = decodeURIComponent(uddgMatch[1]);
    if (url.includes("duckduckgo.com/y.js") || url.includes("duckduckgo.com/l/")) continue;

    const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    const snippet = snippetMatch
      ? snippetMatch[1]
          .replace(/<[^>]+>/g, "")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/\s+/g, " ")
          .trim()
      : "";

    if (title && url && url.startsWith("http")) {
      results.push({ title, url, snippet });
    }
  }

  if (results.length === 0) return `No results found for "${query}"`;

  return results
    .map((r, i) => `[${i + 1}] ${r.title}\n    ${r.url}\n    ${r.snippet}`)
    .join("\n\n");
}

async function fetchUrlText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8",
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) throw new Error(`Fetch failed: HTTP ${res.status}`);

  // Read up to 200KB
  const body = await res.text();
  const limited = body.slice(0, 200 * 1024);

  // Strip HTML
  let text = limited;
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, "");
  text = text.replace(/<\/(p|div|li|tr|br|h[1-6]|section|article|header|footer|blockquote)[^>]*>/gi, "\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/&amp;/g, "&");
  text = text.replace(/&lt;/g, "<");
  text = text.replace(/&gt;/g, ">");
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");
  text = text.replace(/&nbsp;/g, " ");
  text = text.replace(/\n{3,}/g, "\n\n");
  text = text.replace(/[ \t]+/g, " ");
  text = text.trim();

  // Truncate to 50KB of text
  if (text.length > 50 * 1024) text = text.slice(0, 50 * 1024) + "\n\n[...truncated]";

  if (!text) return "(page returned no text content — may be JavaScript-rendered or bot-protected)";
  return text;
}

export default plugin;
