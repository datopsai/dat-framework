/**
 * Tests for index.ts — DatOps facade class.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DatOps } from "../src/index.js";
import {
  SandboxLevel,
  RiskLevel,
  ToolBlockedError,
} from "../src/types.js";

// ─── Mock fetch ──────────────────────────────────────────────────────

function setupMockFetch(trustScore: number = 55) {
  const fetchMock = vi.fn(async (url: string, init?: any) => {
    const urlStr = String(url);

    if (urlStr.includes("/api/v1/agents") && init?.method === "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { did: "did:dat:testnet:agent_facade" },
        }),
        text: async () => "",
      } as Response;
    }

    if (urlStr.includes("/reputation/") && urlStr.includes("did:dat")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { trustScore },
        }),
        text: async () => "",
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

  globalThis.fetch = fetchMock;
  return fetchMock;
}

describe("DatOps", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  // ─── Constructor ─────────────────────────────────────────────

  it("creates instance with api key", () => {
    setupMockFetch();
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    expect(datops).toBeInstanceOf(DatOps);
    datops.shutdown();
  });

  // ─── Properties before init ──────────────────────────────────

  it("returns defaults before initialization", () => {
    setupMockFetch();
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    expect(datops.did).toBe("");
    expect(datops.trustScore).toBe(0);
    expect(datops.sandboxLevel).toBe(SandboxLevel.STRICT);
    expect(datops.isReady).toBe(false);
    expect(datops.identity).toBeNull();

    datops.shutdown();
  });

  // ─── Initialize ──────────────────────────────────────────────

  it("initializes and sets identity", async () => {
    setupMockFetch(60);
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    await datops.initialize();

    expect(datops.did).toBe("did:dat:testnet:agent_facade");
    expect(datops.isReady).toBe(true);
    expect(datops.identity).not.toBeNull();

    datops.shutdown();
  });

  // ─── ready() ─────────────────────────────────────────────────

  it("ready() waits for auto-initialization", async () => {
    setupMockFetch(55);
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: true,
    });

    const result = await datops.ready();
    expect(result).toBe(datops);
    expect(datops.isReady).toBe(true);

    datops.shutdown();
  });

  // ─── wrapTool ────────────────────────────────────────────────

  it("wraps a single tool", async () => {
    setupMockFetch(55);
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    await datops.initialize();

    const fn = vi.fn().mockReturnValue("result");
    const wrapped = datops.wrapTool(fn, "my_tool", RiskLevel.LOW);

    const result = await wrapped();
    expect(result).toBe("result");

    datops.shutdown();
  });

  // ─── wrapTools ───────────────────────────────────────────────

  it("wraps multiple tools", async () => {
    setupMockFetch(55);
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    await datops.initialize();

    const tools = {
      search: vi.fn().mockReturnValue("found"),
      read: vi.fn().mockReturnValue("data"),
    };

    const wrapped = datops.wrapTools(tools, {
      search: RiskLevel.MEDIUM,
      read: RiskLevel.LOW,
    });

    expect(await wrapped.search("q")).toBe("found");
    expect(await wrapped.read("f")).toBe("data");

    datops.shutdown();
  });

  // ─── getSandboxInfo ──────────────────────────────────────────

  it("returns sandbox info", async () => {
    setupMockFetch(55);
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    await datops.initialize();
    const info = await datops.getSandboxInfo();

    expect(info.trustScore).toBe(55);
    expect(info.sandboxLevel).toBe(SandboxLevel.ADAPTIVE);
    expect(info.allowedRiskLevels).toContain(RiskLevel.LOW);
    expect(info.allowedRiskLevels).toContain(RiskLevel.MEDIUM);
    expect(info.allowedRiskLevels).not.toContain(RiskLevel.HIGH);

    datops.shutdown();
  });

  // ─── reportSignal ────────────────────────────────────────────

  it("reports signal without throwing", async () => {
    setupMockFetch(55);
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    await datops.initialize();

    expect(() =>
      datops.reportSignal("action_success", "test_ok", 100, "Test"),
    ).not.toThrow();

    datops.shutdown();
  });

  // ─── Static wrapVercelTools ──────────────────────────────────

  it("static wrapVercelTools creates instance and wraps tools", () => {
    setupMockFetch(55);

    const tools = {
      search: {
        description: "Search",
        parameters: {},
        execute: vi.fn().mockResolvedValue("results"),
      },
    };

    const wrapped = DatOps.wrapVercelTools(tools, {
      apiKey: "dat_test",
      autoInitialize: false,
      toolRiskLevels: { search: RiskLevel.MEDIUM },
    });

    // Should have the same tool structure
    expect(wrapped.search).toBeDefined();
    expect(wrapped.search.description).toBe("Search");
  });

  // ─── shutdown ────────────────────────────────────────────────

  it("shuts down cleanly", async () => {
    setupMockFetch(55);
    const datops = new DatOps({
      apiKey: "dat_test",
      autoInitialize: false,
    });

    await datops.initialize();
    expect(() => datops.shutdown()).not.toThrow();
  });
});
