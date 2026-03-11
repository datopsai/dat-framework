// ============================================================================
// Memory Store — pgvector CRUD + hybrid semantic search
// Persistence layer for long-term agent memories with vector embeddings
// Falls back to text ILIKE search when embeddings are unavailable
// ============================================================================

import { logger } from '../index';
import { prisma, Prisma } from '../lib/prisma';
import { EmbeddingService } from './embeddingService';
import {
  AgentMemoryRecord,
  MemorySearchResult,
  EMBEDDING_DIMENSIONS,
  MEMORY_TOP_K,
  MEMORY_INJECT_COUNT,
  MEMORY_SIMILARITY_WEIGHT,
  MEMORY_RECENCY_WEIGHT,
  MEMORY_RECENCY_HALF_LIFE_DAYS,
  MEMORY_MAX_PER_USER,
  MEMORY_IMPORTANCE_BOOST,
} from '../types';

export class MemoryStore {
  private embeddingService: EmbeddingService;

  constructor(embeddingService: EmbeddingService) {
    this.embeddingService = embeddingService;
  }

  // ============================================================================
  // Store
  // ============================================================================

  /**
   * Store a new memory. Embeds the content and stores the vector via raw SQL.
   */
  async storeMemory(params: {
    userKey: string;
    taskId?: string;
    goal: string;
    result?: string;
    status?: string;
    category?: string;
    tags?: string[];
    importance?: number;
    metadata?: Record<string, unknown>;
  }): Promise<AgentMemoryRecord> {
    const content = params.result
      ? `${params.goal}\n\nResult: ${params.result}`
      : params.goal;

    // Create the Prisma record first
    const memory = await prisma.agentMemory.create({
      data: {
        userKey: params.userKey,
        taskId: params.taskId || null,
        content,
        goal: params.goal,
        result: params.result || null,
        status: params.status || 'completed',
        category: params.category || 'general',
        tags: params.tags || [],
        importance: params.importance ?? 0.5,
        metadata: (params.metadata || {}) as any,
      },
    });

    // Embed and store vector (fire-and-forget — embedding failure doesn't block storage)
    try {
      const embeddingResult = await this.embeddingService.embed(content);
      if (embeddingResult) {
        const vectorStr = `[${embeddingResult.vector.join(',')}]`;
        await prisma.$executeRawUnsafe(
          `UPDATE agent_memories SET embedding = $1::vector WHERE id = $2`,
          vectorStr,
          memory.id,
        );
      }
    } catch (error: any) {
      logger.warn('Failed to store embedding for memory', { memoryId: memory.id, error: error.message });
    }

    // Auto-prune if user exceeds max memories
    this.pruneOldMemories(params.userKey).catch(() => { /* fire-and-forget */ });

    return this.toRecord(memory);
  }

  // ============================================================================
  // Search (Hybrid: cosine similarity + recency decay)
  // ============================================================================

  /**
   * Search memories by semantic similarity with hybrid scoring.
   * Falls back to text ILIKE search when embeddings are unavailable.
   */
  async searchMemories(
    query: string,
    userKey: string,
    limit: number = MEMORY_TOP_K,
  ): Promise<MemorySearchResult[]> {
    // Try vector search first
    const embeddingResult = await this.embeddingService.embed(query);

    if (embeddingResult) {
      return this.vectorSearch(embeddingResult.vector, userKey, limit);
    }

    // Fallback: text search
    return this.textSearch(query, userKey, limit);
  }

