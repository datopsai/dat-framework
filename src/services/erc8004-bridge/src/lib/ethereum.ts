// ============================================================================
// Ethereum Client — ethers.js v6 provider, signer, contract instances
// Lazy singleton pattern with graceful degradation
// ============================================================================

import { ethers } from 'ethers';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ============================================================================
// Configuration
// ============================================================================

const ETHEREUM_RPC_URL = process.env.ETHEREUM_RPC_URL || '';
const ETHEREUM_PRIVATE_KEY = process.env.ETHEREUM_PRIVATE_KEY || '';
const ERC8004_REGISTRY_ADDRESS = process.env.ERC8004_REGISTRY_ADDRESS || '';

// ============================================================================
// Singleton instances (lazy-initialized)
// ============================================================================

let _provider: ethers.JsonRpcProvider | null = null;
let _signer: ethers.Wallet | null = null;
let _contract: ethers.Contract | null = null;
let _abi: any[] | null = null;

// ============================================================================
// Configuration check
// ============================================================================

export function isEthereumConfigured(): boolean {
  return !!(ETHEREUM_RPC_URL && ETHEREUM_PRIVATE_KEY && ERC8004_REGISTRY_ADDRESS);
}

export function getEthereumConfig() {
  return {
    rpcUrl: ETHEREUM_RPC_URL ? `${ETHEREUM_RPC_URL.substring(0, 30)}...` : 'not set',
    registryAddress: ERC8004_REGISTRY_ADDRESS || 'not set',
    chainId: getChainIdFromUrl(),
    configured: isEthereumConfigured(),
  };
}

function getChainIdFromUrl(): string {
  if (ETHEREUM_RPC_URL.includes('sepolia')) return 'sepolia (11155111)';
  if (ETHEREUM_RPC_URL.includes('mainnet')) return 'mainnet (1)';
  return 'unknown';
}

// ============================================================================
// Provider
// ============================================================================

export function getProvider(): ethers.JsonRpcProvider {
  if (!_provider) {
    if (!ETHEREUM_RPC_URL) {
      throw new Error('ETHEREUM_RPC_URL not configured');
    }
    _provider = new ethers.JsonRpcProvider(ETHEREUM_RPC_URL);
  }
  return _provider;
}

// ============================================================================
// Signer (wallet)
// ============================================================================

export function getSigner(): ethers.Wallet {
  if (!_signer) {
    if (!ETHEREUM_PRIVATE_KEY) {
      throw new Error('ETHEREUM_PRIVATE_KEY not configured');
    }
    _signer = new ethers.Wallet(ETHEREUM_PRIVATE_KEY, getProvider());
  }
  return _signer;
}

// ============================================================================
// ABI loader
// ============================================================================

function loadABI(): any[] {
  if (!_abi) {
    try {
      const abiPath = join(__dirname, '..', 'contracts', 'erc8004-abi.json');
      const abiJson = readFileSync(abiPath, 'utf-8');
      _abi = JSON.parse(abiJson);
    } catch (err) {
      console.error('[Bridge] Failed to load ERC-8004 ABI:', err);
      throw new Error('Failed to load ERC-8004 contract ABI');
    }
  }
  return _abi!;
}

// ============================================================================
// Contract instance
// ============================================================================

export function getRegistryContract(): ethers.Contract {
  if (!_contract) {
    if (!ERC8004_REGISTRY_ADDRESS) {
      throw new Error('ERC8004_REGISTRY_ADDRESS not configured');
    }
    const abi = loadABI();
    _contract = new ethers.Contract(ERC8004_REGISTRY_ADDRESS, abi, getSigner());
  }
  return _contract;
}

// ============================================================================
// Utility functions
// ============================================================================

export async function getWalletBalance(): Promise<string> {
  try {
    const provider = getProvider();
    const signer = getSigner();
    const balance = await provider.getBalance(signer.address);
    return ethers.formatEther(balance);
  } catch {
    return '0';
  }
}

export async function getWalletAddress(): Promise<string> {
  try {
    return getSigner().address;
  } catch {
    return '';
  }
}

export async function getCurrentGasPrice(): Promise<{
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  gasPrice: string;
} | null> {
  try {
    const provider = getProvider();
    const feeData = await provider.getFeeData();
    return {
      maxFeePerGas: feeData.maxFeePerGas?.toString() || '0',
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas?.toString() || '0',
      gasPrice: feeData.gasPrice?.toString() || '0',
    };
  } catch {
    return null;
  }
}

/**
 * Convert a DID string to a bytes32 identifier for the ERC-8004 contract.
 * Uses keccak256 hash of the DID string.
 */
export function didToBytes32(did: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(did));
}

/**
 * Convert a trust score (0-100 float) to a uint256 value (0-10000) for on-chain storage.
 * Uses 2 decimal places of precision.
 */
export function scoreToUint256(score: number): bigint {
  return BigInt(Math.round(score * 100));
}
