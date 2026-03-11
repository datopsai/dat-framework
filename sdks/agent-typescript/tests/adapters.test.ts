/**
 * Tests for adapters — Vercel AI SDK + generic.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { TrustGate } from "../src/trust-gate.js";
import { DatOpsCore } from "../src/core.js";
import {
  RiskLevel,
  SandboxLevel,
  ToolBlockedError,
} from "../src/types.js";
import { wrapVercelTool, wrapVercelTools } from "../src/adapters/vercel-ai.js";
import { wrapGenericTool, wrapGenericTools } from "../src/adapters/generic.js";

// ─── Mock helpers ────────────────────────────────────────────────────

function makeMockCore(trustScore: number = 55) {
  return {
    config: {
      apiKey: "test",
      baseUrl: "http://localhost",
      minTrustForTool: 10.0,
      trustThresholdHighRisk: 70.0,
    },
    getTrustScore: vi.fn().mockResolvedValue(trustScore),
    reportSignal: vi.fn(),
  } as unknown as DatOpsCore;
}

function makeMockGate(trustScore: number = 55) {
  const core = makeMockCore(trustScore);
  return new TrustGate(core);
}

// ─── Vercel AI SDK adapter ──────────────────────────────────────────

describe("Vercel AI adapter", () => {
  describe("wrapVercelTool", () => {
    it("wraps tool with execute method", async () => {
      const gate = makeMockGate(55);
      const tool = {
        description: "Search the web",
        parameters: {},
        execute: vi.fn().mockResolvedValue("search results"),
      };

      const wrapped = wrapVercelTool(tool, "web_search", gate, RiskLevel.MEDIUM);

      const result = await wrapped.execute({ query: "hello" });
      expect(result).toBe("search results");
    });

    it("preserves description and parameters", () => {
      const gate = makeMockGate(55);
      const tool = {
        description: "My tool",
        parameters: { type: "object" },
        execute: vi.fn(),
      };

      const wrapped = wrapVercelTool(tool, "my_tool", gate);

      expect(wrapped.description).toBe("My tool");
      expect(wrapped.parameters).toEqual({ type: "object" });
    });

    it("blocks tool when trust is too low", async () => {
      const gate = makeMockGate(5); // Below minimum
      const originalExec = vi.fn().mockResolvedValue("ok");
      const tool = {
        description: "Tool",
        parameters: {},
        execute: originalExec,
      };

      const wrapped = wrapVercelTool(tool, "blocked", gate, RiskLevel.LOW);

      await expect(wrapped.execute({})).rejects.toThrow(ToolBlockedError);
      // wrapVercelTool mutates tool.execute in place, so check the original spy
      expect(originalExec).not.toHaveBeenCalled();
    });

    it("blocks high-risk tool at ADAPTIVE trust", async () => {
      const gate = makeMockGate(55);
      const tool = {
        description: "Dangerous tool",
        parameters: {},
        execute: vi.fn().mockResolvedValue("ok"),
      };

      const wrapped = wrapVercelTool(tool, "danger", gate, RiskLevel.HIGH);

      await expect(wrapped.execute({})).rejects.toThrow(ToolBlockedError);
    });

    it("skips tools without execute method", () => {
      const gate = makeMockGate(55);
      const tool = { description: "No execute" };

      const result = wrapVercelTool(tool, "no_exec", gate);
      expect(result).toBe(tool);
    });

    it("skips null/undefined tools", () => {
      const gate = makeMockGate(55);

      expect(wrapVercelTool(null, "null_tool", gate)).toBeNull();
      expect(wrapVercelTool(undefined, "undef_tool", gate)).toBeUndefined();
    });

    it("reports failure signal on execute error", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);
      const tool = {
        description: "Failing tool",
        parameters: {},
        execute: vi.fn().mockRejectedValue(new Error("API down")),
      };

      const wrapped = wrapVercelTool(tool, "fail_tool", gate, RiskLevel.LOW);

      await expect(wrapped.execute({})).rejects.toThrow("API down");

      // Check failure signal was reported
      expect(core.reportSignal).toHaveBeenCalledWith(
        "action_failure",
        "fail_tool_fail",
        expect.any(Number),
        expect.stringContaining("API down"),
      );
    });
  });

  describe("wrapVercelTools", () => {
    it("wraps multiple tools at once", async () => {
      const gate = makeMockGate(55);
      const tools = {
        search: {
          description: "Search",
          parameters: {},
          execute: vi.fn().mockResolvedValue("results"),
        },
        read: {
          description: "Read",
          parameters: {},
          execute: vi.fn().mockResolvedValue("content"),
        },
      };

      const wrapped = wrapVercelTools(tools, gate, {
        search: RiskLevel.MEDIUM,
        read: RiskLevel.LOW,
      });

      const r1 = await wrapped.search.execute({ q: "test" });
      expect(r1).toBe("results");

      const r2 = await wrapped.read.execute({ file: "a.txt" });
      expect(r2).toBe("content");
    });

    it("uses default risk for unlisted tools", async () => {
      const gate = makeMockGate(55);
      const tools = {
        myTool: {
          description: "My tool",
          parameters: {},
          execute: vi.fn().mockResolvedValue("ok"),
        },
      };

      // No per-tool risk levels, default is MEDIUM
      const wrapped = wrapVercelTools(tools, gate);

      const result = await wrapped.myTool.execute({});
      expect(result).toBe("ok");
    });
  });
});

// ─── Generic adapter ────────────────────────────────────────────────

describe("Generic adapter", () => {
  describe("wrapGenericTool", () => {
    it("wraps a function with trust gate", async () => {
      const gate = makeMockGate(55);

      function myFn(x: number): number {
        return x * 2;
      }

      const wrapped = wrapGenericTool(myFn, "double", gate, RiskLevel.LOW);
      const result = await wrapped(5);
      expect(result).toBe(10);
    });

    it("blocks function when trust is too low", async () => {
      const gate = makeMockGate(5);

      function myFn(): string {
        return "should not reach";
      }

      const wrapped = wrapGenericTool(myFn, "blocked", gate, RiskLevel.LOW);
      await expect(wrapped()).rejects.toThrow(ToolBlockedError);
    });
  });

  describe("wrapGenericTools", () => {
    it("wraps multiple functions", async () => {
      const gate = makeMockGate(55);

      const tools = {
        add: (a: number, b: number) => a + b,
        greet: (name: string) => `Hello ${name}`,
      };

      const wrapped = wrapGenericTools(tools, gate, {
        add: RiskLevel.LOW,
        greet: RiskLevel.LOW,
      });

      expect(await wrapped.add(1, 2)).toBe(3);
      expect(await wrapped.greet("World")).toBe("Hello World");
    });
  });
});
