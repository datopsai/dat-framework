// =============================================================================
// DAT API Client — HTTP client for all DAT platform interactions
// =============================================================================

export interface DATClientConfig {
  baseUrl: string;
  network: "mainnet" | "testnet";
  agentName: string;
  agentDescription: string;
  orgDid?: string;
}

export interface RegisterResult {
  agentDid: string;
  apiKey: string;
}

export interface TrustScore {
  trustScore: number;
  reliability?: number;
  performance?: number;
  compliance?: number;
  security?: number;
  totalInteractions?: number;
  successRate?: number;
  investigationState?: string;
}

export type EventType =
  | "action_success"
  | "action_failure"
  | "action_blocked"
  | "verification"
  | "violation"
  | "fraud";

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class DATClient {
  private baseUrl: string;
  private network: string;
  private agentName: string;
  private agentDescription: string;
  private orgDid?: string;

  constructor(config: DATClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, "");
    this.network = config.network;
    this.agentName = config.agentName;
    this.agentDescription = config.agentDescription;
    this.orgDid = config.orgDid;
  }

  // -------------------------------------------------------------------------
  // Registration
  // -------------------------------------------------------------------------

  async register(): Promise<RegisterResult> {
    const body = {
      name: this.agentName,
      description: this.agentDescription,
      version: "1.0.0",
      capabilities: {
        protocols: ["dat/v1", "openclaw/v1"],
        actions: [
          { name: "message", description: "Process messages", riskLevel: "low" },
          { name: "tool_call", description: "Execute tools", riskLevel: "medium" },
        ],
        dataAccess: ["general"],
        externalServices: ["llm-provider"],
      },
      endpoints: {
        primary: `${this.baseUrl}/api/v1/agents`,
        healthCheck: `${this.baseUrl}/api/v1/agents`,
      },
      providerOrgDid: this.orgDid || "did:dat:testnet:org_example_00000000",
    };

    const res = await this.post("/api/v1/agents", body);

    if (!res.success) {
      throw new Error(`Registration failed: ${res.error?.message || "Unknown error"}`);
    }

    return {
      agentDid: res.data.agentDid || res.data.did,
      apiKey: res.data.apiKey,
    };
  }

  // -------------------------------------------------------------------------
  // Reputation
  // -------------------------------------------------------------------------

  async initializeReputation(agentDid: string): Promise<void> {
    try {
      await this.post(`/api/v1/reputation/${encodeURIComponent(agentDid)}/initialize`, {});
    } catch {
      // 409 = already initialized, which is fine
    }
  }

  async selfVerify(agentDid: string): Promise<void> {
    const body = {
      orgDid: this.orgDid || agentDid,
      level: "basic",
      notes: "Auto-verified by OpenClaw DAT Trust plugin",
    };

    try {
      await this.post(
        `/api/v1/verification/agents/${encodeURIComponent(agentDid)}/verify-direct`,
        body
      );
    } catch {
      // Best-effort — verification may require org admin access
    }
  }

  async reportEvent(
    agentDid: string,
    event: EventType,
    responseTime?: number,
    details?: Record<string, unknown>
  ): Promise<void> {
    const body: Record<string, unknown> = { event };
    if (responseTime !== undefined) body.responseTime = responseTime;
    if (details) body.details = details;

    await this.post(
      `/api/v1/reputation/${encodeURIComponent(agentDid)}/update`,
      body
    ).catch(() => {});
  }

  async getTrustScore(agentDid: string): Promise<TrustScore> {
    const res = await this.get(`/api/v1/reputation/${encodeURIComponent(agentDid)}`);

    const data = res.data || res;
    return {
      trustScore: data.trustScore ?? 0,
      reliability: data.reliability,
      performance: data.performance,
      compliance: data.compliance,
      security: data.security,
      totalInteractions: data.totalInteractions,
      successRate: data.successRate,
      investigationState: data.investigationState,
    };
  }

  // -------------------------------------------------------------------------
  // Monitoring (fire-and-forget)
  // -------------------------------------------------------------------------

  async logMonitoringEvent(
    agentDid: string,
    eventType: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    await this.post("/api/v1/events", {
      agentDid,
      eventType,
      source: "openclaw-dat-trust",
      metadata,
      timestamp: new Date().toISOString(),
    }).catch(() => {});
  }

  // -------------------------------------------------------------------------
  // HTTP helpers
  // -------------------------------------------------------------------------

  private async post(path: string, body: unknown): Promise<any> {
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    const json = await res.json().catch(() => ({}));

    if (!res.ok && res.status !== 409) {
      throw new Error(json.error?.message || `HTTP ${res.status}`);
    }

    return json;
  }

  private async get(path: string): Promise<any> {
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10000),
    });

    const json = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(json.error?.message || `HTTP ${res.status}`);
    }

    return json;
  }
}
