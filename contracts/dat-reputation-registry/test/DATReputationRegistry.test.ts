import { expect } from "chai";
import { ethers } from "hardhat";
import { DATReputationRegistry } from "../typechain-types";
import { SignerWithAddress } from "@nomicfoundation/hardhat-ethers/signers";

describe("DATReputationRegistry", function () {
  let registry: DATReputationRegistry;
  let owner: SignerWithAddress;
  let nonOwner: SignerWithAddress;

  // Sample agent IDs (keccak256 hashes of DIDs)
  const agentId1 = ethers.keccak256(ethers.toUtf8Bytes("did:dat:testnet:agent_abc123"));
  const agentId2 = ethers.keccak256(ethers.toUtf8Bytes("did:dat:testnet:agent_def456"));
  const agentId3 = ethers.keccak256(ethers.toUtf8Bytes("did:dat:testnet:agent_ghi789"));

  beforeEach(async function () {
    [owner, nonOwner] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("DATReputationRegistry");
    registry = await Factory.deploy();
    await registry.waitForDeployment();
  });

  describe("registerAgent", function () {
    it("should register an agent and emit AgentRegistered event", async function () {
      const trustScore = 7550n; // 75.50

      const tx = await registry.registerAgent(agentId1, trustScore);
      const receipt = await tx.wait();

      // Check event
      await expect(tx)
        .to.emit(registry, "AgentRegistered")
        .withArgs(agentId1, 1n, trustScore);

      // Check stored data
      const [tokenId, score, registered, lastUpdated] = await registry.getAgent(agentId1);
      expect(tokenId).to.equal(1n);
      expect(score).to.equal(trustScore);
      expect(registered).to.be.true;
      expect(lastUpdated).to.be.greaterThan(0n);
    });

    it("should auto-increment token IDs", async function () {
      await registry.registerAgent(agentId1, 5000n);
      await registry.registerAgent(agentId2, 6000n);

      const [tokenId1] = await registry.getAgent(agentId1);
      const [tokenId2] = await registry.getAgent(agentId2);

      expect(tokenId1).to.equal(1n);
      expect(tokenId2).to.equal(2n);
    });

    it("should revert on duplicate registration", async function () {
      await registry.registerAgent(agentId1, 5000n);

      await expect(registry.registerAgent(agentId1, 6000n))
        .to.be.revertedWith("Already registered");
    });

    it("should revert if score exceeds 10000", async function () {
      await expect(registry.registerAgent(agentId1, 10001n))
        .to.be.revertedWith("Score exceeds maximum");
    });
  });

  describe("updateScore", function () {
    beforeEach(async function () {
      await registry.registerAgent(agentId1, 5000n);
    });

    it("should update score and emit ScoreUpdated event", async function () {
      const newScore = 8200n; // 82.00
      const pillars: [bigint, bigint, bigint, bigint] = [8500n, 7800n, 7000n, 9000n];

      const tx = await registry.updateScore(agentId1, newScore, pillars);

      await expect(tx)
        .to.emit(registry, "ScoreUpdated")
        .withArgs(agentId1, newScore, await getBlockTimestamp(tx));

      const [, score] = await registry.getScore(agentId1);
      // score is the first return value
      const result = await registry.getScore(agentId1);
      expect(result[0]).to.equal(newScore);
    });

    it("should revert on unregistered agent", async function () {
      await expect(
        registry.updateScore(agentId2, 7000n, [7000n, 7000n, 7000n, 7000n])
      ).to.be.revertedWith("Not registered");
    });
  });

  describe("batchUpdateScores", function () {
    beforeEach(async function () {
      await registry.registerAgent(agentId1, 5000n);
      await registry.registerAgent(agentId2, 6000n);
    });

    it("should batch update and emit BatchUpdated event", async function () {
      const tx = await registry.batchUpdateScores(
        [agentId1, agentId2],
        [7500n, 8000n]
      );

      await expect(tx).to.emit(registry, "BatchUpdated");

      const score1 = await registry.getScore(agentId1);
      const score2 = await registry.getScore(agentId2);
      expect(score1[0]).to.equal(7500n);
      expect(score2[0]).to.equal(8000n);
    });

    it("should skip unregistered agents in batch", async function () {
      await registry.batchUpdateScores(
        [agentId1, agentId3], // agentId3 not registered
        [7500n, 8000n]
      );

      const score1 = await registry.getScore(agentId1);
      expect(score1[0]).to.equal(7500n);

      // agentId3 should still be unregistered
      const agent3 = await registry.getAgent(agentId3);
      expect(agent3[2]).to.be.false; // registered = false
    });

    it("should revert on length mismatch", async function () {
      await expect(
        registry.batchUpdateScores([agentId1, agentId2], [7500n])
      ).to.be.revertedWith("Length mismatch");
    });
  });

  describe("getScore and getAgent", function () {
    it("should return zeros for unregistered agent", async function () {
      const score = await registry.getScore(agentId1);
      expect(score[0]).to.equal(0n); // trustScore
      expect(score[1]).to.equal(0n); // lastUpdated

      const agent = await registry.getAgent(agentId1);
      expect(agent[0]).to.equal(0n); // tokenId
      expect(agent[2]).to.be.false;  // registered
    });
  });

  describe("authorization", function () {
    it("should prevent non-owner from calling registerAgent", async function () {
      await expect(
        registry.connect(nonOwner).registerAgent(agentId1, 5000n)
      ).to.be.revertedWith("Not authorized");
    });

    it("should prevent non-owner from calling updateScore", async function () {
      await registry.registerAgent(agentId1, 5000n);

      await expect(
        registry.connect(nonOwner).updateScore(agentId1, 7000n, [7000n, 7000n, 7000n, 7000n])
      ).to.be.revertedWith("Not authorized");
    });

    it("should prevent non-owner from calling batchUpdateScores", async function () {
      await expect(
        registry.connect(nonOwner).batchUpdateScores([agentId1], [5000n])
      ).to.be.revertedWith("Not authorized");
    });
  });

  describe("transferOwnership", function () {
    it("should transfer ownership", async function () {
      await registry.transferOwnership(nonOwner.address);
      expect(await registry.owner()).to.equal(nonOwner.address);

      // New owner can register
      await registry.connect(nonOwner).registerAgent(agentId1, 5000n);

      // Old owner cannot
      await expect(
        registry.registerAgent(agentId2, 5000n)
      ).to.be.revertedWith("Not authorized");
    });

    it("should revert transfer to zero address", async function () {
      await expect(
        registry.transferOwnership(ethers.ZeroAddress)
      ).to.be.revertedWith("Invalid address");
    });
  });
});

// Helper to get block timestamp from a transaction
async function getBlockTimestamp(tx: any): Promise<bigint> {
  const receipt = await tx.wait();
  const block = await ethers.provider.getBlock(receipt.blockNumber);
  return BigInt(block!.timestamp);
}
