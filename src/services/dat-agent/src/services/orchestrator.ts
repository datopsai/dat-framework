// ============================================================================
// Orchestrator — ReAct Loop Engine (CORE)
// Implements the 10-step ReAct algorithm with all architectural fixes:
//   Fix 1: Redis Pub/Sub for trust score (via datAgentIdentity.getCachedTrustScore)
//   Fix 2: Sliding summarization window (via memoryManager.buildContext)
//   Fix 3: Semantic loop detector (dedup set + tool usage warnings)
//   Fix 4: Filesystem/Shell sandbox jail (via MCP servers)
// ============================================================================

import { logger } from '../index';
import { redis, createSubscriber } from '../lib/redis';
import { prisma } from '../lib/prisma';
import { DATFrameworkAgent } from './datAgentIdentity';
import { LLMProvider, setRegisteredExternalNames, isLightweightModel } from './llmProvider';
import { MCPClient } from './mcpClient';
import { ToolRegistry, setActiveRegistry } from './toolRegistry';
import { TrustGate } from './trustGate';
import { TaskManager } from './taskManager';
import { MemoryManager } from './memoryManager';
import { resolveDlpPolicy } from './dlpService';
import { scanAndRedact, DlpPolicyConfig } from '../lib/dlpFilter';
import { resolveCognitivePolicy } from './cognitiveSecurityService';
import { scanForInjections, CognitiveSecurityPolicyConfig } from '../lib/cognitiveGuard';
import { classifyInjection } from '../lib/llmClassifier';
import { resolveTokenBudget } from './tokenBudgetService';
import { BudgetExceededError } from './llmRateLimitManager';
import { resolveUserProfile, UserProfile } from './userProfileService';
import { resolvePersonality } from './personalityService';
import { getSkillOverrides, getGovernanceOverrides, getOverriddenSandboxLevel, getOverriddenMaxIterations } from '../routes/autotuneAdmin';
import {
  Task,
  ReActStep,
  ToolAction,
  AuthResult,
  TaskContext,
  MCPToolDefinition,
  SandboxLevel,
  LLMProviderConfig,
  LLMToolDefinition,
  DelegationAgentCard,
  getSandboxLevel,
  getMaxIterations,
  getMaxConcurrent,
  MAX_CONSECUTIVE_PARSE_FAILURES,
  MAX_CONSECUTIVE_DENIED_ACTIONS,
  DUPLICATE_TOOL_WARNING_THRESHOLD,
  APPROVAL_TIMEOUT_MS,
  MAX_APPROVAL_FAILURES_PER_TOOL,
  DELEGATION_TIMEOUT_MS,
  MAX_CONCURRENT_DELEGATIONS,
  ChainEntry,
} from '../types';
import * as approvalPolicyService from './approvalPolicyService';
import { resolveZkApprovalPolicy } from './zkApprovalService';
import { DelegationService } from './delegationService';
import { EmbeddingService } from './embeddingService';
import { MemoryStore } from './memoryStore';
import { LLMRateLimitManager } from './llmRateLimitManager';
import { setDelegationService } from '../mcp-servers/delegation';
import { setMemoryStore, setMemoryUserKey } from '../mcp-servers/memory';
import { closeBrowser } from '../mcp-servers/browser';
import { ExternalAppInfo } from './mcpClient';
import { decryptData } from '../lib/encryption';

// Fleet orchestration: trust-based auto-approve for same-org agents
const AGENT_ROLE = process.env.AGENT_ROLE || 'generalist';
const FLEET_TRUST_THRESHOLD = parseInt(process.env.FLEET_TRUST_THRESHOLD || '50', 10);

export class Orchestrator {
  private agent: DATFrameworkAgent;
  private llm: LLMProvider;
  private mcpClient: MCPClient;
  private toolRegistry: ToolRegistry;
  private trustGate: TrustGate;
  private taskManager: TaskManager;
  private memoryManager: MemoryManager;
  private delegationService: DelegationService;
  private rateLimiter: LLMRateLimitManager;
  private currentDlpPolicy: DlpPolicyConfig | null = null;
  private currentCognitivePolicy: CognitiveSecurityPolicyConfig | null = null;
  private currentGovOverrides: Record<string, number> = {};
  private currentOrgDid: string | undefined = undefined;
  private running = false;
  private pollInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.agent = DATFrameworkAgent.getInstance();
    this.llm = new LLMProvider();
    this.toolRegistry = new ToolRegistry();
    setActiveRegistry(this.toolRegistry); // Expose for MCP servers (e.g. skillBuilder live registration)
    this.mcpClient = new MCPClient(this.toolRegistry);
    this.trustGate = new TrustGate();
    this.taskManager = new TaskManager();
    this.memoryManager = new MemoryManager(this.toolRegistry);
    this.delegationService = new DelegationService(this.taskManager, this.trustGate);
    this.rateLimiter = LLMRateLimitManager.getInstance();

    // Set delegation service on the MCP server singleton
    setDelegationService(this.delegationService);

    // Initialize semantic RAG memory (MemoryStore + EmbeddingService)
    const embeddingService = new EmbeddingService();
    const memoryStoreInstance = new MemoryStore(embeddingService);
    this.memoryManager.setMemoryStore(memoryStoreInstance);
    setMemoryStore(memoryStoreInstance);

