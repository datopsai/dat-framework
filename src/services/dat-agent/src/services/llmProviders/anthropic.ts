// ============================================================================
// Anthropic Adapter — Claude API wrapper with native tool use
// Implements LLMProviderAdapter for Anthropic's Messages API
// Supports structured tool_use/tool_result content blocks and prompt caching
// ============================================================================

import { LLMMessage, LLMGenerateResult, LLMProviderAdapter, LLMProviderConfig, LLMToolDefinition, LLMToolCall, LLMContentBlock } from '../../types';
import { logger } from '../../index';

const ANTHROPIC_VERSION = '2023-06-01';
const MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 5000; // 5s base — rate limit manager prevents most 429s proactively, retries are rare fallback

export class AnthropicAdapter implements LLMProviderAdapter {
  private apiKey: string;
  private model: string;
  private apiUrl: string;

  constructor(config: LLMProviderConfig) {
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.apiUrl = config.endpointUrl || 'https://api.anthropic.com/v1/messages';
  }

  async generate(messages: LLMMessage[], maxTokens: number = 4096, tools?: LLMToolDefinition[]): Promise<LLMGenerateResult> {
    if (!this.apiKey) {
      return {
        content: 'LLM not configured. No Anthropic API key available.',
        model: 'none',
        inputTokens: 0,
        outputTokens: 0,
        responseTimeMs: 0,
        failed: true,
        failureReason: 'No Anthropic API key configured',
      };
    }

    const startTime = Date.now();

    // Separate system prompt from conversation messages
    const systemMessage = messages.find(m => m.role === 'system');
    const conversationMessages = messages.filter(m => m.role !== 'system');
    const systemContent = systemMessage?.content || '';

    // Prompt caching strategy:
    // The system prompt contains a <!--DYNAMIC_CONTEXT--> delimiter that splits it into:
    //   1. STATIC part (before delimiter): instructions, tools, rules (~9K tokens) → CACHED
    //   2. DYNAMIC part (after delimiter): date/time, trust score, iterations → NOT cached
    // Cache processing order: tools → system → messages
    // We use up to 4 breakpoints: tool definitions + static system + conversation history
    const DYNAMIC_DELIMITER = '<!--DYNAMIC_CONTEXT-->';
    const delimiterIndex = systemContent.indexOf(DYNAMIC_DELIMITER);
    let systemBlocks: Array<{ type: string; text: string; cache_control?: { type: string } }>;
    if (delimiterIndex !== -1) {
      const staticPart = systemContent.substring(0, delimiterIndex).trimEnd();
      const dynamicPart = systemContent.substring(delimiterIndex + DYNAMIC_DELIMITER.length).trimStart();
      systemBlocks = [
        { type: 'text', text: staticPart, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: dynamicPart },
      ];
    } else {
      systemBlocks = [
        { type: 'text', text: systemContent, cache_control: { type: 'ephemeral' } },
      ];
    }

    // Convert tool definitions to Anthropic format
    // Cache tool definitions — processed before system prompt in cache order
    const anthropicTools = tools?.map((t, i) => {
      const toolDef: any = {
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      };
      // Apply cache_control to LAST tool definition for optimal caching
      if (i === tools.length - 1) {
        toolDef.cache_control = { type: 'ephemeral' };
      }
      return toolDef;
    });

    // Build messages with native tool_use / tool_result content blocks
    const formattedMessages = this.formatMessages(conversationMessages);

    const requestBody = JSON.stringify({
      model: this.model,
      max_tokens: maxTokens,
      system: systemBlocks,
      messages: formattedMessages,
      ...(anthropicTools?.length ? { tools: anthropicTools } : {}),
    });

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(this.apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.apiKey,
            'anthropic-version': ANTHROPIC_VERSION,
            'anthropic-beta': 'prompt-caching-2024-07-31',
          },
          body: requestBody,
          signal: AbortSignal.timeout(60000),
        });

        // Retry on 429 with exponential backoff
        if (response.status === 429 && attempt < MAX_RETRIES) {
          const retryAfter = response.headers.get('retry-after');
          let delayMs: number;
          if (retryAfter) {
            delayMs = parseInt(retryAfter, 10) * 1000;
          } else {
            const baseDelay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
            const jitter = baseDelay * 0.3 * (Math.random() * 2 - 1);
            delayMs = Math.max(1000, Math.round(baseDelay + jitter));
          }
          logger.warn(`Rate limited (429), retrying in ${delayMs / 1000}s`, {
            attempt: attempt + 1,
            maxRetries: MAX_RETRIES,
            model: this.model,
          });
          await new Promise(resolve => setTimeout(resolve, delayMs));
          continue;
        }

        const responseTimeMs = Date.now() - startTime;

        if (!response.ok) {
          const errorText = await response.text();
          return {
            content: '',
            model: this.model,
            inputTokens: 0,
            outputTokens: 0,
            responseTimeMs,
            failed: true,
            failureReason: `Anthropic API HTTP ${response.status}: ${errorText.slice(0, 200)}`,
          };
        }

        const data = await response.json() as any;

        // Parse response content blocks — may contain text AND tool_use
        const contentBlocks: LLMContentBlock[] = (data.content || []).map((block: any) => {
          if (block.type === 'text') {
            return { type: 'text' as const, text: block.text };
          }
          if (block.type === 'tool_use') {
            return {
              type: 'tool_use' as const,
              id: block.id,
              name: block.name,
              input: block.input,
            };
          }
          return { type: 'text' as const, text: JSON.stringify(block) };
        });

        // Extract text content (thoughts, reasoning)
        const textContent = contentBlocks
          .filter(b => b.type === 'text')
          .map(b => b.text || '')
          .join('');

        // Extract tool calls
        const toolCalls: LLMToolCall[] = contentBlocks
          .filter(b => b.type === 'tool_use')
          .map(b => ({
            id: b.id || '',
            name: b.name || '',
            arguments: b.input || {},
          }));

        const cacheCreation = data.usage?.cache_creation_input_tokens || 0;
        const cacheRead = data.usage?.cache_read_input_tokens || 0;

        // Read Anthropic rate limit headers for proactive budget tracking
        const rateLimitTokensRemaining = parseInt(response.headers.get('anthropic-ratelimit-tokens-remaining') || '', 10);
        const rateLimitTokensReset = parseFloat(response.headers.get('anthropic-ratelimit-tokens-reset') || '');
        const rateLimitRequestsRemaining = parseInt(response.headers.get('anthropic-ratelimit-requests-remaining') || '', 10);

        if (cacheRead > 0 || cacheCreation > 0) {
          const totalInput = data.usage?.input_tokens || 0;
          const savingsPercent = totalInput > 0 ? Math.round((cacheRead / (cacheRead + totalInput)) * 100) : 0;
          logger.info('Prompt cache stats', {
            cacheRead, cacheCreation,
            freshInput: totalInput,
            savingsPercent: `${savingsPercent}%`,
            model: this.model,
            tokensRemaining: isNaN(rateLimitTokensRemaining) ? 'n/a' : rateLimitTokensRemaining,
          });
        }

        const stopReason = data.stop_reason;
        if (toolCalls.length > 0) {
          logger.info('Anthropic native tool call', {
            model: this.model,
            toolCount: toolCalls.length,
            tools: toolCalls.map(tc => tc.name),
            stopReason,
          });
        }

        return {
          content: textContent,
          model: data.model || this.model,
          inputTokens: data.usage?.input_tokens || 0,
          outputTokens: data.usage?.output_tokens || 0,
          responseTimeMs,
          failed: false,
          cacheCreationInputTokens: cacheCreation,
          cacheReadInputTokens: cacheRead,
          rateLimitTokensRemaining: isNaN(rateLimitTokensRemaining) ? undefined : rateLimitTokensRemaining,
          rateLimitTokensReset: isNaN(rateLimitTokensReset) ? undefined : rateLimitTokensReset,
          rateLimitRequestsRemaining: isNaN(rateLimitRequestsRemaining) ? undefined : rateLimitRequestsRemaining,
          // Native tool calling fields
          toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
          stopReason: stopReason || undefined,
          contentBlocks: contentBlocks.length > 0 ? contentBlocks : undefined,
        };
      } catch (error: any) {
        // Network/timeout errors — retry if attempts remain
        if (attempt < MAX_RETRIES) {
          const baseDelay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
          const jitter = baseDelay * 0.3 * (Math.random() * 2 - 1);
          const delayMs = Math.max(1000, Math.round(baseDelay + jitter));
          logger.warn(`Anthropic API error, retrying in ${delayMs / 1000}s`, {
            attempt: attempt + 1,
            error: error.message,
          });
          await new Promise(resolve => setTimeout(resolve, delayMs));
          continue;
        }
        const responseTimeMs = Date.now() - startTime;
        return {
          content: '',
          model: this.model,
          inputTokens: 0,
          outputTokens: 0,
          responseTimeMs,
          failed: true,
          failureReason: error.message || 'Unknown Anthropic error',
        };
      }
    }

    // Should not reach here, but satisfy TypeScript
    const responseTimeMs = Date.now() - startTime;
    return {
      content: '',
      model: this.model,
      inputTokens: 0,
      outputTokens: 0,
      responseTimeMs,
      failed: true,
      failureReason: 'Max retries exceeded',
    };
  }

  /**
   * Format LLMMessage[] to Anthropic's message format.
   * Handles native tool_use/tool_result content blocks and prompt caching.
   */
  private formatMessages(messages: LLMMessage[]): any[] {
    return messages.map((m, i) => {
      // Tool result messages → Anthropic tool_result content block in a user message
      if (m.role === 'tool' && m.toolCallId) {
        const resultContent: any[] = [];

        // If contentBlocks has image data, include it (vision support)
        if (m.contentBlocks?.length) {
          for (const block of m.contentBlocks) {
            if (block.type === 'image' && block.data && block.mediaType) {
              resultContent.push({
                type: 'image',
                source: { type: 'base64', media_type: block.mediaType, data: block.data },
              });
            } else if (block.type === 'text' && block.text) {
              resultContent.push({ type: 'text', text: block.text });
            }
          }
        }

        // Fallback: if no contentBlocks or empty, use the text content
        if (resultContent.length === 0) {
          resultContent.push({ type: 'text', text: m.content || '' });
        }

        return {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: m.toolCallId,
            content: resultContent,
          }],
        };
      }

      // Assistant messages with tool calls → reconstruct content blocks
      if (m.role === 'assistant' && m.contentBlocks?.length) {
        return {
          role: 'assistant',
          content: m.contentBlocks.map(block => {
            if (block.type === 'tool_use') {
              return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
            }
            return { type: 'text', text: block.text || '' };
          }),
        };
      }

      // Regular messages — apply conversation caching on eligible user messages
      const isSecondToLastUser = m.role === 'user' && i < messages.length - 1;
      const isLastUserBeforeFinal = isSecondToLastUser &&
        !messages.slice(i + 1, -1).some(later => later.role === 'user');

      if (isLastUserBeforeFinal && m.content.length > 4000) {
        return {
          role: m.role,
          content: [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }],
        };
      }

      // User messages with image content blocks (e.g., screenshot observations)
      if (m.role === 'user' && m.contentBlocks?.length) {
        const content: any[] = [];
        for (const block of m.contentBlocks) {
          if (block.type === 'image' && block.data && block.mediaType) {
            content.push({
              type: 'image',
              source: { type: 'base64', media_type: block.mediaType, data: block.data },
            });
          } else if (block.type === 'text' && block.text) {
            content.push({ type: 'text', text: block.text });
          }
        }
        if (content.length > 0) {
          return { role: 'user', content };
        }
      }

      return { role: m.role === 'tool' ? 'user' : m.role, content: m.content };
    });
  }
}
