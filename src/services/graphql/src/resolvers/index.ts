// ============================================================================
// DAT GraphQL Service - Resolvers
// ============================================================================

import { GraphQLScalarType, Kind } from 'graphql';
import { PubSub } from 'graphql-subscriptions';
import DataLoader from 'dataloader';
import { ServiceClients } from '../services/clients';

// ============================================================================
// Pub/Sub for Subscriptions
// ============================================================================

export const pubsub = new PubSub();

// Subscription events
export const EVENTS = {
  AGENT_EVENT: 'AGENT_EVENT',
  RISK_SCORE_CHANGED: 'RISK_SCORE_CHANGED',
  BINDING_STATUS_CHANGED: 'BINDING_STATUS_CHANGED',
  KILL_SWITCH_ACTIVATED: 'KILL_SWITCH_ACTIVATED',
  REPUTATION_CHANGED: 'REPUTATION_CHANGED',
  // Phase 4 events
  VERIFICATION_ROUND_UPDATED: 'VERIFICATION_ROUND_UPDATED',
  VERIFICATION_VOTE_CAST: 'VERIFICATION_VOTE_CAST',
  BOND_STATUS_CHANGED: 'BOND_STATUS_CHANGED',
  SLASH_PROPOSED: 'SLASH_PROPOSED',
  TEE_ATTESTATION_EXPIRING: 'TEE_ATTESTATION_EXPIRING',
};

// ============================================================================
// Custom Scalars
// ============================================================================

const DateTimeScalar = new GraphQLScalarType({
  name: 'DateTime',
  description: 'DateTime custom scalar type',
  serialize(value: unknown): string {
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (typeof value === 'string') {
      return value;
    }
    throw new Error('DateTime cannot represent non-date value');
  },
  parseValue(value: unknown): Date {
    if (typeof value === 'string' || typeof value === 'number') {
      return new Date(value);
    }
    throw new Error('DateTime cannot parse non-string/number value');
  },
  parseLiteral(ast): Date | null {
    if (ast.kind === Kind.STRING || ast.kind === Kind.INT) {
      return new Date(ast.kind === Kind.STRING ? ast.value : parseInt(ast.value, 10));
    }
    return null;
  },
});

const JSONScalar = new GraphQLScalarType({
  name: 'JSON',
  description: 'JSON custom scalar type',
  serialize(value: unknown): unknown {
    return value;
  },
  parseValue(value: unknown): unknown {
    return value;
  },
  parseLiteral(ast): unknown {
    if (ast.kind === Kind.STRING) {
      try {
        return JSON.parse(ast.value);
      } catch {
        return ast.value;
      }
    }
    if (ast.kind === Kind.OBJECT) {
      return ast.fields.reduce((acc: Record<string, unknown>, field) => {
        acc[field.name.value] = field.value;
        return acc;
      }, {});
    }
    return null;
  },
});

// ============================================================================
// Context Type
// ============================================================================

export interface GraphQLContext {
  clients: ServiceClients;
  agentDid?: string;
  loaders: {
    agent: DataLoader<string, unknown>;
    organization: DataLoader<string, unknown>;
    binding: DataLoader<string, unknown>;
    reputation: DataLoader<string, unknown>;
  };
}

// ============================================================================
// Resolvers
// ============================================================================

