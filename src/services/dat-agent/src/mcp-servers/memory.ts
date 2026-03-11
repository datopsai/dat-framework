// ============================================================================
// Built-in MCP Server: Memory (8th server)
// Provides semantic RAG memory tools: recall, remember, list_memories, forget
// Requires TaskContext for userKey derivation
// ============================================================================

import { logger } from '../index';
import { MCPToolDefinition, ToolResult, TaskContext } from '../types';
import { MemoryStore } from '../services/memoryStore';
import { truncateOutput } from '../lib/networkSecurity';

// Singleton — set by orchestrator at startup
let memoryStore: MemoryStore | null = null;
// Per-task user key — set by orchestrator before each task's ReAct loop
let currentTaskUserKey: string | null = null;

export function setMemoryStore(store: MemoryStore): void {
  memoryStore = store;
}

/**
 * Set the current task's user key for memory operations.
 * Must be called by orchestrator before each task so memory tools
 * know which user's memories to access (esp. for Telegram chatId-based keys).
 */
export function setMemoryUserKey(userKey: string): void {
  currentTaskUserKey = userKey;
}

/** Get the current memory store instance (for direct access from skills) */
export function getMemoryStore(): MemoryStore | null {
  return memoryStore;
}

/** Get the current task's user key (for direct memory access from skills) */
export function getMemoryUserKey(): string | null {
  return currentTaskUserKey;
}

// ============================================================================
// Tool Definitions
// ============================================================================

export const MEMORY_TOOLS: MCPToolDefinition[] = [
  {
    name: 'recall',
    description: 'Search your long-term memory for past tasks, conversations, and knowledge. Uses semantic similarity to find the most relevant memories. Use this when the user asks about something from a previous session or when you need historical context (e.g., "What flight prices did I find last week?", "What\'s my wife\'s name?").',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for in memory (natural language query)' },
        limit: { type: 'number', description: 'Maximum number of results (default: 5, max: 20)' },
      },
      required: ['query'],
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'remember',
    description: 'Manually store an important fact or piece of information in long-term memory. Use this when the user explicitly asks you to remember something (e.g., "Remember that my wife\'s name is Jane", "Remember I prefer window seats").',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'The information to remember' },
        category: { type: 'string', description: 'Category: general, web, email, file, browser, delegation, preference (default: general)' },
        importance: { type: 'number', description: 'Importance from 0.0 to 1.0 (default: 0.7 for manual memories)' },
        tags: { type: 'string', description: 'Comma-separated tags for this memory (e.g., "travel,flights,dublin")' },
      },
      required: ['content'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'list_memories',
    description: 'List your recent memories, optionally filtered by category. Shows the most recent memories stored in long-term memory.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Number of memories to return (default: 10, max: 50)' },
        category: { type: 'string', description: 'Filter by category: general, web, email, file, browser, delegation, preference' },
      },
    },
    riskLevel: 'low',
    requiresApproval: false,
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'forget',
    description: 'Delete a specific memory by its ID. Use this when the user asks to forget or remove a stored memory.',
    inputSchema: {
      type: 'object',
      properties: {
        memory_id: { type: 'string', description: 'The ID of the memory to delete' },
      },
      required: ['memory_id'],
    },
    riskLevel: 'medium',
    requiresApproval: false,
    minSandboxLevel: 'OPEN',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

export async function executeMemoryTool(
  toolName: string,
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  if (!memoryStore) {
    return {
      success: false,
      output: '',
      error: 'Memory store not initialized. Memory tools are not available.',
    };
  }

  // Use per-task userKey set by orchestrator, fall back to taskContext.createdBy
  const resolvedUserKey = currentTaskUserKey || (taskContext ? `user:${taskContext.createdBy}` : null);
  if (!resolvedUserKey) {
    return {
      success: false,
      output: '',
      error: 'Task context required for memory operations (cannot determine user identity).',
    };
  }

  try {
    switch (toolName) {
      case 'recall':
        return await handleRecall(resolvedUserKey, args);
      case 'remember':
        return await handleRemember(resolvedUserKey, args, taskContext);
      case 'list_memories':
        return await handleListMemories(resolvedUserKey, args);
      case 'forget':
        return await handleForget(resolvedUserKey, args);
      default:
        return { success: false, output: '', error: `Unknown memory tool: ${toolName}` };
    }
  } catch (error: any) {
    logger.error(`Memory tool error: ${toolName}`, { error: error.message });
    return { success: false, output: '', error: `Memory operation failed: ${error.message}` };
  }
}