  /**
   * Vector-based cosine similarity search with hybrid scoring.
   */
  private async vectorSearch(
    queryVector: number[],
    userKey: string,
    limit: number,
  ): Promise<MemorySearchResult[]> {
    try {
      const vectorStr = `[${queryVector.join(',')}]`;

      // Raw SQL: cosine similarity search via pgvector
      // Only search memories that HAVE embeddings
      const rows = await prisma.$queryRawUnsafe<Array<{
        id: string;
        user_key: string;
        task_id: string | null;
        content: string;
        goal: string;
        result: string | null;
        status: string;
        category: string;
        tags: string[];
        importance: any; // Decimal
        metadata: any;
        created_at: Date;
        updated_at: Date;
        similarity: number;
      }>>(
        `SELECT
          id, user_key, task_id, content, goal, result, status, category, tags,
          importance, metadata, created_at, updated_at,
          1 - (embedding <=> $1::vector) AS similarity
        FROM agent_memories
        WHERE user_key = $2
          AND embedding IS NOT NULL
        ORDER BY embedding <=> $1::vector
        LIMIT $3`,
        vectorStr,
        userKey,
        limit,
      );

      return rows.map(row => {
        const memory = this.rowToRecord(row);
        const similarity = Number(row.similarity) || 0;
        const recencyScore = this.computeRecency(memory.createdAt);
        const importanceBoost = Number(memory.importance) > 0.7 ? MEMORY_IMPORTANCE_BOOST : 0;
        const combinedScore = (similarity * MEMORY_SIMILARITY_WEIGHT) +
                              (recencyScore * MEMORY_RECENCY_WEIGHT) +
                              importanceBoost;

        return { memory, similarity, recencyScore, combinedScore };
      }).sort((a, b) => b.combinedScore - a.combinedScore);
    } catch (error: any) {
      logger.warn('Vector search failed, falling back to text search', { error: error.message });
      return this.textSearch('', userKey, limit);
    }
  }

