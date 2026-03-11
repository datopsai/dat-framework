import { ethers } from "hardhat";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying DATReputationRegistry with account:", deployer.address);

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Account balance:", ethers.formatEther(balance), "ETH");

  const Factory = await ethers.getContractFactory("DATReputationRegistry");
  const contract = await Factory.deploy();
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  console.log("");
  console.log("=".repeat(60));
  console.log("DATReputationRegistry deployed successfully!");
  console.log("=".repeat(60));
  console.log("Contract address:", address);
  console.log("Owner (bridge wallet):", deployer.address);
  console.log("Network:", (await ethers.provider.getNetwork()).name);
  console.log("Chain ID:", (await ethers.provider.getNetwork()).chainId.toString());
  console.log("");
  console.log("Next steps:");
  console.log("1. Add to VPS .env: ERC8004_REGISTRY_ADDRESS=" + address);
  console.log("2. Add to VPS .env: ETHEREUM_PRIVATE_KEY=<deployer key>");
  console.log("3. Restart bridge service on VPS");
  console.log("");
  console.log("Verify on Etherscan (optional):");
  console.log(`  npx hardhat verify --network sepolia ${address}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
