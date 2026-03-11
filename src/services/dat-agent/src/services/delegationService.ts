// ============================================================================
// Delegation Service — Multi-agent task delegation via A2A protocol (Phase 4/4B)
// Trust attenuation, agent discovery, delegate/accept tasks
// Phase 4B: Non-blocking parallel delegation (delegateTaskAsync + checkDelegationStatus)
// ============================================================================

import { v4 as uuidv4 } from 'uuid';
import { logger } from '../index';
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { DATFrameworkAgent } from './datAgentIdentity';
import { didResolver } from './didResolver';
import { TaskManager } from './taskManager';
import { TrustGate } from './trustGate';
import {
  DelegationRequest,
  DelegationResult,
  DelegationAgentCard,
  MarketplaceAgent,
  MarketplaceServiceInfo,
  TaskContext,
  SandboxLevel,
  getSandboxLevel,
  getMaxIterations,
  MAX_DELEGATION_DEPTH,
  DELEGATION_TIMEOUT_MS,
  DELEGATION_POLL_INTERVAL_MS,
  MIN_DELEGATEE_TRUST,
  MAX_CONCURRENT_DELEGATIONS,
  DELEGATION_HEALTH_TIMEOUT_MS,
  DELEGATION_MAX_RETRIES,
  DELEGATION_RETRY_BASE_MS,
} from '../types';
import {
  getGovernanceOverrides,
  getOverriddenSandboxLevel,
  getOverriddenMaxIterations,
} from '../routes/autotuneAdmin';

const GATEWAY_URL = process.env.GATEWAY_URL || 'http://gateway-service:3004';
const AGENT_SERVICE_URL = process.env.AGENT_SERVICE_URL || 'http://localhost:3018';
const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';
const DISCOVERY_CACHE_TTL = 60; // 60s cache for agent discovery
const MARKETPLACE_CACHE_TTL = 30; // 30s cache — shorter for marketplace (pricing changes)

export class DelegationService {
  private agent: DATFrameworkAgent;
  private taskManager: TaskManager;
  private trustGate?: TrustGate;
  private micropaymentService: any = null;

  constructor(taskManager: TaskManager, trustGate?: TrustGate) {
    this.agent = DATFrameworkAgent.getInstance();
    this.taskManager = taskManager;
    this.trustGate = trustGate;
  }

  /**
   * Wire MicropaymentService reference (set by index.ts).
   * Used for settlement/refund after delegation completes.
   */
  setMicropaymentService(service: any): void {
    this.micropaymentService = service;
  }

  // ==========================================================================
  // Cross-Service Hardening (Phase 4B)
  // ==========================================================================

  /**
   * Health check for a target agent endpoint before delegation.
   * Returns true if the agent is reachable and healthy.
   */
  private async checkAgentHealth(endpoint: string): Promise<boolean> {
    try {
      const res = await fetch(`${endpoint}/health`, {
        signal: AbortSignal.timeout(DELEGATION_HEALTH_TIMEOUT_MS),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Fetch with exponential backoff retry.
   * Used for external delegation calls that may fail due to transient network issues.
   */
  private async fetchWithRetry(
    url: string,
    options: RequestInit,
    maxRetries: number = DELEGATION_MAX_RETRIES,
  ): Promise<Response> {
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fetch(url, options);
      } catch (error: any) {
        lastError = error;
        if (attempt < maxRetries) {
          const delay = DELEGATION_RETRY_BASE_MS * Math.pow(2, attempt); // 1s, 2s, 4s
          logger.warn(`Delegation fetch failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms`, {
            url: url.replace(/\?.*/, ''), // Strip query params for logging
            error: error.message,
          });
          await new Promise(r => setTimeout(r, delay));
        }
      }
    }
    throw lastError || new Error('All retry attempts failed');
  }

  // ==========================================================================
  // Trust Attenuation
  // ==========================================================================

  /**
   * Compute effective trust for a delegation.
   * Gated model: delegatee must have trust >= 50.
   * Formula: delegatorTrust * (0.5 + 0.5 * (delegateeTrust - 50) / 50)
   *
   * At delegateeTrust 50:  effective = delegatorTrust * 0.5
   * At delegateeTrust 75:  effective = delegatorTrust * 0.75
   * At delegateeTrust 100: effective = delegatorTrust * 1.0
   */
  computeEffectiveTrust(delegatorTrust: number, delegateeTrust: number, minTrust?: number): number {
    const effectiveMin = minTrust ?? MIN_DELEGATEE_TRUST;
    if (delegateeTrust < effectiveMin) return 0;
    const factor = 0.5 + 0.5 * (delegateeTrust - 50) / 50;
    return Math.round(delegatorTrust * factor * 100) / 100;
  }

  // ==========================================================================
  // Agent Discovery
  // ==========================================================================

  /**
   * Discover agents on the DAT network that can accept delegated tasks.
   * Uses gateway A2A discovery endpoint with Redis caching.
   */
  async discoverAgents(capability?: string): Promise<DelegationAgentCard[]> {
    const cacheKey = `dat:agent:discovery:${capability || 'all'}`;

    // Check cache
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached) as DelegationAgentCard[];
      }
    } catch { /* cache miss, proceed to fetch */ }

    // Fetch governance overrides for autotune-driven thresholds
    const govOverrides = await getGovernanceOverrides();
    const effectiveMinTrust = govOverrides.minDelegateeTrust ?? MIN_DELEGATEE_TRUST;
    const effectiveMaxDepth = govOverrides.maxDelegationDepth ?? MAX_DELEGATION_DEPTH;

    try {
      const url = new URL(`${GATEWAY_URL}/gateway/a2a/v1/agents`);
      if (capability) url.searchParams.set('capability', capability);

      const discoveryHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DAT-Agent-DID': this.agent.getDID(),
      };
      const discoverySigned = await didResolver.signRequest({ action: 'discover_agents', capability });
      if (discoverySigned) {
        discoveryHeaders['X-DAT-Signature'] = discoverySigned.signature;
        discoveryHeaders['X-DAT-Timestamp'] = String(discoverySigned.timestamp);
        discoveryHeaders['X-DAT-Nonce'] = discoverySigned.nonce;
      }

