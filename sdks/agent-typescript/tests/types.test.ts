/**
 * Tests for types.ts — enums, sandbox mapping, helpers, errors.
 */

import { describe, it, expect } from "vitest";
import {
  SandboxLevel,
  RiskLevel,
  SignalEvent,
  getSandboxLevel,
  SANDBOX_ALLOWED_RISKS,
  parseRiskLevel,
  ToolBlockedError,
  RegistrationError,
  DEFAULT_CONFIG,
} from "../src/types.js";

// ─── SandboxLevel ─────────────────────────────────────────────────────

describe("SandboxLevel", () => {
  it("has correct values", () => {
    expect(SandboxLevel.STRICT).toBe("STRICT");
    expect(SandboxLevel.ADAPTIVE).toBe("ADAPTIVE");
    expect(SandboxLevel.OPEN).toBe("OPEN");
  });
});

// ─── RiskLevel ────────────────────────────────────────────────────────

describe("RiskLevel", () => {
  it("has correct values", () => {
    expect(RiskLevel.LOW).toBe("low");
    expect(RiskLevel.MEDIUM).toBe("medium");
    expect(RiskLevel.HIGH).toBe("high");
  });
});

// ─── SignalEvent ──────────────────────────────────────────────────────

describe("SignalEvent", () => {
  it("has all event types", () => {
    expect(SignalEvent.ACTION_SUCCESS).toBe("action_success");
    expect(SignalEvent.ACTION_FAILURE).toBe("action_failure");
    expect(SignalEvent.ACTION_BLOCKED).toBe("action_blocked");
    expect(SignalEvent.VERIFICATION).toBe("verification");
    expect(SignalEvent.VIOLATION).toBe("violation");
    expect(SignalEvent.FRAUD).toBe("fraud");
  });
});

// ─── getSandboxLevel ──────────────────────────────────────────────────

describe("getSandboxLevel", () => {
  it("returns STRICT for scores below 30", () => {
    expect(getSandboxLevel(0)).toBe(SandboxLevel.STRICT);
    expect(getSandboxLevel(10)).toBe(SandboxLevel.STRICT);
    expect(getSandboxLevel(29)).toBe(SandboxLevel.STRICT);
    expect(getSandboxLevel(29.9)).toBe(SandboxLevel.STRICT);
  });

  it("returns ADAPTIVE for scores 30-69", () => {
    expect(getSandboxLevel(30)).toBe(SandboxLevel.ADAPTIVE);
    expect(getSandboxLevel(50)).toBe(SandboxLevel.ADAPTIVE);
    expect(getSandboxLevel(69)).toBe(SandboxLevel.ADAPTIVE);
    expect(getSandboxLevel(69.9)).toBe(SandboxLevel.ADAPTIVE);
  });

  it("returns OPEN for scores 70+", () => {
    expect(getSandboxLevel(70)).toBe(SandboxLevel.OPEN);
    expect(getSandboxLevel(85)).toBe(SandboxLevel.OPEN);
    expect(getSandboxLevel(100)).toBe(SandboxLevel.OPEN);
  });
});

// ─── SANDBOX_ALLOWED_RISKS ───────────────────────────────────────────

describe("SANDBOX_ALLOWED_RISKS", () => {
  it("STRICT allows only LOW", () => {
    expect(SANDBOX_ALLOWED_RISKS[SandboxLevel.STRICT]).toEqual([RiskLevel.LOW]);
  });

  it("ADAPTIVE allows LOW and MEDIUM", () => {
    expect(SANDBOX_ALLOWED_RISKS[SandboxLevel.ADAPTIVE]).toEqual([
      RiskLevel.LOW,
      RiskLevel.MEDIUM,
    ]);
  });

  it("OPEN allows all risk levels", () => {
    expect(SANDBOX_ALLOWED_RISKS[SandboxLevel.OPEN]).toEqual([
      RiskLevel.LOW,
      RiskLevel.MEDIUM,
      RiskLevel.HIGH,
    ]);
  });
});

// ─── parseRiskLevel ──────────────────────────────────────────────────

describe("parseRiskLevel", () => {
  it("parses valid risk levels", () => {
    expect(parseRiskLevel("low")).toBe(RiskLevel.LOW);
    expect(parseRiskLevel("medium")).toBe(RiskLevel.MEDIUM);
    expect(parseRiskLevel("high")).toBe(RiskLevel.HIGH);
  });

  it("handles case insensitive input", () => {
    expect(parseRiskLevel("LOW")).toBe(RiskLevel.LOW);
    expect(parseRiskLevel("Medium")).toBe(RiskLevel.MEDIUM);
    expect(parseRiskLevel("HIGH")).toBe(RiskLevel.HIGH);
  });

  it("defaults to MEDIUM for unknown values", () => {
    expect(parseRiskLevel("unknown")).toBe(RiskLevel.MEDIUM);
    expect(parseRiskLevel("")).toBe(RiskLevel.MEDIUM);
    expect(parseRiskLevel("extreme")).toBe(RiskLevel.MEDIUM);
  });

  it("accepts RiskLevel enum values", () => {
    expect(parseRiskLevel(RiskLevel.LOW)).toBe(RiskLevel.LOW);
    expect(parseRiskLevel(RiskLevel.HIGH)).toBe(RiskLevel.HIGH);
  });
});

// ─── ToolBlockedError ────────────────────────────────────────────────

describe("ToolBlockedError", () => {
  it("creates error with correct properties", () => {
    const err = new ToolBlockedError({
      reason: "Trust too low",
      trustScore: 25,
      sandboxLevel: SandboxLevel.STRICT,
    });

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ToolBlockedError);
    expect(err.name).toBe("ToolBlockedError");
    expect(err.reason).toBe("Trust too low");
    expect(err.trustScore).toBe(25);
    expect(err.sandboxLevel).toBe(SandboxLevel.STRICT);
    expect(err.message).toContain("Trust too low");
    expect(err.message).toContain("25");
    expect(err.message).toContain("STRICT");
  });
});

// ─── RegistrationError ──────────────────────────────────────────────

describe("RegistrationError", () => {
  it("creates error with correct properties", () => {
    const err = new RegistrationError("Agent registration failed: 500");

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(RegistrationError);
    expect(err.name).toBe("RegistrationError");
    expect(err.message).toBe("Agent registration failed: 500");
  });
});

// ─── DEFAULT_CONFIG ──────────────────────────────────────────────────

describe("DEFAULT_CONFIG", () => {
  it("has expected defaults", () => {
    expect(DEFAULT_CONFIG.baseUrl).toBe("https://www.datops.ai");
    expect(DEFAULT_CONFIG.agentName).toBe("datops-agent");
    expect(DEFAULT_CONFIG.network).toBe("testnet");
    expect(DEFAULT_CONFIG.trustCacheTtl).toBe(60);
    expect(DEFAULT_CONFIG.heartbeatInterval).toBe(300);
    expect(DEFAULT_CONFIG.minTrustForTool).toBe(10.0);
    expect(DEFAULT_CONFIG.trustThresholdHighRisk).toBe(70.0);
    expect(DEFAULT_CONFIG.autoInitialize).toBe(true);
    expect(DEFAULT_CONFIG.autoRegister).toBe(true);
    expect(DEFAULT_CONFIG.debug).toBe(false);
  });
});
