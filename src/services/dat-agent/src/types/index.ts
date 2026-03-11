// ============================================================================
// DAT Agent Framework — TypeScript Interfaces
// ============================================================================

// === Task Types ===

export type TaskStatus = 'pending' | 'running' | 'waiting_approval' | 'waiting_delegation' | 'completed' | 'failed' | 'cancelled';
export type SandboxLevel = 'STRICT' | 'ADAPTIVE' | 'OPEN';

export interface Task {
  id: string;
  goal: string;
  status: TaskStatus;
  sandboxLevel: SandboxLevel;
  trustScoreAtStart: number;
  maxIterations: number;
  currentIteration: number;
  steps: ReActStep[];
  result?: string;
  error?: string;
  createdBy: string;
  approvals: ApprovalRequest[];
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
  // Delegation fields (from Prisma schema)
  parentTaskId?: string;
  delegatorDid?: string;
  delegationDepth?: number;
  taskChainId?: string;
}

export interface ReActStep {
  iteration: number;
  thought: string;
  action?: ToolAction;
  // Parallel delegation: when multiple delegate_task calls dispatched in one iteration
  parallelActions?: Array<{
    serverName: string;
    toolName: string;
    arguments: Record<string, unknown>;
  }>;
  observation?: string;
  /** Base64 image data from vision-capable tools (e.g., screenshot_page). */
  imageData?: { mediaType: string; data: string };
  isComplete: boolean;
  answer?: string;
  trustSignalReported?: string;
  authorizationResult?: AuthResult;
  timestamp: Date;
  durationMs: number;
}

export interface ToolAction {
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  requiresApproval: boolean;
  toolCallId?: string;  // Native tool calling: provider-assigned ID for linking tool_result
}

export interface AuthResult {
  allowed: boolean;
  reason: string;
  requiresStepUp: boolean;
  sandboxLevel: SandboxLevel;
}

export interface ApprovalRequest {
  id: string;
  stepIndex: number;
  action: ToolAction;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  respondedAt?: Date;
  respondedBy?: string;
  requiredApprovals: number;
  approvalCount: number;
  rejectionCount: number;
  riskLevel: string;
  requiredRoles: string[];
  votes: ApprovalVoteInfo[];
}

export interface ApprovalVoteInfo {
  userId: string;
  userName?: string;
  decision: 'approved' | 'rejected';
  comment?: string;
  source: string;
  voterRole?: string;
  createdAt: Date;
}

// === Approval Policy Types ===

export interface ApprovalPolicyData {
  highThreshold: number;
  mediumThreshold: number;
  lowThreshold: number;
  timeoutMinutes: number;
  allowSelfApprove: boolean;
}

export const DEFAULT_APPROVAL_POLICY: ApprovalPolicyData = {
  highThreshold: 1,
  mediumThreshold: 1,
  lowThreshold: 0,
  timeoutMinutes: 15,
  allowSelfApprove: true,
};

export function getRequiredApprovals(policy: ApprovalPolicyData, riskLevel: string): number {
  if (riskLevel === 'critical' || riskLevel === 'high') return policy.highThreshold;
  if (riskLevel === 'medium') return policy.mediumThreshold;
  return policy.lowThreshold; // 'low' — 0 means auto-approve
}

// === Tool Approval Policy Types ===

export interface ToolApprovalPolicy {
  requiredApprovals?: number;    // overrides org-level threshold
  requiredRoles?: string[];      // e.g. ['manager', 'security']
}

// === MCP Types ===

export type MCPTransport = 'stdio' | 'http' | 'builtin';

export interface MCPServerConfig {
  name: string;
  transport: MCPTransport;
  command?: string;
  args?: string[];
  url?: string;
  tools: MCPToolDefinition[];
  trustRequirements: {
    minTrustScore: number;
    minSandboxLevel: SandboxLevel;
  };
  enabled: boolean;
}

export interface MCPToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  requiresApproval: boolean;
  minTrustScore?: number;
  minSandboxLevel?: SandboxLevel;
  approvalPolicy?: ToolApprovalPolicy;
}

export interface ToolResult {
  success: boolean;
  output: string;
  error?: string;
  /** Structured image data for vision-capable providers (Anthropic). */
  imageData?: { mediaType: string; data: string };
}

// === LLM Types ===

/** Provider-agnostic tool definition for native LLM tool calling APIs. */
export interface LLMToolDefinition {
  name: string;              // Bare tool name: "web_search"
  description: string;
  inputSchema: Record<string, unknown>;  // JSON Schema
  serverName: string;        // MCP server for routing: "web"
}

