// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title DATReputationRegistry
 * @notice On-chain reputation registry for the DAT (Decentralized Agent Trust) platform.
 *         Stores trust scores computed by DAT's ML-powered behavioral scoring engine.
 *         Designed to match the ABI expected by the DAT ERC-8004 bridge service.
 *
 * @dev Trust scores are stored as uint256 in range 0-10000, representing 0.00-100.00.
 *      Agent IDs are bytes32 (keccak256 hash of the agent's DID).
 *      Each registered agent receives a unique sequential token ID.
 *
 *      Only the contract owner (the bridge service wallet) can write scores.
 *      Anyone can read scores via getScore() and getAgent().
 */
contract DATReputationRegistry {
    struct Agent {
        uint256 tokenId;
        uint256 trustScore;
        bool registered;
        uint256 lastUpdated;
    }

    mapping(bytes32 => Agent) private agents;
    uint256 private nextTokenId = 1;
    address public owner;

    // Events matching the bridge service ABI
    event AgentRegistered(bytes32 indexed agentId, uint256 tokenId, uint256 trustScore);
    event ScoreUpdated(bytes32 indexed agentId, uint256 trustScore, uint256 timestamp);
    event BatchUpdated(bytes32 indexed batchId, uint256 count, uint256 timestamp);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not authorized");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    /**
     * @notice Register a new agent with an initial trust score.
     * @param agentId keccak256 hash of the agent's DID (e.g., did:dat:testnet:agent_abc123)
     * @param trustScore Initial trust score (0-10000, representing 0.00-100.00)
     * @return tokenId The unique sequential token ID assigned to this agent
     */
    function registerAgent(bytes32 agentId, uint256 trustScore) external onlyOwner returns (uint256) {
        require(!agents[agentId].registered, "Already registered");
        require(trustScore <= 10000, "Score exceeds maximum");

        uint256 tokenId = nextTokenId++;
        agents[agentId] = Agent(tokenId, trustScore, true, block.timestamp);

        emit AgentRegistered(agentId, tokenId, trustScore);
        return tokenId;
    }

    /**
     * @notice Update an agent's trust score with pillar breakdown.
     * @param agentId keccak256 hash of the agent's DID
     * @param trustScore Updated overall trust score (0-10000)
     * @param pillarScores Array of 4 pillar scores [reliability, performance, compliance, security]
     *        Each in range 0-10000. Accepted for ABI compatibility but not stored on-chain
     *        to minimize gas costs. The authoritative pillar data lives in the DAT platform.
     */
    function updateScore(
        bytes32 agentId,
        uint256 trustScore,
        uint256[4] calldata pillarScores
    ) external onlyOwner {
        require(agents[agentId].registered, "Not registered");
        require(trustScore <= 10000, "Score exceeds maximum");

        agents[agentId].trustScore = trustScore;
        agents[agentId].lastUpdated = block.timestamp;

        emit ScoreUpdated(agentId, trustScore, block.timestamp);
    }

    /**
     * @notice Batch update trust scores for multiple agents.
     * @param agentIds Array of agent ID hashes
     * @param scores Array of trust scores (must be same length as agentIds)
     */
    function batchUpdateScores(
        bytes32[] calldata agentIds,
        uint256[] calldata scores
    ) external onlyOwner {
        require(agentIds.length == scores.length, "Length mismatch");

        bytes32 batchId = keccak256(abi.encodePacked(block.timestamp, agentIds.length));

        for (uint256 i = 0; i < agentIds.length; i++) {
            if (agents[agentIds[i]].registered && scores[i] <= 10000) {
                agents[agentIds[i]].trustScore = scores[i];
                agents[agentIds[i]].lastUpdated = block.timestamp;
            }
        }

        emit BatchUpdated(batchId, agentIds.length, block.timestamp);
    }

    /**
     * @notice Get an agent's trust score and last update timestamp.
     * @param agentId keccak256 hash of the agent's DID
     * @return trustScore The agent's trust score (0-10000)
     * @return lastUpdated Unix timestamp of last score update
     */
    function getScore(bytes32 agentId) external view returns (uint256, uint256) {
        return (agents[agentId].trustScore, agents[agentId].lastUpdated);
    }

    /**
     * @notice Get full agent details.
     * @param agentId keccak256 hash of the agent's DID
     * @return tokenId The agent's unique token ID (0 if not registered)
     * @return trustScore The agent's trust score (0-10000)
     * @return registered Whether the agent is registered
     * @return lastUpdated Unix timestamp of last score update
     */
    function getAgent(bytes32 agentId) external view returns (uint256, uint256, bool, uint256) {
        Agent memory a = agents[agentId];
        return (a.tokenId, a.trustScore, a.registered, a.lastUpdated);
    }

    /**
     * @notice Transfer contract ownership (e.g., to a new bridge wallet).
     * @param newOwner Address of the new owner
     */
    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "Invalid address");
        owner = newOwner;
    }
}