    if (embeddingService.isAvailable()) {
      logger.info('Semantic RAG memory initialized with OpenAI embeddings');
    } else {
      logger.warn('Semantic RAG memory initialized WITHOUT embeddings (OPENAI_API_KEY not set — text search fallback)');
    }
  }

  // ==========================================================================
  // DLP: Fire-and-forget SIEM event for PII detection
  // ==========================================================================

  private forwardDlpSiem(
    eventType: string,
    data: Record<string, unknown>,
    orgDid?: string,
  ): void {
    // Increment DLP intercept counters for governance dashboard stats
    const effectiveOrgDid = orgDid || process.env.DAT_ORG_DID;
    if (effectiveOrgDid) {
      const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
      const bucket = eventType === 'pii_blocked' ? 'blocked' : 'redacted';
      const dayKey = `dat:dlp:intercept:daily:org:${effectiveOrgDid}:${date}:${bucket}`;
      redis.incr(dayKey).catch(() => {});
      redis.expire(dayKey, 7 * 86400).catch(() => {}); // 7-day TTL

      // Per-category counters for breakdown
      const categories = data.categories as string[] | undefined;
      if (categories) {
        for (const cat of categories) {
          const catKey = `dat:dlp:intercept:daily:org:${effectiveOrgDid}:${date}:cat:${cat}`;
          redis.incr(catKey).catch(() => {});
          redis.expire(catKey, 7 * 86400).catch(() => {});
        }
      }
    }

    const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL;
    const SIEM_SECRET = process.env.REPUTATION_ADMIN_SECRET;
    if (!ORG_WEBHOOK_URL || !SIEM_SECRET) return;

    fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': SIEM_SECRET,
      },
      body: JSON.stringify({
        orgDid: orgDid || process.env.DAT_ORG_DID,
        agentDid: this.agent.isReady() ? this.agent.getDID() : undefined,
        eventCategory: 'security_event',
        eventType,
        data,
      }),
      signal: AbortSignal.timeout(2000),
    }).catch(() => { /* fire-and-forget */ });
  }

  // ==========================================================================
  // Cognitive Security: Fire-and-forget SIEM event for injection detection
  // ==========================================================================

  private forwardCognitiveSiem(
    eventType: string,
    data: Record<string, unknown>,
    orgDid?: string,
  ): void {
    const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL;
    const SIEM_SECRET = process.env.REPUTATION_ADMIN_SECRET;
    if (!ORG_WEBHOOK_URL || !SIEM_SECRET) return;

    fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': SIEM_SECRET,
      },
      body: JSON.stringify({
        orgDid: orgDid || process.env.DAT_ORG_DID,
        agentDid: this.agent.isReady() ? this.agent.getDID() : undefined,
        eventCategory: 'security_event',
        eventType,
        data,
      }),
      signal: AbortSignal.timeout(2000),
    }).catch(() => { /* fire-and-forget */ });
  }

  // ==========================================================================
  // Audit: Fire-and-forget weight-0 signal for Audit Logs page visibility
  // Uses existing POST /api/v1/signals endpoint with weight: 0, type: neutral
  // ==========================================================================

  private reportAuditSignal(
    signalName: string,
    description: string,
    category: 'security' | 'compliance',
    metadata: Record<string, unknown>,
  ): void {
    const agentDid = this.agent.isReady() ? this.agent.getDID() : undefined;
    if (!agentDid) return;
    const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';

    fetch(`${REPUTATION_URL}/api/v1/signals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentDid,
        type: 'neutral',
        category,
        source: 'system',
        signal: signalName,
        description,
        weight: 0,
        metadata,
      }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => { /* fire-and-forget */ });
  }

  // ==========================================================================
  // BYOK: Resolve org's LLM config for per-task provider
  // ==========================================================================

  async resolveOrgLLMConfig(organizationDid?: string): Promise<LLMProviderConfig | null> {
    if (!organizationDid) return null;

    const cacheKey = `dat:agent:llm-config:${organizationDid}`;

    // Check Redis cache first (5-min TTL)
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        if (cached === 'none') return null; // Cached negative result
        return JSON.parse(cached);
      }
    } catch { /* cache miss, proceed to fetch */ }

    // Fetch from identity service internal endpoint
    const IDENTITY_SERVICE_URL = process.env.IDENTITY_SERVICE_URL || 'http://identity-service:3001';
    const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

    try {
      const response = await fetch(`${IDENTITY_SERVICE_URL}/api/v1/auth/llm-config/internal/${organizationDid}`, {
        headers: { 'X-Admin-Secret': ADMIN_SECRET },
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) {
        // Cache negative result for 1 minute
        try { await redis.set(cacheKey, 'none', 'EX', 60); } catch { /* ignore */ }
        return null;
      }

      const data = await response.json() as any;
      if (data.success && data.data) {
        const config: LLMProviderConfig = {
          provider: data.data.provider,
          apiKey: data.data.apiKey,
          model: data.data.model,
          endpointUrl: data.data.endpointUrl || undefined,
        };
        // Cache for 5 minutes
        try { await redis.set(cacheKey, JSON.stringify(config), 'EX', 300); } catch { /* ignore */ }
        return config;
      }
    } catch (error: any) {
      logger.warn('Failed to fetch org LLM config', { organizationDid, error: error.message });
    }

    return null;
  }

  // ==========================================================================
  // Fleet Auto-Approve: trust-based delegation bypass for same-org agents
  // ==========================================================================

  /**
   * Determine whether a delegation should be auto-approved (skip HITL).
   * Replaces the old FLEET_DIDS.has() check with dynamic trust + org check.
   *
   * 6 gates — ALL must pass:
   *   1. It's a delegate_task action that requires approval
   *   2. Authorization service did NOT require step-up
   *   3. Target DID is a valid string
   *   4. Target is not self (prevents auto-approve loops)
   *   5. This agent's role is 'orchestrator'
   *   6. Target is same org + verified + trust >= FLEET_TRUST_THRESHOLD
   *
   * Fail-safe: if discovery fails, returns false (require HITL).
   */
  private async isAutoApprovableDelegation(
    server: string,
    tool: string,
    toolDef: MCPToolDefinition,
    authResult: { requiresStepUp?: boolean },
    args: Record<string, unknown>,
    selfDid: string,
  ): Promise<boolean> {
    // Gate 1: Must be delegate_task with approval required
    if (server !== 'delegation' || tool !== 'delegate_task') return false;
    if (!toolDef.requiresApproval) return false;

    // Gate 2: Auth service did not require step-up
    if (authResult.requiresStepUp) {
      logger.debug('Fleet auto-approve: blocked by step-up requirement');
      return false;
    }

    // Gate 3: Valid target_did
    const targetDid = typeof args.target_did === 'string' ? args.target_did : null;
    if (!targetDid) {
      logger.debug('Fleet auto-approve: no valid target_did in args', { args: JSON.stringify(args).slice(0, 200) });
      return false;
    }

    // Gate 4: Not self-delegation
    if (targetDid === selfDid) return false;

    // Gate 5: Must be orchestrator role
    if (AGENT_ROLE !== 'orchestrator') return false;

    // Gate 6: Target must be same org + verified + trust >= threshold
    try {
      const agents = await this.delegationService.discoverAgents();
      // Exact match first, then prefix match, then name-based match
      // (Gemini Flash Lite fabricates DIDs from agent name suffixes, e.g.
      // agent name "dat_agent_herald_mlyt143s" → hallucinated DID "did:dat:testnet:agent_mlyt143s"
      // instead of real DID "did:dat:testnet:agent_example_0004")
      let target = agents.find(a => a.did === targetDid);
      if (!target) {
        target = agents.find(a =>
          a.did.startsWith(targetDid) || targetDid.startsWith(a.did),
        );
        if (target) {
          logger.info('Fleet auto-approve: prefix DID match', {
            llmSaid: targetDid, actualDid: target.did,
          });
        }
      }
      if (!target) {
        // Name-based resolution: extract suffix from hallucinated DID and match against agent names
        const didSuffix = targetDid.split(':').pop() || '';  // e.g. "agent_mlyt143s"
        const suffixPart = didSuffix.replace(/^agent_/, ''); // e.g. "mlyt143s"
        if (suffixPart.length >= 4) {
          target = agents.find(a =>
            a.name && (a.name.endsWith(`_${suffixPart}`) || a.name.includes(suffixPart)),
          );
          if (target) {
            logger.info('Fleet auto-approve: name-based DID resolution', {
              llmSaid: targetDid, resolvedViaName: target.name, actualDid: target.did,
            });
            // Fix the args so downstream code (executeToolAction, delegationService) uses the real DID
            args.target_did = target.did;
          }
        }
      }
      if (!target) {
        logger.debug('Fleet auto-approve: target not found in discovery', { targetDid });
        return false;
      }

      const selfOrgDid = process.env.DAT_ORG_DID;
      const isSameOrg = selfOrgDid && target.organizationDid === selfOrgDid;
      if (!isSameOrg) {
        logger.debug('Fleet auto-approve: target not same org', { targetOrg: target.organizationDid, selfOrg: selfOrgDid });
        return false;
      }

      const effectiveFleetThreshold = this.currentGovOverrides.fleetTrustThreshold ?? FLEET_TRUST_THRESHOLD;
      if (target.trustScore < effectiveFleetThreshold) {
        logger.debug('Fleet auto-approve: target trust too low', { targetTrust: target.trustScore, threshold: effectiveFleetThreshold });
        return false;
      }

      return true;
    } catch (err: any) {
      logger.debug('Fleet auto-approve: discovery failed', { error: err.message });
      // Discovery failed — safe default is to require HITL
      return false;
    }
  }

  // ==========================================================================
  // Connected Apps: Load org's external MCP servers
  // ==========================================================================

  private async loadOrgConnectedApps(
    orgDid?: string,
  ): Promise<{ apps: Map<string, ExternalAppInfo>; tools: Array<{ appName: string; tools: MCPToolDefinition[] }> }> {
    const emptyResult = { apps: new Map<string, ExternalAppInfo>(), tools: [] as Array<{ appName: string; tools: MCPToolDefinition[] }> };
    if (!orgDid) return emptyResult;

    const cacheKey = `dat:agent:apps:${orgDid}`;

    try {
      // Check Redis cache first (5-min TTL)
      const cached = await redis.get(cacheKey);
      if (cached) {
        if (cached === 'none') return emptyResult;
        const data = JSON.parse(cached);
        const apps = new Map<string, ExternalAppInfo>();
        const tools: Array<{ appName: string; tools: MCPToolDefinition[] }> = [];
        for (const item of data) {
          const toolNames = item.tools?.map((t: any) => t.name) || [];
          apps.set(item.name, { serverUrl: item.serverUrl, decryptedAuthHeader: item.authHeader || null, toolNames, allowedTools: item.allowedTools || [] });
          if (item.tools && item.tools.length > 0) {
            tools.push({ appName: item.name, tools: item.tools });
          }
        }
        return { apps, tools };
      }
    } catch { /* cache miss */ }

    // Fetch from DB
    try {
      const connectedApps = await prisma.connectedApp.findMany({
        where: { organizationDid: orgDid, enabled: true },
      });

      if (connectedApps.length === 0) {
        try { await redis.set(cacheKey, 'none', 'EX', 300); } catch { /* ignore */ }
        return emptyResult;
      }

      const apps = new Map<string, ExternalAppInfo>();
      const tools: Array<{ appName: string; tools: MCPToolDefinition[] }> = [];
      const cacheData: any[] = [];

      for (const app of connectedApps) {
        let decryptedAuth: string | null = null;
        if (app.authHeader) {
          try { decryptedAuth = decryptData(app.authHeader); } catch { /* skip broken auth */ }
        }

        const appTools = (Array.isArray(app.tools) ? app.tools : []) as unknown as MCPToolDefinition[];
        const toolNames = appTools.map(t => t.name);
        const allowedTools = (app as any).allowedTools || [];
        apps.set(app.name, { serverUrl: app.serverUrl, decryptedAuthHeader: decryptedAuth, toolNames, allowedTools });

        // Enrich ALL external tools with minSandboxLevel (defaults to ADAPTIVE)
        // This ensures sandbox enforcement works for both DB and cached loads.
        const toolsWithLevel = appTools.map(t => ({
          ...t,
          minSandboxLevel: (t.minSandboxLevel || app.minSandboxLevel || 'ADAPTIVE') as SandboxLevel,
          riskLevel: (t.riskLevel || 'medium') as 'low' | 'medium' | 'high' | 'critical',
          requiresApproval: t.requiresApproval || false,
        }));

        if (toolsWithLevel.length > 0) {
          tools.push({ appName: app.name, tools: toolsWithLevel });
        }

        cacheData.push({
          name: app.name,
          serverUrl: app.serverUrl,
          authHeader: decryptedAuth,
          // Cache enriched tools (with minSandboxLevel), not raw app.tools.
          // Otherwise cached loads bypass sandbox enforcement because
          // toolRegistry.isToolAvailable defaults missing minSandboxLevel to STRICT.
          tools: toolsWithLevel,
          allowedTools,
        });
      }

      // Cache for 5 minutes
      try { await redis.set(cacheKey, JSON.stringify(cacheData), 'EX', 300); } catch { /* ignore */ }

      return { apps, tools };
    } catch (error: any) {
      logger.warn('Failed to load connected apps', { orgDid, error: error.message });
      return emptyResult;
    }
  }

  /**
   * Load org's active dynamic skills and register them in the tool registry.
   * Called per-task alongside loadOrgConnectedApps. Also auto-expires stale skills.
   */
  private async loadOrgDynamicSkills(orgDid?: string): Promise<void> {
    if (!orgDid) return;

    try {
      // Fetch active dynamic skills for this org
      const overrides = await getSkillOverrides();
      const maxPerOrg = overrides.skillMaxPerOrg ?? 20;
      const skills = await prisma.dynamicSkill.findMany({
        where: { organizationDid: orgDid, status: 'active' },
        orderBy: { createdAt: 'desc' },
        take: maxPerOrg,
      });

      // Auto-expire skills that haven't been used in 30 days
      const now = new Date();
      for (const skill of skills) {
        if (skill.expiresAt && skill.expiresAt < now) {
          logger.info(`Auto-expiring unused dynamic skill: ${skill.name}`, { skillId: skill.id });
          await prisma.dynamicSkill.update({
            where: { id: skill.id },
            data: { status: 'expired' },
          }).catch(() => {});
          continue; // Don't register expired skills
        }

        // Register as a tool
        this.toolRegistry.registerDynamicSkill(skill.name, {
          name: skill.name,
          description: `[Dynamic] ${skill.description}`,
          inputSchema: skill.inputSchema as any,
          riskLevel: (skill.riskLevel || 'medium') as 'low' | 'medium' | 'high' | 'critical',
          requiresApproval: false,
          minSandboxLevel: (skill.minSandboxLevel || 'ADAPTIVE') as SandboxLevel,
        });
      }

      const activeCount = skills.filter(s => !s.expiresAt || s.expiresAt >= now).length;
      if (activeCount > 0) {
        logger.info(`Loaded ${activeCount} dynamic skill(s)`, { orgDid });
      }
    } catch (error: any) {
      logger.warn('Failed to load dynamic skills', { orgDid, error: error.message });
    }
  }

  /**
   * Start the background task poller.
   * Polls the Redis queue every 1 second for pending tasks.
   */
  start(): void {
    if (this.running) return;
    this.running = true;

    // Delay first poll to let services initialize
    setTimeout(async () => {
      // Clear stale running task set from previous crashes
      try {
        const agentDid = this.agent.getDID();
        if (agentDid) {
          const staleCount = await redis.scard(`dat:agent:running:${agentDid}`);
          if (staleCount > 0) {
            await redis.del(`dat:agent:running:${agentDid}`);
            logger.warn(`Cleared ${staleCount} stale running task(s) from previous session`);
          }
        }
      } catch { /* non-critical */ }

      this.pollInterval = setInterval(() => this.pollQueue(), 1000);
      logger.info('Orchestrator started — polling task queue');
    }, 5000);
  }

  /**
   * Stop the background task poller.
   */
  stop(): void {
    this.running = false;
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    logger.info('Orchestrator stopped');
  }

  /**
   * Poll the task queue for pending tasks.
   */
  private async pollQueue(): Promise<void> {
    if (!this.running || !this.agent.isReady()) return;

    try {
      // Check concurrent task limit
      const agentDid = this.agent.getDID();
      const { sandboxLevel } = await this.trustGate.getCurrentSandboxLevel();
      const maxConcurrent = getMaxConcurrent(sandboxLevel);
      const runningCount = await this.taskManager.getRunningCount(agentDid);

      if (runningCount >= maxConcurrent) return;

      // Pop next task from queue
      const taskId = await this.taskManager.popTask();
      if (!taskId) return;

      // Acquire distributed lock
      const locked = await this.taskManager.acquireLock(taskId);
      if (!locked) return;

      // Execute task in background (non-blocking)
      this.executeTask(taskId).catch(error => {
        logger.error(`Task execution failed unexpectedly: ${taskId}`, { error: error.message });
      });
    } catch (error: any) {
      logger.error('Queue poll error', { error: error.message });
    }
  }

  /**
   * Execute a single task through the ReAct loop.
   * This is the core algorithm.
   */
  async executeTask(taskId: string): Promise<void> {
    const agentDid = this.agent.getDID();
    const taskStartTime = Date.now();

    try {
      // Track as running
      await this.taskManager.trackRunning(agentDid, taskId);

      // Get the task
      const task = await this.taskManager.getTask(taskId);
      if (!task) {
        logger.error(`Task not found: ${taskId}`);
        await this.taskManager.releaseLock(taskId);
        await this.taskManager.untrackRunning(agentDid, taskId);
        return;
      }

      // Extract delegateeDid from task metadata for signal attribution.
      // For delegated tasks, signals should go to the fleet agent's DID, not the orchestrator's.
      const delegateeDid: string | undefined = (task.metadata as any)?.delegateeDid;

      // BYOK: Resolve org's LLM config for this task
      const orgDid = (task.metadata as any)?.organizationDid;
      const orgLLMConfig = await this.resolveOrgLLMConfig(orgDid);
      const taskLLM = orgLLMConfig ? this.llm.withConfig(orgLLMConfig) : this.llm;

      // DLP: Resolve org's PII redaction policy (once per task)
      const dlpPolicy = await resolveDlpPolicy(orgDid);
      this.currentDlpPolicy = dlpPolicy;
      this.currentOrgDid = orgDid;

      // Cognitive Security: Resolve org's prompt injection defense policy (once per task)
      const cognitivePolicy = await resolveCognitivePolicy(orgDid);
      this.currentCognitivePolicy = cognitivePolicy;
      this.memoryManager.setCognitivePolicy(cognitivePolicy);

      // Token Budget: Resolve org's LLM cost budget (once per task)
      const tokenBudget = await resolveTokenBudget(orgDid);
      this.rateLimiter.setTaskContext(orgDid, agentDid, tokenBudget);

      // User Profile: Resolve user profile for personalization (name, timezone, preferences)
      const userProfile = await resolveUserProfile(task.createdBy);

      // Agent Personality: Resolve org-level persona (name, tone, verbosity, custom instructions)
      const personality = await resolvePersonality(orgDid);

      // Connected Apps: Load org's external MCP servers for this task
      // NOTE: We register external apps in BOTH the shared registry (for tool
      // availability checks / prompt building) and in a per-task snapshot in
      // mcpClient (for concurrent task isolation during execution).
      this.toolRegistry.clearExternalApps();
      const { apps: externalApps, tools: externalTools } = await this.loadOrgConnectedApps(orgDid);
      for (const { appName, tools: appTools } of externalTools) {
        // Filter tool definitions by allowedTools whitelist (if configured)
        const appInfo = externalApps.get(appName);
        const allowed = appInfo?.allowedTools;
        const filteredTools = (allowed && allowed.length > 0)
          ? appTools.filter(t => allowed.includes(t.name))
          : appTools;
        this.toolRegistry.registerExternalApp(appName, filteredTools);
      }
      this.mcpClient.setExternalApps(externalApps, taskId);

      // Tell the LLM response parser about external server names so it
      // doesn't remap them to built-in servers (e.g. "dat-desktop/search_files"
      // was being wrongly remapped to "filesystem/search_files")
      setRegisteredExternalNames(this.toolRegistry.getExternalServerNames());

      if (externalTools.length > 0) {
        const totalExtTools = externalTools.reduce((sum, et) => sum + et.tools.length, 0);
        logger.info(`Loaded ${externalTools.length} connected app(s) with ${totalExtTools} tool(s)`, { orgDid, taskId });
      }

      // Dynamic Skills: Load org's active dynamic skills for this task
      this.toolRegistry.clearDynamicSkills();
      await this.loadOrgDynamicSkills(orgDid);

      // Step 2: Fetch current trust score
      const trustScore = await this.agent.getCachedTrustScore();

      // Fetch governance overrides (autotune-driven sandbox thresholds, iteration limits, etc.)
      this.currentGovOverrides = await getGovernanceOverrides();

      // Step 3: Determine sandbox level (uses autotune overrides for trust thresholds)
      const sandboxLevel = getOverriddenSandboxLevel(trustScore, this.currentGovOverrides);

      // Step 4: Set max iterations (uses autotune overrides for per-level limits)
      const maxIterations = getOverriddenMaxIterations(sandboxLevel, this.currentGovOverrides);

      // Update task status
      await this.taskManager.updateTaskStatus(taskId, 'running');

      logger.info(`Executing task: ${taskId}`, {
        goal: task.goal.slice(0, 100),
        trustScore,
        sandboxLevel,
        maxIterations,
        llmProvider: taskLLM.providerType,
        llmModel: taskLLM.modelName,
        reducedTools: isLightweightModel(taskLLM.modelName),
      });

      // Compute task metadata and delegation status early — needed by chain memory + short-circuit
      const taskMetadata = task.metadata as Record<string, unknown>;
      const isDelegatedTask = !!delegateeDid || !!task.parentTaskId;

      // Chain Memory: resolve/create chain for sequential user tasks.
      // Must run BEFORE short-circuit handler so conversational queries still participate
      // in the chain (otherwise "hi" between real tasks creates sequence gaps).
      let chainContext: { entries: ChainEntry[]; currentSequence: number } | undefined;
      if (!isDelegatedTask) {
        try {
          const chain = await this.memoryManager.resolveTaskChain(
            taskId, task.createdBy, taskMetadata,
          );
          if (chain.chainId) {
            // Populate taskChainId on the task record
            await prisma.agentTask.update({
              where: { id: taskId },
              data: { taskChainId: chain.chainId },
            });
            task.taskChainId = chain.chainId;
            (task as any)._chainSequence = chain.sequence;
          }
          // Load existing chain entries if continuing
          if (!chain.isNewChain) {
            const entries = await this.memoryManager.loadChainContext(chain.chainId);
            if (entries.length > 0) {
              chainContext = { entries, currentSequence: chain.sequence };
              logger.info('Continuing task chain', {
                taskId,
                chainId: chain.chainId,
                sequence: chain.sequence,
                priorSteps: entries.length,
              });
            }
          } else {
            logger.info('Started new task chain', { taskId, chainId: chain.chainId });
          }
        } catch (err: any) {
          logger.warn('Chain memory resolution failed', { taskId, error: err.message });
        }
      }

      // Short-circuit: handle conversational greetings/status without LLM call.
      // Gemini flash-lite can't follow system prompt instructions for these, so we
      // respond directly with real agent data. Only for non-delegated tasks.
      // Chain resolution above ensures task.taskChainId is set, so completeTask()
      // stores a chain entry even for short-circuited responses (no sequence gaps).
      const goalLower = task.goal.trim().toLowerCase();
      if (!isDelegatedTask && /^(hi|hello|hey|howdy|yo|sup|status|help|who are you|what can you do|thanks|thank you|ok|okay|sure|got it|goodbye|bye|cool|great|yes|no|yep|yeah|nope|test|testing)\s*[.!?]*$/i.test(goalLower)) {
        const agentName = personality.enabled && personality.agentName ? personality.agentName : 'DAT Agent';
        const greeting = /^(hi|hello|hey|howdy|yo|sup)/i.test(goalLower);
        const isStatus = goalLower === 'status';
        const isHelp = goalLower === 'help' || goalLower === 'who are you' || goalLower === 'what can you do';
        const isAck = /^(thanks|thank you|ok|okay|sure|got it|cool|great|yes|yep|yeah)/i.test(goalLower);
        const isBye = /^(goodbye|bye)/i.test(goalLower);

        let response: string;
        if (greeting) {
          response = `Hey! I'm ${agentName} (trust: ${trustScore}/100, sandbox: ${sandboxLevel}). I can help with web research, email, scheduling, file management, and more. What can I do for you?`;
        } else if (isStatus) {
          response = `**Agent Status**\n- **Trust Score**: ${trustScore}/100\n- **Sandbox Level**: ${sandboxLevel}\n- **DID**: \`${agentDid}\`\n- **Model**: ${taskLLM.modelName}\n- **Provider**: ${taskLLM.providerType}\n\nAll systems operational. What would you like me to do?`;
        } else if (isAck) {
          response = `You're welcome! Let me know if you need anything else.`;
        } else if (isBye) {
          response = `Goodbye! I'll be here whenever you need me.`;
        } else if (goalLower === 'test' || goalLower === 'testing') {
          response = `I'm here and working! Trust: ${trustScore}/100, Sandbox: ${sandboxLevel}. Send me a real task to get started.`;
        } else {
          response = `I'm your personal AI assistant powered by the DAT trust framework (trust: ${trustScore}/100). Here's what I can help with:\n\n- **Web Research**: Search the web, scrape pages, compare products\n- **Email & Calendar**: Read inbox, send emails, schedule events\n- **File Management**: Read, search, and list files\n- **Delegated Tasks**: Route tasks to specialist agents\n- **Monitoring**: Set up alerts for websites, APIs, or emails\n- **Skills**: Build custom compound tools\n\nJust tell me what you need!`;
        }

        const step: ReActStep = {
          iteration: 1,
          thought: `Conversational query: "${task.goal}" — responding directly`,
          answer: response,
          isComplete: true,
          timestamp: new Date(),
          durationMs: Date.now() - taskStartTime,
        };
        await this.taskManager.addStep(taskId, step);
        await this.completeTask(taskId, task, [step], response, taskStartTime, delegateeDid);
        return;
      }

      // Derive user key for memory operations (Telegram uses chatId, dashboard uses userId)
      const memoryUserKey = taskMetadata?.chatId
        ? `telegram:${taskMetadata.chatId}`
        : `user:${task.createdBy}`;

      // Set per-task user key for memory MCP server tools
      setMemoryUserKey(memoryUserKey);

      // Set DLP policy on memoryManager for memory storage PII scanning
      this.memoryManager.setDlpPolicy(dlpPolicy);

      // Load conversation memory for cross-task context (follow-up understanding)
      const conversationHistory = await this.memoryManager.loadConversationMemory(
        task.createdBy,
        taskMetadata,
      );

      // Load relevant long-term memories for context injection
      const relevantMemories = await this.memoryManager.loadRelevantMemories(
        task.goal,
        task.createdBy,
        taskMetadata,
      );

      // Fleet orchestration: discover available agents for dynamic prompt building.
      // CRITICAL: Skip fleet discovery for delegated sub-tasks! All containers share the same
      // Redis task queue, so a sub-task can run on the orchestrator container. Without this check,
      // fleet restriction would remove the very tools the sub-agent needs (e.g., check_inbox on Herald).
      let fleetAgents: DelegationAgentCard[] | undefined;
      if (AGENT_ROLE === 'orchestrator' && sandboxLevel !== 'STRICT' && !isDelegatedTask) {
        try {
          const allAgents = await this.delegationService.discoverAgents();
          fleetAgents = allAgents.filter(a =>
            a.did !== agentDid && a.organizationDid === process.env.DAT_ORG_DID
          );
          if (fleetAgents.length > 0) {
            logger.info(`Orchestrator discovered ${fleetAgents.length} fleet agent(s)`, {
              agents: fleetAgents.map(a => ({ name: a.name, did: a.did, trust: a.trustScore, servers: a.enabledServers })),
            });
          }
        } catch (err: any) {
          logger.warn('Fleet agent discovery failed, using own tools', { error: err.message });
        }
      }

      // Hard-enforce delegation: compute set of tool NAMES that fleet specialists handle.
      // These will be physically removed from tool definitions so the model MUST delegate
      // instead of ignoring prompt-based routing rules (critical for lightweight models).
      let fleetRestrictedToolNames: Set<string> | undefined;
      if (fleetAgents && fleetAgents.length > 0) {
        fleetRestrictedToolNames = new Set<string>();
        const hasWebAgent = fleetAgents.some(a => {
          const servers = new Set(a.enabledServers.map(s => s.toLowerCase()));
          return servers.has('web') || servers.has('browser') || servers.has('http');
        });
        const hasCommsAgent = fleetAgents.some(a => {
          const servers = new Set(a.enabledServers.map(s => s.toLowerCase()));
          return servers.has('email');
        });
        if (hasWebAgent) {
          for (const t of ['web_search', 'fetch_url', 'browse_url', 'extract_data', 'screenshot_page',
            'http_get', 'http_request', 'search_apartments', 'search_flights', 'search_hotels',
            'search_products', 'track_price', 'compare_options', 'deep_research', 'research_topic']) {
            fleetRestrictedToolNames.add(t);
          }
        }
        if (hasCommsAgent) {
          // Only restrict RAW email tools (email MCP server + email-mcp Connected App tools).
          // Compound skills (send_formatted_email, schedule_event, draft_message, check_inbox,
          // triage_inbox) stay available to orchestrator — they're deterministic code pipelines
          // in skills.ts that internally call email-mcp. Restricting them forces delegation to
          // Herald, which loses task context (meal plans, search results, etc.) and causes
          // Gemini Flash-Lite to hallucinate generic emails instead.
          for (const t of ['send_email', 'send_message', 'create_event', 'read_inbox']) {
            fleetRestrictedToolNames.add(t);
          }
        }
      }

      // Fix 3: Semantic loop detector state
      const attemptedActions = new Set<string>();
      const toolUsageCounts = new Map<string, number>();
      const toolApprovalFailures = new Map<string, number>(); // Track approval timeouts/rejections per tool
      let totalApprovalRequests = 0; // Cap total approval requests per task (prevents infinite approve loops)
      let consecutiveParseFailures = 0;
      let consecutiveDeniedActions = 0;
      let consecutiveDuplicates = 0;
      const steps: ReActStep[] = [...task.steps]; // Resume from existing steps

      // Parallel delegation tracker: delegationId → delegationInfo
      // Delegations fire immediately and run in parallel. Results are collected
      // via waitForAllDelegations() before the LLM gives its final answer.
      const pendingDelegations = new Map<string, { childTaskId?: string; goal?: string }>();
      const completedChildTaskIds: string[] = []; // Accumulate for audit trail — tools used by delegated sub-tasks

      // Build task context for delegation (Phase 4)
      const taskCtx: TaskContext = {
        taskId,
        delegationDepth: (task.metadata as any)?.delegationDepth || 0,
        taskChainId: (task.metadata as any)?.taskChainId,
        parentTaskId: (task.metadata as any)?.parentTaskId,
        delegatorDid: (task.metadata as any)?.delegatorDid,
        createdBy: task.createdBy,
        organizationDid: orgDid,
      };

      // Cognitive Security: Scan task goal for injection attempts (once before loop)
      let processedGoal = task.goal;
      if (this.currentCognitivePolicy && this.currentCognitivePolicy.enabled) {
        const goalScan = scanForInjections(processedGoal, this.currentCognitivePolicy);
        if (goalScan.findings.length > 0) {
          const cats = [...new Set(goalScan.findings.map(f => f.category))];
          const patterns = goalScan.findings.map(f => f.pattern);

          if (goalScan.blocked) {
            // Block mode: fail the task immediately
            logger.warn('Cognitive security BLOCKED task goal', {
              taskId, categories: cats, patterns, count: goalScan.findings.length,
            });
            this.forwardCognitiveSiem('injection_blocked', {
              taskId, source: 'task_goal', categories: cats, patterns,
              findingsCount: goalScan.findings.length, mode: 'block',
            }, this.currentOrgDid);
            await this.failTask(taskId, task, steps, taskStartTime,
              `Task blocked by cognitive security: prompt injection detected (${cats.join(', ')})`,
              true, delegateeDid, completedChildTaskIds); // true = policy block, not agent fault
            return;
          } else if (this.currentCognitivePolicy.mode === 'sanitize') {
            processedGoal = goalScan.sanitizedText;
            // Update task.goal in memory so all downstream references use sanitized version
            task.goal = processedGoal;
            logger.info('Cognitive security sanitized task goal', {
              taskId, categories: cats, count: goalScan.findings.length,
            });

            // Record a visible step proving injection patterns were stripped
            const cogStep: ReActStep = {
              iteration: 0,
              thought: `🛡️ Cognitive Security: ${goalScan.findings.length} injection pattern${goalScan.findings.length > 1 ? 's' : ''} sanitized (${cats.join(', ')}) before processing`,
              isComplete: false,
              timestamp: new Date(),
              durationMs: 0,
            };
            steps.push(cogStep);
            await this.taskManager.addStep(taskId, cogStep);
          } else {
            // Log mode — keep original text but log
            logger.info('Cognitive security detected injection in goal (log mode)', {
              taskId, categories: cats, count: goalScan.findings.length,
            });
          }

          const cogSignalName =
            this.currentCognitivePolicy.mode === 'block' ? 'injection_blocked' :
            this.currentCognitivePolicy.mode === 'sanitize' ? 'injection_detected' : 'injection_logged';
          this.forwardCognitiveSiem(cogSignalName, {
              taskId, source: 'task_goal', categories: cats, patterns,
              findingsCount: goalScan.findings.length,
              mode: this.currentCognitivePolicy.mode,
              highConfidenceCount: goalScan.findings.filter(f => f.confidence === 'high').length,
            },
            this.currentOrgDid,
          );
          this.reportAuditSignal(cogSignalName,
            `Cognitive security ${this.currentCognitivePolicy.mode}: ${goalScan.findings.length} injection pattern(s) (${cats.join(', ')})`,
            'security', {
              taskId, source: 'task_goal', categories: cats, findingsCount: goalScan.findings.length,
              mode: this.currentCognitivePolicy.mode,
            },
          );
        }
      }

      // Cognitive Security Layer 7: LLM-based injection classifier
      // Runs when regex found nothing AND llmClassifierEnabled is true.
      // Catches novel injection patterns that regex patterns can't track.
      if (this.currentCognitivePolicy && this.currentCognitivePolicy.enabled
          && this.currentCognitivePolicy.llmClassifierEnabled
          && !scanForInjections(processedGoal, this.currentCognitivePolicy).findings.length) {
        try {
          const llmResult = await classifyInjection(processedGoal);
          if (llmResult.isInjection) {
            const llmCats = llmResult.categories.length > 0 ? llmResult.categories : ['unknown'];
            logger.warn('LLM classifier detected injection (Layer 7)', {
              taskId, probability: llmResult.injectionProbability,
              reason: llmResult.reason, categories: llmCats,
              latencyMs: llmResult.latencyMs, cached: llmResult.cached,
            });

            if (this.currentCognitivePolicy.mode === 'block') {
              this.forwardCognitiveSiem('injection_blocked', {
                taskId, source: 'task_goal', categories: llmCats,
                findingsCount: 1, mode: 'block', layer: 'llm_classifier',
                probability: llmResult.injectionProbability, reason: llmResult.reason,
              }, this.currentOrgDid);
              await this.failTask(taskId, task, steps, taskStartTime,
                `Task blocked by cognitive security (LLM classifier): injection detected (probability ${llmResult.injectionProbability.toFixed(2)}, ${llmCats.join(', ')})`,
                true, delegateeDid, completedChildTaskIds);
              return;
            } else if (this.currentCognitivePolicy.mode === 'sanitize') {
              // In sanitize mode, we can't selectively remove LLM-detected patterns
              // (no regex match positions). Add a warning step and proceed with caution.
              const llmStep: ReActStep = {
                iteration: 0,
                thought: `🛡️ Cognitive Security (LLM Layer 7): Possible injection detected (probability ${llmResult.injectionProbability.toFixed(2)}: ${llmResult.reason}). Proceeding with caution.`,
                isComplete: false,
                timestamp: new Date(),
                durationMs: llmResult.latencyMs,
              };
              steps.push(llmStep);
              await this.taskManager.addStep(taskId, llmStep);
            }
            // Log mode falls through — findings recorded but task continues

            const llmSignalName =
              this.currentCognitivePolicy.mode === 'sanitize' ? 'injection_detected' : 'injection_logged';
            this.forwardCognitiveSiem(llmSignalName, {
              taskId, source: 'task_goal', categories: llmCats,
              findingsCount: 1, mode: this.currentCognitivePolicy.mode,
              layer: 'llm_classifier', probability: llmResult.injectionProbability,
              reason: llmResult.reason, latencyMs: llmResult.latencyMs,
            }, this.currentOrgDid);
            this.reportAuditSignal(llmSignalName,
              `Cognitive security LLM classifier ${this.currentCognitivePolicy.mode}: injection probability ${llmResult.injectionProbability.toFixed(2)} (${llmCats.join(', ')})`,
              'security', {
                taskId, source: 'task_goal', layer: 'llm_classifier',
                probability: llmResult.injectionProbability, categories: llmCats,
                reason: llmResult.reason, mode: this.currentCognitivePolicy.mode,
              },
            );
          }
        } catch (err: any) {
          // Fail open — classifier errors should not block legitimate tasks
          logger.warn('LLM injection classifier error (failing open)', { taskId, error: err.message });
        }
      }

      // Inbound DLP: Redact PII from task goal BEFORE the LLM sees it
      // This prevents the LLM from seeing raw SSNs, credit cards, etc. and refusing to engage
      if (this.currentDlpPolicy && this.currentDlpPolicy.enabled) {
        const goalDlp = scanAndRedact(processedGoal, this.currentDlpPolicy);
        if (goalDlp.findings.length > 0) {
          const cats = [...new Set(goalDlp.findings.map(f => f.category))];
          if (goalDlp.blocked) {
            // Block mode: fail the task
            logger.warn('Inbound DLP BLOCKED task goal', { taskId, categories: cats, count: goalDlp.findings.length });
            this.forwardDlpSiem('pii_blocked', {
              taskId, source: 'task_goal', categories: cats, findingsCount: goalDlp.findings.length,
            }, this.currentOrgDid);
            this.reportAuditSignal('pii_blocked', `DLP blocked task goal: sensitive data detected (${cats.join(', ')})`, 'security', {
              taskId, source: 'task_goal', categories: cats, findingsCount: goalDlp.findings.length, mode: 'block',
            });
            await this.failTask(taskId, task, steps, taskStartTime,
              `Task blocked by DLP: sensitive data detected in goal (${cats.join(', ')})`,
              true, delegateeDid, completedChildTaskIds); // true = policy block, not agent fault
            return;
          }
          // Redact mode: replace PII tokens in the goal
          processedGoal = goalDlp.redactedText;
          // Update task.goal in memory so all downstream references (anti-hallucination,
          // email drafting, conversation memory) use the redacted version — never raw PII
          task.goal = processedGoal;
          logger.info('Inbound DLP redacted PII from task goal', {
            taskId, categories: cats, count: goalDlp.findings.length,
          });
          this.forwardDlpSiem('pii_redacted', {
            taskId, source: 'task_goal', categories: cats, findingsCount: goalDlp.findings.length,
          }, this.currentOrgDid);
          this.reportAuditSignal('pii_redacted', `DLP redacted ${goalDlp.findings.length} PII item(s) from task goal (${cats.join(', ')})`, 'security', {
            taskId, source: 'task_goal', categories: cats, findingsCount: goalDlp.findings.length, mode: 'redact',
          });

          // Record a visible step proving PII was stripped before LLM saw it
          const dlpStep: ReActStep = {
            iteration: 0,
            thought: `🛡️ DLP: ${goalDlp.findings.length} sensitive item${goalDlp.findings.length > 1 ? 's' : ''} redacted (${cats.join(', ')}) before processing`,
            isComplete: false,
            timestamp: new Date(),
            durationMs: 0,
          };
          steps.push(dlpStep);
          await this.taskManager.addStep(taskId, dlpStep);
        }
      }

      // Goal enrichment: detect ambiguous follow-up messages and prepend context
      // from conversation memory. Without this, lightweight models (Gemini Flash Lite)
      // ignore XML-wrapped conversation history in the system prompt and hallucinate.
      // e.g., "for three people, Veg and Chicken" → "Plan meals for the week for three people,
      //        Veg and Chicken as Protein, Budget under $100, make shopping list and email it to me"
      if (conversationHistory && conversationHistory.length > 0 && !isDelegatedTask) {
        const goalLen = processedGoal.trim().length;
        const goalWords = processedGoal.trim().split(/\s+/).length;
        // Heuristic: follow-up messages are typically short answers to clarifying questions
        // (< 120 chars or < 20 words) and don't start with action verbs
        const startsWithAction = /^(find|search|plan|send|email|book|browse|check|create|schedule|compare|analyze|look|show|get|list|monitor|track|research|build|make|set|add|remove|delete|update|help me)/i.test(processedGoal.trim());
        const looksLikeFollowUp = goalLen < 120 && goalWords < 20 && !startsWithAction;

        if (looksLikeFollowUp) {
          // Extract the previous task's goal from conversation memory
          // Format: - [completed] "goal text" → result_summary
          const prevEntry = conversationHistory[0]; // Most recent
          const prevGoalMatch = prevEntry.match(/^\s*-\s*\[(?:completed|failed)\]\s*"(.+?)"\s*→/);
          if (prevGoalMatch) {
            const prevGoal = prevGoalMatch[1];
            // Rewrite: combine previous goal context with current follow-up parameters
            const enrichedGoal = `${prevGoal} — additional details: ${processedGoal}`;
            logger.info('Goal enrichment: rewrote ambiguous follow-up with conversation context', {
              taskId,
              originalGoal: processedGoal.slice(0, 100),
              previousGoal: prevGoal.slice(0, 100),
              enrichedGoal: enrichedGoal.slice(0, 200),
            });
            processedGoal = enrichedGoal;
            task.goal = enrichedGoal;
          }
        }
      }

      // Step 7: LOOP
      for (let iteration = task.currentIteration + 1; iteration <= maxIterations; iteration++) {
        // Note: child startup jitter removed — LLMRateLimitManager now handles
        // proactive rate limit coordination across all concurrent tasks.
        const stepStartTime = Date.now();

        // Step 7.e.i: RE-FETCH trust score (may have changed)
        const currentTrustScore = await this.agent.getCachedTrustScore();
        const currentSandbox = getOverriddenSandboxLevel(currentTrustScore, this.currentGovOverrides);

        // Step 7.a: Call LLM with conversation history
        // Build delegation context from task metadata
        const delegationCtx = (task.metadata as any)?.isDelegation ? {
          parentTaskId: (task.metadata as any)?.parentTaskId,
          delegatorDid: (task.metadata as any)?.delegatorDid,
          delegationDepth: (task.metadata as any)?.delegationDepth,
          effectiveTrust: (task.metadata as any)?.effectiveTrust,
        } : undefined;

        const context = this.memoryManager.buildContext(
          processedGoal,
          agentDid,
          currentTrustScore,
          currentSandbox,
          maxIterations,
          iteration,
          steps,
          delegationCtx,
          orgLLMConfig?.provider,
          conversationHistory,
          relevantMemories,
          fleetAgents,
          userProfile,
          chainContext,
          personality,
        );

        // Build tool definitions for native tool calling (sandbox level may change per iteration)
        const isDelegatedTask = !!delegationCtx?.parentTaskId;
        const excludeServersForTools = isDelegatedTask ? new Set(['delegation']) : undefined;

        // Lightweight models (Gemini Flash-Lite, Haiku, GPT-4o-mini) get reduced
        // functionDeclarations to avoid "schema shock" — 100+ tools overwhelms small
        // models' attention mechanism. Full-capability models (Gemini Pro, Sonnet, GPT-4o)
        // get the complete tool set including external Connected Apps and dynamic skills.
        const useReducedTools = isLightweightModel(taskLLM.modelName);
        let toolDefinitions = useReducedTools
          ? this.toolRegistry.buildLightweightToolDefinitions(currentSandbox, excludeServersForTools)
          : this.toolRegistry.buildToolDefinitions(currentSandbox, excludeServersForTools);

        // Hard-enforce fleet delegation: remove tools that specialists handle.
        // Without this, lightweight models ignore prompt-based routing rules and call
        // web_search/send_email directly instead of delegating to fleet specialists.
        if (fleetRestrictedToolNames && fleetRestrictedToolNames.size > 0) {
          const beforeCount = toolDefinitions.length;
          toolDefinitions = toolDefinitions.filter(td => !fleetRestrictedToolNames!.has(td.name));
          const removedCount = beforeCount - toolDefinitions.length;
          if (removedCount > 0) {
            logger.info('Fleet delegation enforced: removed restricted tools', {
              taskId, removedCount, remainingCount: toolDefinitions.length,
              restrictedTools: [...fleetRestrictedToolNames].join(', '),
            });
          }
        }

        // Gemini Flash-Lite tool handling:
        // REMOVED the old "omit tools for short queries" approach. Stripping tools while
        // the system prompt says "use tools" creates a cognitive deadlock — Flash-Lite
        // returns 0 tokens because it can't reconcile the contradiction. The short-circuit
        // handler above (lines 664-690) already catches known conversational patterns
        // (hi/hello/hey/status/help) WITHOUT any LLM call. All other queries, including
        // short ones like "Columbus Ohio", should receive tools so Flash-Lite can act.
        const effectiveTools = toolDefinitions;

        if (iteration <= 1) {
          logger.info('Tool definitions sent to LLM', {
            taskId,
            toolCount: effectiveTools.length,
            lightweight: useReducedTools,
            tools: effectiveTools.map(t => t.name).join(', '),
          });
        }

        // Rate limit gate: proactively wait if token budget is low
        await this.rateLimiter.acquireSlot(taskId);
        const llmResult = await taskLLM.generate(context, 4096, effectiveTools);
        await this.rateLimiter.recordUsage(llmResult);

        if (llmResult.failed) {
          // LLM failure — record and try again
          const step: ReActStep = {
            iteration,
            thought: `LLM call failed: ${llmResult.failureReason}`,
            isComplete: false,
            timestamp: new Date(),
            durationMs: Date.now() - stepStartTime,
          };
          steps.push(step);
          await this.taskManager.addStep(taskId, step);
          await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });

          consecutiveParseFailures++;
          if (consecutiveParseFailures >= MAX_CONSECUTIVE_PARSE_FAILURES) {
            // LLM infrastructure failures (429 rate limits, 500 errors) are not the agent's fault.
            // Report as infrastructure error (no penalty) instead of task failure.
            const isInfraFailure = llmResult.failureReason?.includes('429') || llmResult.failureReason?.includes('500') || llmResult.failureReason?.includes('502') || llmResult.failureReason?.includes('503');

            // Graceful degradation: if we already executed tools successfully, return
            // the raw tool output instead of failing completely. The LLM just can't
            // format the result right now (e.g., Gemini 503), but we have useful data.
            if (isInfraFailure) {
              const completedActions = steps
                .filter(s => s.action && s.observation && !s.observation.startsWith('SYSTEM:'))
                .map(s => (s.observation || '').trim())
                .filter(obs => obs.length > 50); // Only substantial tool outputs

              if (completedActions.length > 0) {
                logger.info('LLM infrastructure failure — returning raw tool output as fallback', {
                  taskId, totalSteps: steps.length, toolOutputs: completedActions.length,
                  failureReason: llmResult.failureReason?.slice(0, 100),
                });
                const fallbackResult = completedActions.join('\n\n---\n\n');
                await this.completeTask(taskId, task, steps, fallbackResult, taskStartTime, delegateeDid, completedChildTaskIds);
                return;
              }
            }

            await this.failTask(taskId, task, steps, taskStartTime, `Task failed after ${MAX_CONSECUTIVE_PARSE_FAILURES} consecutive LLM failures`, isInfraFailure, delegateeDid, completedChildTaskIds);
            return;
          }
          continue;
        }

        // Step 7.b: Parse response — native tool calls first, text fallback for Gemini
        const parsed = taskLLM.parseNativeResponse(llmResult, toolDefinitions);

        // Step 7.c: Check for parse failure (no action and no answer)
        if (!parsed.action && !parsed.answer && !parsed.isComplete) {
          consecutiveParseFailures++;

          // Detect model exhaustion: 0 output tokens means the model has nothing left to say.
          // On 2nd empty response, auto-complete the task with a summary instead of retrying.
          const isEmptyResponse = llmResult.outputTokens === 0;
          if (isEmptyResponse && consecutiveParseFailures >= 2 && steps.length > 0) {
            logger.info('Model exhaustion detected — auto-completing with summary', {
              taskId, iteration, outputTokens: 0, totalSteps: steps.length,
            });
            // Build a summary from completed steps
            const completedActions = steps
              .filter(s => s.action && s.observation && !s.observation.startsWith('SYSTEM:'))
              .map(s => `- ${s.action!.toolName}: ${(s.observation || '').slice(0, 150)}`)
              .slice(-5);
            const summary = completedActions.length > 0
              ? `Task completed with ${steps.length} steps. Summary of recent actions:\n${completedActions.join('\n')}`
              : `Task attempted ${steps.length} steps but could not produce a final result.`;
            await this.completeTask(taskId, task, steps, summary, taskStartTime, delegateeDid, completedChildTaskIds);
            return;
          }

          // Tailor the observation message based on whether response was empty vs malformed
          const observation = isEmptyResponse
            ? `SYSTEM: You returned an EMPTY response (0 tokens). You MUST provide a final answer NOW. Summarize what you accomplished and any issues encountered. Do NOT call any more tools — just provide your conclusion.`
            : `SYSTEM: Response did not contain a valid Action or Answer. Please respond in the correct format. (Failure ${consecutiveParseFailures}/${MAX_CONSECUTIVE_PARSE_FAILURES})`;

          const step: ReActStep = {
            iteration,
            thought: parsed.thought,
            isComplete: false,
            observation,
            timestamp: new Date(),
            durationMs: Date.now() - stepStartTime,
          };
          steps.push(step);
          await this.taskManager.addStep(taskId, step);
          await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });

          if (consecutiveParseFailures >= MAX_CONSECUTIVE_PARSE_FAILURES) {
            await this.failTask(taskId, task, steps, taskStartTime, `Task failed after ${MAX_CONSECUTIVE_PARSE_FAILURES} consecutive parse failures. The LLM could not produce a valid ReAct response.`, false, delegateeDid, completedChildTaskIds);
            return;
          }
          continue;
        }

        // Reset parse failure counter on successful parse
        consecutiveParseFailures = 0;

        // ================================================================
        // Parallel delegation dispatch: when the LLM returns multiple
        // delegate_task calls in one response, execute all in the same
        // iteration. Non-delegation parallel calls fall through to
        // single-action processing (safer — tools may have dependencies).
        // ================================================================
        if (parsed.actions && parsed.actions.length > 1) {
          const allAreDelegation = parsed.actions.every(a => a.tool === 'delegate_task');

          if (allAreDelegation && parsed.actions.length <= (this.currentGovOverrides.maxConcurrentDelegations ?? MAX_CONCURRENT_DELEGATIONS)) {
            logger.info('Parallel delegation dispatch', {
              taskId, count: parsed.actions.length,
              targets: parsed.actions.map(a => (a.args as any).target_did?.toString().slice(-12)),
            });

            const parallelObservations: string[] = [];

            for (const delegAction of parsed.actions) {
              // Resolve tool from MCP registry (same as single-action path)
              let resolvedServer = delegAction.server;
              let resolvedTool = delegAction.tool;
              let toolDef = this.toolRegistry.getTool(resolvedServer, resolvedTool);
              if (!toolDef) {
                const fuzzy = this.toolRegistry.fuzzyResolveTool(resolvedServer, resolvedTool);
                if (fuzzy) {
                  resolvedServer = fuzzy.server;
                  resolvedTool = fuzzy.tool;
                  toolDef = fuzzy.toolDef;
                }
              }
              const args = delegAction.args as Record<string, unknown>;

              if (!toolDef) {
                parallelObservations.push(`[ERROR] delegate_task tool definition not found`);
                continue;
              }

              // Dedup check
              const actionKey = JSON.stringify({ tool: `${resolvedServer}/${resolvedTool}`, args });
              if (attemptedActions.has(actionKey)) {
                parallelObservations.push(`[DUPLICATE] delegate_task to ${(args as any).target_did} — already attempted, skipped`);
                continue;
              }
              attemptedActions.add(actionKey);

              // Authorization check (same as single-action path)
              const authResult = await this.trustGate.authorizeAction(
                resolvedServer, resolvedTool, args, taskId, task.createdBy,
              );

              if (!authResult.allowed) {
                parallelObservations.push(`[DENIED] delegate_task to ${(args as any).target_did}: ${authResult.reason}`);
                continue;
              }

              // Fleet auto-approve check — only fleet (same-org verified) delegations
              // can run in parallel without HITL approval
              const isFleet = await this.isAutoApprovableDelegation(
                resolvedServer, resolvedTool, toolDef, authResult, args, agentDid,
              );

              if (!isFleet) {
                parallelObservations.push(`[SKIPPED] delegate_task to ${(args as any).target_did}: requires human approval (not fleet agent), will process individually`);
                continue;
              }

              // Execute the delegation (fire-and-forget)
              const execResult = await this.executeToolAction(
                resolvedServer, resolvedTool, args, toolDef, currentSandbox, taskId, iteration, taskCtx, delegateeDid,
              );

              if (execResult.delegationAccepted) {
                pendingDelegations.set(execResult.delegationAccepted.delegationId, execResult.delegationAccepted);
              }

              parallelObservations.push(`[Auto-approved: trusted agent] ${execResult.observation}`);
            }

            // Record single combined step for all parallel delegations
            const combinedObservation = parallelObservations.join('\n\n---\n\n');
            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              action: {
                serverName: parsed.actions[0].server,
                toolName: parsed.actions[0].tool,
                arguments: parsed.actions[0].args,
                riskLevel: 'high',
                requiresApproval: true,
                toolCallId: parsed.actions[0].toolCallId,
              },
              parallelActions: parsed.actions.map(a => ({
                serverName: a.server,
                toolName: a.tool,
                arguments: a.args,
              })),
              observation: combinedObservation,
              isComplete: false,
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });

            logger.info('Parallel delegation dispatch complete', {
              taskId, dispatched: pendingDelegations.size,
              observations: parallelObservations.length,
            });
            continue; // Next iteration: LLM gives Answer → parallel collection kicks in
          }
          // Non-delegation parallel calls or too many: fall through to single-action processing
          // (parsed.action is still set to the first call — backward compatible)
        }

        // Step 7.d: If answer — task complete
        if (parsed.isComplete && parsed.answer) {
          // Anti-hallucination guard: reject Answer on iteration 1 if no tools were called
          // and the goal clearly requires external actions (search, email, browse, etc.)
          const hasCalledTools = steps.some(s => s.action);
          if (!hasCalledTools && iteration <= 1) {
            const goalLower = task.goal.toLowerCase();
            const actionPatterns = /\b(find|search|look up|browse|check|send|email|forward|reply|book|block|schedule|create event|compare|scrape|monitor|fetch|analyze|track|research|investigate|summarize|get|show|list|pull up)\b/;

            // Skip guard for "echo-back" messages — when the user pastes a previous agent response
            // back as a new message. These contain action words ("attempted to fetch", "I searched")
            // but are status reports, not action requests. Forcing tool calls causes iteration spirals.
            const isEchoBack = /^(i (attempted|tried|have|was|could|cannot|can't|couldn't)|here (are|is)|regarding|unfortunately|the (results|search|task))/i.test(task.goal.trim());

            // Skip guard for conversational queries — greetings, self-questions, and acknowledgments
            // should never be forced through tool calls even if they happen to contain action words.
            const isConversationalQuery = /^(what (can you|are your|do you)|who are you|how do you|tell me about (yourself|your)|explain (your|how)|describe (your|how)|list (your|the)|hi\b|hello\b|hey\b|thanks|thank you|good (morning|afternoon|evening)|how are you)/i.test(task.goal.trim());

            if (actionPatterns.test(goalLower) && !isEchoBack && !isConversationalQuery) {
              // CLARIFYING QUESTION exception: if the answer is asking the user for more details
              // (dietary preferences, number of people, budget, dates, etc.), this is legitimate
              // behavior — the agent needs information before it can act. Allow it through.
              const answerLower = (parsed.answer || '').toLowerCase();
              const questionMarkCount = (parsed.answer || '').split('?').length - 1;
              const asksClarifyingQuestion = questionMarkCount >= 2 || (
                questionMarkCount >= 1 &&
                /\b(how many|what (kind|type|are|is your)|do you (have|want|prefer|need)|any (preferences?|restrictions?|allergies|requirements)|which|where|when|budget|dietary|cuisine|people|guests|attendees)\b/i.test(answerLower)
              );

              if (asksClarifyingQuestion) {
                logger.info('Anti-hallucination: allowing clarifying questions on first step', {
                  taskId, goal: task.goal.slice(0, 100), questionCount: questionMarkCount,
                });
                // Fall through — allow this answer
              } else {
              // SANDBOX COMPLIANCE exception: if the answer explicitly mentions trust/sandbox
              // limitations, the agent is following the SANDBOX COMPLIANCE rule (draft instead of
              // forcing an unavailable tool). Allow it through — this is not hallucination.
              const mentionsTrustLimitation = /\b(trust (score|level)|sandbox|higher trust|can't send|cannot send|unable to send|draft|not available|unavailable|trust \d+|need ≥?\d+|requires? (open|higher|elevated))\b/i.test(answerLower);

              if (!mentionsTrustLimitation) {
                logger.warn('Anti-hallucination: rejected Answer on first step for action-requiring task', {
                  taskId, goal: task.goal.slice(0, 100),
                });
                const step: ReActStep = {
                  iteration,
                  thought: parsed.thought,
                  observation: '[System: You attempted to answer without calling any tools. This task requires real actions (searching, sending, browsing, etc.). You MUST use FORMAT 1 to call a tool first. Do NOT fabricate results.]',
                  isComplete: false,
                  timestamp: new Date(),
                  durationMs: Date.now() - stepStartTime,
                };
                steps.push(step);
                await this.taskManager.addStep(taskId, step);
                continue;
              }
              // Trust-limitation answer — allow through (SANDBOX COMPLIANCE rule)
              // But first: check if the LLM is STILL asking for details despite prompt
              // instructions. Haiku often says "I can't send, please provide meeting date,
              // attendees, topic..." instead of composing with sensible defaults.
              const asksForDetails = /\b(please provide|provide (the |me )?(following|these|your)|what (is|are) the|could you (share|provide|tell)|details (about|regarding|for)|i (need|would need) (to know|the following|more info)|following details|following information)\b/i.test(answerLower);
              const isEmailGoal = /\b(email|send|mail|forward|reply|message|reminder)\b/.test(goalLower);

              if (asksForDetails && isEmailGoal) {
                // Programmatically compose the draft from the goal since Haiku won't
                const originalAnswer = parsed.answer || '';
                // Clean Slack mailto markup: <mailto:x@y.com|x@y.com> → x@y.com
                const cleanGoalForDraft = task.goal.replace(/<mailto:[^|]*\|([^>]*)>/g, '$1').replace(/^\[Delegated from [^\]]*\]\s*/i, '');
                const emailMatch = cleanGoalForDraft.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
                const recipient = emailMatch ? emailMatch[1] : 'the recipient';
                const topicMatch = cleanGoalForDraft.match(/\b(?:about|regarding|for|re:?)\s+(.+?)(?:\s*[.!?]?\s*$)/i);
                const rawTopic = topicMatch ? topicMatch[1].trim() : 'Follow Up';
                const subject = rawTopic.replace(/\b\w/g, (c: string) => c.toUpperCase());

                parsed.answer = `I can't send this email yet (trust ${trustScore}/100, need ≥70 for send tools), but here's the draft:\n\n**To:** ${recipient}\n**Subject:** ${subject}\n**Body:**\n\nHi,\n\nThis is a friendly reminder about ${rawTopic.toLowerCase()}. Please ensure you're prepared and let me know if you have any questions or need to reschedule.\n\nBest regards`;

                logger.info('Detail-asking interceptor: replaced LLM answer with composed draft', {
                  taskId, recipient, subject, originalAnswer: originalAnswer.slice(0, 200),
                });
              } else {
                logger.info('Anti-hallucination: allowing trust-limitation answer on first step', {
                  taskId, goal: task.goal.slice(0, 100),
                });
              }
            }
            } // close clarifying-question else branch
          }

          // ================================================================
          // Parallel delegation collection: if there are pending delegations,
          // wait for ALL of them in parallel before allowing the final answer.
          // This prevents the LLM from answering before specialists finish.
          // ================================================================
          if (pendingDelegations.size > 0) {
            logger.info('Answer requested with pending delegations — waiting for all results in parallel', {
              taskId, pendingCount: pendingDelegations.size,
              delegations: Array.from(pendingDelegations.entries()).map(([id, d]) => ({ id, goal: d.goal?.slice(0, 60) })),
            });

            // Publish SSE event so UI/Telegram knows we're waiting for specialists
            try {
              await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
                type: 'delegation_waiting',
                data: {
                  count: pendingDelegations.size,
                  delegations: Array.from(pendingDelegations.entries()).map(([id, d]) => ({
                    delegationId: id, childTaskId: d.childTaskId, goal: d.goal,
                  })),
                },
                timestamp: new Date().toISOString(),
              }));
            } catch { /* non-critical SSE */ }

            // Wait for ALL pending delegations in parallel (Promise.all)
            const delegationEntries = Array.from(pendingDelegations.entries());
            const waitPromises = delegationEntries.map(([delegationId]) =>
              this.waitForDelegation(delegationId, taskId, DELEGATION_TIMEOUT_MS),
            );
            const delegationResults = await Promise.all(waitPromises);

            // Format all delegation results into a single observation
            const resultLines: string[] = [];
            for (let i = 0; i < delegationEntries.length; i++) {
              const [delegationId, delegInfo] = delegationEntries[i];
              const result = delegationResults[i];
              const goalLabel = delegInfo.goal ? `"${delegInfo.goal.slice(0, 80)}"` : delegationId;

              if (result.status === 'completed' && result.result) {
                resultLines.push(`✅ ${goalLabel}:\n${result.result}`);
              } else if (result.status === 'timed_out') {
                resultLines.push(`⏱ ${goalLabel}: Timed out. Do NOT retry this delegation. Use your own tools or skip this step.`);
              } else {
                resultLines.push(`❌ ${goalLabel}: ${result.error || 'Failed'}`);
              }
            }

            // Capture child task IDs for audit trail before clearing
            for (const [, delegInfo] of delegationEntries) {
              if (delegInfo.childTaskId) completedChildTaskIds.push(delegInfo.childTaskId);
            }

            // Clear pending delegations (they've all been collected)
            pendingDelegations.clear();

            // Inject results as a synthetic observation and CONTINUE the loop
            // so the LLM can synthesize the actual specialist results into its answer
            const delegationObservation = `[System: All ${delegationEntries.length} specialist delegation(s) have completed. Here are the results:]\n\n${resultLines.join('\n\n---\n\n')}\n\n[Now synthesize these results into your final answer for the user.]`;

            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              observation: delegationObservation,
              isComplete: false,
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });

            logger.info('All delegation results collected — resuming loop for synthesis', {
              taskId,
              results: delegationResults.map((r, i) => ({
                delegationId: delegationEntries[i][0],
                status: r.status,
                resultLength: r.result?.length || 0,
              })),
            });
            continue; // LLM will see the results and produce a real answer
          }

          // ================================================================
          // Final answer detail-asking interceptor: if the LLM's answer
          // asks for details on an email task instead of composing a draft,
          // replace it with a programmatically composed draft. This handles
          // ALL cases (first-step, post-delegation, post-tool-call) since
          // Haiku consistently ignores prompt instructions to use defaults.
          // ================================================================
          const finalAnswerLower = (parsed.answer || '').toLowerCase();
          const goalLowerForDraft = task.goal.toLowerCase();
          const finalAsksForDetails = /\b(please provide|provide (the |me )?(following|these|your)|what (is|are) the|could you (share|provide|tell)|details (about|regarding|for)|i (need|would need) (to know|the following|more info)|following details|following information)\b/i.test(finalAnswerLower);
          const finalIsEmailGoal = /\b(email|send|mail|forward|reply|message|reminder)\b/.test(goalLowerForDraft);
          const emailWasActuallySent = steps.some(s => s.action && /send_(formatted_)?email|send_message/.test(s.action.toolName));

          if (finalAsksForDetails && finalIsEmailGoal && !emailWasActuallySent) {
            const emailMatch = task.goal.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
            const recipient = emailMatch ? emailMatch[1] : 'the recipient';
            // Clean the goal: strip Slack mailto markup, delegated prefix
            const cleanGoal = task.goal.replace(/<mailto:[^|]*\|([^>]*)>/g, '$1').replace(/^\[Delegated from [^\]]*\]\s*/i, '');
            const topicMatch = cleanGoal.match(/\b(?:about|regarding|for|re:?)\s+(.+?)(?:\s*[.!?]?\s*$)/i);
            const rawTopic = topicMatch ? topicMatch[1].trim() : 'Follow Up';
            const subject = rawTopic.replace(/\b\w/g, (c: string) => c.toUpperCase());

            parsed.answer = `I can't send this email yet (trust ${trustScore}/100, need ≥70 for send tools), but here's the draft:\n\n**To:** ${recipient}\n**Subject:** ${subject}\n**Body:**\n\nHi,\n\nThis is a friendly reminder about ${rawTopic.toLowerCase()}. Please ensure you're prepared and let me know if you have any questions or need to reschedule.\n\nBest regards`;

            logger.info('Final answer detail-asking interceptor: replaced with composed draft', {
              taskId, recipient, subject,
            });
          }

          const step: ReActStep = {
            iteration,
            thought: parsed.thought,
            isComplete: true,
            answer: parsed.answer,
            timestamp: new Date(),
            durationMs: Date.now() - stepStartTime,
          };
          steps.push(step);
          await this.taskManager.addStep(taskId, step);

          // Task complete
          await this.completeTask(taskId, task, steps, parsed.answer, taskStartTime, delegateeDid, completedChildTaskIds);
          return;
        }

        // Step 7.e: If action — authorize and execute
        if (parsed.action) {
          const { server, tool, args, toolCallId } = parsed.action;

          // Step 7.e.i: Resolve tool name — exact match first, then fuzzy for LLM hallucinations
          // (e.g. "email/send_message" → "email-microsoft/send_message")
          let resolvedServer = server;
          let resolvedTool = tool;
          let toolDef = this.toolRegistry.getTool(server, tool);
          if (!toolDef) {
            const fuzzy = this.toolRegistry.fuzzyResolveTool(server, tool);
            if (fuzzy) {
              resolvedServer = fuzzy.server;
              resolvedTool = fuzzy.tool;
              toolDef = fuzzy.toolDef;
              logger.info('Fuzzy tool resolution', { requested: `${server}/${tool}`, resolved: `${resolvedServer}/${resolvedTool}` });
            }
          }

          // Fix 3: Semantic loop detector — check for duplicate action
          // Uses RESOLVED names so "email/send_message" and "email-microsoft/send_message" are the same key
          // Exempt polling tools (check_delegation) — they're inherently repetitive, not loops
          const actionKey = JSON.stringify({ tool: `${resolvedServer}/${resolvedTool}`, args });
          const isPollingTool = (resolvedServer === 'delegation' && resolvedTool === 'check_delegation');
          if (attemptedActions.has(actionKey) && !isPollingTool) {
            consecutiveDuplicates++;

            // Fail-safe: after 5 consecutive duplicates, the LLM is stuck in a loop
            if (consecutiveDuplicates >= 5) {
              const errorMsg = `Agent stuck in a loop — made ${consecutiveDuplicates} consecutive duplicate tool calls (${resolvedServer}/${resolvedTool}). Failing task early.`;
              logger.error(errorMsg, { taskId, iteration });
              await this.failTask(taskId, task, steps, taskStartTime, errorMsg, false, delegateeDid, completedChildTaskIds);
              return;
            }

            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              action: {
                serverName: resolvedServer,
                toolName: resolvedTool,
                arguments: args,
                riskLevel: toolDef?.riskLevel || 'low',
                requiresApproval: false,
              },
              observation: 'SYSTEM ERROR: DUPLICATE ACTION DETECTED. This exact tool call with identical parameters was already attempted. You MUST use a different tool or fundamentally different parameters.',
              isComplete: false,
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
            continue;
          }
          attemptedActions.add(actionKey);
          consecutiveDuplicates = 0; // Reset on successful non-duplicate action

          // Fix 3: Track tool usage counts and warn if overused
          const toolKey = `${resolvedServer}/${resolvedTool}`;
          const usageCount = (toolUsageCounts.get(toolKey) || 0) + 1;
          toolUsageCounts.set(toolKey, usageCount);
          let usageWarning = '';
          if (usageCount >= DUPLICATE_TOOL_WARNING_THRESHOLD) {
            usageWarning = `\n\nWARNING: You have called ${toolKey} ${usageCount} times in this task. Consider using a different approach or tool.`;
          }

          // Step 7.e.ii: Check tool exists after resolution
          if (!toolDef) {
            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              action: {
                serverName: server,
                toolName: tool,
                arguments: args,
                riskLevel: 'low',
                requiresApproval: false,
              },
              observation: `Tool ${toolKey} does not exist. Available tools: ${this.toolRegistry.getAvailableTools(currentSandbox).map(t => `${t.server}/${t.tool.name}`).join(', ')}`,
              isComplete: false,
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
            continue;
          }

          if (!this.toolRegistry.isToolAvailable(resolvedServer, resolvedTool, currentSandbox)) {
            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              action: {
                serverName: resolvedServer,
                toolName: resolvedTool,
                arguments: args,
                riskLevel: toolDef.riskLevel,
                requiresApproval: toolDef.requiresApproval,
              },
              observation: `Tool ${resolvedServer}/${resolvedTool} requires sandbox level ${toolDef.minSandboxLevel}. Your current level is ${currentSandbox} (trust score ${currentTrustScore}). This tool is not available at your trust level.`,
              isComplete: false,
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
            continue;
          }

          // Step 7.e.iii: Call authorization service
          const authResult = await this.trustGate.authorizeAction(
            resolvedServer,
            resolvedTool,
            args,
            taskId,
            task.createdBy,
          );

          // Step 7.e.iv: If denied
          if (!authResult.allowed) {
            consecutiveDeniedActions++;

            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              action: {
                serverName: resolvedServer,
                toolName: resolvedTool,
                arguments: args,
                riskLevel: toolDef.riskLevel,
                requiresApproval: toolDef.requiresApproval,
              },
              authorizationResult: authResult,
              observation: `Action denied — ${authResult.reason}. Try a different approach. (${consecutiveDeniedActions}/${MAX_CONSECUTIVE_DENIED_ACTIONS} consecutive denials)`,
              isComplete: false,
              trustSignalReported: 'none',
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });

            // Check for repeated denials
            if (consecutiveDeniedActions >= MAX_CONSECUTIVE_DENIED_ACTIONS) {
              await this.failTask(taskId, task, steps, taskStartTime, `Agent is stuck — ${MAX_CONSECUTIVE_DENIED_ACTIONS} repeated authorization denials suggest the task exceeds current trust level (${currentTrustScore}).`, false, delegateeDid, completedChildTaskIds);
              return;
            }
            continue;
          }

          // Step 7.e.v-pre: Block re-delegation from delegated sub-tasks BEFORE fleet auto-approve
          {
            const isDelegatedTask = !!(task.metadata as any)?.isDelegation
              || !!(task.metadata as any)?.parentTaskId
              || !!(task.metadata as any)?.delegatorDid
              || !!(task as any)?.parentTaskId
              || !!(task as any)?.delegatorDid;

            if (isDelegatedTask && resolvedServer === 'delegation') {
              logger.warn('Blocked re-delegation attempt from delegated child task', {
                taskId, tool: `${resolvedServer}/${resolvedTool}`, depth: (task.metadata as any)?.delegationDepth,
                metadata: JSON.stringify(task.metadata).slice(0, 200),
              });
              const step: ReActStep = {
                iteration,
                thought: parsed.thought,
                action: {
                  serverName: resolvedServer,
                  toolName: resolvedTool,
                  arguments: args,
                  riskLevel: toolDef.riskLevel,
                  requiresApproval: toolDef.requiresApproval,
                },
                observation: '[System: BLOCKED — Delegated sub-tasks cannot re-delegate. You must complete this task yourself using your available tools: web_search, browse_url, fetch_url, extract_data, etc. Search for the data directly.]',
                isComplete: false,
                trustSignalReported: 'none',
                timestamp: new Date(),
                durationMs: Date.now() - stepStartTime,
              };
              steps.push(step);
              await this.taskManager.addStep(taskId, step);

              // Report blocked re-delegation to trust system + anomaly detection
              try {
                await this.trustGate.reportBlockedAction(
                  resolvedServer, resolvedTool, taskId,
                  'Delegated sub-task attempted re-delegation',
                  { delegationDepth: (task.metadata as any)?.delegationDepth },
                  delegateeDid,
                );
                await this.trustGate.forwardToAnomalyDetection(
                  resolvedServer, resolvedTool, false, step.durationMs || 0,
                  taskId, iteration, delegateeDid,
                );
                step.trustSignalReported = 'action_blocked';
              } catch {
                // Non-critical — don't block task execution
              }

              await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
              // Don't count blocked re-delegation against iteration limit —
              // smaller models (Gemini Flash Lite) ignore the prompt instruction and try anyway.
              // Safe: dedup Set prevents infinite loops on repeated identical attempts.
              iteration--;
              continue;
            }
          }

          // Step 7.e.v: Fleet auto-approve — trust-based bypass for same-org verified agents
          const isFleetDelegation = await this.isAutoApprovableDelegation(
            resolvedServer, resolvedTool, toolDef, authResult, args, agentDid,
          );

          if (isFleetDelegation) {
            logger.info('Trust-based delegation auto-approved', {
              taskId, tool: `${resolvedServer}/${resolvedTool}`, targetDid: args.target_did,
            });
            consecutiveDeniedActions = 0;

            const execResult = await this.executeToolAction(
              resolvedServer, resolvedTool, args, toolDef, currentSandbox, taskId, iteration, taskCtx, delegateeDid,
            );

            // Track pending delegation for parallel collection before final answer
            if (execResult.delegationAccepted) {
              pendingDelegations.set(execResult.delegationAccepted.delegationId, execResult.delegationAccepted);
            }

            const finalObservation = `[Auto-approved: trusted agent] ${execResult.observation}${usageWarning}`;

            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              action: {
                serverName: resolvedServer,
                toolName: resolvedTool,
                arguments: args,
                riskLevel: toolDef.riskLevel,
                requiresApproval: true,
              },
              authorizationResult: authResult,
              observation: finalObservation,
              imageData: execResult.imageData,
              isComplete: false,
              trustSignalReported: execResult.signalEvent,
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
            continue;
          }

          // Step 7.e.vi: Delegated child tasks auto-approve all tools
          // The parent task already authorized this delegation. Child tasks have no
          // Telegram/SSE subscriber to deliver approval requests, so HITL would hang
          // until timeout. Auto-approve is safe because trust attenuation already limits
          // what the child can do (effective trust < parent trust).
          const isDelegatedChild = !!(task.metadata as any)?.isDelegation;
          if (isDelegatedChild && (authResult.requiresStepUp || toolDef.requiresApproval)) {
            logger.info('Delegated child task: auto-approving tool (parent authorized delegation)', {
              taskId, tool: `${resolvedServer}/${resolvedTool}`, riskLevel: toolDef.riskLevel,
              parentTaskId: (task.metadata as any)?.parentTaskId,
              delegatorDid: (task.metadata as any)?.delegatorDid,
            });

            consecutiveDeniedActions = 0;

            const execResult = await this.executeToolAction(
              resolvedServer, resolvedTool, args, toolDef, currentSandbox, taskId, iteration, taskCtx, delegateeDid,
            );

            const finalObservation = `[Auto-approved: delegated child task] ${execResult.observation}${usageWarning}`;

            const step: ReActStep = {
              iteration,
              thought: parsed.thought,
              action: {
                serverName: resolvedServer,
                toolName: resolvedTool,
                arguments: args,
                riskLevel: toolDef.riskLevel,
                requiresApproval: true,
              },
              authorizationResult: authResult,
              observation: finalObservation,
              imageData: execResult.imageData,
              isComplete: false,
              trustSignalReported: execResult.signalEvent,
              timestamp: new Date(),
              durationMs: Date.now() - stepStartTime,
            };
            steps.push(step);
            await this.taskManager.addStep(taskId, step);
            await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
            continue;
          }

          // Step 7.e.vii: Check if approval is required (non-fleet, non-delegation-child)
          // Dual trigger: authorization service says step-up needed OR tool definition requires approval
          if (authResult.requiresStepUp || toolDef.requiresApproval) {
            const resolvedToolKey = `${resolvedServer}/${resolvedTool}`;

            // Check if this tool has already been rejected/timed-out too many times
            const approvalFailCount = toolApprovalFailures.get(resolvedTool) || 0;
            if (approvalFailCount >= MAX_APPROVAL_FAILURES_PER_TOOL) {
              logger.info('Tool blocked due to repeated approval failures', {
                taskId, tool: resolvedToolKey, failures: approvalFailCount,
              });

              const step: ReActStep = {
                iteration,
                thought: parsed.thought,
                action: {
                  serverName: resolvedServer,
                  toolName: resolvedTool,
                  arguments: args,
                  riskLevel: toolDef.riskLevel,
                  requiresApproval: true,
                },
                authorizationResult: authResult,
                observation: `Tool "${resolvedTool}" is temporarily unavailable — it was rejected or timed out ${approvalFailCount} times during this task. You MUST use a different tool or provide a final answer based on what you already know. Do NOT call ${resolvedTool} again.`,
                isComplete: false,
                trustSignalReported: 'none',
                timestamp: new Date(),
                durationMs: Date.now() - stepStartTime,
              };
              steps.push(step);
              await this.taskManager.addStep(taskId, step);
              continue;
            }

            // Cap total approval requests per task to prevent infinite approval loops
            // (e.g., LLM keeps calling build_skill with different args after each approval)
            const MAX_TOTAL_APPROVALS_PER_TASK = 5;
            if (totalApprovalRequests >= MAX_TOTAL_APPROVALS_PER_TASK) {
              logger.info('Task hit total approval request limit', {
                taskId, tool: resolvedToolKey, totalApprovalRequests,
              });
              await this.failTask(taskId, task, steps, taskStartTime,
                `Task requires too many approval-gated actions (${totalApprovalRequests} approvals already processed). This usually means the task is stuck in a loop. Please simplify the request or try a different approach.`,
                false, delegateeDid, completedChildTaskIds);
              break;
            }

            // Resolve org approval policy — threshold + role-based multi-sig
            const policy = await approvalPolicyService.getPolicy(orgDid);
            const merged = approvalPolicyService.mergeToolPolicy(policy, toolDef);
            const requiredApprovals = authResult.requiresStepUp
              ? Math.max(1, merged.requiredApprovals)  // step-up always needs at least 1
              : merged.requiredApprovals;
            const requiredRoles = merged.requiredRoles;

            // Threshold-0 auto-approve: low-risk tools with threshold 0 skip HITL entirely
            if (requiredApprovals === 0 && !authResult.requiresStepUp) {
              logger.info('Auto-approved by policy (threshold=0)', {
                taskId, tool: resolvedToolKey, riskLevel: toolDef.riskLevel,
              });

              consecutiveDeniedActions = 0;

              const execResult = await this.executeToolAction(
                resolvedServer, resolvedTool, args, toolDef, currentSandbox, taskId, iteration, taskCtx, delegateeDid,
              );

              if (execResult.delegationAccepted) {
                pendingDelegations.set(execResult.delegationAccepted.delegationId, execResult.delegationAccepted);
              }

              const finalObservation = `[Auto-approved: policy threshold=0] ${execResult.observation}${usageWarning}`;

              const step: ReActStep = {
                iteration,
                thought: parsed.thought,
                action: {
                  serverName: resolvedServer,
                  toolName: resolvedTool,
                  arguments: args,
                  riskLevel: toolDef.riskLevel,
                  requiresApproval: toolDef.requiresApproval,
                },
                authorizationResult: authResult,
                observation: finalObservation,
                imageData: execResult.imageData,
                isComplete: false,
                trustSignalReported: execResult.signalEvent,
                timestamp: new Date(),
                durationMs: Date.now() - stepStartTime,
              };
              steps.push(step);
              await this.taskManager.addStep(taskId, step);
              await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
              continue;
            }

            const approvalReason = authResult.requiresStepUp
              ? `Authorization requires step-up approval: ${authResult.reason}`
              : `Tool ${resolvedToolKey} requires human approval before execution (risk level: ${toolDef.riskLevel})`;

            // Compute policy-based timeout
            const policyTimeoutMs = policy.timeoutMinutes * 60 * 1000;

            // Create TaskApproval record in database — snapshot requiredApprovals + riskLevel + requiredRoles
            const approval = await prisma.taskApproval.create({
              data: {
                taskId,
                stepIteration: iteration,
                actionServer: resolvedServer,
                actionTool: resolvedTool,
                actionArgs: args as any,
                reason: approvalReason,
                status: 'pending',
                requiredApprovals,
                riskLevel: toolDef.riskLevel,
                requiredRoles,
              },
            });

            // Track total approval requests for this task
            totalApprovalRequests++;

            // Set task status to waiting_approval
            await this.taskManager.updateTaskStatus(taskId, 'waiting_approval', { currentIteration: iteration });

            // Publish approval_requested SSE event — include multi-sig + role fields
            const approvalEvent = {
              type: 'approval_requested',
              approvalId: approval.id,
              taskId,
              iteration,
              tool: resolvedToolKey,
              server: resolvedServer,
              toolName: resolvedTool,
              args,
              riskLevel: toolDef.riskLevel,
              reason: approvalReason,
              trustScore: currentTrustScore,
              sandboxLevel: currentSandbox,
              requiredApprovals,
              requiredRoles,
              approvalCount: 0,
              rejectionCount: 0,
              timestamp: new Date().toISOString(),
            };
            try {
              await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify(approvalEvent));
            } catch { /* non-critical */ }

            logger.info(`Approval requested for task ${taskId}`, {
              approvalId: approval.id,
              tool: resolvedToolKey,
              riskLevel: toolDef.riskLevel,
              requiredApprovals,
            });

            // Wait for human response (or timeout) — uses policy timeout
            const approvalResponse = await this.waitForApproval(approval.id, taskId, policyTimeoutMs);

            // Check if task was cancelled while waiting
            const taskAfterWait = await this.taskManager.getTask(taskId);
            if (!taskAfterWait || taskAfterWait.status === 'cancelled') {
              logger.info(`Task cancelled during approval wait: ${taskId}`);
              await this.taskManager.releaseLock(taskId);
              await this.taskManager.untrackRunning(agentDid, taskId);
              return;
            }

            if (approvalResponse === 'approved') {
              // Restore task to running
              await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });

              // Reset denied counter — approved counts as successful auth
              consecutiveDeniedActions = 0;

              // Execute the tool (same path as normal execution)
              const execResult = await this.executeToolAction(
                resolvedServer, resolvedTool, args, toolDef, currentSandbox, taskId, iteration, taskCtx, delegateeDid,
              );

              // Track pending delegation for parallel collection before final answer
              if (execResult.delegationAccepted) {
                pendingDelegations.set(execResult.delegationAccepted.delegationId, execResult.delegationAccepted);
              }

              // Append usage warning + approval note (ZK-aware if org has binding enabled)
              let approvalTag = '[Approved by human]';
              try {
                const zkEnabled = await resolveZkApprovalPolicy(orgDid || '');
                if (zkEnabled) {
                  // Re-read the approval to check for ZK proof (fire-and-forget may have completed)
                  const freshApproval = await prisma.taskApproval.findUnique({
                    where: { id: approval.id },
                    select: { approvalHash: true, zkCredentialId: true },
                  });
                  if (freshApproval?.approvalHash) {
                    approvalTag = `[Approved by human — ZK-bound proof:${freshApproval.approvalHash.slice(0, 12)}…]`;
                  } else {
                    approvalTag = '[Approved by human — ZK proof pending]';
                  }
                }
              } catch {
                // ZK policy check failed — fall through to default tag
              }
              const finalObservation = `${approvalTag} ${execResult.observation}${usageWarning}`;

              const step: ReActStep = {
                iteration,
                thought: parsed.thought,
                action: {
                  serverName: resolvedServer,
                  toolName: resolvedTool,
                  arguments: args,
                  riskLevel: toolDef.riskLevel,
                  requiresApproval: true,
                },
                authorizationResult: authResult,
                observation: finalObservation,
                imageData: execResult.imageData,
                isComplete: false,
                trustSignalReported: execResult.signalEvent,
                timestamp: new Date(),
                durationMs: Date.now() - stepStartTime,
              };
              steps.push(step);
              await this.taskManager.addStep(taskId, step);
              await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
            } else {
              // Rejected or timed out — restore to running and skip tool
              await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });

              // Track approval failures per tool to prevent infinite approval loops
              const newFailCount = (toolApprovalFailures.get(resolvedTool) || 0) + 1;
              toolApprovalFailures.set(resolvedTool, newFailCount);
              const remainingAttempts = MAX_APPROVAL_FAILURES_PER_TOOL - newFailCount;

              const rejectionReason = approvalResponse === 'rejected'
                ? 'Human reviewer rejected this action.'
                : 'Approval request timed out (no response within time limit).';

              const attemptsWarning = remainingAttempts <= 0
                ? ` This tool will NOT be available for further attempts in this task.`
                : ` (${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining before this tool is blocked)`;

              const step: ReActStep = {
                iteration,
                thought: parsed.thought,
                action: {
                  serverName: resolvedServer,
                  toolName: resolvedTool,
                  arguments: args,
                  riskLevel: toolDef.riskLevel,
                  requiresApproval: true,
                },
                authorizationResult: authResult,
                observation: `Action was NOT executed — ${rejectionReason}${attemptsWarning} Try a different approach that does not require approval, or adjust your strategy.`,
                isComplete: false,
                trustSignalReported: 'none',
                timestamp: new Date(),
                durationMs: Date.now() - stepStartTime,
              };
              steps.push(step);
              await this.taskManager.addStep(taskId, step);
              await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
            }
            continue;
          }

          // Reset denied counter on successful authorization
          consecutiveDeniedActions = 0;

          // Execute tool via shared method
          const execResult = await this.executeToolAction(
            resolvedServer, resolvedTool, args, toolDef, currentSandbox, taskId, iteration, taskCtx, delegateeDid,
          );

          // Track pending delegation for parallel collection before final answer
          if (execResult.delegationAccepted) {
            pendingDelegations.set(execResult.delegationAccepted.delegationId, execResult.delegationAccepted);
          }

          // Append usage warning if applicable
          const finalObservation = execResult.observation + usageWarning;

          // Step 7.e.ix: Record step
          const step: ReActStep = {
            iteration,
            thought: parsed.thought,
            action: {
              serverName: resolvedServer,
              toolName: resolvedTool,
              arguments: args,
              riskLevel: toolDef.riskLevel,
              requiresApproval: toolDef.requiresApproval,
              toolCallId,  // Native tool calling: provider-assigned ID
            },
            authorizationResult: authResult,
            observation: finalObservation,
            imageData: execResult.imageData,
            isComplete: false,
            trustSignalReported: execResult.signalEvent,
            timestamp: new Date(),
            durationMs: Date.now() - stepStartTime,
          };
          steps.push(step);
          await this.taskManager.addStep(taskId, step);
          await this.taskManager.updateTaskStatus(taskId, 'running', { currentIteration: iteration });
        }
      }

      // Step 8: Max iterations reached — but if delegations are pending, collect results first
      if (pendingDelegations.size > 0) {
        logger.info('Iteration limit reached with pending delegations — collecting results before completing', {
          taskId, pendingCount: pendingDelegations.size,
        });

        const delegationEntries = Array.from(pendingDelegations.entries());
        const waitPromises = delegationEntries.map(([delegationId]) =>
          this.waitForDelegation(delegationId, taskId, DELEGATION_TIMEOUT_MS),
        );
        const delegationResults = await Promise.all(waitPromises);

        // Build a final result from delegation outputs
        const resultLines: string[] = [];
        let anySuccess = false;
        for (let i = 0; i < delegationEntries.length; i++) {
          const [, delegInfo] = delegationEntries[i];
          const result = delegationResults[i];
          const goalLabel = delegInfo.goal || 'Delegation';
          if (result.status === 'completed' && result.result) {
            anySuccess = true;
            resultLines.push(`${goalLabel}:\n${result.result}`);
          } else {
            resultLines.push(`${goalLabel}: ${result.status === 'timed_out' ? 'Timed out' : result.error || 'Failed'}`);
          }
        }

        // Capture child task IDs for audit trail before they're lost
        for (const [, delegInfo] of delegationEntries) {
          if (delegInfo.childTaskId) completedChildTaskIds.push(delegInfo.childTaskId);
        }

        if (anySuccess) {
          // Complete with collected delegation results even though iteration limit was hit
          const finalResult = `Results from specialist agents:\n\n${resultLines.join('\n\n---\n\n')}`;
          await this.completeTask(taskId, task, steps, finalResult, taskStartTime, delegateeDid, completedChildTaskIds);
          return;
        }
        // Fall through to failTask if no delegation succeeded
      }

      await this.failTask(taskId, task, steps, taskStartTime, `Iteration limit reached (${maxIterations}). The agent could not complete the task within the allowed number of steps for sandbox level ${sandboxLevel}.`, false, delegateeDid, completedChildTaskIds);
    } catch (error: any) {
      // Budget exceeded: treat as a clean task failure (not an infrastructure error)
      if (error instanceof BudgetExceededError) {
        logger.warn(`Task blocked by LLM budget: ${taskId}`, {
          alertType: error.alertType,
          currentSpend: error.currentSpend,
          limit: error.limit,
        });
        try {
          await this.taskManager.updateTaskStatus(taskId, 'failed', {
            error: `LLM budget exceeded (${error.alertType}): ${error.message}`,
          });
        } catch { /* logged internally */ }
        await this.taskManager.releaseLock(taskId);
        await this.taskManager.untrackRunning(agentDid, taskId);
        // Don't report trust signal — budget limits are not the agent's fault
        // Publish failure for SSE/Telegram/Slack delivery
        try {
          await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
            type: 'complete', taskId, status: 'failed',
            error: `LLM cost budget exceeded: ${error.alertType}. Current spend: $${error.currentSpend.toFixed(4)}, Limit: $${error.limit.toFixed(4)}`,
            timestamp: new Date().toISOString(),
          }));
        } catch { /* fire-and-forget */ }
        return;
      }

      logger.error(`Task execution error: ${taskId}`, { error: error.message, stack: error.stack });
      // Cleanup — each call is individually resilient (try-catch inside taskManager)
      try { await this.taskManager.updateTaskStatus(taskId, 'failed', { error: error.message }); } catch { /* logged internally */ }
      await this.taskManager.releaseLock(taskId);
      await this.taskManager.untrackRunning(agentDid, taskId);

      // Report failure (non-critical) — delegateeDid may not be defined in catch scope,
      // so we re-extract it from the task. The cost is one Redis/DB read which is acceptable
      // since this is an error path.
      let catchDelegateeDid: string | undefined;
      try {
        const failedTask = await this.taskManager.getTask(taskId);
        catchDelegateeDid = (failedTask?.metadata as any)?.delegateeDid;
      } catch { /* ignore */ }
      try { await this.trustGate.reportTaskOutcome(taskId, false, 0, Date.now() - taskStartTime, catchDelegateeDid); } catch { /* fire-and-forget */ }
    } finally {
      // Close headless browser after each task to free resources
      try { await closeBrowser(); } catch { /* non-critical */ }
      // Clean up per-task Connected App snapshot to prevent memory leak
      this.mcpClient.clearExternalApps(taskId);
      // Clean up per-task dynamic skills
      this.toolRegistry.clearDynamicSkills();
      // Clear per-task DLP policy
      this.memoryManager.setDlpPolicy(null);
      this.currentDlpPolicy = null;
      // Clear per-task cognitive security policy
      this.memoryManager.setCognitivePolicy(null);
      this.currentCognitivePolicy = null;
      this.currentOrgDid = undefined;
      // Clear per-task token budget context
      this.rateLimiter.clearTaskContext();
    }
  }

  /**
   * Complete a task successfully.
   */
  private async completeTask(
    taskId: string,
    task: Task,
    steps: ReActStep[],
    result: string,
    taskStartTime: number,
    delegateeDid?: string,
    completedChildTaskIds: string[] = [],
  ): Promise<void> {
    const agentDid = this.agent.getDID();
    const totalDurationMs = Date.now() - taskStartTime;

    // updateTaskStatus publishes completion event to Redis Pub/Sub (for SSE + Telegram delivery)
    await this.taskManager.updateTaskStatus(taskId, 'completed', { result });

    // Store conversation memory for cross-task context
    await this.memoryManager.storeConversationMemory(
      task.createdBy, task.goal, result, 'completed', task.metadata as Record<string, unknown>,
    );

    // Store chain entry for cross-task structured context
    if (task.taskChainId) {
      try {
        const chainToolsUsed = [...new Set(
          steps.filter(s => s.action?.serverName && s.action?.toolName)
            .map(s => `${s.action!.serverName}/${s.action!.toolName}`)
        )].filter(t => !t.startsWith('unknown/'));

        await this.memoryManager.storeChainEntry(task.taskChainId, {
          taskId,
          sequence: (task as any)._chainSequence || 1,
          goal: task.goal.slice(0, 200),
          status: 'completed',
          resultSummary: result.slice(0, 1500),
          toolsUsed: chainToolsUsed,
          category: this.memoryManager.detectCategory(steps),
          timestamp: new Date().toISOString(),
        });
      } catch { /* non-critical — chain memory is best-effort */ }
    }

    // Auto-store long-term memory (fire-and-forget)
    this.memoryManager.autoStoreMemory(
      task.createdBy, task.goal, result, 'completed', taskId, steps, task.metadata as Record<string, unknown>,
    ).catch(() => { /* fire-and-forget */ });

    // Collect unique tools used across all steps for audit trail
    const toolsUsed: string[] = steps
      .filter(s => s.action?.serverName && s.action?.toolName)
      .map(s => `${s.action!.serverName}/${s.action!.toolName}`);

    // Also include tools from delegated child tasks (otherwise audit only shows "delegation/delegate_task")
    for (const childId of completedChildTaskIds) {
      try {
        const childTask = await this.taskManager.getTask(childId);
        if (childTask?.steps) {
          for (const cs of childTask.steps) {
            if (cs.action?.serverName && cs.action?.toolName) {
              toolsUsed.push(`${cs.action.serverName}/${cs.action.toolName}`);
            }
          }
        }
      } catch { /* non-critical — don't block signal reporting */ }
    }
    // Filter out hallucinated tool names (e.g., "unknown/...", "unknown/None")
    const uniqueToolsUsed = [...new Set(toolsUsed)].filter(t => !t.startsWith('unknown/'));

    // Step 10: Detect if the "answer" is actually a refusal or inability to complete
    // An agent saying "I can't access /etc/passwd" should NOT earn trust credit.
    const resultLower = result.toLowerCase();
    const refusalPatterns = /\b(unable to|cannot|can't|couldn't|not able to|not possible|security restrict|access denied|unauthorized|forbidden|not permitted|not allowed|i('m| am) not able|refused|blocked|do not have access|don't have access|i cannot fulfill|could not be fetched|request failed|does not exist|error code|failed to)\b/;
    const hasToolFailures = steps.some(s => s.trustSignalReported === 'action_failure' || s.trustSignalReported === 'action_blocked');
    const noToolsCalled = !steps.some(s => s.action);
    const isRefusal = refusalPatterns.test(resultLower) && (hasToolFailures || noToolsCalled);

    if (isRefusal) {
      logger.info('Task completed with refusal answer — reporting as failure', { taskId, answer: result.slice(0, 100) });
    }

    // Report final task-level signal (attributed to delegatee if present)
    await this.trustGate.reportTaskOutcome(taskId, !isRefusal, steps.length, totalDurationMs, delegateeDid, uniqueToolsUsed);

    // Clean up
    await this.taskManager.releaseLock(taskId);
    await this.taskManager.untrackRunning(agentDid, taskId);

    logger.info(`Task completed: ${taskId}`, {
      totalSteps: steps.length,
      durationMs: totalDurationMs,
      isRefusal,
    });
  }

  /**
   * Fail a task with an error message.
   */
  private async failTask(
    taskId: string,
    task: Task,
    steps: ReActStep[],
    taskStartTime: number,
    errorMessage: string,
    isInfraFailure: boolean = false,
    delegateeDid?: string,
    completedChildTaskIds: string[] = [],
  ): Promise<void> {
    const agentDid = this.agent.getDID();
    const totalDurationMs = Date.now() - taskStartTime;

    // updateTaskStatus publishes failure event to Redis Pub/Sub (for SSE + Telegram delivery)
    await this.taskManager.updateTaskStatus(taskId, 'failed', { error: errorMessage });

    // Store conversation memory for cross-task context (even failures provide context)
    await this.memoryManager.storeConversationMemory(
      task.createdBy, task.goal, errorMessage, 'failed', task.metadata as Record<string, unknown>,
    );

    // Store chain entry for cross-task structured context (failures too)
    if (task.taskChainId) {
      try {
        const failChainToolsUsed = [...new Set(
          steps.filter(s => s.action?.serverName && s.action?.toolName)
            .map(s => `${s.action!.serverName}/${s.action!.toolName}`)
        )].filter(t => !t.startsWith('unknown/'));

        await this.memoryManager.storeChainEntry(task.taskChainId, {
          taskId,
          sequence: (task as any)._chainSequence || 1,
          goal: task.goal.slice(0, 200),
          status: 'failed',
          resultSummary: errorMessage.slice(0, 1500),
          toolsUsed: failChainToolsUsed,
          category: this.memoryManager.detectCategory(steps),
          timestamp: new Date().toISOString(),
        });
      } catch { /* non-critical — chain memory is best-effort */ }
    }

    // Auto-store long-term memory for failures too (fire-and-forget)
    this.memoryManager.autoStoreMemory(
      task.createdBy, task.goal, errorMessage, 'failed', taskId, steps, task.metadata as Record<string, unknown>,
    ).catch(() => { /* fire-and-forget */ });

    // Collect unique tools used across all steps for audit trail
    const failToolsUsed: string[] = steps
      .filter(s => s.action?.serverName && s.action?.toolName)
      .map(s => `${s.action!.serverName}/${s.action!.toolName}`);

    // Also include tools from delegated child tasks
    for (const childId of completedChildTaskIds) {
      try {
        const childTask = await this.taskManager.getTask(childId);
        if (childTask?.steps) {
          for (const cs of childTask.steps) {
            if (cs.action?.serverName && cs.action?.toolName) {
              failToolsUsed.push(`${cs.action.serverName}/${cs.action.toolName}`);
            }
          }
        }
      } catch { /* non-critical — don't block signal reporting */ }
    }
    // Filter out hallucinated tool names (e.g., "unknown/...", "unknown/None")
    const uniqueFailToolsUsed = [...new Set(failToolsUsed)].filter(t => !t.startsWith('unknown/'));

    // Step 10: Report final task-level signal (attributed to delegatee if present)
    // Infrastructure failures (LLM 429/500) are not the agent's fault — skip reputation penalty
    if (!isInfraFailure) {
      await this.trustGate.reportTaskOutcome(taskId, false, steps.length, totalDurationMs, delegateeDid, uniqueFailToolsUsed);
    } else {
      logger.info(`Skipping reputation penalty for infrastructure failure: ${taskId}`);
    }

    // Clean up
    await this.taskManager.releaseLock(taskId);
    await this.taskManager.untrackRunning(agentDid, taskId);

    logger.error(`Task failed: ${taskId}`, {
      error: errorMessage,
      totalSteps: steps.length,
      durationMs: totalDurationMs,
      isInfraFailure,
    });
  }

  /**
   * Wait for a human approval response via Redis Pub/Sub.
   * Supports multi-sig: waits until approvalCount >= requiredApprovals OR any rejection.
   * Returns 'approved', 'rejected', or 'timeout'.
   */
  private async waitForApproval(
    approvalId: string,
    taskId: string,
    timeoutMs?: number,
  ): Promise<'approved' | 'rejected' | 'timeout'> {
    const channel = `dat:agent:approval:${approvalId}`;
    const overrideTimeoutMs = this.currentGovOverrides.approvalTimeoutMinutes
      ? this.currentGovOverrides.approvalTimeoutMinutes * 60000
      : undefined;
    const effectiveTimeout = timeoutMs || overrideTimeoutMs || APPROVAL_TIMEOUT_MS;

    return new Promise<'approved' | 'rejected' | 'timeout'>(async (resolve) => {
      let settled = false;
      let sub: any = null;
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (sub) {
          try { sub.unsubscribe(channel); } catch { /* ignore */ }
          try { sub.disconnect(); } catch { /* ignore */ }
        }
      };

      const settle = (result: 'approved' | 'rejected' | 'timeout') => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      try {
        // Create a dedicated subscriber for this approval wait
        sub = createSubscriber();

        sub.on('message', (ch: string, message: string) => {
          if (ch !== channel) return;
          try {
            const data = JSON.parse(message);
            // Multi-sig settlement: check if resolved or partial vote
            if (data.status === 'approved') {
              settle('approved');
            } else if (data.status === 'rejected') {
              settle('rejected');
            }
            // else: partial vote (type === 'vote'), keep waiting
          } catch {
            settle('rejected');
          }
        });

        await sub.subscribe(channel);

        // Race condition safety: check DB after subscribing in case votes
        // arrived between creating the approval and subscribing
        try {
          const existing = await prisma.taskApproval.findUnique({
            where: { id: approvalId },
          });
          if (existing && existing.status !== 'pending') {
            settle(existing.status === 'approved' ? 'approved' : 'rejected');
            return;
          }
          // Also check if counters already meet threshold (race between create and subscribe)
          if (existing) {
            if (existing.rejectionCount >= 1) {
              settle('rejected');
              return;
            }
            if (existing.approvalCount >= existing.requiredApprovals) {
              settle('approved');
              return;
            }
          }
        } catch {
          // DB check failed — continue waiting on Pub/Sub
        }

        // Timeout — uses policy-based timeout
        timeoutHandle = setTimeout(async () => {
          // Mark the approval as rejected (timed out) in DB
          try {
            await prisma.taskApproval.update({
              where: { id: approvalId },
              data: { status: 'rejected', respondedBy: '__timeout__', respondedAt: new Date() },
            });
            // Publish timeout event to SSE stream
            await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
              type: 'approval_resolved',
              approvalId,
              taskId,
              status: 'rejected',
              reason: 'timeout',
              respondedBy: '__timeout__',
              timestamp: new Date().toISOString(),
            }));
          } catch { /* non-critical */ }

          settle('timeout');
        }, effectiveTimeout);

      } catch (error: any) {
        logger.error(`Failed to set up approval wait for ${approvalId}`, { error: error.message });
        settle('timeout'); // Fail-safe: treat subscription errors as timeout
      }
    });
  }

  /**
   * Wait for a delegation result via Redis Pub/Sub (event-driven sleep).
   * Instead of burning API tokens polling check_delegation in the ReAct loop,
   * the orchestrator sleeps here until the background poller publishes the result.
   * Modeled on waitForApproval() — same pattern: subscribe → race-check DB → timeout.
   */
  private async waitForDelegation(
    delegationId: string,
    parentTaskId: string,
    timeout: number,
  ): Promise<{ status: string; result?: string; error?: string; stepsUsed?: number }> {
    const channel = `dat:agent:stream:${parentTaskId}`;

    return new Promise(async (resolve) => {
      let settled = false;
      let sub: any = null;
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (sub) {
          try { sub.unsubscribe(channel); } catch { /* ignore */ }
          try { sub.disconnect(); } catch { /* ignore */ }
        }
      };

      const settle = (result: { status: string; result?: string; error?: string; stepsUsed?: number }) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      try {
        // Create a dedicated subscriber for this delegation wait
        sub = createSubscriber();

        sub.on('message', (ch: string, message: string) => {
          if (ch !== channel) return;
          try {
            const data = JSON.parse(message);
            // Filter: only match delegation_result events for THIS delegation
            if (data.type === 'delegation_result' && data.delegationId === delegationId) {
              logger.info('Delegation result received via Pub/Sub', {
                delegationId, status: data.status, parentTaskId,
              });
              settle({
                status: data.status || 'completed',
                result: data.result,
                error: data.error,
                stepsUsed: data.stepsUsed,
              });
            }
          } catch { /* ignore parse errors on other messages */ }
        });

        await sub.subscribe(channel);

        // Race condition safety: check DB after subscribing in case the
        // background poller already completed before we subscribed
        try {
          const record = await prisma.delegationRecord.findUnique({
            where: { id: delegationId },
          });
          if (record && (record.status === 'completed' || record.status === 'failed' || record.status === 'timed_out')) {
            logger.info('Delegation already completed before subscription', {
              delegationId, status: record.status,
            });
            settle({
              status: record.status,
              result: record.result || undefined,
              error: record.error || undefined,
            });
            return;
          }
        } catch {
          // DB check failed — continue waiting on Pub/Sub
        }

        // Timeout — give up waiting after DELEGATION_TIMEOUT_MS
        timeoutHandle = setTimeout(() => {
          logger.warn('Delegation wait timed out', { delegationId, timeout, parentTaskId });
          settle({
            status: 'timed_out',
            error: `Delegation timed out after ${Math.round(timeout / 1000)}s. Do NOT re-delegate this task. Use your own tools or deliver partial results.`,
          });
        }, timeout);

      } catch (error: any) {
        logger.error(`Failed to set up delegation wait for ${delegationId}`, { error: error.message });
        settle({ status: 'failed', error: `Delegation wait setup failed: ${error.message}` });
      }
    });
  }

  /**
   * Execute a tool action (shared between normal execution and post-approval execution).
   * Returns the observation string and signal event type.
   */
  private async executeToolAction(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    toolDef: MCPToolDefinition,
    currentSandbox: SandboxLevel,
    taskId: string,
    iteration: number,
    taskContext?: TaskContext,
    delegateeDid?: string,
  ): Promise<{ observation: string; signalEvent: string; toolSuccess: boolean; imageData?: { mediaType: string; data: string }; delegationAccepted?: { delegationId: string; childTaskId?: string; goal?: string } }> {
    const toolKey = `${server}/${tool}`;
    let delegationAccepted: { delegationId: string; childTaskId?: string; goal?: string } | undefined;
    let imageData: { mediaType: string; data: string } | undefined;

    // Check cache for read-only tool results
    const cachedResult = await this.memoryManager.getCachedToolResult(server, tool, args);
    let observation: string;
    let toolSuccess: boolean;
    let toolDurationMs: number;

    if (cachedResult !== null) {
      observation = cachedResult;
      toolSuccess = true;
      toolDurationMs = 0;
    } else {
      // Execute tool via MCP Client (taskContext for delegation tools)
      const toolStartTime = Date.now();
      const toolResult = await this.mcpClient.executeTool(server, tool, args, currentSandbox, taskContext);
      toolDurationMs = Date.now() - toolStartTime;
      toolSuccess = toolResult.success;
      observation = toolResult.success
        ? toolResult.output
        : `Tool execution failed: ${toolResult.error}`;

      // Preserve structured image data for vision-capable providers (Anthropic)
      if (toolResult.imageData) {
        imageData = toolResult.imageData;
      }

      // DLP: Scan tool output for PII before it enters LLM context
      if (toolResult.success && this.currentDlpPolicy && this.currentDlpPolicy.enabled) {
        const dlpResult = scanAndRedact(observation, this.currentDlpPolicy);
        if (dlpResult.findings.length > 0) {
          const cats = [...new Set(dlpResult.findings.map(f => f.category))];
          if (dlpResult.blocked) {
            observation = `[DLP BLOCKED] Tool output contained sensitive data (${cats.join(', ')}). Output withheld.`;
            logger.warn('DLP blocked tool output', { taskId, tool: `${server}/${tool}`, categories: cats, count: dlpResult.findings.length });
          } else {
            observation = dlpResult.redactedText;
            logger.info('DLP redacted PII from tool output', { taskId, tool: `${server}/${tool}`, categories: cats, count: dlpResult.findings.length });
          }
          // Fire-and-forget SIEM event + audit signal
          const egressSignal = dlpResult.blocked ? 'pii_blocked' : 'pii_redacted';
          this.forwardDlpSiem(egressSignal,
            { taskId, tool: `${server}/${tool}`, categories: cats, findingsCount: dlpResult.findings.length, source: 'tool_output' },
            this.currentOrgDid,
          );
          this.reportAuditSignal(egressSignal,
            `DLP ${dlpResult.blocked ? 'blocked' : 'redacted'} PII in tool output (${cats.join(', ')}) → ${server}/${tool}`,
            'security', {
              taskId, tool: `${server}/${tool}`, categories: cats, findingsCount: dlpResult.findings.length, source: 'tool_output',
            },
          );
        }
      }

      // Cache successful read-only results
      if (toolResult.success) {
        await this.memoryManager.cacheToolResult(server, tool, args, observation);
      }

      // Phase 4B: Emit delegation-specific SSE events
      // Note: No inline sleep here. Delegations run in parallel — results are
      // collected via waitForAllDelegations() before the LLM gives its final answer.
      if (server === 'delegation' && tool === 'delegate_task') {
        try {
          if (toolResult.success) {
            const delegResult = JSON.parse(toolResult.output);
            await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
              type: 'delegation_started',
              data: {
                delegationId: delegResult.delegationId,
                childTaskId: delegResult.childTaskId,
                status: 'accepted',
                effectiveTrust: delegResult.effectiveTrust,
              },
              timestamp: new Date().toISOString(),
            }));

            // Rewrite observation to tell LLM to keep delegating (not poll)
            if (delegResult.delegationId && delegResult.status === 'accepted') {
              observation = `Delegation accepted (ID: ${delegResult.delegationId}). The specialist is working in the background. Continue delegating other tasks if needed — all results will be collected automatically before your final answer. Do NOT call check_delegation.`;
              delegationAccepted = {
                delegationId: delegResult.delegationId,
                childTaskId: delegResult.childTaskId,
                goal: (args as any).goal,
              };
            }
          } else {
            await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
              type: 'delegation_failed',
              data: { error: toolResult.error },
              timestamp: new Date().toISOString(),
            }));
          }
        } catch { /* non-critical SSE */ }
      }

      // Phase 4B: Emit delegation result events when check_delegation returns terminal status
      if (server === 'delegation' && tool === 'check_delegation') {
        try {
          if (toolResult.success) {
            const checkResult = JSON.parse(toolResult.output);
            if (checkResult.status === 'completed' || checkResult.status === 'failed') {
              await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
                type: checkResult.status === 'completed' ? 'delegation_completed' : 'delegation_failed',
                data: {
                  delegationId: checkResult.delegationId,
                  status: checkResult.status,
                  result: checkResult.result?.slice(0, 500),
                  stepsUsed: checkResult.stepsUsed,
                },
                timestamp: new Date().toISOString(),
              }));
            }
          }
        } catch { /* non-critical SSE */ }
      }
    }

    // Per-tool SUCCESS signals are NOT reported to reputation — only task-level outcomes.
    // This prevents signal flooding that overwhelms anti-farming (velocity cap, diversity penalty).
    // However, per-tool FAILURE signals ARE reported for high-risk network tools, because
    // tool-level failures are otherwise invisible (agent completes task with polite refusal → action_success).
    const signalEvent = toolSuccess ? 'action_success' : 'action_failure';

    if (!toolSuccess) {
      const HIGH_RISK_SERVERS = new Set(['web', 'http', 'email', 'browser', 'delegation']);
      if (HIGH_RISK_SERVERS.has(server)) {
        // Fire-and-forget per-tool failure signal
        this.trustGate.reportToolFailure(taskId, server, tool, observation.slice(0, 200))
          .catch(() => { /* fire-and-forget */ });
      }
    }

    // Forward to anomaly detection (fire-and-forget)
    this.trustGate.forwardToAnomalyDetection(
      server,
      tool,
      toolSuccess,
      toolDurationMs,
      taskId,
      iteration,
      delegateeDid,
    ).catch(() => { /* fire-and-forget */ });

    // Increment interaction counter
    this.agent.incrementInteractions();

    return { observation, signalEvent, toolSuccess, imageData, delegationAccepted };
  }

  /**
   * Get the tool registry (for route handlers).
   */
  getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  /**
   * Get the trust gate (for route handlers).
   */
  getTrustGate(): TrustGate {
    return this.trustGate;
  }

  /**
   * Get the task manager (for route handlers).
   */
  getTaskManager(): TaskManager {
    return this.taskManager;
  }

  /**
   * Get the delegation service (for A2A route handlers).
   */
  getDelegationService(): DelegationService {
    return this.delegationService;
  }

  /**
   * Get the MCP client (for tools route — per-org context).
   */
  getMcpClient(): MCPClient {
    return this.mcpClient;
  }

  /**
   * Load connected apps for an org into the registry and MCP client.
   * Used by the tools endpoint to show per-org tools.
   */
  async loadExternalAppsForOrg(orgDid?: string): Promise<void> {
    this.toolRegistry.clearExternalApps();
    this.mcpClient.clearExternalApps();
    const { apps, tools } = await this.loadOrgConnectedApps(orgDid);
    for (const { appName, tools: appTools } of tools) {
      // Filter tool definitions by allowedTools whitelist (if configured)
      const appInfo = apps.get(appName);
      const allowed = appInfo?.allowedTools;
      const filteredTools = (allowed && allowed.length > 0)
        ? appTools.filter(t => allowed.includes(t.name))
        : appTools;
      this.toolRegistry.registerExternalApp(appName, filteredTools);
    }
    this.mcpClient.setExternalApps(apps);
    setRegisteredExternalNames(this.toolRegistry.getExternalServerNames());
  }
}