/** Content block in LLM messages — supports text, tool_use, tool_result, and images. */
export interface LLMContentBlock {
  type: 'text' | 'tool_use' | 'tool_result' | 'image';
  text?: string;
  id?: string;                // tool_use block ID (Anthropic)
  name?: string;              // tool name (tool_use)
  input?: Record<string, unknown>;  // tool arguments (tool_use)
  // Image support for vision (Anthropic tool results)
  mediaType?: string;         // "image/jpeg"
  data?: string;              // base64 encoded image data
}

/** Structured tool call from LLM response (native tool calling). */
export interface LLMToolCall {
  id: string;                 // Provider-assigned ID for linking result
  name: string;               // Bare tool name from LLM
  arguments: Record<string, unknown>;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  // Native tool calling extensions (optional — backward-compatible)
  contentBlocks?: LLMContentBlock[];  // Full content blocks for provider-native messages
  toolCallId?: string;                // For role:'tool' — links to tool_use block ID
  toolCalls?: LLMToolCall[];          // For assistant messages with tool_use blocks
}

export interface LLMGenerateResult {
  content: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  responseTimeMs: number;
  failed: boolean;
  failureReason?: string;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  // Anthropic rate limit headers (for proactive budget tracking)
  rateLimitTokensRemaining?: number;
  rateLimitTokensReset?: number;       // epoch seconds
  rateLimitRequestsRemaining?: number;
  // Native tool calling extensions
  toolCalls?: LLMToolCall[];           // Structured tool calls from response
  stopReason?: string;                 // 'tool_use' | 'end_turn' | 'stop' | 'tool_calls'
  contentBlocks?: LLMContentBlock[];   // Full content blocks for message history rebuild
}

export interface ParsedLLMResponse {
  thought: string;
  action?: {
    server: string;
    tool: string;
    args: Record<string, unknown>;
    toolCallId?: string;        // For building tool_result messages
  };
  // Parallel tool calls — populated when LLM returns multiple tool_use blocks.
  // Only set when there are 2+ tool calls; single calls use `action` only.
  actions?: Array<{
    server: string;
    tool: string;
    args: Record<string, unknown>;
    toolCallId?: string;
  }>;
  answer?: string;
  isComplete: boolean;
}

// === BYOK Types ===

export type LLMProviderType = 'anthropic' | 'openai' | 'google';

export interface LLMProviderConfig {
  provider: LLMProviderType;
  apiKey: string;           // Decrypted key
  model: string;
  endpointUrl?: string;     // Custom endpoint (Azure OpenAI, etc.)
}

export interface LLMProviderAdapter {
  generate(messages: LLMMessage[], maxTokens?: number, tools?: LLMToolDefinition[]): Promise<LLMGenerateResult>;
}

// === Agent Identity Types ===

export interface AgentState {
  did: string;
  apiKey: string;
  trustScore: number;
  totalInteractions: number;
  registeredAt: string;
  verificationStatus: string;
}

export interface PillarScores {
  reliability: number;
  performance: number;
  compliance: number;
  security: number;
  reportingFidelity: number;
}

// === Sandbox Level Mapping ===

export const SANDBOX_LEVELS: Record<SandboxLevel, { minTrust: number; maxTrust: number; maxIterations: number; maxConcurrent: number }> = {
  STRICT: { minTrust: 0, maxTrust: 30, maxIterations: 3, maxConcurrent: 1 },
  ADAPTIVE: { minTrust: 30, maxTrust: 70, maxIterations: 20, maxConcurrent: 3 },
  OPEN: { minTrust: 70, maxTrust: 100, maxIterations: 25, maxConcurrent: 10 },
};

export function getSandboxLevel(trustScore: number): SandboxLevel {
  if (trustScore >= 70) return 'OPEN';
  if (trustScore >= 30) return 'ADAPTIVE';
  return 'STRICT';
}

export function getMaxIterations(sandboxLevel: SandboxLevel): number {
  return SANDBOX_LEVELS[sandboxLevel].maxIterations;
}

export function getMaxConcurrent(sandboxLevel: SandboxLevel): number {
  return SANDBOX_LEVELS[sandboxLevel].maxConcurrent;
}

// === Constants ===

