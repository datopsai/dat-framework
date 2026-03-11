// =============================================================================
// Agent State — Persisted to stateDir/dat-trust-state.json
// =============================================================================

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export interface DATAgentState {
  agentDid: string | null;
  apiKey: string | null;
  registeredAt: string | null;
  trustScore: number;
  lastScoreRefresh: string | null;
  totalEventsReported: number;
}

const DEFAULT_STATE: DATAgentState = {
  agentDid: null,
  apiKey: null,
  registeredAt: null,
  trustScore: 0,
  lastScoreRefresh: null,
  totalEventsReported: 0,
};

const STATE_FILE = "dat-trust-state.json";

let currentState: DATAgentState = { ...DEFAULT_STATE };
let stateFilePath: string | null = null;

export function initState(stateDir: string): DATAgentState {
  stateFilePath = join(stateDir, STATE_FILE);

  if (existsSync(stateFilePath)) {
    try {
      const raw = readFileSync(stateFilePath, "utf-8");
      const loaded = JSON.parse(raw) as Partial<DATAgentState>;
      currentState = { ...DEFAULT_STATE, ...loaded };
    } catch {
      currentState = { ...DEFAULT_STATE };
    }
  } else {
    currentState = { ...DEFAULT_STATE };
  }

  return currentState;
}

export function getState(): DATAgentState {
  return currentState;
}

export function updateState(updates: Partial<DATAgentState>): DATAgentState {
  currentState = { ...currentState, ...updates };
  persist();
  return currentState;
}

export function isRegistered(): boolean {
  return currentState.agentDid !== null && currentState.apiKey !== null;
}

function persist(): void {
  if (!stateFilePath) return;
  try {
    writeFileSync(stateFilePath, JSON.stringify(currentState, null, 2), "utf-8");
  } catch {
    // Best-effort — don't crash the plugin if state can't be written
  }
}