      const res = await fetch(url.toString(), {
        headers: discoveryHeaders,
        signal: AbortSignal.timeout(5000),
      });

      const data = await res.json() as any;

      if (!data.success || !data.data?.agents) {
        logger.warn('Agent discovery returned no results');
        return [];
      }

      // Map and filter agents (uses autotune-overridden thresholds)
      const agents: DelegationAgentCard[] = data.data.agents
        .filter((a: any) => a.trustScore >= effectiveMinTrust && a.verified)
        .map((a: any) => ({
          did: a.did,
          name: a.name || 'Unknown Agent',
          description: a.description || '',
          capabilities: a.capabilities?.actions?.map((act: any) => act.name) || [],
          enabledServers: a.capabilities?.dataAccess || [],
          trustScore: a.trustScore,
          sandboxLevel: getOverriddenSandboxLevel(a.trustScore, govOverrides),
          acceptsDelegation: true,
          maxDelegationDepth: effectiveMaxDepth,
          organizationDid: a.organizationDid,
        }))
        .sort((a: DelegationAgentCard, b: DelegationAgentCard) => b.trustScore - a.trustScore);

      // Cache results
      try {
        await redis.set(cacheKey, JSON.stringify(agents), 'EX', DISCOVERY_CACHE_TTL);
      } catch { /* non-critical */ }