export const MAX_TOOL_OUTPUT_SIZE = 10 * 1024; // 10KB
export const MAX_NETWORK_OUTPUT_SIZE = 20 * 1024; // 20KB (~5K tokens) for network responses
export const DEFAULT_NETWORK_TIMEOUT_MS = 10000; // 10s default
export const CONTEXT_WINDOW_VERBATIM = 3; // Last 3 steps verbatim (Fix 2)
export const MAX_CONSECUTIVE_PARSE_FAILURES = 3;
export const MAX_CONSECUTIVE_DENIED_ACTIONS = 3;
export const DUPLICATE_TOOL_WARNING_THRESHOLD = 3; // Fix 3: warn after 3 uses of same tool
export const APPROVAL_TIMEOUT_MS = parseInt(process.env.AGENT_APPROVAL_TIMEOUT_MS || '300000', 10); // 5 minutes
export const MAX_APPROVAL_FAILURES_PER_TOOL = 2; // Block tool after 2 approval timeouts/rejections

// === Delegation Types (Phase 4) ===

export interface DelegationRequest {
  targetDid: string;
  goal: string;
  context?: string;
  maxIterations?: number;
  timeout?: number;
}

export interface DelegationResult {
  delegationId: string;
  status: 'accepted' | 'completed' | 'failed' | 'rejected' | 'timed_out';
  result?: string;
  error?: string;
  delegateeTrustScore: number;
  effectiveTrust: number;
  stepsUsed: number;
  durationMs: number;
  childTaskId?: string;
  micropaymentId?: string;
}

export interface DelegationAgentCard {
  did: string;
  name: string;
  description: string;
  capabilities: string[];
  enabledServers: string[];   // MCP servers this agent has (from AGENT_ENABLED_SERVERS → agentCard.dataAccess)
  trustScore: number;
  sandboxLevel: SandboxLevel;
  acceptsDelegation: boolean;
  maxDelegationDepth: number;
  organizationDid?: string;
}

export interface TaskContext {
  taskId: string;
  delegationDepth: number;
  taskChainId?: string;
  parentTaskId?: string;
  delegatorDid?: string;
  createdBy: string;
  organizationDid?: string;
}

// === Chain Memory Types (Cross-Task Context) ===

export interface ChainEntry {
  taskId: string;
  sequence: number;
  goal: string;
  status: 'completed' | 'failed';
  resultSummary: string;
  toolsUsed: string[];
  category: string;
  timestamp: string;
}

export const CHAIN_TIMEOUT_SECONDS = 7200;  // 2h — chain breaks after this gap
export const CHAIN_MAX_ENTRIES = 10;         // Max tasks stored per chain
export const CHAIN_RESULT_MAX_CHARS = 1500;  // Result truncation per entry

// === Agent Personality Types (Per-Org) ===

export type PersonalityTone = 'professional' | 'friendly' | 'casual' | 'technical' | 'concise';
export type PersonalityVerbosity = 'brief' | 'balanced' | 'detailed';

export interface AgentPersonalityConfig {
  enabled: boolean;
  agentName: string;
  tone: PersonalityTone;
  verbosity: PersonalityVerbosity;
  customInstructions: string;
}

export const DEFAULT_AGENT_PERSONALITY: AgentPersonalityConfig = {
  enabled: false,
  agentName: 'DAT Agent',
  tone: 'professional',
  verbosity: 'balanced',
  customInstructions: '',
};

// === Memory Types (Semantic RAG) ===

