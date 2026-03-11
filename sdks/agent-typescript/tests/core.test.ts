/**
 * Tests for core.ts — DatOpsCore engine.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DatOpsCore } from "../src/core.js";
import { SandboxLevel, getSandboxLevel } from "../src/types.js";

// ─── Mock fetch ──────────────────────────────────────────────────────

function mockFetch(responses: Record<string, { status: number; body?: any }>) {
  return vi.fn(async (url: string, init?: any) => {
    const urlStr = typeof url === "string" ? url : String(url);

    for (const [pattern, res] of Object.entries(responses)) {
      if (urlStr.includes(pattern)) {
        return {
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          json: async () => res.body ?? {},
          text: async () => JSON.stringify(res.body ?? {}),
        } as Response;
      }
    }

    // Default: 404
    return {
      ok: false,
      status: 404,
      json: async () => ({}),
      text: async () => "Not found",
    } as Response;
  });
}

describe("DatOpsCore", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  function makeCore(overrides: Record<string, any> = {}) {
    return new DatOpsCore({
      apiKey: "test_key",
      baseUrl: "http://localhost:3015",
      autoInitialize: false,
      debug: false,
      ...overrides,
    });
  }

  // ─── Constructor ─────────────────────────────────────────────

  it("creates core with merged config", () => {
    const core = makeCore({ agentName: "test-agent" });
    expect(core.config.apiKey).toBe("test_key");
    expect(core.config.agentName).toBe("test-agent");
    expect(core.config.baseUrl).toBe("http://localhost:3015");
  });

  it("uses default values for unspecified config", () => {
    const core = makeCore();
    expect(core.config.network).toBe("testnet");
    expect(core.config.trustCacheTtl).toBe(60);
    expect(core.config.heartbeatInterval).toBe(300);
    expect(core.config.minTrustForTool).toBe(10.0);
    expect(core.config.trustThresholdHighRisk).toBe(70.0);
  });

  // ─── Properties (before init) ────────────────────────────────

  it("returns empty DID before initialization", () => {
    const core = makeCore();
    expect(core.did).toBe("");
  });

  it("returns 0 trust score before initialization", () => {
    const core = makeCore();
    expect(core.trustScore).toBe(0);
  });

  it("returns STRICT sandbox before initialization", () => {
    const core = makeCore();
    expect(core.sandboxLevel).toBe(SandboxLevel.STRICT);
  });

  it("reports not initialized", () => {
    const core = makeCore();
    expect(core.isInitialized).toBe(false);
  });

  // ─── Initialize ──────────────────────────────────────────────

  it("registers agent and initializes identity", async () => {
    const fetchMock = mockFetch({
      "/api/v1/agents": {
        status: 200,
        body: { data: { did: "did:dat:testnet:agent_abc123" } },
      },
      "/initialize": { status: 200, body: {} },
      "/verify-direct": { status: 200, body: {} },
      "/update": { status: 200, body: {} },
      // Trust score fetch — specific DID path
      "/api/v1/reputation/did:dat:testnet:agent_abc123": {
        status: 200,
        body: { data: { trustScore: 55.0 } },
      },
    });
    globalThis.fetch = fetchMock;

    const core = makeCore();
    const identity = await core.initialize();

    expect(identity.did).toBe("did:dat:testnet:agent_abc123");
    expect(identity.trustScore).toBe(55.0);
    expect(identity.sandboxLevel).toBe(SandboxLevel.ADAPTIVE);
    expect(core.isInitialized).toBe(true);
    expect(core.did).toBe("did:dat:testnet:agent_abc123");
  });

  it("throws RegistrationError when registration fails", async () => {
    globalThis.fetch = mockFetch({
      "/api/v1/agents": { status: 500, body: "Internal server error" },
    });

    const core = makeCore();

    await expect(core.initialize()).rejects.toThrow("Agent registration failed");
  });

  it("throws RegistrationError when no DID returned", async () => {
    globalThis.fetch = mockFetch({
      "/api/v1/agents": { status: 200, body: { data: {} } },
    });

    const core = makeCore();

    await expect(core.initialize()).rejects.toThrow("No DID returned");
  });

  it("returns existing identity on double initialize", async () => {
    const fetchMock = mockFetch({
      "/api/v1/agents": {
        status: 200,
        body: { data: { did: "did:dat:testnet:agent_abc123" } },
      },
      "/initialize": { status: 200, body: {} },
      "/verify-direct": { status: 200, body: {} },
      "/update": { status: 200, body: {} },
      "/api/v1/reputation/did:dat:testnet:agent_abc123": {
        status: 200,
        body: { data: { trustScore: 55.0 } },
      },
    });
    globalThis.fetch = fetchMock;

    const core = makeCore();
    const id1 = await core.initialize();
    const id2 = await core.initialize();

    expect(id1).toBe(id2);
  });

  it("uses default trust score 50 when reputation fetch fails", async () => {
    const fetchMock = mockFetch({
      "/api/v1/agents": {
        status: 200,
        body: { data: { did: "did:dat:testnet:agent_fallback" } },
      },
      "/initialize": { status: 200, body: {} },
      "/verify-direct": { status: 200, body: {} },
      "/update": { status: 200, body: {} },
    });
    // Override to fail on reputation GET
    globalThis.fetch = vi.fn(async (url: string, init?: any) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/v1/agents")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { did: "did:dat:testnet:agent_fallback" },
          }),
          text: async () => "",
        } as Response;
      }
      if (
        urlStr.includes("/api/v1/reputation/did:dat:testnet:agent_fallback") &&
        (init?.method === "GET" || !init?.method)
      ) {
        // Fail trust score fetch
        return {
          ok: false,
          status: 500,
          json: async () => ({}),
          text: async () => "Error",
        } as Response;
      }
      // Everything else succeeds
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => "",
      } as Response;
    });

    const core = makeCore();
    const identity = await core.initialize();

    expect(identity.trustScore).toBe(50.0);
  });

  // ─── getTrustScore ───────────────────────────────────────────

  it("returns 0 when not initialized", async () => {
    const core = makeCore();
    const score = await core.getTrustScore();
    expect(score).toBe(0);
  });

  // ─── reportSignal ────────────────────────────────────────────

  it("silently drops signal when not initialized", () => {
    const core = makeCore();
    // Should not throw
    expect(() =>
      core.reportSignal("action_success", "test_ok", 100, "Test signal")
    ).not.toThrow();
  });

  it("fires and forgets signal when initialized", async () => {
    const fetchMock = mockFetch({
      "/api/v1/agents": {
        status: 200,
        body: { data: { did: "did:dat:testnet:agent_sig" } },
      },
      "/initialize": { status: 200, body: {} },
      "/verify-direct": { status: 200, body: {} },
      "/update": { status: 200, body: {} },
      "/api/v1/reputation/did:dat:testnet:agent_sig": {
        status: 200,
        body: { data: { trustScore: 60 } },
      },
    });
    globalThis.fetch = fetchMock;

    const core = makeCore();
    await core.initialize();

    // Should not throw
    core.reportSignal("action_success", "my_tool_ok", 150, "Tool completed");

    // Verify the signal POST was made
    const signalCalls = fetchMock.mock.calls.filter(
      ([url]: any[]) =>
        String(url).includes("/update") &&
        !String(url).includes("/api/v1/agents"),
    );
    expect(signalCalls.length).toBeGreaterThan(0);
  });

  // ─── Auth headers ────────────────────────────────────────────

  it("sends X-API-Key header in requests", async () => {
    const fetchMock = mockFetch({
      "/api/v1/agents": {
        status: 200,
        body: { data: { did: "did:dat:testnet:agent_auth" } },
      },
      "/initialize": { status: 200, body: {} },
      "/verify-direct": { status: 200, body: {} },
      "/update": { status: 200, body: {} },
      "/api/v1/reputation/did:dat:testnet:agent_auth": {
        status: 200,
        body: { data: { trustScore: 50 } },
      },
    });
    globalThis.fetch = fetchMock;

    const core = makeCore({ apiKey: "dat_my_test_key" });
    await core.initialize();

    // Check that register call included the API key header
    const registerCall = fetchMock.mock.calls.find(
      ([url]: any[]) => String(url).includes("/api/v1/agents"),
    );
    expect(registerCall).toBeDefined();
    const headers = registerCall![1]?.headers;
    expect(headers["X-API-Key"]).toBe("dat_my_test_key");
  });

  // ─── Shutdown ────────────────────────────────────────────────

  it("shuts down without error", async () => {
    const fetchMock = mockFetch({
      "/api/v1/agents": {
        status: 200,
        body: { data: { did: "did:dat:testnet:agent_shutdown" } },
      },
      "/initialize": { status: 200, body: {} },
      "/verify-direct": { status: 200, body: {} },
      "/update": { status: 200, body: {} },
      "/api/v1/reputation/did:dat:testnet:agent_shutdown": {
        status: 200,
        body: { data: { trustScore: 50 } },
      },
    });
    globalThis.fetch = fetchMock;

    const core = makeCore();
    await core.initialize();

    expect(() => core.shutdown()).not.toThrow();
  });

  it("can shut down without initialization", () => {
    const core = makeCore();
    expect(() => core.shutdown()).not.toThrow();
  });
});