// ============================================================================
// Tool Handlers
// ============================================================================

async function handleRecall(
  userKey: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const query = String(args.query || '');
  if (!query.trim()) {
    return { success: false, output: '', error: 'Query parameter is required for recall.' };
  }

  const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);
  const results = await memoryStore!.searchMemories(query, userKey, limit);

  if (results.length === 0) {
    return { success: true, output: 'No matching memories found.' };
  }

  const output = results.map((r, i) => {
    const daysAgo = Math.round((Date.now() - r.memory.createdAt.getTime()) / (1000 * 60 * 60 * 24));
    const timeLabel = daysAgo === 0 ? 'today' : daysAgo === 1 ? 'yesterday' : `${daysAgo} days ago`;
    const simLabel = r.similarity > 0 ? ` (similarity: ${(r.similarity * 100).toFixed(0)}%)` : '';
    const result = r.memory.result ? `\n   Result: ${r.memory.result.slice(0, 500)}` : '';
    const tags = r.memory.tags.length > 0 ? `\n   Tags: ${r.memory.tags.join(', ')}` : '';

    return `${i + 1}. [${timeLabel}]${simLabel} [${r.memory.category}] ID: ${r.memory.id}
   Goal: ${r.memory.goal}${result}${tags}`;
  }).join('\n\n');

  return { success: true, output: truncateOutput(output) };
}

async function handleRemember(
  userKey: string,
  args: Record<string, unknown>,
  taskContext?: TaskContext,
): Promise<ToolResult> {
  const content = String(args.content || '');
  if (!content.trim()) {
    return { success: false, output: '', error: 'Content parameter is required for remember.' };
  }

  const category = String(args.category || 'general');
  const importance = Math.min(Math.max(Number(args.importance) || 0.7, 0), 1);
  const tags = args.tags ? String(args.tags).split(',').map(t => t.trim()).filter(Boolean) : [];

  const memory = await memoryStore!.storeMemory({
    userKey,
    taskId: taskContext?.taskId,
    goal: content,
    result: undefined,
    status: 'manual',
    category,
    tags,
    importance,
    metadata: { source: 'manual_remember' },
  });

  return {
    success: true,
    output: `Memory stored successfully. ID: ${memory.id}\nContent: ${content}\nCategory: ${category}\nTags: ${tags.join(', ') || 'none'}`,
  };
}

async function handleListMemories(
  userKey: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 50);
  const category = args.category ? String(args.category) : undefined;

  const memories = await memoryStore!.listMemories(userKey, limit, category);

  if (memories.length === 0) {
    return { success: true, output: 'No memories found.' };
  }

  const output = memories.map((m, i) => {
    const daysAgo = Math.round((Date.now() - m.createdAt.getTime()) / (1000 * 60 * 60 * 24));
    const timeLabel = daysAgo === 0 ? 'today' : daysAgo === 1 ? 'yesterday' : `${daysAgo} days ago`;
    const result = m.result ? `\n   Result: ${m.result.slice(0, 200)}` : '';
    const tags = m.tags.length > 0 ? `\n   Tags: ${m.tags.join(', ')}` : '';

    return `${i + 1}. [${timeLabel}] [${m.category}] ID: ${m.id}
   Goal: ${m.goal}${result}${tags}`;
  }).join('\n\n');

  return { success: true, output: truncateOutput(output) };
}

async function handleForget(
  userKey: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const memoryId = String(args.memory_id || '');
  if (!memoryId.trim()) {
    return { success: false, output: '', error: 'memory_id parameter is required for forget.' };
  }

  const deleted = await memoryStore!.deleteMemory(memoryId, userKey);

  if (deleted) {
    return { success: true, output: `Memory ${memoryId} has been deleted.` };
  } else {
    return { success: false, output: '', error: `Memory ${memoryId} not found or you don't have permission to delete it.` };
  }
}
