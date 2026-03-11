// ============================================================================
// DAT Audit Storage - Hash & Integrity Service
// Provides tamper-evident audit log chaining
// ============================================================================

import { createHash } from 'crypto';
import Redis from 'ioredis';
import { AuditLogEntry } from './s3Client';

// ============================================================================
// Types
// ============================================================================

export interface HashChainEntry {
  logId: string;
  hash: string;
  previousHash: string;
  timestamp: Date;
  agentDid: string;
}

export interface IntegrityVerification {
  valid: boolean;
  checkedCount: number;
  firstInvalidAt?: string;
  errors: string[];
}

// ============================================================================
// Hash Service
// ============================================================================

export class HashService {
  private redis: Redis;
  private chainPrefix = 'dat:audit:chain:';

  constructor(redis: Redis) {
    this.redis = redis;
  }

  // ==========================================================================
  // Hash Generation
  // ==========================================================================

  /**
   * Generate SHA-256 hash of audit log entry
   */
  hashEntry(entry: AuditLogEntry): string {
    const content = JSON.stringify({
      id: entry.id,
      agentDid: entry.agentDid,
      eventType: entry.eventType,
      action: entry.action,
      timestamp: entry.timestamp.toISOString(),
      data: entry.data,
      metadata: entry.metadata,
    });

    return createHash('sha256').update(content).digest('hex');
  }

  /**
   * Generate chain hash including previous hash
   */
  generateChainHash(currentHash: string, previousHash: string): string {
    return createHash('sha256')
      .update(`${previousHash}:${currentHash}`)
      .digest('hex');
  }

  // ==========================================================================
  // Chain Management
  // ==========================================================================

  /**
   * Add entry to hash chain and return the chain hash
   */
  async addToChain(entry: AuditLogEntry): Promise<string> {
    const entryHash = this.hashEntry(entry);
    const chainKey = `${this.chainPrefix}${entry.agentDid}`;

    // Get previous hash
    const previousEntry = await this.redis.lindex(chainKey, 0);
    const previousHash = previousEntry
      ? JSON.parse(previousEntry).hash
      : 'genesis';

    // Generate chain hash
    const chainHash = this.generateChainHash(entryHash, previousHash);

    const chainEntry: HashChainEntry = {
      logId: entry.id,
      hash: chainHash,
      previousHash,
      timestamp: entry.timestamp,
      agentDid: entry.agentDid,
    };

    // Add to chain (prepend for LIFO access)
    await this.redis.lpush(chainKey, JSON.stringify(chainEntry));

    // Keep chain bounded (last 100000 entries)
    await this.redis.ltrim(chainKey, 0, 99999);

    return chainHash;
  }

  /**
   * Get latest chain hash for an agent
   */
  async getLatestHash(agentDid: string): Promise<string | null> {
    const chainKey = `${this.chainPrefix}${agentDid}`;
    const latest = await this.redis.lindex(chainKey, 0);

    if (!latest) return null;
    return JSON.parse(latest).hash;
  }

  /**
   * Get chain entries for an agent
   */
  async getChainEntries(
    agentDid: string,
    limit: number = 100
  ): Promise<HashChainEntry[]> {
    const chainKey = `${this.chainPrefix}${agentDid}`;
    const entries = await this.redis.lrange(chainKey, 0, limit - 1);

    return entries.map((e) => JSON.parse(e));
  }

  // ==========================================================================
  // Integrity Verification
  // ==========================================================================

  /**
   * Verify the integrity of an agent's audit chain
   */
  async verifyChain(
    agentDid: string,
    limit: number = 1000
  ): Promise<IntegrityVerification> {
    const entries = await this.getChainEntries(agentDid, limit);

    if (entries.length === 0) {
      return {
        valid: true,
        checkedCount: 0,
        errors: [],
      };
    }

    const errors: string[] = [];
    let firstInvalidAt: string | undefined;

    // Verify chain linkage (entries are in reverse order)
    for (let i = 0; i < entries.length - 1; i++) {
      const current = entries[i];
      const previous = entries[i + 1];

      if (current.previousHash !== previous.hash) {
        if (!firstInvalidAt) {
          firstInvalidAt = current.logId;
        }
        errors.push(
          `Chain break at ${current.logId}: expected previous hash ${previous.hash}, got ${current.previousHash}`
        );
      }
    }

    // Verify genesis
    const oldest = entries[entries.length - 1];
    if (oldest.previousHash !== 'genesis' && entries.length < limit) {
      errors.push(
        `Invalid genesis: expected "genesis", got "${oldest.previousHash}"`
      );
    }

    return {
      valid: errors.length === 0,
      checkedCount: entries.length,
      firstInvalidAt,
      errors,
    };
  }

  /**
   * Verify a specific entry's hash
   */
  async verifyEntry(entry: AuditLogEntry, expectedHash: string): Promise<boolean> {
    const computedHash = this.hashEntry(entry);

    // Get the chain entry to check the full chain hash
    const chainKey = `${this.chainPrefix}${entry.agentDid}`;
    const entries = await this.redis.lrange(chainKey, 0, -1);

    for (const e of entries) {
      const chainEntry: HashChainEntry = JSON.parse(e);
      if (chainEntry.logId === entry.id) {
        const expectedChainHash = this.generateChainHash(
          computedHash,
          chainEntry.previousHash
        );
        return expectedChainHash === expectedHash;
      }
    }

    return false;
  }

  // ==========================================================================
  // Merkle Root Generation
  // ==========================================================================

  /**
   * Generate Merkle root for a batch of entries (for batch verification)
   */
  generateMerkleRoot(entries: AuditLogEntry[]): string {
    if (entries.length === 0) {
      return createHash('sha256').update('empty').digest('hex');
    }

    let hashes = entries.map((e) => this.hashEntry(e));

    // Build Merkle tree
    while (hashes.length > 1) {
      const newLevel: string[] = [];
      for (let i = 0; i < hashes.length; i += 2) {
        const left = hashes[i];
        const right = i + 1 < hashes.length ? hashes[i + 1] : left;
        const combined = createHash('sha256')
          .update(`${left}${right}`)
          .digest('hex');
        newLevel.push(combined);
      }
      hashes = newLevel;
    }

    return hashes[0];
  }

  /**
   * Store daily Merkle root
   */
  async storeDailyMerkleRoot(
    agentDid: string,
    date: Date,
    root: string,
    entryCount: number
  ): Promise<void> {
    const dateStr = date.toISOString().split('T')[0];
    const key = `dat:audit:merkle:${agentDid}:${dateStr}`;

    await this.redis.hset(key, {
      root,
      entryCount: entryCount.toString(),
      generatedAt: new Date().toISOString(),
    });

    // Keep for 1 year
    await this.redis.expire(key, 365 * 24 * 60 * 60);
  }

  /**
   * Get daily Merkle root
   */
  async getDailyMerkleRoot(
    agentDid: string,
    date: Date
  ): Promise<{ root: string; entryCount: number; generatedAt: string } | null> {
    const dateStr = date.toISOString().split('T')[0];
    const key = `dat:audit:merkle:${agentDid}:${dateStr}`;

    const data = await this.redis.hgetall(key);
    if (!data.root) return null;

    return {
      root: data.root,
      entryCount: parseInt(data.entryCount),
      generatedAt: data.generatedAt,
    };
  }
}