export const resolvers = {
  // Scalars
  DateTime: DateTimeScalar,
  JSON: JSONScalar,

  // ========================================
  // Query Resolvers
  // ========================================
  Query: {
    // Identity
    agent: async (_: unknown, { did }: { did: string }, ctx: GraphQLContext) => {
      return ctx.loaders.agent.load(did);
    },

    agents: async (
      _: unknown,
      args: { limit?: number; offset?: number; verificationStatus?: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.identity.get('/api/v1/agents', {
        params: {
          limit: args.limit || 20,
          offset: args.offset || 0,
          verificationStatus: args.verificationStatus,
        },
      });
      return response.data;
    },

    organization: async (_: unknown, { did }: { did: string }, ctx: GraphQLContext) => {
      return ctx.loaders.organization.load(did);
    },

    organizations: async (
      _: unknown,
      args: { limit?: number; offset?: number },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.identity.get('/api/v1/organizations', {
        params: { limit: args.limit || 20, offset: args.offset || 0 },
      });
      return response.data;
    },

    resolveDid: async (_: unknown, { did }: { did: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.identity.get(`/api/v1/did/${did}`);
      return response.data;
    },

    // Binding
    binding: async (_: unknown, { bindingId }: { bindingId: string }, ctx: GraphQLContext) => {
      return ctx.loaders.binding.load(bindingId);
    },

    bindings: async (
      _: unknown,
      args: { agentDid?: string; humanDid?: string; status?: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.binding.get('/api/v1/bindings', {
        params: args,
      });
      return response.data;
    },

    session: async (_: unknown, { sessionId }: { sessionId: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.binding.get(`/api/v1/sessions/${sessionId}`);
      return response.data;
    },

    // Monitoring
    events: async (
      _: unknown,
      args: { agentDid: string; from?: string; to?: string; actionType?: string; limit?: number },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.monitoring.get(`/api/v1/events/${args.agentDid}`, {
        params: {
          from: args.from,
          to: args.to,
          actionType: args.actionType,
          limit: args.limit || 100,
        },
      });
      return response.data;
    },

    riskAssessment: async (_: unknown, { agentDid }: { agentDid: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.monitoring.get(`/api/v1/risk/${agentDid}`);
      return response.data;
    },

    // Reputation
    reputation: async (_: unknown, { agentDid }: { agentDid: string }, ctx: GraphQLContext) => {
      return ctx.loaders.reputation.load(agentDid);
    },

    trustSignals: async (
      _: unknown,
      args: { agentDid: string; type?: string; category?: string; limit?: number },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.reputation.get(`/api/v1/signals/${args.agentDid}`, {
        params: { type: args.type, category: args.category, limit: args.limit },
      });
      return response.data.signals;
    },

    leaderboard: async (
      _: unknown,
      args: { limit?: number; offset?: number; minInteractions?: number },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.reputation.get('/api/v1/leaderboard', {
        params: args,
      });
      return response.data.leaderboard;
    },

    badges: async (_: unknown, { agentDid }: { agentDid: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.reputation.get(`/api/v1/badges/${agentDid}`);
      return response.data.badges;
    },

    // Authorization
    policies: async (_: unknown, args: { enabled?: boolean }, ctx: GraphQLContext) => {
      const response = await ctx.clients.authorization.get('/api/v1/policies', {
        params: { enabled: args.enabled },
      });
      return response.data;
    },

    // DVN (Phase 4)
    verifier: async (_: unknown, { did }: { did: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.verifier.get(`/api/v1/verifiers/${did}`);
      return response.data.data;
    },

    verifiers: async (_: unknown, args: { status?: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.verifier.get('/api/v1/verifiers', { params: args });
      return response.data.data;
    },

    verificationRound: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.verifier.get(`/api/v1/rounds/${id}`);
      return response.data.data;
    },

    verificationRounds: async (_: unknown, { agentDid }: { agentDid: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.verifier.get('/api/v1/rounds', { params: { agentDid } });
      return response.data.data;
    },

    // ZK (Phase 4)
    zkCredential: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.zk.get(`/api/v1/zk/credentials/${id}`);
      return response.data.data;
    },

    zkCredentials: async (_: unknown, { agentDid }: { agentDid: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.zk.get('/api/v1/zk/credentials', { params: { agentDid } });
      return response.data.data;
    },

    zkCircuits: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      const response = await ctx.clients.zk.get('/api/v1/zk/circuits');
      return response.data.data;
    },

    // TEE (Phase 4)
    teeAttestation: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.tee.get(`/api/v1/tee/attestations/${id}`);
      return response.data.data;
    },

    teeAttestations: async (_: unknown, { agentDid }: { agentDid: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.tee.get('/api/v1/tee/attestations', { params: { agentDid } });
      return response.data.data;
    },

    approvedEnclaves: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      const response = await ctx.clients.tee.get('/api/v1/tee/enclaves');
      return response.data.data;
    },

    // Escrow (Phase 4)
    bond: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.get(`/api/v1/escrow/bonds/${id}`);
      return response.data.data;
    },

    bonds: async (_: unknown, { organizationDid }: { organizationDid: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.get('/api/v1/escrow/bonds', { params: { organizationDid } });
      return response.data.data;
    },

    escrow: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.get(`/api/v1/escrow/${id}`);
      return response.data.data;
    },

    escrows: async (_: unknown, { agentDid }: { agentDid: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.get('/api/v1/escrow', { params: { agentDid } });
      return response.data.data;
    },

    escrowCheck: async (_: unknown, args: { agentDid: string; actionType: string; actionAmount?: number }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.post('/api/v1/escrow/check', args);
      return response.data.data;
    },

    slashEvent: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.get(`/api/v1/slashing/${id}`);
      return response.data.data;
    },

    slashEvents: async (_: unknown, { agentDid }: { agentDid?: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.get('/api/v1/slashing', { params: { agentDid } });
      return response.data.data;
    },
  },

  // ========================================
  // Mutation Resolvers
  // ========================================
  Mutation: {
    // Identity
    registerAgent: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.identity.post('/api/v1/agents', input);
      return response.data;
    },

    updateAgentCard: async (
      _: unknown,
      { agentDid, card }: { agentDid: string; card: unknown },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.identity.put(`/api/v1/agents/${agentDid}/card`, card);
      return response.data;
    },

    requestVerification: async (
      _: unknown,
      { agentDid, level }: { agentDid: string; level: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.identity.post(`/api/v1/agents/${agentDid}/verify`, {
        level,
      });
      return response.data;
    },

    // Binding
    createBinding: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.binding.post('/api/v1/bindings', input);

      // Publish subscription event
      pubsub.publish(EVENTS.BINDING_STATUS_CHANGED, {
        bindingStatusChanged: response.data,
      });

      return response.data;
    },

    revokeBinding: async (_: unknown, { bindingId }: { bindingId: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.binding.delete(`/api/v1/bindings/${bindingId}`);

      pubsub.publish(EVENTS.BINDING_STATUS_CHANGED, {
        bindingStatusChanged: response.data,
      });

      return response.data;
    },

    createSession: async (_: unknown, { bindingId }: { bindingId: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.binding.post('/api/v1/sessions', { bindingId });
      return response.data;
    },

    // Authorization
    authorize: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.authorization.post('/api/v1/authorize', input);
      return response.data;
    },

    createPolicy: async (
      _: unknown,
      args: { name: string; description?: string; policyRego: string; appliesTo: string[] },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.authorization.post('/api/v1/policies', args);
      return response.data;
    },

    // Monitoring
    logEvent: async (
      _: unknown,
      args: { agentDid: string; action: unknown; result: unknown; context?: unknown },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.monitoring.post('/api/v1/events', {
        agentDid: args.agentDid,
        action: args.action,
        result: args.result,
        context: args.context,
        timestamp: new Date().toISOString(),
      });

      // Publish subscription event
      pubsub.publish(EVENTS.AGENT_EVENT, {
        agentEventOccurred: response.data,
      });

      return response.data;
    },

    activateKillSwitch: async (
      _: unknown,
      { agentDid, reason }: { agentDid: string; reason: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.monitoring.post(`/api/v1/risk/${agentDid}/kill`, {
        reason,
      });

      // Publish subscription event
      const agent = await ctx.loaders.agent.load(agentDid);
      pubsub.publish(EVENTS.KILL_SWITCH_ACTIVATED, {
        killSwitchActivated: agent,
      });

      return response.data.killed;
    },

    deactivateKillSwitch: async (
      _: unknown,
      { agentDid }: { agentDid: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.monitoring.delete(`/api/v1/risk/${agentDid}/kill`);
      return response.data.deactivated;
    },

    // Reputation
    addTrustSignal: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.reputation.post('/api/v1/signals', input);

      // Publish reputation change
      const reputation = await ctx.loaders.reputation.load((input as { agentDid: string }).agentDid);
      pubsub.publish(EVENTS.REPUTATION_CHANGED, {
        reputationChanged: reputation,
      });

      return response.data;
    },

    awardBadge: async (
      _: unknown,
      { agentDid, badgeType }: { agentDid: string; badgeType: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.reputation.post(`/api/v1/badges/${agentDid}/award`, {
        badgeType,
      });
      return response.data.badge;
    },

    // DVN (Phase 4)
    registerVerifier: async (
      _: unknown,
      args: { did: string; name: string; operatorOrgDid: string; bondId: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.verifier.post('/api/v1/verifiers/register', args);
      return response.data.data;
    },

    createVerificationRound: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.verifier.post('/api/v1/rounds/create', input);
      pubsub.publish(EVENTS.VERIFICATION_ROUND_UPDATED, { verificationRoundUpdated: response.data.data });
      return response.data.data;
    },

    castVerificationVote: async (
      _: unknown,
      { roundId, input }: { roundId: string; input: unknown },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.verifier.post(`/api/v1/rounds/${roundId}/vote`, input);
      pubsub.publish(EVENTS.VERIFICATION_VOTE_CAST, { verificationVoteCast: response.data.data });
      return response.data.data;
    },

    tallyRound: async (_: unknown, { roundId }: { roundId: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.verifier.post(`/api/v1/rounds/${roundId}/tally`);
      pubsub.publish(EVENTS.VERIFICATION_ROUND_UPDATED, { verificationRoundUpdated: response.data.data });
      return response.data.data;
    },

    // ZK (Phase 4)
    issueZKCredential: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.zk.post('/api/v1/zk/credentials/issue', input);
      return response.data.data;
    },

    revokeZKCredential: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.zk.delete(`/api/v1/zk/credentials/${id}`);
      return response.data.data;
    },

    verifyZKProof: async (
      _: unknown,
      args: { circuitId: string; proof: unknown; publicSignals: string[] },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.zk.post('/api/v1/zk/proofs/verify', args);
      return response.data.data;
    },

    // TEE (Phase 4)
    submitTEEAttestation: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.tee.post('/api/v1/tee/attestations/submit', input);
      return response.data.data;
    },

    refreshTEEAttestation: async (
      _: unknown,
      { attestationId, rawQuote }: { attestationId: string; rawQuote: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.tee.post(`/api/v1/tee/attestations/${attestationId}/refresh`, { rawQuote });
      return response.data.data;
    },

    registerEnclave: async (
      _: unknown,
      args: { mrEnclave: string; mrSigner: string; name: string; version?: string },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.tee.post('/api/v1/tee/enclaves/register', args);
      return response.data.data;
    },

    // Escrow (Phase 4)
    depositBond: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.post('/api/v1/escrow/bonds/deposit', input);
      pubsub.publish(EVENTS.BOND_STATUS_CHANGED, { bondStatusChanged: response.data.data });
      return response.data.data;
    },

    releaseBond: async (_: unknown, { bondId }: { bondId: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.post(`/api/v1/escrow/bonds/${bondId}/release`);
      pubsub.publish(EVENTS.BOND_STATUS_CHANGED, { bondStatusChanged: response.data.data });
      return response.data.data;
    },

    lockEscrow: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.post('/api/v1/escrow/lock', input);
      return response.data.data;
    },

    releaseEscrow: async (_: unknown, { escrowId }: { escrowId: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.post(`/api/v1/escrow/${escrowId}/release`);
      return response.data.data;
    },

    proposeSlash: async (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.post('/api/v1/slashing/propose', input);
      pubsub.publish(EVENTS.SLASH_PROPOSED, { slashProposed: response.data.data });
      return response.data.data;
    },

    executeSlash: async (_: unknown, { slashEventId }: { slashEventId: string }, ctx: GraphQLContext) => {
      const response = await ctx.clients.escrow.post(`/api/v1/slashing/${slashEventId}/execute`);
      return response.data.data;
    },
  },

  // ========================================
  // Subscription Resolvers
  // ========================================
  Subscription: {
    agentEventOccurred: {
      subscribe: (_: unknown, { agentDid }: { agentDid: string }) => {
        return pubsub.asyncIterator([EVENTS.AGENT_EVENT]);
      },
      resolve: (payload: { agentEventOccurred: unknown }, { agentDid }: { agentDid: string }) => {
        const event = payload.agentEventOccurred as { agentDid?: string };
        if (event.agentDid === agentDid) {
          return event;
        }
        return null;
      },
    },

    riskScoreChanged: {
      subscribe: (_: unknown, { agentDid }: { agentDid: string }) => {
        return pubsub.asyncIterator([EVENTS.RISK_SCORE_CHANGED]);
      },
      resolve: (payload: { riskScoreChanged: unknown }, { agentDid }: { agentDid: string }) => {
        const assessment = payload.riskScoreChanged as { agentDid?: string };
        if (assessment.agentDid === agentDid) {
          return assessment;
        }
        return null;
      },
    },

    bindingStatusChanged: {
      subscribe: (_: unknown, { agentDid }: { agentDid?: string }) => {
        return pubsub.asyncIterator([EVENTS.BINDING_STATUS_CHANGED]);
      },
      resolve: (payload: { bindingStatusChanged: unknown }, { agentDid }: { agentDid?: string }) => {
        const binding = payload.bindingStatusChanged as { agentDid?: string };
        if (!agentDid || binding.agentDid === agentDid) {
          return binding;
        }
        return null;
      },
    },

    killSwitchActivated: {
      subscribe: () => pubsub.asyncIterator([EVENTS.KILL_SWITCH_ACTIVATED]),
    },

    reputationChanged: {
      subscribe: (_: unknown, { agentDid }: { agentDid: string }) => {
        return pubsub.asyncIterator([EVENTS.REPUTATION_CHANGED]);
      },
      resolve: (payload: { reputationChanged: unknown }, { agentDid }: { agentDid: string }) => {
        const reputation = payload.reputationChanged as { agentDid?: string };
        if (reputation.agentDid === agentDid) {
          return reputation;
        }
        return null;
      },
    },

    // Phase 4 Subscriptions
    verificationRoundUpdated: {
      subscribe: (_: unknown, { agentDid }: { agentDid?: string }) => {
        return pubsub.asyncIterator([EVENTS.VERIFICATION_ROUND_UPDATED]);
      },
      resolve: (payload: { verificationRoundUpdated: unknown }, { agentDid }: { agentDid?: string }) => {
        const round = payload.verificationRoundUpdated as { agentDid?: string };
        if (!agentDid || round.agentDid === agentDid) return round;
        return null;
      },
    },

    verificationVoteCast: {
      subscribe: (_: unknown, { roundId }: { roundId: string }) => {
        return pubsub.asyncIterator([EVENTS.VERIFICATION_VOTE_CAST]);
      },
      resolve: (payload: { verificationVoteCast: unknown }, { roundId }: { roundId: string }) => {
        const vote = payload.verificationVoteCast as { roundId?: string };
        if (vote.roundId === roundId) return vote;
        return null;
      },
    },

    bondStatusChanged: {
      subscribe: (_: unknown, { organizationDid }: { organizationDid?: string }) => {
        return pubsub.asyncIterator([EVENTS.BOND_STATUS_CHANGED]);
      },
      resolve: (payload: { bondStatusChanged: unknown }, { organizationDid }: { organizationDid?: string }) => {
        const bond = payload.bondStatusChanged as { organizationDid?: string };
        if (!organizationDid || bond.organizationDid === organizationDid) return bond;
        return null;
      },
    },

    slashProposed: {
      subscribe: (_: unknown, { agentDid }: { agentDid?: string }) => {
        return pubsub.asyncIterator([EVENTS.SLASH_PROPOSED]);
      },
      resolve: (payload: { slashProposed: unknown }, { agentDid }: { agentDid?: string }) => {
        const event = payload.slashProposed as { agentDid?: string };
        if (!agentDid || event.agentDid === agentDid) return event;
        return null;
      },
    },

    teeAttestationExpiring: {
      subscribe: (_: unknown, { agentDid }: { agentDid?: string }) => {
        return pubsub.asyncIterator([EVENTS.TEE_ATTESTATION_EXPIRING]);
      },
      resolve: (payload: { teeAttestationExpiring: unknown }, { agentDid }: { agentDid?: string }) => {
        const attestation = payload.teeAttestationExpiring as { agentDid?: string };
        if (!agentDid || attestation.agentDid === agentDid) return attestation;
        return null;
      },
    },
  },

  // ========================================
  // Type Resolvers
  // ========================================
  Agent: {
    provider: async (agent: { providerOrgDid: string }, _: unknown, ctx: GraphQLContext) => {
      return ctx.loaders.organization.load(agent.providerOrgDid);
    },

    agentCard: async (agent: { did: string }, _: unknown, ctx: GraphQLContext) => {
      const response = await ctx.clients.identity.get(`/api/v1/agents/${agent.did}/card`);
      return response.data;
    },

    reputation: async (agent: { did: string }, _: unknown, ctx: GraphQLContext) => {
      return ctx.loaders.reputation.load(agent.did);
    },

    bindings: async (agent: { did: string }, _: unknown, ctx: GraphQLContext) => {
      const response = await ctx.clients.binding.get('/api/v1/bindings', {
        params: { agentDid: agent.did },
      });
      return response.data;
    },

    events: async (
      agent: { did: string },
      { limit, offset }: { limit?: number; offset?: number },
      ctx: GraphQLContext
    ) => {
      const response = await ctx.clients.monitoring.get(`/api/v1/events/${agent.did}`, {
        params: { limit: limit || 20, offset: offset || 0 },
      });
      return response.data;
    },
  },

  Binding: {
    human: (binding: { humanDid: string }) => ({ did: binding.humanDid }),

    agent: async (binding: { agentDid: string }, _: unknown, ctx: GraphQLContext) => {
      return ctx.loaders.agent.load(binding.agentDid);
    },

    sessions: async (binding: { bindingId: string }, _: unknown, ctx: GraphQLContext) => {
      const response = await ctx.clients.binding.get('/api/v1/sessions', {
        params: { bindingId: binding.bindingId },
      });
      return response.data;
    },
  },

  Human: {
    bindings: async (human: { did: string }, _: unknown, ctx: GraphQLContext) => {
      const response = await ctx.clients.binding.get('/api/v1/bindings', {
        params: { humanDid: human.did },
      });
      return response.data;
    },
  },

  ReputationScore: {
    badges: async (reputation: { agentDid: string }, _: unknown, ctx: GraphQLContext) => {
      const response = await ctx.clients.reputation.get(`/api/v1/badges/${reputation.agentDid}`);
      return response.data.badges;
    },
  },

  LeaderboardEntry: {
    agent: async (entry: { agentDid: string }, _: unknown, ctx: GraphQLContext) => {
      return ctx.loaders.agent.load(entry.agentDid);
    },
  },

  AgentEvent: {
    agent: async (event: { agentDid: string }, _: unknown, ctx: GraphQLContext) => {
      return ctx.loaders.agent.load(event.agentDid);
    },

    human: (event: { humanDid?: string }) => {
      return event.humanDid ? { did: event.humanDid } : null;
    },
  },

  Session: {
    binding: async (session: { bindingId: string }, _: unknown, ctx: GraphQLContext) => {
      return ctx.loaders.binding.load(session.bindingId);
    },
  },
};