export interface AgentMemoryRecord {
  id: string;
  userKey: string;
  taskId?: string;
  content: string;
  goal: string;
  result?: string;
  status: string;
  category: string;
  tags: string[];
  importance: number;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemorySearchResult {
  memory: AgentMemoryRecord;
  similarity: number;        // 0-1 cosine similarity score
  recencyScore: number;      // 0-1 based on age decay
  combinedScore: number;     // Weighted hybrid score
}

export interface EmbeddingResult {
  vector: number[];
  model: string;
  dimensions: number;
  tokensUsed: number;
}

// === Memory Constants ===

export const EMBEDDING_DIMENSIONS = 1536;           // text-embedding-3-small
export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const MEMORY_TOP_K = 10;                     // Max results from vector search
export const MEMORY_INJECT_COUNT = 3;               // Top N memories injected into system prompt
export const MEMORY_SIMILARITY_WEIGHT = 0.7;        // 70% cosine similarity
export const MEMORY_RECENCY_WEIGHT = 0.3;           // 30% recency decay
export const MEMORY_RECENCY_HALF_LIFE_DAYS = 14;    // 14-day half-life
export const MEMORY_MAX_PER_USER = 500;             // Auto-prune oldest beyond this
export const MEMORY_IMPORTANCE_BOOST = 0.1;         // Bonus for high-importance memories

// === Marketplace Types ===

export interface MarketplaceAgent {
  did: string;
  name: string;
  description: string;
  trustScore: number;
  sandboxLevel: string;
  categories: string[];
  credentialTypes: string[];
  services: MarketplaceServiceInfo[];
  availability?: { timezone?: string; hoursPerDay?: number };
  slaTerms?: { maxResponseMs?: number; successRateGuarantee?: number };
  totalTasks: number;
  successRate: number | null;
  avgResponseMs: number | null;
}

export interface MarketplaceServiceInfo {
  name: string;
  displayName: string;
  description: string;
  priceUsd: number;
  pricingModel: string;
}

// === Negotiation Types (Phase 3B) ===

export type NegotiationStatus = 'initiated' | 'offered' | 'accepted' | 'rejected' | 'countered' | 'expired' | 'delegated';

export interface ServiceRequest {
  taskDescription: string;
  maxPrice: number;
  requiredTrust: number;
  requiredCredentials?: string[];
  deadline?: string;
}

export interface ServiceOffer {
  price: number;
  estimatedTimeMs: number;
  conditions?: string;
  trustDiscount?: number;
}

export interface NegotiationRound {
  round: number;
  action: 'offer' | 'counter' | 'accept' | 'reject';
  price: number;
  from: 'initiator' | 'responder';
  timestamp: string;
}

export interface NegotiationSessionInfo {
  id: string;
  initiatorDid: string;
  responderDid: string;
  serviceType: string;
  serviceName: string | null;
  status: NegotiationStatus;
  request: ServiceRequest;
  currentOffer: ServiceOffer | null;
  rounds: number;
  maxRounds: number;
  agreedPrice: number | null;
  delegationId: string | null;
  initiatorTrust: number;
  responderTrust: number | null;
  effectiveTrust: number | null;
  expiresAt: string;
  createdAt: string;
}

// === Negotiation Constants ===

export const NEGOTIATION_MAX_ROUNDS = 3;
export const NEGOTIATION_TIMEOUT_MS = 60000;
export const NEGOTIATION_SESSION_TTL = 300;
export const TRUST_DISCOUNT_THRESHOLD_HIGH = 85;
export const TRUST_DISCOUNT_THRESHOLD_MED = 70;
export const COUNTER_ACCEPT_RATIO = 0.80;
export const COUNTER_OFFER_RATIO = 0.90;

// === Delegation Constants ===

export const MAX_DELEGATION_DEPTH = 3;
export const DELEGATION_TIMEOUT_MS = parseInt(process.env.AGENT_DELEGATION_TIMEOUT_MS || '300000', 10); // 300s — specialists need time for multi-page browser scraping + email sending
export const DELEGATION_POLL_INTERVAL_MS = 1000; // Poll every 1s
export const MIN_DELEGATEE_TRUST = 50; // Minimum trust score to accept delegation
export const MAX_CONCURRENT_DELEGATIONS = 5; // Max pending delegations per parent task
export const DELEGATION_HEALTH_TIMEOUT_MS = 3000; // 3s health check timeout
export const DELEGATION_MAX_RETRIES = 2; // Max retries for external delegation fetch
export const DELEGATION_RETRY_BASE_MS = 1000; // Base delay for exponential backoff (1s, 2s, 4s)

// === Micropayment Types (Phase 3C) ===

export const MICROPAYMENT_CURRENCY = 'DAT_CREDIT';
export const MICROPAYMENT_MAX_HOLD_HOURS = 24;
export const MICROPAYMENT_BALANCE_CACHE_TTL = 60;
export const MICROPAYMENT_MAX_SEED_AMOUNT = 1000000;
export const MICROPAYMENT_MIN_AMOUNT = 0.000001;

export type MicropaymentStatus = 'held' | 'settled' | 'refunded' | 'failed';

export interface AgentBalanceInfo {
  agentDid: string;
  organizationDid: string;
  available: number;
  held: number;
  lifetimeEarned: number;
  lifetimeSpent: number;
  currency: string;
}

export interface MicropaymentTransactionInfo {
  id: string;
  delegationId: string;
  negotiationId?: string;
  payerDid: string;
  payeeDid: string;
  amount: number;
  currency: string;
  status: MicropaymentStatus;
  holdAt: string;
  settledAt?: string;
  refundedAt?: string;
  failureReason?: string;
  metadata?: Record<string, unknown>;
}

export interface HoldFundsParams {
  payerDid: string;
  payeeDid: string;
  amount: number;
  delegationId: string;
  negotiationId?: string;
  metadata?: Record<string, unknown>;
}

export interface MicropaymentSpendStats {
  today: number;
  thisMonth: number;
  lifetime: number;
  heldAmount: number;
}
