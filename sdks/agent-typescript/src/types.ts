/**
 * DatOps Agent SDK — TypeScript type definitions
 *
 * Mirrors the Python SDK's types.py
 */

// ─── Enums ──────────────────────────────────────────────────────────────────

export enum SandboxLevel {
  STRICT = "STRICT",
  ADAPTIVE = "ADAPTIVE",
  OPEN = "OPEN",
}

export enum RiskLevel {
  LOW = "low",
  MEDIUM = "medium",
  HIGH = "high",
}

export enum SignalEvent {
  ACTION_SUCCESS = "action_success",
  ACTION_FAILURE = "action_failure",
  ACTION_BLOCKED = "action_blocked",
  VERIFICATION = "verification",
  VIOLATION = "violation",
  FRAUD = "fraud",
}

// ─── Sandbox mapping ────────────────────────────────────────────────────────

/**
 * Map a trust score (0-100) to a sandbox level.
 * Mirrors src/services/dat-agent/src/types/index.ts getSandboxLevel()
 */
export function getSandboxLevel(score: number): SandboxLevel {
  if (score < 30) return SandboxLevel.STRICT;
  if (score < 70) return SandboxLevel.ADAPTIVE;
  return SandboxLevel.OPEN;
}

/**
 * Which risk levels are allowed at each sandbox level.
 */
export const SANDBOX_ALLOWED_RISKS: Record<SandboxLevel, RiskLevel[]> = {
  [SandboxLevel.STRICT]: [RiskLevel.LOW],
  [SandboxLevel.ADAPTIVE]: [RiskLevel.LOW, RiskLevel.MEDIUM],
  [SandboxLevel.OPEN]: [RiskLevel.LOW, RiskLevel.MEDIUM, RiskLevel.HIGH],
};

// ─── Config ─────────────────────────────────────────────────────────────────

export interface DatOpsConfig {
  apiKey: string;
  baseUrl: string;
  agentName: string;
  orgDid?: string;
  network: "testnet" | "mainnet";
  /** URL path prefix for SDK gateway routes. Default: "/api/v1/sdk" */
  sdkPathPrefix: string;
  trustCacheTtl: number;
  heartbeatInterval: number;
  minTrustForTool: number;
  trustThresholdHighRisk: number;
  persistIdentity?: string;
  autoInitialize: boolean;
  autoRegister: boolean;
  debug: boolean;
}

export const DEFAULT_CONFIG: Omit<DatOpsConfig, "apiKey"> = {
  baseUrl: "https://www.datops.ai",
  agentName: "datops-agent",
  network: "testnet",
  sdkPathPrefix: "/api/v1/sdk",
  trustCacheTtl: 60,
  heartbeatInterval: 300,
  minTrustForTool: 10.0,
  trustThresholdHighRisk: 70.0,
  autoInitialize: true,
  autoRegister: true,
  debug: false,
};

// ─── Data types ─────────────────────────────────────────────────────────────

export interface AgentIdentity {
  did: string;
  apiKey: string;
  orgDid?: string;
  trustScore: number;
  sandboxLevel: SandboxLevel;
  registeredAt: string;
}

export interface TrustResult {
  trustScore: number;
  sandboxLevel: SandboxLevel;
  updatedAt: string;
}

export interface GateDecision {
  allowed: boolean;
  reason: string;
  sandboxLevel: SandboxLevel;
  trustScore: number;
}

export interface AuthResult {
  allowed: boolean;
  sandboxLevel: SandboxLevel;
  trustScore: number;
  reason?: string;
}

// ─── Errors ─────────────────────────────────────────────────────────────────

export class ToolBlockedError extends Error {
  readonly reason: string;
  readonly trustScore: number;
  readonly sandboxLevel: SandboxLevel;

  constructor(opts: {
    reason: string;
    trustScore: number;
    sandboxLevel: SandboxLevel;
  }) {
    super(`Tool blocked: ${opts.reason} (trust=${opts.trustScore}, sandbox=${opts.sandboxLevel})`);
    this.name = "ToolBlockedError";
    this.reason = opts.reason;
    this.trustScore = opts.trustScore;
    this.sandboxLevel = opts.sandboxLevel;
  }
}

export class RegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistrationError";
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Parse a string into a RiskLevel enum, defaulting to MEDIUM.
 */
export function parseRiskLevel(value: string | RiskLevel): RiskLevel {
  if (Object.values(RiskLevel).includes(value as RiskLevel)) {
    return value as RiskLevel;
  }
  const lower = String(value).toLowerCase();
  if (Object.values(RiskLevel).includes(lower as RiskLevel)) {
    return lower as RiskLevel;
  }
  return RiskLevel.MEDIUM;
}
