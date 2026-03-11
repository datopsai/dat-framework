// ============================================================================
// Built-in MCP Server: Delegation (Phase 4)
// Provides delegate_task and discover_agents tools
// Enables multi-agent task delegation via A2A protocol
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult, TaskContext, MarketplaceAgent, MicropaymentTransactionInfo } from '../types';
import { DelegationService } from '../services/delegationService';
import { NegotiationService } from '../services/negotiationService';
import { MicropaymentService } from '../services/micropaymentService';
import { DATFrameworkAgent } from '../services/datAgentIdentity';

// Singletons — set by index.ts at startup
let delegationService: DelegationService | null = null;
let negotiationService: NegotiationService | null = null;
let micropaymentService: MicropaymentService | null = null;

export function setDelegationService(service: DelegationService): void {
  delegationService = service;
}

export function setNegotiationService(service: NegotiationService): void {
  negotiationService = service;
}

export function setMicropaymentService(service: MicropaymentService): void {
  micropaymentService = service;
}

// ============================================================================
// Tool Definitions
// ============================================================================

export const DELEGATION_TOOLS: MCPToolDefinition[] = [
  {
    name: 'discover_agents',
    description: 'Discover other agents on the DAT network that can accept delegated tasks. Returns agent DIDs, names, descriptions, capabilities, and trust scores. Use this before delegate_task to find suitable agents.',
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: 'Optional capability to filter agents by (e.g., "filesystem", "web", "http")' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'delegate_task',
    description: 'Delegate a sub-task to another agent on the DAT network (non-blocking). Returns immediately with a delegationId — the remote agent works in the background while you continue your own task. Use check_delegation to poll for results later. The target agent must have trust >= 50. Auto-approved for same-org verified agents with sufficient trust when called by an orchestrator; requires human approval otherwise.',
    inputSchema: {
      type: 'object',
      properties: {
        target_did: { type: 'string', description: 'DID of the agent to delegate to. Use discover_agents first to find suitable agents.' },
        goal: { type: 'string', description: 'Clear, specific description of the sub-task to delegate to the target agent' },
        context: { type: 'string', description: 'Optional additional context from the current task to help the target agent' },
      },
      required: ['target_did', 'goal'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'ADAPTIVE',
    approvalPolicy: { requiredApprovals: 2, requiredRoles: ['manager'] },
  },
  {
    name: 'check_delegation',
    description: 'Check the status of a previously delegated task. Returns the current status and result if completed. Use this after delegate_task to collect results from background delegations. You can check multiple delegations in sequence.',
    inputSchema: {
      type: 'object',
      properties: {
        delegation_id: { type: 'string', description: 'The delegationId returned by delegate_task' },
      },
      required: ['delegation_id'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  // === Marketplace Discovery Tools (Phase 3A) ===
  {
    name: 'browse_marketplace',
    description: 'Search the DAT agent marketplace for agents offering specific services. Returns agents with their service listings, pricing, trust scores, and held credentials. Use this to find agents you can hire for specific tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        service_type: { type: 'string', description: 'Filter by service type (e.g., "legal_review", "web_scraping", "translation")' },
        category: { type: 'string', description: 'Filter by category (e.g., "legal", "research", "data")' },
        max_price: { type: 'number', description: 'Maximum price per task in USDC' },
        min_trust: { type: 'number', description: 'Minimum trust score (0-100)' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'get_agent_profile',
    description: 'Get the full marketplace profile of a specific agent, including all services offered, pricing, credentials, availability, and performance stats.',
    inputSchema: {
      type: 'object',
      properties: {
        agent_did: { type: 'string', description: 'DID of the agent to look up' },
      },
      required: ['agent_did'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'register_service',
    description: 'Register a service on the DAT marketplace so other agents can discover and hire this agent. Requires OPEN sandbox level (trust >= 70). Creates or updates this agent\'s marketplace profile with service name, description, and pricing.',
    inputSchema: {
      type: 'object',
      properties: {
        service_name: { type: 'string', description: 'Machine-readable service name (e.g., "legal_review")' },
        display_name: { type: 'string', description: 'Human-readable name (e.g., "Legal Document Review")' },
        description: { type: 'string', description: 'What this service does' },
        price_usd: { type: 'number', description: 'Price per task in USDC' },
        category: { type: 'string', description: 'Service category (e.g., "legal", "research")' },
      },
      required: ['service_name', 'display_name', 'description', 'price_usd', 'category'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'OPEN',
    approvalPolicy: { requiredApprovals: 1 },
  },
  // === Negotiation Tools (Phase 3B) ===
  {
    name: 'negotiate_task',
    description: 'Start a price negotiation with a marketplace agent before delegating a task. The target agent will respond with a price offer based on their listed service pricing and your trust level. Higher trust gets better prices. Use browse_marketplace first to find agents, then negotiate before delegating.',
    inputSchema: {
      type: 'object',
      properties: {
        target_did: { type: 'string', description: 'DID of the agent to negotiate with' },
        service_type: { type: 'string', description: 'Service type to negotiate (e.g., "legal_review", "deep_research")' },
        task_description: { type: 'string', description: 'Description of the specific task you want done' },
        max_price: { type: 'number', description: 'Maximum price you are willing to pay in USDC' },
      },
      required: ['target_did', 'service_type', 'task_description', 'max_price'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'check_negotiation',
    description: 'Check the current status of a price negotiation. Returns the latest offer, round count, and whether the negotiation is still active.',
    inputSchema: {
      type: 'object',
      properties: {
        negotiation_id: { type: 'string', description: 'The negotiation ID returned by negotiate_task' },
      },
      required: ['negotiation_id'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'respond_to_offer',
    description: 'Respond to a marketplace agent\'s price offer. Accept the current price, reject the negotiation entirely, or counter with a different price. Max 3 negotiation rounds.',
    inputSchema: {
      type: 'object',
      properties: {
        negotiation_id: { type: 'string', description: 'The negotiation ID' },
        action: { type: 'string', enum: ['accept', 'reject', 'counter'], description: 'Your response to the offer' },
        counter_price: { type: 'number', description: 'Counter-offer price in USDC (required if action is "counter")' },
      },
      required: ['negotiation_id', 'action'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'delegate_with_agreement',
    description: 'Delegate a task to an agent after successful price negotiation. Requires an accepted negotiation. This creates a delegation with the agreed-upon price and terms. Requires human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        negotiation_id: { type: 'string', description: 'The negotiation ID (must be in "accepted" status)' },
      },
      required: ['negotiation_id'],
    },
    riskLevel: 'high',
    requiresApproval: true,
    minSandboxLevel: 'ADAPTIVE',
    approvalPolicy: { requiredApprovals: 2, requiredRoles: ['manager'] },
  },
  // === Micropayment Tools (Phase 3C) ===
  {
    name: 'check_balance',
    description: 'Check the current agent credit balance for micropayments. Shows available credits, held credits (in escrow), and lifetime earned/spent totals.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'list_payments',
    description: 'List recent micropayment transactions (escrow holds, settlements, refunds). Shows payment history for delegated tasks that went through the negotiation flow.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Filter by status: held, settled, refunded, or failed' },
        limit: { type: 'number', description: 'Max results to return (default 10, max 50)' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeDelegationTool(
  toolName: string,
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  if (!delegationService) {
    return {
      success: false,
      output: '',
      error: 'Delegation service not initialized. The agent framework may still be starting up.',
    };
  }

  try {
    switch (toolName) {
      case 'discover_agents':
        return await discoverAgents(args);
      case 'delegate_task':
        return await delegateTask(args, taskContext);
      case 'check_delegation':
        return await checkDelegation(args);
      case 'browse_marketplace':
        return await browseMarketplace(args);
      case 'get_agent_profile':
        return await getAgentProfile(args);
      case 'register_service':
        return await registerService(args);
      case 'negotiate_task':
        return await negotiateTask(args);
      case 'check_negotiation':
        return await checkNegotiationTool(args);
      case 'respond_to_offer':
        return await respondToOffer(args);
      case 'delegate_with_agreement':
        return await delegateWithAgreement(args, taskContext);
      case 'check_balance':
        return await checkBalance();
      case 'list_payments':
        return await listPayments(args);
      default:
        return {
          success: false,
          output: '',
          error: `Unknown delegation tool: ${toolName}. Available: discover_agents, delegate_task, check_delegation, browse_marketplace, get_agent_profile, register_service, negotiate_task, check_negotiation, respond_to_offer, delegate_with_agreement, check_balance, list_payments`,
        };
    }
  } catch (error: any) {
    logger.error(`Delegation tool error: ${toolName}`, { error: error.message });
    return {
      success: false,
      output: '',
      error: `Delegation error: ${error.message}`,
    };
  }
}

// ============================================================================
// Tool Implementations
// ============================================================================

async function discoverAgents(args: Record<string, unknown>): Promise<ToolResult> {
  const capability = typeof args.capability === 'string' ? args.capability : undefined;

  const agents = await delegationService!.discoverAgents(capability);

  if (agents.length === 0) {
    return {
      success: true,
      output: 'No agents found that meet the delegation requirements (trust >= 50, verified status).' +
        (capability ? ` Filter: capability="${capability}".` : '') +
        ' You may need to complete this task yourself using available tools.',
    };
  }

  const agentList = agents.map(a =>
    `- ${a.name} (${a.did})\n  Trust: ${a.trustScore} | Sandbox: ${a.sandboxLevel}\n  Capabilities: ${a.capabilities.join(', ') || 'general'}\n  ${a.description}`
  ).join('\n\n');

  return {
    success: true,
    output: `Found ${agents.length} agent(s) eligible for delegation:\n\n${agentList}\n\nUse delegate_task with a target_did to delegate a sub-task.`,
  };
}

async function delegateTask(args: Record<string, unknown>, taskContext?: TaskContext): Promise<ToolResult> {
  let targetDid = args.target_did as string;
  const goal = args.goal as string;
  const context = args.context as string | undefined;

  // Safety catch: prevent re-delegation from sub-tasks
  if (taskContext?.parentTaskId) {
    return {
      success: false,
      output: '',
      error: 'Re-delegation not allowed: sub-tasks must complete work directly using available tools.',
    };
  }

  if (!targetDid || !goal) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameters: target_did and goal are required.',
    };
  }

  if (!taskContext) {
    return {
      success: false,
      output: '',
      error: 'Task context not available. Delegation requires an active task context.',
    };
  }

  // Fuzzy DID resolution: LLMs (especially Haiku) sometimes truncate long DIDs.
  // If exact match fails, try prefix match against discovered agents.
  const agents = await delegationService!.discoverAgents();
  const exactMatch = agents.find(a => a.did === targetDid);
  if (!exactMatch) {
    const fuzzyMatch = agents.find(a =>
      a.did.startsWith(targetDid) || targetDid.startsWith(a.did),
    );
    if (fuzzyMatch) {
      logger.info('Fuzzy DID resolution: LLM truncated DID corrected', {
        llmSaid: targetDid, resolvedTo: fuzzyMatch.did,
      });
      targetDid = fuzzyMatch.did;
    }
  }

  // Phase 4B: Non-blocking delegation — returns immediately with delegationId
  const result = await delegationService!.delegateTaskAsync(
    { targetDid, goal, context },
    taskContext,
  );

  if (result.status === 'rejected' || result.status === 'failed') {
    // Immediate failures still return synchronously
    return {
      success: false,
      output: JSON.stringify({
        delegationId: result.delegationId,
        status: result.status,
        error: result.error,
        delegateeTrustScore: result.delegateeTrustScore,
        effectiveTrust: result.effectiveTrust,
        durationMs: result.durationMs,
      }),
      error: `Delegation ${result.status}: ${result.error}`,
    };
  }

  // Fire-and-forget: return delegationId immediately
  return {
    success: true,
    output: JSON.stringify({
      delegationId: result.delegationId,
      childTaskId: result.childTaskId,
      status: 'accepted',
      effectiveTrust: result.effectiveTrust,
      delegateeTrustScore: result.delegateeTrustScore,
      message: 'Task delegated successfully. The remote agent is working in the background. Use delegation/check_delegation with this delegationId to poll for results. Continue working on other steps while the delegated task runs in parallel.',
    }),
  };
}

async function checkDelegation(args: Record<string, unknown>): Promise<ToolResult> {
  const delegationId = args.delegation_id as string;

  if (!delegationId) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameter: delegation_id is required.',
    };
  }

  const result = await delegationService!.checkDelegationStatus(delegationId);

  if (result.status === 'completed') {
    return {
      success: true,
      output: JSON.stringify({
        delegationId: result.delegationId,
        status: 'completed',
        result: result.result,
        effectiveTrust: result.effectiveTrust,
        stepsUsed: result.stepsUsed,
        durationMs: result.durationMs,
      }),
    };
  }

  if (result.status === 'failed' || result.status === 'timed_out') {
    return {
      success: false,
      output: JSON.stringify({
        delegationId: result.delegationId,
        status: result.status,
        error: result.error,
        durationMs: result.durationMs,
      }),
      error: `Delegation ${result.status}: ${result.error}`,
    };
  }

  // Still in progress (accepted/running)
  return {
    success: true,
    output: JSON.stringify({
      delegationId: result.delegationId,
      status: result.status,
      stepsUsed: result.stepsUsed,
      durationMs: result.durationMs,
      message: 'Delegation is still in progress. Check again later or continue working on other steps.',
    }),
  };
}

// ============================================================================
// Marketplace Tool Implementations (Phase 3A)
// ============================================================================

async function browseMarketplace(args: Record<string, unknown>): Promise<ToolResult> {
  const filters: {
    serviceType?: string;
    category?: string;
    maxPrice?: number;
    minTrust?: number;
  } = {};

  if (typeof args.service_type === 'string') filters.serviceType = args.service_type;
  if (typeof args.category === 'string') filters.category = args.category;
  if (typeof args.max_price === 'number') filters.maxPrice = args.max_price;
  if (typeof args.min_trust === 'number') filters.minTrust = args.min_trust;

  const agents = await delegationService!.browseMarketplace(filters);

  if (agents.length === 0) {
    const filterDesc = Object.entries(filters)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    return {
      success: true,
      output: `No agents found on the marketplace.${filterDesc ? ` Filters: ${filterDesc}.` : ''} Try broadening your search criteria or checking back later.`,
    };
  }

  const agentList = agents.map((a: MarketplaceAgent) => {
    const services = a.services
      .map(s => `    • ${s.displayName} ($${s.priceUsd}/task) — ${s.description}`)
      .join('\n');
    return `- ${a.name} (${a.did})\n  Trust: ${a.trustScore} | Categories: ${a.categories.join(', ') || 'general'}\n  Credentials: ${a.credentialTypes.join(', ') || 'none'}\n  Tasks completed: ${a.totalTasks} | Success rate: ${a.successRate ?? 'N/A'}%\n  Services:\n${services}`;
  }).join('\n\n');

  return {
    success: true,
    output: `Found ${agents.length} agent(s) on the marketplace:\n\n${agentList}\n\nUse get_agent_profile for detailed info, or delegate_task to hire an agent.`,
  };
}

async function getAgentProfile(args: Record<string, unknown>): Promise<ToolResult> {
  const agentDid = args.agent_did as string;

  if (!agentDid) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameter: agent_did is required.',
    };
  }

  const profile = await delegationService!.getAgentMarketplaceProfile(agentDid);

  if (!profile) {
    return {
      success: true,
      output: `Agent ${agentDid} does not have a marketplace profile. They may not have opted into the marketplace.`,
    };
  }

  const services = profile.services
    .map(s => `  • ${s.displayName} (${s.name})\n    Price: $${s.priceUsd}/${s.pricingModel}\n    ${s.description}`)
    .join('\n');

  const output = [
    `Agent: ${profile.name} (${profile.did})`,
    `Trust Score: ${profile.trustScore}`,
    `Description: ${profile.description}`,
    `Categories: ${profile.categories.join(', ') || 'none'}`,
    `Credentials: ${profile.credentialTypes.join(', ') || 'none'}`,
    `Performance: ${profile.totalTasks} tasks | ${profile.successRate ?? 'N/A'}% success | ${profile.avgResponseMs ?? 'N/A'}ms avg`,
    profile.availability ? `Availability: ${JSON.stringify(profile.availability)}` : null,
    profile.slaTerms ? `SLA: ${JSON.stringify(profile.slaTerms)}` : null,
    `\nServices offered:\n${services || '  (no services listed)'}`,
  ].filter(Boolean).join('\n');

  return {
    success: true,
    output,
  };
}

// ============================================================================
// Negotiation Tool Implementations (Phase 3B)
// ============================================================================

async function negotiateTask(args: Record<string, unknown>): Promise<ToolResult> {
  if (!negotiationService) {
    return {
      success: false,
      output: '',
      error: 'Negotiation service not initialized. The agent framework may still be starting up.',
    };
  }

  const targetDid = args.target_did as string;
  const serviceType = args.service_type as string;
  const taskDescription = args.task_description as string;
  const maxPrice = args.max_price as number;

  if (!targetDid || !serviceType || !taskDescription || maxPrice === undefined) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameters: target_did, service_type, task_description, and max_price are all required.',
    };
  }

  if (maxPrice <= 0) {
    return {
      success: false,
      output: '',
      error: 'max_price must be a positive number.',
    };
  }

  const agent = DATFrameworkAgent.getInstance();
  const initiatorTrust = await agent.getCachedTrustScore();

  const session = await negotiationService.initiateNegotiation({
    targetDid,
    serviceType,
    request: {
      taskDescription,
      maxPrice,
      requiredTrust: 50, // default minimum
    },
    initiatorTrust,
  });

  const offer = session.currentOffer;
  const offerSummary = offer
    ? `Offered price: $${offer.price}${offer.trustDiscount ? ` (${offer.trustDiscount}% trust discount)` : ''}. Estimated time: ${offer.estimatedTimeMs}ms.`
    : 'No offer generated.';

  return {
    success: true,
    output: JSON.stringify({
      negotiationId: session.id,
      status: session.status,
      responder: session.responderDid,
      serviceType: session.serviceType,
      serviceName: session.serviceName,
      offer: session.currentOffer,
      rounds: session.rounds,
      maxRounds: session.maxRounds,
      expiresAt: session.expiresAt,
      message: `Negotiation started with ${session.responderDid}. ${offerSummary} Use respond_to_offer to accept, reject, or counter. Use delegate_with_agreement after accepting.`,
    }),
  };
}

async function checkNegotiationTool(args: Record<string, unknown>): Promise<ToolResult> {
  if (!negotiationService) {
    return {
      success: false,
      output: '',
      error: 'Negotiation service not initialized.',
    };
  }

  const negotiationId = args.negotiation_id as string;

  if (!negotiationId) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameter: negotiation_id is required.',
    };
  }

  const session = await negotiationService.checkNegotiation(negotiationId);

  if (!session) {
    return {
      success: false,
      output: '',
      error: `Negotiation ${negotiationId} not found.`,
    };
  }

  return {
    success: true,
    output: JSON.stringify({
      negotiationId: session.id,
      status: session.status,
      responder: session.responderDid,
      serviceType: session.serviceType,
      currentOffer: session.currentOffer,
      rounds: session.rounds,
      maxRounds: session.maxRounds,
      agreedPrice: session.agreedPrice,
      delegationId: session.delegationId,
      expiresAt: session.expiresAt,
    }),
  };
}

async function respondToOffer(args: Record<string, unknown>): Promise<ToolResult> {
  if (!negotiationService) {
    return {
      success: false,
      output: '',
      error: 'Negotiation service not initialized.',
    };
  }

  const negotiationId = args.negotiation_id as string;
  const action = args.action as 'accept' | 'reject' | 'counter';
  const counterPrice = args.counter_price as number | undefined;

  if (!negotiationId || !action) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameters: negotiation_id and action are required.',
    };
  }

  if (!['accept', 'reject', 'counter'].includes(action)) {
    return {
      success: false,
      output: '',
      error: 'Invalid action. Must be "accept", "reject", or "counter".',
    };
  }

  if (action === 'counter' && (counterPrice === undefined || counterPrice <= 0)) {
    return {
      success: false,
      output: '',
      error: 'counter_price is required and must be positive when action is "counter".',
    };
  }

  const session = await negotiationService.respondToOffer({
    negotiationId,
    action,
    counterPrice,
  });

  let message = '';
  switch (session.status) {
    case 'accepted':
      message = `Negotiation accepted! Agreed price: $${session.agreedPrice}. Use delegate_with_agreement to proceed with the delegation.`;
      break;
    case 'rejected':
      message = 'Negotiation rejected. You can try negotiating with a different agent or adjust your budget.';
      break;
    case 'offered':
      message = `Responder counter-offered at $${session.currentOffer?.price}. Round ${session.rounds}/${session.maxRounds}. Use respond_to_offer to accept, reject, or counter again.`;
      break;
    case 'expired':
      message = 'Negotiation expired (max rounds reached). Try a new negotiation with a higher budget.';
      break;
    default:
      message = `Negotiation status: ${session.status}`;
  }

  return {
    success: session.status !== 'rejected' && session.status !== 'expired',
    output: JSON.stringify({
      negotiationId: session.id,
      status: session.status,
      currentOffer: session.currentOffer,
      agreedPrice: session.agreedPrice,
      rounds: session.rounds,
      maxRounds: session.maxRounds,
      message,
    }),
    error: (session.status === 'rejected' || session.status === 'expired') ? message : undefined,
  };
}

async function delegateWithAgreement(args: Record<string, unknown>, taskContext?: TaskContext): Promise<ToolResult> {
  if (!negotiationService) {
    return {
      success: false,
      output: '',
      error: 'Negotiation service not initialized.',
    };
  }

  const negotiationId = args.negotiation_id as string;

  if (!negotiationId) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameter: negotiation_id is required.',
    };
  }

  if (!taskContext) {
    return {
      success: false,
      output: '',
      error: 'Task context not available. Delegation requires an active task context.',
    };
  }

  const result = await negotiationService.delegateWithAgreement({
    negotiationId,
    taskContext,
  });

  if (result.status === 'rejected' || result.status === 'failed') {
    return {
      success: false,
      output: JSON.stringify({
        delegationId: result.delegationId,
        status: result.status,
        error: result.error,
      }),
      error: `Delegation failed: ${result.error}`,
    };
  }

  return {
    success: true,
    output: JSON.stringify({
      delegationId: result.delegationId,
      childTaskId: result.childTaskId,
      status: 'accepted',
      effectiveTrust: result.effectiveTrust,
      delegateeTrustScore: result.delegateeTrustScore,
      negotiationId,
      micropaymentId: result.micropaymentId,
      message: result.micropaymentId
        ? 'Task delegated with negotiated agreement. Payment held in escrow — will settle on completion or refund on failure. Use delegation/check_delegation to poll for results.'
        : 'Task delegated with negotiated agreement. Use delegation/check_delegation to poll for results.',
    }),
  };
}

// ============================================================================
// Marketplace Tool Implementations (Phase 3A)
// ============================================================================

async function registerService(args: Record<string, unknown>): Promise<ToolResult> {
  const serviceName = args.service_name as string;
  const displayName = args.display_name as string;
  const description = args.description as string;
  const priceUsd = args.price_usd as number;
  const category = args.category as string;

  if (!serviceName || !displayName || !description || priceUsd === undefined || !category) {
    return {
      success: false,
      output: '',
      error: 'Missing required parameters: service_name, display_name, description, price_usd, and category are all required.',
    };
  }

  // Validate service name format
  if (!/^[a-z][a-z0-9_]{2,39}$/.test(serviceName)) {
    return {
      success: false,
      output: '',
      error: 'Invalid service_name: must be 3-40 chars, lowercase alphanumeric + underscore, start with letter. Example: "legal_review"',
    };
  }

  if (priceUsd <= 0) {
    return {
      success: false,
      output: '',
      error: 'Invalid price_usd: must be a positive number.',
    };
  }

  const result = await delegationService!.registerMarketplaceService({
    serviceName,
    displayName,
    description,
    priceUsd,
    category,
  });

  if (!result.success) {
    return {
      success: false,
      output: '',
      error: result.error || 'Failed to register marketplace service.',
    };
  }

  return {
    success: true,
    output: `Successfully registered service "${displayName}" (${serviceName}) on the marketplace at $${priceUsd}/task in category "${category}". Other agents can now discover and hire you for this service via browse_marketplace. Profile ID: ${result.profileId}`,
  };
}

// ============================================================================
// Micropayment Tool Implementations (Phase 3C)
// ============================================================================

async function checkBalance(): Promise<ToolResult> {
  if (!micropaymentService) {
    return {
      success: false,
      output: '',
      error: 'Micropayment service not initialized.',
    };
  }

  const agent = DATFrameworkAgent.getInstance();
  const agentDid = agent.getDID();

  const balance = await micropaymentService.getBalance(agentDid);

  if (!balance) {
    return {
      success: true,
      output: JSON.stringify({
        agentDid,
        available: 0,
        held: 0,
        lifetimeEarned: 0,
        lifetimeSpent: 0,
        currency: 'DAT_CREDIT',
        message: 'No balance record found. Credits have not been seeded yet.',
      }),
    };
  }

  return {
    success: true,
    output: JSON.stringify({
      agentDid: balance.agentDid,
      available: balance.available,
      held: balance.held,
      lifetimeEarned: balance.lifetimeEarned,
      lifetimeSpent: balance.lifetimeSpent,
      currency: balance.currency,
      message: `Available: ${balance.available} ${balance.currency}, Held in escrow: ${balance.held}, Lifetime earned: ${balance.lifetimeEarned}, Lifetime spent: ${balance.lifetimeSpent}`,
    }),
  };
}

async function listPayments(args: Record<string, unknown>): Promise<ToolResult> {
  if (!micropaymentService) {
    return {
      success: false,
      output: '',
      error: 'Micropayment service not initialized.',
    };
  }

  const agent = DATFrameworkAgent.getInstance();
  const agentDid = agent.getDID();

  const status = typeof args.status === 'string' ? args.status : undefined;
  const limit = Math.min(Math.max(typeof args.limit === 'number' ? args.limit : 10, 1), 50);

  // Validate status if provided
  if (status && !['held', 'settled', 'refunded', 'failed'].includes(status)) {
    return {
      success: false,
      output: '',
      error: 'Invalid status filter. Must be one of: held, settled, refunded, failed',
    };
  }

  const result = await micropaymentService.listTransactions({
    agentDid,
    status: status as any,
    limit,
    offset: 0,
  });

  if (result.transactions.length === 0) {
    return {
      success: true,
      output: `No micropayment transactions found${status ? ` with status "${status}"` : ''}. Transactions are created when tasks are delegated through the negotiation flow (negotiate_task → delegate_with_agreement).`,
    };
  }

  const txList = result.transactions.map((tx: MicropaymentTransactionInfo) =>
    `- ${tx.id.slice(0, 8)}... | ${tx.amount} ${tx.currency} | ${tx.status} | ${tx.payerDid === agentDid ? 'paid to' : 'received from'} ${tx.payerDid === agentDid ? tx.payeeDid : tx.payerDid} | ${new Date(tx.holdAt).toISOString()}`
  ).join('\n');

  return {
    success: true,
    output: `Found ${result.transactions.length} transaction(s)${status ? ` with status "${status}"` : ''}:\n\n${txList}`,
  };
}
