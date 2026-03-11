/**
 * Tests for trust-gate.ts — pre/post tool call middleware.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { TrustGate } from "../src/trust-gate.js";
import { DatOpsCore } from "../src/core.js";
import {
  RiskLevel,
  SandboxLevel,
  ToolBlockedError,
} from "../src/types.js";

// ─── Mock DatOpsCore ─────────────────────────────────────────────────

function makeMockCore(trustScore: number = 55, overrides: any = {}) {
  const config = {
    apiKey: "test",
    baseUrl: "http://localhost",
    minTrustForTool: 10.0,
    trustThresholdHighRisk: 70.0,
    ...overrides,
  };

  return {
    config,
    getTrustScore: vi.fn().mockResolvedValue(trustScore),
    reportSignal: vi.fn(),
  } as unknown as DatOpsCore;
}

describe("TrustGate", () => {
  // ─── preToolCall ─────────────────────────────────────────────

  describe("preToolCall", () => {
    it("allows low-risk tool at ADAPTIVE trust", async () => {
      const core = makeMockCore(55); // ADAPTIVE
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall("read_file", {}, RiskLevel.LOW);

      expect(decision.allowed).toBe(true);
      expect(decision.reason).toBe("Authorized");
      expect(decision.sandboxLevel).toBe(SandboxLevel.ADAPTIVE);
      expect(decision.trustScore).toBe(55);
    });

    it("allows medium-risk tool at ADAPTIVE trust", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall(
        "web_search",
        {},
        RiskLevel.MEDIUM,
      );

      expect(decision.allowed).toBe(true);
    });

    it("blocks high-risk tool at ADAPTIVE trust (sandbox)", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall(
        "send_email",
        {},
        RiskLevel.HIGH,
      );

      expect(decision.allowed).toBe(false);
      expect(decision.reason).toContain("High-risk tool requires trust");
    });

    it("allows high-risk tool at OPEN trust", async () => {
      const core = makeMockCore(85);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall(
        "send_email",
        {},
        RiskLevel.HIGH,
      );

      expect(decision.allowed).toBe(true);
    });

    it("blocks all tools when trust below minimum", async () => {
      const core = makeMockCore(5);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall("read_file", {}, RiskLevel.LOW);

      expect(decision.allowed).toBe(false);
      expect(decision.reason).toContain("below minimum");
    });

    it("blocks high-risk tool when trust below high-risk threshold", async () => {
      const core = makeMockCore(65); // Below 70 threshold
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall(
        "send_email",
        {},
        RiskLevel.HIGH,
      );

      expect(decision.allowed).toBe(false);
      expect(decision.reason).toContain("High-risk tool requires trust");
    });

    it("allows high-risk tool at exactly the threshold", async () => {
      const core = makeMockCore(70);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall(
        "send_email",
        {},
        RiskLevel.HIGH,
      );

      expect(decision.allowed).toBe(true);
    });

    it("blocks medium-risk tool at STRICT trust", async () => {
      const core = makeMockCore(20);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall(
        "web_search",
        {},
        RiskLevel.MEDIUM,
      );

      expect(decision.allowed).toBe(false);
      expect(decision.reason).toContain("STRICT sandbox does not allow medium");
    });

    it("allows only low-risk at STRICT trust", async () => {
      const core = makeMockCore(20);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall("read_file", {}, RiskLevel.LOW);
      expect(decision.allowed).toBe(true);
    });

    it("accepts string risk level", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const decision = await gate.preToolCall("tool", {}, "medium");
      expect(decision.allowed).toBe(true);
    });
  });

  // ─── postToolCall ────────────────────────────────────────────

  describe("postToolCall", () => {
    it("reports success signal", () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      gate.postToolCall("web_search", true, 150);

      expect(core.reportSignal).toHaveBeenCalledWith(
        "action_success",
        "web_search_ok",
        150,
        "Tool web_search completed",
      );
    });

    it("reports failure signal with error", () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      gate.postToolCall("web_search", false, 300, "Connection timeout");

      expect(core.reportSignal).toHaveBeenCalledWith(
        "action_failure",
        "web_search_fail",
        300,
        "Tool error: Connection timeout",
      );
    });

    it("truncates long error messages", () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const longError = "x".repeat(500);
      gate.postToolCall("tool", false, 100, longError);

      const reportedError = (core.reportSignal as any).mock.calls[0][3];
      expect(reportedError.length).toBeLessThanOrEqual(220); // "Tool error: " + 200
    });
  });

  // ─── wrapTool ────────────────────────────────────────────────

  describe("wrapTool", () => {
    it("wraps function with trust gate check", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const fn = vi.fn().mockReturnValue("result");
      const wrapped = gate.wrapTool(fn, "my_tool", RiskLevel.LOW);

      const result = await wrapped("arg1", "arg2");

      expect(result).toBe("result");
      expect(fn).toHaveBeenCalledWith("arg1", "arg2");
      expect(core.reportSignal).toHaveBeenCalled();
    });

    it("throws ToolBlockedError when trust is too low", async () => {
      const core = makeMockCore(5); // Below minimum
      const gate = new TrustGate(core);

      const fn = vi.fn().mockReturnValue("result");
      const wrapped = gate.wrapTool(fn, "my_tool", RiskLevel.LOW);

      await expect(wrapped()).rejects.toThrow(ToolBlockedError);
      expect(fn).not.toHaveBeenCalled();
    });

    it("preserves function name", () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      function namedFunction() {
        return 42;
      }
      const wrapped = gate.wrapTool(namedFunction, "named_fn");
      expect(wrapped.name).toBe("named_fn");
    });

    it("uses function name when toolName not provided", () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      function myTool() {
        return 42;
      }
      const wrapped = gate.wrapTool(myTool);
      expect(wrapped.name).toBe("myTool");
    });

    it("reports failure signal when function throws", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const fn = vi.fn().mockRejectedValue(new Error("boom"));
      const wrapped = gate.wrapTool(fn, "fail_tool", RiskLevel.LOW);

      await expect(wrapped()).rejects.toThrow("boom");

      // Should have reported failure
      expect(core.reportSignal).toHaveBeenCalledWith(
        "action_failure",
        expect.stringContaining("fail"),
        expect.any(Number),
        expect.stringContaining("boom"),
      );
    });

    it("re-throws ToolBlockedError without double-reporting", async () => {
      const core = makeMockCore(5);
      const gate = new TrustGate(core);

      const fn = vi.fn();
      const wrapped = gate.wrapTool(fn, "blocked_tool", RiskLevel.LOW);

      try {
        await wrapped();
      } catch (err) {
        expect(err).toBeInstanceOf(ToolBlockedError);
      }

      // reportSignal should NOT have been called (only the blocked error thrown)
      expect(core.reportSignal).not.toHaveBeenCalled();
    });
  });

  // ─── wrapTools ───────────────────────────────────────────────

  describe("wrapTools", () => {
    it("wraps multiple tools", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const tools = {
        search: vi.fn().mockReturnValue("results"),
        read: vi.fn().mockReturnValue("content"),
      };

      const wrapped = gate.wrapTools(tools, {
        search: RiskLevel.MEDIUM,
        read: RiskLevel.LOW,
      });

      expect(wrapped.search).toBeDefined();
      expect(wrapped.read).toBeDefined();

      const r1 = await wrapped.search("query");
      expect(r1).toBe("results");

      const r2 = await wrapped.read("file.txt");
      expect(r2).toBe("content");
    });

    it("uses default risk level when not specified per-tool", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const tools = { myTool: vi.fn().mockReturnValue("ok") };
      const wrapped = gate.wrapTools(tools); // No per-tool levels

      const result = await wrapped.myTool();
      expect(result).toBe("ok");
    });
  });

  // ─── getCurrentSandbox ───────────────────────────────────────

  describe("getCurrentSandbox", () => {
    it("returns current sandbox info", async () => {
      const core = makeMockCore(55);
      const gate = new TrustGate(core);

      const info = await gate.getCurrentSandbox();

      expect(info.trustScore).toBe(55);
      expect(info.sandboxLevel).toBe(SandboxLevel.ADAPTIVE);
      expect(info.allowedRiskLevels).toEqual([RiskLevel.LOW, RiskLevel.MEDIUM]);
    });

    it("returns OPEN with all risks at high trust", async () => {
      const core = makeMockCore(90);
      const gate = new TrustGate(core);

      const info = await gate.getCurrentSandbox();

      expect(info.sandboxLevel).toBe(SandboxLevel.OPEN);
      expect(info.allowedRiskLevels).toEqual([
        RiskLevel.LOW,
        RiskLevel.MEDIUM,
        RiskLevel.HIGH,
      ]);
    });
  });
});