      return agents;
    } catch (error: any) {
      logger.error('Agent discovery failed', { error: error.message });

      // Fallback: return self as a delegatable agent (same-service delegation)
      const selfTrust = await this.agent.getCachedTrustScore();
      if (selfTrust >= effectiveMinTrust) {
        return [{
          did: this.agent.getDID(),
          name: 'DAT Agent (Self)',
          description: 'This agent instance — same-service delegation',
          capabilities: ['general', 'filesystem', 'shell', 'web', 'http'],
          enabledServers: ['filesystem', 'shell', 'web', 'http'],
          trustScore: selfTrust,
          sandboxLevel: getOverriddenSandboxLevel(selfTrust, govOverrides),
          acceptsDelegation: true,
          maxDelegationDepth: effectiveMaxDepth,
        }];
      }

      return [];
    }
  }

  // ==========================================================================
  // Delegate Task
  // ==========================================================================

  /**
   * Delegate a sub-task to another agent.
   * Creates DelegationRecord, sends task via A2A, polls for result.
   */
  async delegateTask(
    request: DelegationRequest,
    taskContext: TaskContext,
  ): Promise<DelegationResult> {
    const startTime = Date.now();
    const delegationId = uuidv4();
    const chainId = taskContext.taskChainId || uuidv4();
    const newDepth = taskContext.delegationDepth + 1;

    // Fetch governance overrides for autotune-driven thresholds
    const govOverrides = await getGovernanceOverrides();
    const effectiveMaxDepth = govOverrides.maxDelegationDepth ?? MAX_DELEGATION_DEPTH;
    const effectiveMinTrust = govOverrides.minDelegateeTrust ?? MIN_DELEGATEE_TRUST;

    // Validate depth
    if (newDepth > effectiveMaxDepth) {
      return {
        delegationId,
        status: 'rejected',
        error: `Maximum delegation depth (${effectiveMaxDepth}) exceeded. Current depth: ${taskContext.delegationDepth}`,
        delegateeTrustScore: 0,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Get delegator trust
    const delegatorTrust = await this.agent.getCachedTrustScore();

    // Validate delegator sandbox level (must be at least ADAPTIVE)
    if (getOverriddenSandboxLevel(delegatorTrust, govOverrides) === 'STRICT') {
      return {
        delegationId,
        status: 'rejected',
        error: 'Insufficient trust level to delegate. Requires ADAPTIVE or higher sandbox level.',
        delegateeTrustScore: 0,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Look up target agent trust score
    let delegateeTrust = 0;
    // Fleet agents share the same process — treat same-org agents as self-delegation.
    // This avoids the external A2A gateway path which can fail due to endpoint resolution issues.
    const selfOrgDid = process.env.DAT_ORG_DID;
    const isSelfDid = request.targetDid === this.agent.getDID();
    let isSameOrgFleet = false;

    if (!isSelfDid && selfOrgDid) {
      const agents = await this.discoverAgents();
      const target = agents.find(a => a.did === request.targetDid);
      if (target && target.organizationDid === selfOrgDid) {
        isSameOrgFleet = true;
        delegateeTrust = target.trustScore;
      } else if (!target) {
        return {
          delegationId,
          status: 'rejected',
          error: `Target agent ${request.targetDid} not found or not eligible for delegation (trust < ${effectiveMinTrust})`,
          delegateeTrustScore: 0,
          effectiveTrust: 0,
          stepsUsed: 0,
          durationMs: Date.now() - startTime,
        };
      } else {
        delegateeTrust = target.trustScore;
      }
    } else if (isSelfDid) {
      delegateeTrust = delegatorTrust;
    } else {
      // No org DID, look up target
      const agents = await this.discoverAgents();
      const target = agents.find(a => a.did === request.targetDid);
      if (!target) {
        return {
          delegationId,
          status: 'rejected',
          error: `Target agent ${request.targetDid} not found or not eligible for delegation (trust < ${effectiveMinTrust})`,
          delegateeTrustScore: 0,
          effectiveTrust: 0,
          stepsUsed: 0,
          durationMs: Date.now() - startTime,
        };
      }
      delegateeTrust = target.trustScore;
    }

    const isSelfDelegation = isSelfDid || isSameOrgFleet;

    // Compute effective trust (uses autotune-overridden min trust threshold)
    const effectiveTrust = this.computeEffectiveTrust(delegatorTrust, delegateeTrust, effectiveMinTrust);
    if (effectiveTrust <= 0) {
      return {
        delegationId,
        status: 'rejected',
        error: `Trust attenuation rejected delegation: delegatee trust (${delegateeTrust}) below minimum (${effectiveMinTrust})`,
        delegateeTrustScore: delegateeTrust,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Create DelegationRecord
    await prisma.delegationRecord.create({
      data: {
        id: delegationId,
        parentTaskId: taskContext.taskId,
        delegatorDid: this.agent.getDID(),
        delegateeDid: request.targetDid,
        goal: request.goal,
        delegatorTrust: delegatorTrust,
        delegateeTrust: delegateeTrust,
        effectiveTrust: effectiveTrust,
        status: 'pending',
        delegationDepth: newDepth,
        taskChainId: chainId,
      },
    });

    logger.info('Delegation initiated', {
      delegationId,
      targetDid: request.targetDid,
      delegatorTrust,
      delegateeTrust,
      effectiveTrust,
      depth: newDepth,
      isSameOrgFleet,
    });

    // Send task to target agent
    let childTaskId: string | null = null;

    try {
      if (isSelfDelegation) {
        // Same-service delegation (self or fleet): create child task directly
        const result = await this.acceptDelegation(
          this.agent.getDID(),
          request.goal,
          effectiveTrust,
          newDepth,
          chainId,
          taskContext.taskId,
          taskContext.createdBy,
          undefined,
          request.targetDid,
        );
        childTaskId = result.taskId;
      } else {
        // External delegation via A2A — with signed headers
        const delegationBody = {
          targetAgent: request.targetDid,
          task: {
            type: 'delegation',
            goal: request.goal,
            context: request.context,
            effectiveTrust,
            delegationDepth: newDepth,
            taskChainId: chainId,
            parentTaskId: taskContext.taskId,
          },
          context: {
            delegatorDid: this.agent.getDID(),
            delegatorTrust,
            effectiveTrust,
          },
        };

        const a2aHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-DAT-Agent-DID': this.agent.getDID(),
        };
        const a2aSigned = await didResolver.signRequest(delegationBody);
        if (a2aSigned) {
          a2aHeaders['X-DAT-Signature'] = a2aSigned.signature;
          a2aHeaders['X-DAT-Timestamp'] = String(a2aSigned.timestamp);
          a2aHeaders['X-DAT-Nonce'] = a2aSigned.nonce;
        }

        const res = await this.fetchWithRetry(`${GATEWAY_URL}/gateway/a2a/v1/tasks`, {
          method: 'POST',
          headers: a2aHeaders,
          body: JSON.stringify(delegationBody),
          signal: AbortSignal.timeout(10000),
        });

        const data = await res.json() as any;
        if (data.success && data.data?.taskId) {
          childTaskId = data.data.taskId;
        } else {
          throw new Error(data.error?.message || 'Failed to initiate delegation with target agent');
        }
      }
    } catch (error: any) {
      // Update delegation record
      await prisma.delegationRecord.update({
        where: { id: delegationId },
        data: { status: 'failed', error: error.message, completedAt: new Date() },
      });

      return {
        delegationId,
        status: 'failed',
        error: `Delegation delivery failed: ${error.message}`,
        delegateeTrustScore: delegateeTrust,
        effectiveTrust,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Update delegation record with child task ID
    await prisma.delegationRecord.update({
      where: { id: delegationId },
      data: { childTaskId, status: 'accepted' },
    });

    // Poll for result
    const timeout = request.timeout || DELEGATION_TIMEOUT_MS;
    const result = await this.pollDelegationResult(
      delegationId,
      childTaskId!,
      isSelfDelegation,
      request.targetDid,
      timeout,
    );

    const durationMs = Date.now() - startTime;

    // Update delegation record with final status
    await prisma.delegationRecord.update({
      where: { id: delegationId },
      data: {
        status: result.status,
        result: result.result,
        error: result.error,
        completedAt: new Date(),
      },
    });

    // Emit trust propagation signals for delegation outcome (Phase 4B).
    // Anti-gaming: skip for self-delegation and fleet-internal delegation
    // (fleet orchestrator→specialist is auto-approved, shouldn't also earn trust signals).
    const isFleetInternal = isSameOrgFleet && process.env.AGENT_ROLE === 'orchestrator';
    if (this.trustGate && !isSelfDid && !isFleetInternal && (result.status === 'completed' || result.status === 'failed')) {
      const delegationSuccess = result.status === 'completed';
      this.trustGate.reportDelegationOutcome(
        taskContext.taskId,
        this.agent.getDID(),
        request.targetDid,
        delegationSuccess,
        effectiveTrust,
        durationMs,
        result.stepsUsed,
      ).catch((err: any) => {
        logger.warn('Failed to report delegation trust signal', { error: err.message });
      });
    }

    return {
      ...result,
      delegationId,
      delegateeTrustScore: delegateeTrust,
      effectiveTrust,
      durationMs,
    };
  }

  // ==========================================================================
  // Accept Delegation
  // ==========================================================================

  /**
   * Accept an incoming delegated task.
   * Creates a child task and queues it for the orchestrator.
   */
  async acceptDelegation(
    fromDid: string,
    goal: string,
    effectiveTrust: number,
    depth: number,
    chainId: string,
    parentTaskId: string,
    createdBy: string,
    organizationDid?: string,
    delegateeDid?: string,
  ): Promise<{ taskId: string }> {
    // Fetch governance overrides for autotune-driven thresholds
    const govOverrides = await getGovernanceOverrides();
    const effectiveMinTrust = govOverrides.minDelegateeTrust ?? MIN_DELEGATEE_TRUST;
    const effectiveMaxDepth = govOverrides.maxDelegationDepth ?? MAX_DELEGATION_DEPTH;

    // Validate own trust
    const ownTrust = await this.agent.getCachedTrustScore();
    if (ownTrust < effectiveMinTrust) {
      throw new Error(`Cannot accept delegation: own trust (${ownTrust}) below minimum (${effectiveMinTrust})`);
    }

    // Validate depth
    if (depth > effectiveMaxDepth) {
      throw new Error(`Cannot accept delegation: depth (${depth}) exceeds maximum (${effectiveMaxDepth})`);
    }

    // Verify effectiveTrust against computed value (prevent trust inflation attacks)
    // Only verify when delegator is a different agent (not self-delegation)
    if (fromDid !== this.agent.getDID()) {
      try {
        // Look up delegator's trust from reputation service
        const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';
        const repRes = await fetch(`${REPUTATION_URL}/api/v1/reputation/${fromDid}`, {
          signal: AbortSignal.timeout(3000),
        });
        if (repRes.ok) {
          const repData = await repRes.json() as any;
          const delegatorTrust = Number(repData.trustScore ?? repData.data?.trustScore ?? 0);
          const expectedEffectiveTrust = this.computeEffectiveTrust(delegatorTrust, ownTrust);
          const trustDelta = Math.abs(effectiveTrust - expectedEffectiveTrust);
          if (trustDelta > 2) {
            logger.warn('Delegation trust inflation detected', {
              fromDid,
              claimedEffectiveTrust: effectiveTrust,
              expectedEffectiveTrust,
              delta: trustDelta,
            });
            throw new Error(`Delegation rejected: claimed effectiveTrust (${effectiveTrust}) differs from computed value (${expectedEffectiveTrust}) by ${trustDelta.toFixed(1)} points`);
          }
        }
      } catch (error: any) {
        // If error is our own trust inflation rejection, re-throw
        if (error.message?.includes('Delegation rejected:')) throw error;
        // Otherwise best-effort — don't block delegation if reputation service is down
        logger.warn('Trust verification for delegation failed (best effort)', { fromDid, error: error.message });
      }
    }

    // Determine sandbox level based on effective trust (uses autotune overrides)
    const sandboxLevel = getOverriddenSandboxLevel(effectiveTrust, govOverrides);
    const maxIterations = getOverriddenMaxIterations(sandboxLevel, govOverrides);
    const id = uuidv4();

    // Create child task in database
    await prisma.agentTask.create({
      data: {
        id,
        goal: `[Delegated from ${fromDid}] ${goal}`,
        status: 'pending',
        sandboxLevel,
        trustScoreAtStart: effectiveTrust,
        maxIterations,
        currentIteration: 0,
        createdBy,
        parentTaskId,
        delegatorDid: fromDid,
        delegationDepth: depth,
        taskChainId: chainId,
        metadata: {
          isDelegation: true,
          delegatorDid: fromDid,
          delegateeDid: delegateeDid || undefined,
          effectiveTrust,
          delegationDepth: depth,
          taskChainId: chainId,
          organizationDid,
        },
      },
    });

    // Queue for orchestrator
    const task = {
      id,
      goal: `[Delegated from ${fromDid}] ${goal}`,
      status: 'pending',
      sandboxLevel,
      trustScoreAtStart: effectiveTrust,
      maxIterations,
      currentIteration: 0,
      steps: [],
      createdBy,
      approvals: [],
      metadata: {
        isDelegation: true,
        delegatorDid: fromDid,
        delegateeDid: delegateeDid || undefined,
        effectiveTrust,
        delegationDepth: depth,
        taskChainId: chainId,
        organizationDid,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      await redis.set(`dat:agent:task:${id}`, JSON.stringify(task), 'EX', 86400);
      await this.taskManager.pushToQueue(id);
    } catch (redisErr: any) {
      logger.error(`Redis error queuing delegated task ${id}`, { error: redisErr.message });
    }

    logger.info('Delegation accepted', { taskId: id, fromDid, effectiveTrust, depth });
    return { taskId: id };
  }

  // ==========================================================================
  // Poll for Delegation Result
  // ==========================================================================

  /**
   * Poll a delegated task until it completes or times out.
   */
  private async pollDelegationResult(
    delegationId: string,
    childTaskId: string,
    isSelfDelegation: boolean,
    targetDid: string,
    timeout: number,
  ): Promise<Omit<DelegationResult, 'delegationId' | 'delegateeTrustScore' | 'effectiveTrust' | 'durationMs'>> {
    const deadline = Date.now() + timeout;

    while (Date.now() < deadline) {
      try {
        let status: string;
        let result: string | undefined;
        let error: string | undefined;
        let stepsUsed = 0;

        if (isSelfDelegation) {
          // Read directly from database
          const task = await this.taskManager.getTask(childTaskId);
          if (!task) {
            return { status: 'failed', error: 'Delegated task not found', stepsUsed: 0 };
          }

          status = task.status;
          result = task.result;
          error = task.error;
          stepsUsed = task.currentIteration;
        } else {
          // Poll external agent via A2A — with signed headers
          const pollHeaders: Record<string, string> = {
            'X-DAT-Agent-DID': this.agent.getDID(),
          };
          const pollSigned = await didResolver.signRequest({ action: 'poll_delegation', childTaskId, targetDid });
          if (pollSigned) {
            pollHeaders['X-DAT-Signature'] = pollSigned.signature;
            pollHeaders['X-DAT-Timestamp'] = String(pollSigned.timestamp);
            pollHeaders['X-DAT-Nonce'] = pollSigned.nonce;
          }

          const res = await this.fetchWithRetry(
            `${GATEWAY_URL}/gateway/a2a/v1/tasks/${childTaskId}/status?targetDid=${encodeURIComponent(targetDid)}`,
            { headers: pollHeaders, signal: AbortSignal.timeout(5000) },
            1, // fewer retries for polling — already in a loop
          );

          const data = await res.json() as any;
          status = data.data?.status || 'pending';
          result = data.data?.result;
          error = data.data?.error;
          stepsUsed = data.data?.stepsUsed || 0;
        }

        // Check terminal states
        if (status === 'completed') {
          return { status: 'completed', result, stepsUsed };
        }
        if (status === 'failed') {
          return { status: 'failed', error: error || 'Delegated task failed', stepsUsed };
        }
        if (status === 'cancelled') {
          return { status: 'failed', error: 'Delegated task was cancelled', stepsUsed };
        }

        // Update delegation record status
        if (status === 'running') {
          await prisma.delegationRecord.update({
            where: { id: delegationId },
            data: { status: 'running' },
          }).catch(() => { /* non-critical */ });
        }
      } catch (pollErr: any) {
        logger.warn('Delegation poll error', { delegationId, childTaskId, error: pollErr.message });
      }

      // Wait before next poll
      await new Promise(resolve => setTimeout(resolve, DELEGATION_POLL_INTERVAL_MS));
    }

    // Timeout
    return { status: 'timed_out', error: `Delegation timed out after ${timeout}ms`, stepsUsed: 0 };
  }

  // ==========================================================================
  // Phase 4B: Non-blocking Parallel Delegation
  // ==========================================================================

  /**
   * Delegate a sub-task asynchronously (non-blocking).
   * Returns immediately with delegationId after the child task is accepted.
   * A background poller updates the DelegationRecord when the child completes.
   */
  async delegateTaskAsync(
    request: DelegationRequest,
    taskContext: TaskContext,
  ): Promise<DelegationResult> {
    const startTime = Date.now();
    const delegationId = uuidv4();
    const chainId = taskContext.taskChainId || uuidv4();
    const newDepth = taskContext.delegationDepth + 1;

    // Fetch governance overrides for autotune-driven thresholds
    const govOverrides = await getGovernanceOverrides();
    const effectiveMaxDepth = govOverrides.maxDelegationDepth ?? MAX_DELEGATION_DEPTH;
    const effectiveMaxConcurrent = govOverrides.maxConcurrentDelegations ?? MAX_CONCURRENT_DELEGATIONS;
    const effectiveMinTrust = govOverrides.minDelegateeTrust ?? MIN_DELEGATEE_TRUST;

    // Validate depth
    if (newDepth > effectiveMaxDepth) {
      return {
        delegationId,
        status: 'rejected',
        error: `Maximum delegation depth (${effectiveMaxDepth}) exceeded. Current depth: ${taskContext.delegationDepth}`,
        delegateeTrustScore: 0,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Check concurrent delegation limit
    const pendingCount = await prisma.delegationRecord.count({
      where: {
        parentTaskId: taskContext.taskId,
        status: { in: ['pending', 'accepted', 'running'] },
      },
    });
    if (pendingCount >= effectiveMaxConcurrent) {
      return {
        delegationId,
        status: 'rejected',
        error: `Maximum concurrent delegations (${effectiveMaxConcurrent}) reached for this task. Wait for existing delegations to complete or use check_delegation to collect results.`,
        delegateeTrustScore: 0,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Get delegator trust
    const delegatorTrust = await this.agent.getCachedTrustScore();

    // Validate delegator sandbox level (must be at least ADAPTIVE, uses autotune overrides)
    if (getOverriddenSandboxLevel(delegatorTrust, govOverrides) === 'STRICT') {
      return {
        delegationId,
        status: 'rejected',
        error: 'Insufficient trust level to delegate. Requires ADAPTIVE or higher sandbox level.',
        delegateeTrustScore: 0,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Look up target agent trust score
    let delegateeTrust = 0;
    // Fleet agents share the same process — treat same-org agents as self-delegation.
    const selfOrgDid2 = process.env.DAT_ORG_DID;
    const isSelfDid2 = request.targetDid === this.agent.getDID();
    let isSameOrgFleet2 = false;

    if (!isSelfDid2 && selfOrgDid2) {
      const agents = await this.discoverAgents();
      const target = agents.find(a => a.did === request.targetDid);
      if (target && target.organizationDid === selfOrgDid2) {
        isSameOrgFleet2 = true;
        delegateeTrust = target.trustScore;
      } else if (!target) {
        return {
          delegationId,
          status: 'rejected',
          error: `Target agent ${request.targetDid} not found or not eligible for delegation (trust < ${effectiveMinTrust})`,
          delegateeTrustScore: 0,
          effectiveTrust: 0,
          stepsUsed: 0,
          durationMs: Date.now() - startTime,
        };
      } else {
        delegateeTrust = target.trustScore;
      }
    } else if (isSelfDid2) {
      delegateeTrust = delegatorTrust;
    } else {
      const agents = await this.discoverAgents();
      const target = agents.find(a => a.did === request.targetDid);
      if (!target) {
        return {
          delegationId,
          status: 'rejected',
          error: `Target agent ${request.targetDid} not found or not eligible for delegation (trust < ${effectiveMinTrust})`,
          delegateeTrustScore: 0,
          effectiveTrust: 0,
          stepsUsed: 0,
          durationMs: Date.now() - startTime,
        };
      }
      delegateeTrust = target.trustScore;
    }

    const isSelfDelegation = isSelfDid2 || isSameOrgFleet2;

    // Compute effective trust
    const effectiveTrust = this.computeEffectiveTrust(delegatorTrust, delegateeTrust, effectiveMinTrust);
    if (effectiveTrust <= 0) {
      return {
        delegationId,
        status: 'rejected',
        error: `Trust attenuation rejected delegation: delegatee trust (${delegateeTrust}) below minimum (${effectiveMinTrust})`,
        delegateeTrustScore: delegateeTrust,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Create DelegationRecord
    await prisma.delegationRecord.create({
      data: {
        id: delegationId,
        parentTaskId: taskContext.taskId,
        delegatorDid: this.agent.getDID(),
        delegateeDid: request.targetDid,
        goal: request.goal,
        delegatorTrust: delegatorTrust,
        delegateeTrust: delegateeTrust,
        effectiveTrust: effectiveTrust,
        status: 'pending',
        delegationDepth: newDepth,
        taskChainId: chainId,
      },
    });

    logger.info('Async delegation initiated', {
      delegationId,
      targetDid: request.targetDid,
      delegatorTrust,
      delegateeTrust,
      effectiveTrust,
      depth: newDepth,
      isSameOrgFleet: isSameOrgFleet2,
    });

    // Send task to target agent
    let childTaskId: string | null = null;

    try {
      if (isSelfDelegation) {
        const result = await this.acceptDelegation(
          this.agent.getDID(),
          request.goal,
          effectiveTrust,
          newDepth,
          chainId,
          taskContext.taskId,
          taskContext.createdBy,
          taskContext.organizationDid,
          request.targetDid,
        );
        childTaskId = result.taskId;
      } else {
        // External async delegation via A2A — with signed headers
        const asyncDelegationBody = {
          targetAgent: request.targetDid,
          task: {
            type: 'delegation',
            goal: request.goal,
            context: request.context,
            effectiveTrust,
            delegationDepth: newDepth,
            taskChainId: chainId,
            parentTaskId: taskContext.taskId,
          },
          context: {
            delegatorDid: this.agent.getDID(),
            delegatorTrust,
            effectiveTrust,
          },
        };

        const asyncA2aHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-DAT-Agent-DID': this.agent.getDID(),
        };
        const asyncSigned = await didResolver.signRequest(asyncDelegationBody);
        if (asyncSigned) {
          asyncA2aHeaders['X-DAT-Signature'] = asyncSigned.signature;
          asyncA2aHeaders['X-DAT-Timestamp'] = String(asyncSigned.timestamp);
          asyncA2aHeaders['X-DAT-Nonce'] = asyncSigned.nonce;
        }

        const res = await fetch(`${GATEWAY_URL}/gateway/a2a/v1/tasks`, {
          method: 'POST',
          headers: asyncA2aHeaders,
          body: JSON.stringify(asyncDelegationBody),
          signal: AbortSignal.timeout(10000),
        });

        const data = await res.json() as any;
        if (data.success && data.data?.taskId) {
          childTaskId = data.data.taskId;
        } else {
          throw new Error(data.error?.message || 'Failed to initiate delegation with target agent');
        }
      }
    } catch (error: any) {
      await prisma.delegationRecord.update({
        where: { id: delegationId },
        data: { status: 'failed', error: error.message, completedAt: new Date() },
      });

      return {
        delegationId,
        status: 'failed',
        error: `Delegation delivery failed: ${error.message}`,
        delegateeTrustScore: delegateeTrust,
        effectiveTrust,
        stepsUsed: 0,
        durationMs: Date.now() - startTime,
      };
    }

    // Update delegation record with child task ID
    await prisma.delegationRecord.update({
      where: { id: delegationId },
      data: { childTaskId, status: 'accepted' },
    });

    // Spawn background poller (fire-and-forget — does NOT block)
    const timeout = request.timeout || DELEGATION_TIMEOUT_MS;
    this.startBackgroundPoll(
      delegationId,
      childTaskId!,
      isSelfDelegation,
      request.targetDid,
      taskContext.taskId,
      timeout,
    );

    // Return immediately — parent agent continues
    return {
      delegationId,
      status: 'accepted',
      childTaskId: childTaskId!,
      delegateeTrustScore: delegateeTrust,
      effectiveTrust,
      stepsUsed: 0,
      durationMs: Date.now() - startTime,
    };
  }

  /**
   * Spawn a background poller for a delegated task.
   * Runs fire-and-forget — updates DelegationRecord and publishes SSE events on completion.
   */
  private startBackgroundPoll(
    delegationId: string,
    childTaskId: string,
    isSelfDelegation: boolean,
    targetDid: string,
    parentTaskId: string,
    timeout: number,
  ): void {
    this.pollDelegationResult(delegationId, childTaskId, isSelfDelegation, targetDid, timeout)
      .then(async (result) => {
        // Update delegation record with final status
        await prisma.delegationRecord.update({
          where: { id: delegationId },
          data: {
            status: result.status,
            result: result.result,
            error: result.error,
            completedAt: new Date(),
          },
        });

        // --- Phase 3C: Micropayment settlement/refund ---
        // Check for held transaction by delegationId rather than isSelfDelegation flag,
        // because the negotiation path (shouldSkipPayment) uses different exemption logic
        // than the delegation path (isSameOrgFleet). A held transaction means payment
        // was intentionally created — always settle/refund it regardless of fleet status.
        if (this.micropaymentService) {
          try {
            const heldTx = await this.micropaymentService.getTransactionByDelegation(delegationId);
            if (heldTx && heldTx.status === 'held') {
              if (result.status === 'completed') {
                await this.micropaymentService.settleFunds(delegationId);
                logger.info('Micropayment settled', { delegationId });
              } else if (result.status === 'failed' || result.status === 'timed_out') {
                await this.micropaymentService.refundFunds(
                  delegationId,
                  result.error || `Delegation ${result.status}`,
                );
                logger.info('Micropayment refunded', { delegationId, reason: result.status });
              }
            }
          } catch (payErr: any) {
            logger.warn('Micropayment settlement/refund failed (non-fatal)', {
              delegationId, error: payErr.message,
            });
          }
        }

        // Publish completion event to parent task's SSE stream
        try {
          await redis.publish(`dat:agent:stream:${parentTaskId}`, JSON.stringify({
            type: 'delegation_result',
            delegationId,
            status: result.status,
            result: result.result?.slice(0, 4000),
            stepsUsed: result.stepsUsed,
            timestamp: new Date().toISOString(),
          }));
        } catch { /* non-critical */ }

        logger.info(`Background delegation completed: ${delegationId}`, {
          status: result.status,
          parentTaskId,
        });
      })
      .catch(async (error) => {
        await prisma.delegationRecord.update({
          where: { id: delegationId },
          data: { status: 'failed', error: error.message, completedAt: new Date() },
        }).catch(() => { /* non-critical */ });

        // Refund on unexpected error
        if (this.micropaymentService) {
          this.micropaymentService.refundFunds(delegationId, error.message).catch(() => {});
        }

        logger.error(`Background delegation error: ${delegationId}`, { error: error.message });
      });
  }

  /**
   * Check the current status of a delegation.
   * Reads from DelegationRecord and optionally checks child task status directly.
   */
  async checkDelegationStatus(delegationId: string): Promise<DelegationResult> {
    const record = await prisma.delegationRecord.findUnique({
      where: { id: delegationId },
    });

    if (!record) {
      return {
        delegationId,
        status: 'failed',
        error: 'Delegation not found',
        delegateeTrustScore: 0,
        effectiveTrust: 0,
        stepsUsed: 0,
        durationMs: 0,
      };
    }

    // If still in-progress, check child task status directly for freshest data
    if (record.status === 'accepted' || record.status === 'running') {
      if (record.childTaskId) {
        try {
          const task = await this.taskManager.getTask(record.childTaskId);
          if (task) {
            if (task.status === 'completed') {
              // Update delegation record to completed
              await prisma.delegationRecord.update({
                where: { id: delegationId },
                data: { status: 'completed', result: task.result, completedAt: new Date() },
              });
              return {
                delegationId,
                status: 'completed',
                result: task.result || undefined,
                childTaskId: record.childTaskId,
                delegateeTrustScore: Number(record.delegateeTrust),
                effectiveTrust: Number(record.effectiveTrust),
                stepsUsed: task.currentIteration,
                durationMs: Date.now() - record.createdAt.getTime(),
              };
            }
            if (task.status === 'failed') {
              await prisma.delegationRecord.update({
                where: { id: delegationId },
                data: { status: 'failed', error: task.error, completedAt: new Date() },
              });
              return {
                delegationId,
                status: 'failed',
                error: task.error || 'Delegated task failed',
                childTaskId: record.childTaskId,
                delegateeTrustScore: Number(record.delegateeTrust),
                effectiveTrust: Number(record.effectiveTrust),
                stepsUsed: task.currentIteration,
                durationMs: Date.now() - record.createdAt.getTime(),
              };
            }
            if (task.status === 'cancelled') {
              await prisma.delegationRecord.update({
                where: { id: delegationId },
                data: { status: 'failed', error: 'Delegated task was cancelled', completedAt: new Date() },
              });
              return {
                delegationId,
                status: 'failed',
                error: 'Delegated task was cancelled',
                childTaskId: record.childTaskId,
                delegateeTrustScore: Number(record.delegateeTrust),
                effectiveTrust: Number(record.effectiveTrust),
                stepsUsed: task.currentIteration,
                durationMs: Date.now() - record.createdAt.getTime(),
              };
            }

            // Still running — return current progress
            return {
              delegationId,
              status: 'accepted',
              childTaskId: record.childTaskId,
              delegateeTrustScore: Number(record.delegateeTrust),
              effectiveTrust: Number(record.effectiveTrust),
              stepsUsed: task.currentIteration,
              durationMs: Date.now() - record.createdAt.getTime(),
            };
          }
        } catch { /* fall through to record-based response */ }
      }

      // No child task data available — return record status
      return {
        delegationId,
        status: record.status as DelegationResult['status'],
        childTaskId: record.childTaskId || undefined,
        delegateeTrustScore: Number(record.delegateeTrust),
        effectiveTrust: Number(record.effectiveTrust),
        stepsUsed: 0,
        durationMs: Date.now() - record.createdAt.getTime(),
      };
    }

    // Terminal state — return from record
    return {
      delegationId,
      status: record.status as DelegationResult['status'],
      result: record.result || undefined,
      error: record.error || undefined,
      childTaskId: record.childTaskId || undefined,
      delegateeTrustScore: Number(record.delegateeTrust),
      effectiveTrust: Number(record.effectiveTrust),
      stepsUsed: 0,
      durationMs: record.completedAt
        ? record.completedAt.getTime() - record.createdAt.getTime()
        : Date.now() - record.createdAt.getTime(),
    };
  }

  // ==========================================================================
  // Marketplace Discovery (Phase 3A)
  // ==========================================================================

  /**
   * Browse the agent marketplace with optional filters.
   * Calls gateway A2A marketplace endpoint which enriches with live trust scores.
   */
  async browseMarketplace(filters: {
    serviceType?: string;
    category?: string;
    maxPrice?: number;
    minTrust?: number;
  }): Promise<MarketplaceAgent[]> {
    // Build cache key from filters
    const filterKey = JSON.stringify(filters);
    const cacheKey = `dat:agent:marketplace:${Buffer.from(filterKey).toString('base64').slice(0, 40)}`;

    // Check cache
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached) as MarketplaceAgent[];
      }
    } catch { /* cache miss */ }

    try {
      const url = new URL(`${GATEWAY_URL}/gateway/a2a/v1/marketplace`);
      if (filters.serviceType) url.searchParams.set('service_type', filters.serviceType);
      if (filters.category) url.searchParams.set('category', filters.category);
      if (filters.maxPrice !== undefined) url.searchParams.set('max_price', String(filters.maxPrice));
      if (filters.minTrust !== undefined) url.searchParams.set('min_trust', String(filters.minTrust));

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DAT-Agent-DID': this.agent.getDID(),
      };
      const signed = await didResolver.signRequest({ action: 'browse_marketplace', ...filters });
      if (signed) {
        headers['X-DAT-Signature'] = signed.signature;
        headers['X-DAT-Timestamp'] = String(signed.timestamp);
        headers['X-DAT-Nonce'] = signed.nonce;
      }

      const res = await fetch(url.toString(), {
        headers,
        signal: AbortSignal.timeout(8000),
      });

      const data = await res.json() as any;

      if (!data.success || !data.data?.agents) {
        logger.warn('Marketplace browse returned no results');
        return [];
      }

      const agents: MarketplaceAgent[] = data.data.agents.map((a: any) => ({
        did: a.did || a.agentDid,
        name: a.displayName || a.name || 'Unknown',
        description: a.description || '',
        trustScore: a.trustScore || 0,
        sandboxLevel: a.sandboxLevel || getSandboxLevel(a.trustScore || 0),
        categories: a.categories || [],
        credentialTypes: a.credentialTypes || [],
        services: (a.services || []).map((s: any) => ({
          name: s.name,
          displayName: s.displayName || s.display_name,
          description: s.description || '',
          priceUsd: Number(s.priceUsd || s.price_usd || 0),
          pricingModel: s.pricingModel || s.pricing_model || 'per_task',
        })),
        availability: a.availability || undefined,
        slaTerms: a.slaTerms || undefined,
        totalTasks: a.totalTasks || 0,
        successRate: a.successRate !== undefined ? Number(a.successRate) : null,
        avgResponseMs: a.avgResponseMs !== undefined ? Number(a.avgResponseMs) : null,
      }));

      // Cache results
      try {
        await redis.set(cacheKey, JSON.stringify(agents), 'EX', MARKETPLACE_CACHE_TTL);
      } catch { /* non-critical */ }

      return agents;
    } catch (error: any) {
      logger.error('Marketplace browse failed', { error: error.message });
      return [];
    }
  }

  /**
   * Get detailed marketplace profile for a specific agent.
   */
  async getAgentMarketplaceProfile(agentDid: string): Promise<MarketplaceAgent | null> {
    const cacheKey = `dat:agent:marketplace:profile:${agentDid}`;

    // Check cache
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached) as MarketplaceAgent;
      }
    } catch { /* cache miss */ }

    try {
      const url = `${GATEWAY_URL}/gateway/a2a/v1/marketplace/${encodeURIComponent(agentDid)}`;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DAT-Agent-DID': this.agent.getDID(),
      };
      const signed = await didResolver.signRequest({ action: 'get_agent_profile', agentDid });
      if (signed) {
        headers['X-DAT-Signature'] = signed.signature;
        headers['X-DAT-Timestamp'] = String(signed.timestamp);
        headers['X-DAT-Nonce'] = signed.nonce;
      }

      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(5000),
      });

      if (res.status === 404) {
        return null;
      }

      const data = await res.json() as any;

      if (!data.success || !data.data) {
        return null;
      }

      // Gateway returns profile data directly at data.data (not data.data.profile)
      const p = data.data;
      const profile: MarketplaceAgent = {
        did: p.agentDid || agentDid,
        name: p.displayName || 'Unknown',
        description: p.description || '',
        trustScore: data.data.trustScore || p.trustScore || 0,
        sandboxLevel: getSandboxLevel(data.data.trustScore || p.trustScore || 0),
        categories: p.categories || [],
        credentialTypes: p.credentialTypes || [],
        services: (p.services || []).map((s: any) => ({
          name: s.name,
          displayName: s.displayName || s.display_name,
          description: s.description || '',
          priceUsd: Number(s.priceUsd || s.price_usd || 0),
          pricingModel: s.pricingModel || s.pricing_model || 'per_task',
        })),
        availability: p.availability || undefined,
        slaTerms: p.slaTerms || undefined,
        totalTasks: p.totalTasks || 0,
        successRate: p.successRate !== undefined ? Number(p.successRate) : null,
        avgResponseMs: p.avgResponseMs !== undefined ? Number(p.avgResponseMs) : null,
      };

      // Cache result
      try {
        await redis.set(cacheKey, JSON.stringify(profile), 'EX', 60);
      } catch { /* non-critical */ }

      return profile;
    } catch (error: any) {
      logger.error('Get agent marketplace profile failed', { error: error.message, agentDid });
      return null;
    }
  }

  /**
   * Register a service on the marketplace for this agent.
   * Creates/updates marketplace profile and adds the service.
   */
  async registerMarketplaceService(params: {
    serviceName: string;
    displayName: string;
    description: string;
    priceUsd: number;
    category: string;
  }): Promise<{ success: boolean; profileId?: string; error?: string }> {
    const agentDid = this.agent.getDID();

    try {
      // Step 1: Upsert marketplace profile
      const profileRes = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents/marketplace/profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cookie': `dat_api_key=${process.env.REPUTATION_ADMIN_SECRET || ''}`,
        },
        body: JSON.stringify({
          agentDid,
          displayName: this.agent.getAgentName?.() || 'DAT Agent',
          description: `Agent offering ${params.displayName} services`,
          categories: [params.category],
        }),
        signal: AbortSignal.timeout(5000),
      });

      const profileData = await profileRes.json() as any;
      if (!profileData.success) {
        return { success: false, error: profileData.error?.message || 'Failed to create marketplace profile' };
      }

      const profileId = profileData.data?.profile?.id;

      // Step 2: Add the service
      const serviceRes = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents/marketplace/profile/services`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cookie': `dat_api_key=${process.env.REPUTATION_ADMIN_SECRET || ''}`,
        },
        body: JSON.stringify({
          agentDid,
          serviceName: params.serviceName,
          displayName: params.displayName,
          description: params.description,
          priceUsd: params.priceUsd,
        }),
        signal: AbortSignal.timeout(5000),
      });

      const serviceData = await serviceRes.json() as any;
      if (!serviceData.success) {
        return { success: false, profileId, error: serviceData.error?.message || 'Failed to add service' };
      }

      // Invalidate marketplace caches
      try {
        const keys = await redis.keys('dat:agent:marketplace:*');
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } catch { /* non-critical */ }

      logger.info('Marketplace service registered', {
        agentDid,
        serviceName: params.serviceName,
        priceUsd: params.priceUsd,
        profileId,
      });

      return { success: true, profileId };
    } catch (error: any) {
      logger.error('Register marketplace service failed', { error: error.message });
      return { success: false, error: error.message };
    }
  }

  // ==========================================================================
  // Getters
  // ==========================================================================

  /**
   * Get delegation records for a task chain.
   */
  async getDelegationChain(taskChainId: string): Promise<any[]> {
    return prisma.delegationRecord.findMany({
      where: { taskChainId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Get delegation record by ID.
   */
  async getDelegation(delegationId: string): Promise<any | null> {
    return prisma.delegationRecord.findUnique({
      where: { id: delegationId },
    });
  }
}