  /**
   * Fallback text search using ILIKE when embeddings are unavailable.
   */
  private async textSearch(
    query: string,
    userKey: string,
    limit: number,
  ): Promise<MemorySearchResult[]> {
    try {
      let memories;
      if (query && query.trim().length > 0) {
        // Split query into words for broader matching
        const words = query.trim().split(/\s+/).slice(0, 5); // Max 5 words
        const conditions = words.map(word =>
          Prisma.sql`content ILIKE ${'%' + word + '%'}`
        );

        memories = await prisma.$queryRawUnsafe<Array<{
          id: string;
          user_key: string;
          task_id: string | null;
          content: string;
          goal: string;
          result: string | null;
          status: string;
          category: string;
          tags: string[];
          importance: any;
          metadata: any;
          created_at: Date;
          updated_at: Date;
        }>>(
          `SELECT id, user_key, task_id, content, goal, result, status, category, tags,
                  importance, metadata, created_at, updated_at
           FROM agent_memories
           WHERE user_key = $1
             AND (${words.map((_, i) => `content ILIKE $${i + 2}`).join(' OR ')})
           ORDER BY created_at DESC
           LIMIT $${words.length + 2}`,
          userKey,
          ...words.map(w => `%${w}%`),
          limit,
        );
      } else {
        // No query — return most recent
        memories = await prisma.$queryRawUnsafe<Array<{
          id: string;
          user_key: string;
          task_id: string | null;
          content: string;
          goal: string;
          result: string | null;
          status: string;
          category: string;
          tags: string[];
          importance: any;
          metadata: any;
          created_at: Date;
          updated_at: Date;
        }>>(
          `SELECT id, user_key, task_id, content, goal, result, status, category, tags,
                  importance, metadata, created_at, updated_at
           FROM agent_memories
           WHERE user_key = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          userKey,
          limit,
        );
      }

      return memories.map(row => {
        const memory = this.rowToRecord(row);
        const recencyScore = this.computeRecency(memory.createdAt);
        return {
          memory,
          similarity: 0, // No vector similarity for text search
          recencyScore,
          combinedScore: recencyScore, // Pure recency for text search
        };
      });
    } catch (error: any) {
      logger.warn('Text search failed', { error: error.message });
      return [];
    }
  }

  // ============================================================================
  // List / Delete / Prune
  // ============================================================================

  /**
   * List recent memories for a user, optionally filtered by category.
   */
  async listMemories(
    userKey: string,
    limit: number = 20,
    category?: string,
  ): Promise<AgentMemoryRecord[]> {
    const where: any = { userKey };
    if (category) where.category = category;

    const memories = await prisma.agentMemory.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return memories.map(m => this.toRecord(m));
  }

  /**
   * Delete a memory by ID with ownership check.
   */
  async deleteMemory(id: string, userKey: string): Promise<boolean> {
    try {
      const result = await prisma.agentMemory.deleteMany({
        where: { id, userKey },
      });
      return result.count > 0;
    } catch {
      return false;
    }
  }

  /**
   * Auto-prune oldest memories when user exceeds MEMORY_MAX_PER_USER.
   */
  async pruneOldMemories(userKey: string): Promise<number> {
    try {
      const count = await prisma.agentMemory.count({ where: { userKey } });
      if (count <= MEMORY_MAX_PER_USER) return 0;

      const excess = count - MEMORY_MAX_PER_USER;

      // Find the oldest memories to delete
      const oldest = await prisma.agentMemory.findMany({
        where: { userKey },
        orderBy: { createdAt: 'asc' },
        take: excess,
        select: { id: true },
      });

      if (oldest.length === 0) return 0;

      const result = await prisma.agentMemory.deleteMany({
        where: { id: { in: oldest.map(m => m.id) } },
      });

      logger.info(`Pruned ${result.count} old memories for user ${userKey}`);
      return result.count;
    } catch (error: any) {
      logger.warn('Memory pruning failed', { userKey, error: error.message });
      return 0;
    }
  }

  // ============================================================================
  // Context Injection — for system prompt
  // ============================================================================

  /**
   * Get the top N relevant memories formatted for system prompt injection.
   */
  async getRelevantContext(
    goal: string,
    userKey: string,
    count: number = MEMORY_INJECT_COUNT,
  ): Promise<string[]> {
    try {
      const results = await this.searchMemories(goal, userKey, count);
      if (results.length === 0) return [];

      return results.slice(0, count).map(r => {
        const daysAgo = Math.round((Date.now() - r.memory.createdAt.getTime()) / (1000 * 60 * 60 * 24));
        const timeLabel = daysAgo === 0 ? 'today' : daysAgo === 1 ? 'yesterday' : `${daysAgo} days ago`;
        const resultSnippet = r.memory.result
          ? r.memory.result.slice(0, 300).replace(/\n/g, ' ')
          : '(no result)';
        return `- [${timeLabel}] "${r.memory.goal}" → ${resultSnippet}`;
      });
    } catch (error: any) {
      logger.warn('Failed to load relevant memories', { error: error.message });
      return [];
    }
  }

  // ============================================================================
  // Helpers
  // ============================================================================

  /**
   * Compute recency score with exponential decay (14-day half-life).
   */
  private computeRecency(createdAt: Date): number {
    const ageMs = Date.now() - createdAt.getTime();
    const ageDays = ageMs / (1000 * 60 * 60 * 24);
    // Exponential decay: score = 0.5^(ageDays / halfLife)
    return Math.pow(0.5, ageDays / MEMORY_RECENCY_HALF_LIFE_DAYS);
  }

  /**
   * Convert a Prisma model to AgentMemoryRecord.
   */
  private toRecord(m: any): AgentMemoryRecord {
    return {
      id: m.id,
      userKey: m.userKey,
      taskId: m.taskId || undefined,
      content: m.content,
      goal: m.goal,
      result: m.result || undefined,
      status: m.status,
      category: m.category,
      tags: m.tags || [],
      importance: Number(m.importance),
      metadata: (m.metadata as Record<string, unknown>) || {},
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    };
  }

  /**
   * Convert a raw SQL row to AgentMemoryRecord.
   */
  private rowToRecord(row: any): AgentMemoryRecord {
    return {
      id: row.id,
      userKey: row.user_key,
      taskId: row.task_id || undefined,
      content: row.content,
      goal: row.goal,
      result: row.result || undefined,
      status: row.status,
      category: row.category,
      tags: row.tags || [],
      importance: Number(row.importance),
      metadata: (row.metadata as Record<string, unknown>) || {},
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
