// ============================================================================
// DAT GraphQL Service - Type Definitions
// ============================================================================

export const typeDefs = `#graphql
  # ============================================================================
  # Scalars
  # ============================================================================
  scalar DateTime
  scalar JSON

  # ============================================================================
  # Enums
  # ============================================================================
  enum VerificationStatus {
    UNVERIFIED
    PENDING
    VERIFIED
    REVOKED
  }

  enum VerificationLevel {
    BASIC
    STANDARD
    ENHANCED
    MAXIMUM
  }

  enum BindingStatus {
    ACTIVE
    SUSPENDED
    REVOKED
    EXPIRED
  }

  enum ActionType {
    TOOL_CALL
    MESSAGE
    TRANSACTION
    DATA_ACCESS
  }

  enum RiskLevel {
    LOW
    MEDIUM
    HIGH
    CRITICAL
  }

  enum EventStatus {
    SUCCESS
    FAILURE
    BLOCKED
  }

  enum SignalType {
    POSITIVE
    NEGATIVE
    NEUTRAL
  }

  enum SignalCategory {
    VERIFICATION
    PERFORMANCE
    COMPLIANCE
    SECURITY
    FRAUD
    TEE_ATTESTATION
    DVN_CONSENSUS
    ESCROW_SLASH
  }

  # Phase 4 Enums
  enum VerifierStatus {
    PENDING
    ACTIVE
    SUSPENDED
    DEREGISTERED
  }

  enum RoundStatus {
    SUBMITTED
    ASSIGNED
    VOTING
    TALLYING
    APPROVED
    REJECTED
    EXPIRED
  }

  enum VoteDecision {
    APPROVE
    REJECT
    ABSTAIN
  }

  enum ZKCredentialType {
    BINDING_PROOF
    TRUST_THRESHOLD
    SPENDING_LIMIT
    ORG_MEMBERSHIP
  }

  enum TEEPlatform {
    SGX
    TDX
    SEV_SNP
    TRUSTZONE
  }

  enum BondStatus {
    ACTIVE
    LOCKED
    DEPLETED
    RELEASED
  }

  enum EscrowLockStatus {
    CREATED
    LOCKED
    RELEASING
    RELEASED
    SLASHED
  }

  enum SlashStatus {
    PROPOSED
    VOTING
    APPROVED
    REJECTED
    EXECUTED
  }

  # ============================================================================
  # Types - Identity
  # ============================================================================
  type Organization {
    id: ID!
    did: String!
    name: String!
    contactEmail: String
    website: String
    verificationStatus: VerificationStatus!
    agents: [Agent!]!
    createdAt: DateTime!
  }

  type Agent {
    id: ID!
    did: String!
    name: String!
    description: String
    version: String!
    provider: Organization!
    agentCard: AgentCard!
    verification: VerificationInfo!
    reputation: ReputationScore
    bindings: [Binding!]!
    events(limit: Int, offset: Int): [AgentEvent!]!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type AgentCard {
    agentId: String!
    name: String!
    description: String!
    version: String!
    capabilities: Capabilities!
    endpoints: Endpoints!
    compliance: ComplianceInfo
  }

  type Capabilities {
    protocols: [String!]!
    actions: [AgentAction!]!
    dataAccess: [String!]!
    externalServices: [String!]!
  }

  type AgentAction {
    name: String!
    description: String!
    riskLevel: RiskLevel!
    requiresHumanApproval: Boolean
    spendingLimit: SpendingLimit
  }

  type SpendingLimit {
    maxAmount: Float!
    currency: String!
    period: String!
  }

  type Endpoints {
    primary: String!
    healthCheck: String
    webhook: String
  }

  type VerificationInfo {
    status: VerificationStatus!
    level: VerificationLevel
    verifiedAt: DateTime
    verifiedBy: String
    expiresAt: DateTime
    attestations: [Attestation!]!
  }

  type Attestation {
    type: String!
    issuer: String!
    issuedAt: DateTime!
    expiresAt: DateTime
    certificateUrl: String
  }

  type ComplianceInfo {
    gdpr: Boolean
    ccpa: Boolean
    euAiAct: EuAiActCompliance
  }

  type EuAiActCompliance {
    riskCategory: String!
    transparencyCompliant: Boolean!
  }

  # ============================================================================
  # Types - Binding
  # ============================================================================
  type Binding {
    id: ID!
    bindingId: String!
    human: Human!
    agent: Agent!
    delegationChain: [DelegationLink!]!
    scopes: [String!]!
    spendingLimits: SpendingLimit
    verificationMethod: String!
    status: BindingStatus!
    sessions: [Session!]!
    createdAt: DateTime!
    expiresAt: DateTime!
    revokedAt: DateTime
  }

  type Human {
    did: String!
    bindings: [Binding!]!
  }

  type DelegationLink {
    from: String!
    to: String!
    type: String!
    scopes: [String!]!
    expires: DateTime
    signature: String!
  }

  type Session {
    sessionId: String!
    binding: Binding!
    token: String!
    scopes: [String!]!
    createdAt: DateTime!
    expiresAt: DateTime!
    lastActivityAt: DateTime!
  }

  # ============================================================================
  # Types - Authorization
  # ============================================================================
  type AuthorizationResult {
    allowed: Boolean!
    reason: String
    requiresStepUp: Boolean!
    stepUpMethod: String
    riskScore: Float
    auditId: String
  }

  type Policy {
    id: ID!
    name: String!
    description: String
    policyRego: String!
    appliesTo: [String!]!
    priority: Int!
    enabled: Boolean!
    createdAt: DateTime!
  }

  # ============================================================================
  # Types - Monitoring
  # ============================================================================
  type AgentEvent {
    eventId: String!
    timestamp: DateTime!
    agent: Agent!
    human: Human
    sessionId: String
    action: EventAction!
    context: EventContext!
    result: EventResult!
    riskSignals: RiskSignals
  }

  type EventAction {
    type: ActionType!
    name: String!
    target: String
    parameters: JSON
  }

  type EventContext {
    ipAddress: String
    userAgent: String
    geolocation: GeoLocation
    deviceFingerprint: String
  }

  type GeoLocation {
    country: String
    region: String
    city: String
    latitude: Float
    longitude: Float
  }

  type EventResult {
    status: EventStatus!
    responseTime: Int!
    errorCode: String
    errorMessage: String
  }

  type RiskSignals {
    velocityScore: Float!
    geoAnomalyScore: Float!
    behaviorScore: Float!
    networkScore: Float!
    aggregateRisk: Float!
  }

  type RiskAssessment {
    agentDid: String!
    riskScore: Float!
    riskFactors: [RiskFactor!]!
    recommendation: String!
    timestamp: DateTime!
  }

  type RiskFactor {
    factor: String!
    score: Float!
    description: String!
  }

  # ============================================================================
  # Types - Reputation
  # ============================================================================
  type ReputationScore {
    agentDid: String!
    trustScore: Float!
    reliabilityScore: Float!
    performanceScore: Float!
    complianceScore: Float!
    securityScore: Float!
    totalInteractions: Int!
    successRate: Float!
    avgResponseTime: Int
    fraudIncidents: Int!
    badges: [Badge!]!
    lastActivity: DateTime!
  }

  type TrustSignal {
    id: ID!
    agentDid: String!
    type: SignalType!
    category: SignalCategory!
    source: String!
    signal: String!
    description: String
    weight: Float!
    evidence: String
    expiresAt: DateTime
    createdAt: DateTime!
  }

  type Badge {
    id: ID!
    badgeType: String!
    name: String!
    description: String
    tier: String
    earnedAt: DateTime!
    expiresAt: DateTime
  }

  type LeaderboardEntry {
    rank: Int!
    agent: Agent!
    trustScore: Float!
    totalInteractions: Int!
    successRate: Float!
  }

  # ============================================================================
  # Types - DVN (Phase 4)
  # ============================================================================
  type Verifier {
    did: String!
    name: String!
    operatorOrgDid: String!
    status: VerifierStatus!
    stakedAmount: Float!
    trustScore: Float!
    weight: Float!
    totalVotes: Int!
    consensusVotes: Int!
    specializations: [String!]!
    createdAt: DateTime!
  }

  type VerificationRound {
    id: ID!
    agentDid: String!
    requestedLevel: VerificationLevel!
    requesterDid: String!
    status: RoundStatus!
    threshold: Float!
    approvalWeight: Float!
    rejectionWeight: Float!
    totalWeight: Float!
    finalDecision: String
    votingDeadline: DateTime!
    votes: [VerificationVote!]!
    createdAt: DateTime!
  }

  type VerificationVote {
    id: ID!
    roundId: String!
    verifierDid: String!
    decision: VoteDecision!
    weight: Float!
    reasoning: String
    alignedWithConsensus: Boolean
    createdAt: DateTime!
  }

  # ============================================================================
  # Types - ZK (Phase 4)
  # ============================================================================
  type ZKCredential {
    id: ID!
    agentDid: String!
    credentialType: ZKCredentialType!
    circuitId: String!
    status: String!
    issuedBy: String
    expiresAt: DateTime
    createdAt: DateTime!
  }

  type ZKProof {
    id: ID!
    credentialId: String
    circuitId: String!
    verified: Boolean!
    verifiedAt: DateTime
    agentDid: String!
    publicSignals: [String!]!
    expiresAt: DateTime
    createdAt: DateTime!
  }

  type ZKCircuit {
    circuitId: String!
    circuitName: String!
  }

  # ============================================================================
  # Types - TEE (Phase 4)
  # ============================================================================
  type TEEAttestation {
    id: ID!
    agentDid: String!
    platform: TEEPlatform!
    quoteHash: String!
    mrEnclave: String
    mrSigner: String
    tcbLevel: String
    verificationStatus: String!
    attestedAt: DateTime!
    expiresAt: DateTime
    createdAt: DateTime!
  }

  type EnclaveMeasurement {
    mrEnclave: String!
    mrSigner: String!
    name: String!
    version: String
    status: String!
  }

  # ============================================================================
  # Types - Escrow (Phase 4)
  # ============================================================================
  type Bond {
    id: ID!
    organizationDid: String!
    agentDid: String
    amount: Float!
    currency: String!
    status: BondStatus!
    lockedAmount: Float!
    availableAmount: Float!
    createdAt: DateTime!
  }

  type Escrow {
    id: ID!
    bondId: String!
    agentDid: String!
    actionType: String!
    actionName: String!
    escrowAmount: Float!
    status: EscrowLockStatus!
    cooldownPeriod: Int!
    lockExpiresAt: DateTime
    releasedAt: DateTime
    createdAt: DateTime!
  }

  type SlashEvent {
    id: ID!
    bondId: String!
    agentDid: String!
    proposerDid: String!
    proposalReason: String!
    slashAmount: Float!
    slashPercentage: Float!
    status: SlashStatus!
    dvnRoundId: String
    createdAt: DateTime!
  }

  type EscrowCheckResult {
    sufficient: Boolean!
    availableBond: Float!
    requiredBond: Float!
    bondId: String
  }

  # ============================================================================
  # Input Types
  # ============================================================================
  input RegisterAgentInput {
    name: String!
    description: String
    version: String!
    providerOrgDid: String!
    capabilities: CapabilitiesInput!
    endpoints: EndpointsInput!
  }

  input CapabilitiesInput {
    protocols: [String!]!
    actions: [AgentActionInput!]!
    dataAccess: [String!]!
    externalServices: [String!]!
  }

  input AgentActionInput {
    name: String!
    description: String!
    riskLevel: RiskLevel!
    requiresHumanApproval: Boolean
    spendingLimit: SpendingLimitInput
  }

  input SpendingLimitInput {
    maxAmount: Float!
    currency: String!
    period: String!
  }

  input EndpointsInput {
    primary: String!
    healthCheck: String
    webhook: String
  }

  input CreateBindingInput {
    humanDid: String!
    agentDid: String!
    scopes: [String!]!
    spendingLimits: SpendingLimitInput
    expiresAt: DateTime!
    verificationMethod: String!
  }

  input AuthorizeInput {
    agentDid: String!
    action: ActionInput!
    context: ContextInput!
    bindingId: String
    sessionToken: String
  }

  input ActionInput {
    type: ActionType!
    name: String!
    target: String
    parameters: JSON
    amount: Float
    currency: String
  }

  input ContextInput {
    humanDid: String
    ipAddress: String
    userAgent: String
    deviceFingerprint: String
    timestamp: Int!
    nonce: String!
  }

  input AddTrustSignalInput {
    agentDid: String!
    type: SignalType!
    category: SignalCategory!
    source: String!
    signal: String!
    description: String
    weight: Float!
    evidence: String
    expiresAt: DateTime
  }

  # Phase 4 Input Types
  input DepositBondInput {
    organizationDid: String!
    agentDid: String
    amount: Float!
    currency: String
  }

  input LockEscrowInput {
    bondId: String!
    agentDid: String!
    actionType: String!
    actionName: String!
    actionAmount: Float
    actionCurrency: String
    escrowAmount: Float!
    cooldownPeriod: Int!
    authorizationId: String
  }

  input ProposeSlashInput {
    bondId: String!
    agentDid: String!
    proposerDid: String!
    proposalReason: String!
    slashAmount: Float!
    slashPercentage: Float!
    evidenceHash: String
  }

  input CreateRoundInput {
    agentDid: String!
    requestedLevel: VerificationLevel!
    requesterDid: String!
    minVerifiers: Int
    maxVerifiers: Int
  }

  input CastVoteInput {
    verifierDid: String!
    decision: VoteDecision!
    reasoning: String
    signature: String!
  }

  input IssueZKCredentialInput {
    agentDid: String!
    credentialType: ZKCredentialType!
    circuitId: String!
    publicInputs: JSON
    issuedBy: String
    expiresAt: DateTime
  }

  input SubmitTEEAttestationInput {
    agentDid: String!
    platform: TEEPlatform!
    rawQuote: String!
    enclaveInfo: JSON
  }

  # ============================================================================
  # Queries
  # ============================================================================
  type Query {
    # Identity
    agent(did: String!): Agent
    agents(limit: Int, offset: Int, verificationStatus: VerificationStatus): [Agent!]!
    organization(did: String!): Organization
    organizations(limit: Int, offset: Int): [Organization!]!
    resolveDid(did: String!): JSON

    # Binding
    binding(bindingId: String!): Binding
    bindings(agentDid: String, humanDid: String, status: BindingStatus): [Binding!]!
    session(sessionId: String!): Session

    # Monitoring
    events(agentDid: String!, from: DateTime, to: DateTime, actionType: ActionType, limit: Int): [AgentEvent!]!
    riskAssessment(agentDid: String!): RiskAssessment

    # Reputation
    reputation(agentDid: String!): ReputationScore
    trustSignals(agentDid: String!, type: SignalType, category: SignalCategory, limit: Int): [TrustSignal!]!
    leaderboard(limit: Int, offset: Int, minInteractions: Int): [LeaderboardEntry!]!
    badges(agentDid: String!): [Badge!]!

    # Authorization
    policies(enabled: Boolean): [Policy!]!

    # DVN (Phase 4)
    verifier(did: String!): Verifier
    verifiers(status: VerifierStatus): [Verifier!]!
    verificationRound(id: String!): VerificationRound
    verificationRounds(agentDid: String!): [VerificationRound!]!

    # ZK (Phase 4)
    zkCredential(id: String!): ZKCredential
    zkCredentials(agentDid: String!): [ZKCredential!]!
    zkCircuits: [ZKCircuit!]!

    # TEE (Phase 4)
    teeAttestation(id: String!): TEEAttestation
    teeAttestations(agentDid: String!): [TEEAttestation!]!
    approvedEnclaves: [EnclaveMeasurement!]!

    # Escrow (Phase 4)
    bond(id: String!): Bond
    bonds(organizationDid: String!): [Bond!]!
    escrow(id: String!): Escrow
    escrows(agentDid: String!): [Escrow!]!
    escrowCheck(agentDid: String!, actionType: String!, actionAmount: Float): EscrowCheckResult!
    slashEvent(id: String!): SlashEvent
    slashEvents(agentDid: String): [SlashEvent!]!
  }

  # ============================================================================
  # Mutations
  # ============================================================================
  type Mutation {
    # Identity
    registerAgent(input: RegisterAgentInput!): Agent!
    updateAgentCard(agentDid: String!, card: JSON!): Agent!
    requestVerification(agentDid: String!, level: VerificationLevel!): VerificationInfo!

    # Binding
    createBinding(input: CreateBindingInput!): Binding!
    revokeBinding(bindingId: String!): Binding!
    createSession(bindingId: String!): Session!

    # Authorization
    authorize(input: AuthorizeInput!): AuthorizationResult!
    createPolicy(name: String!, description: String, policyRego: String!, appliesTo: [String!]!): Policy!

    # Monitoring
    logEvent(agentDid: String!, action: ActionInput!, result: JSON!, context: ContextInput): AgentEvent!
    activateKillSwitch(agentDid: String!, reason: String!): Boolean!
    deactivateKillSwitch(agentDid: String!): Boolean!

    # Reputation
    addTrustSignal(input: AddTrustSignalInput!): TrustSignal!
    awardBadge(agentDid: String!, badgeType: String!): Badge!

    # DVN (Phase 4)
    registerVerifier(did: String!, name: String!, operatorOrgDid: String!, bondId: String!): Verifier!
    createVerificationRound(input: CreateRoundInput!): VerificationRound!
    castVerificationVote(roundId: String!, input: CastVoteInput!): VerificationVote!
    tallyRound(roundId: String!): VerificationRound!

    # ZK (Phase 4)
    issueZKCredential(input: IssueZKCredentialInput!): ZKCredential!
    revokeZKCredential(id: String!): ZKCredential!
    verifyZKProof(circuitId: String!, proof: JSON!, publicSignals: [String!]!): ZKProof!

    # TEE (Phase 4)
    submitTEEAttestation(input: SubmitTEEAttestationInput!): TEEAttestation!
    refreshTEEAttestation(attestationId: String!, rawQuote: String!): TEEAttestation!
    registerEnclave(mrEnclave: String!, mrSigner: String!, name: String!, version: String): EnclaveMeasurement!

    # Escrow (Phase 4)
    depositBond(input: DepositBondInput!): Bond!
    releaseBond(bondId: String!): Bond!
    lockEscrow(input: LockEscrowInput!): Escrow!
    releaseEscrow(escrowId: String!): Escrow!
    proposeSlash(input: ProposeSlashInput!): SlashEvent!
    executeSlash(slashEventId: String!): SlashEvent!
  }

  # ============================================================================
  # Subscriptions
  # ============================================================================
  type Subscription {
    # Real-time agent events
    agentEventOccurred(agentDid: String!): AgentEvent!

    # Risk score changes
    riskScoreChanged(agentDid: String!): RiskAssessment!

    # Binding status changes
    bindingStatusChanged(agentDid: String): Binding!

    # Kill switch activations
    killSwitchActivated: Agent!

    # Reputation changes
    reputationChanged(agentDid: String!): ReputationScore!

    # Phase 4 Subscriptions
    verificationRoundUpdated(agentDid: String): VerificationRound!
    verificationVoteCast(roundId: String!): VerificationVote!
    bondStatusChanged(organizationDid: String): Bond!
    slashProposed(agentDid: String): SlashEvent!
    teeAttestationExpiring(agentDid: String): TEEAttestation!
  }
`;
