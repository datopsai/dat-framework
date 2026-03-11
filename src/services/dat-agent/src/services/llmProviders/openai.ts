// ============================================================================
// OpenAI Adapter — GPT API wrapper with native function calling
// Implements LLMProviderAdapter for OpenAI's Chat Completions API
// ============================================================================

import { LLMMessage, LLMGenerateResult, LLMProviderAdapter, LLMProviderConfig, LLMToolDefinition, LLMToolCall } from '../../types';
import { logger } from '../../index';

const MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 5000;

export class OpenAIAdapter implements LLMProviderAdapter {
  private apiKey: string;
  private model: string;
  private apiUrl: string;

  constructor(config: LLMProviderConfig) {
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.apiUrl = config.endpointUrl || 'https://api.openai.com/v1/chat/completions';
  }

  async generate(messages: LLMMessage[], maxTokens: number = 4096, tools?: LLMToolDefinition[]): Promise<LLMGenerateResult> {
    if (!this.apiKey) {
      return {
        content: 'LLM not configured. No OpenAI API key available.',
        model: 'none',
        inputTokens: 0,
        outputTokens: 0,
        responseTimeMs: 0,
        failed: true,
        failureReason: 'No OpenAI API key configured',
      };
    }

    const startTime = Date.now();

    // Convert tool definitions to OpenAI function calling format
    const openaiTools = tools?.map(t => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));

    // Build messages — handle tool result messages and assistant tool calls
    const openaiMessages = this.formatMessages(messages);

    const requestBodyObj: any = {
      model: this.model,
      max_tokens: maxTokens,
      messages: openaiMessages,
    };
    if (openaiTools?.length) {
      requestBodyObj.tools = openaiTools;
    }

    const requestBody = JSON.stringify(requestBodyObj);

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(this.apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.apiKey}`,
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
          logger.warn(`OpenAI rate limited (429), retrying in ${delayMs / 1000}s`, {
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
            failureReason: `OpenAI API HTTP ${response.status}: ${errorText.slice(0, 200)}`,
          };
        }

        const data = await response.json() as any;
        const choice = data.choices?.[0];
        const message = choice?.message;
        const finishReason = choice?.finish_reason;

        // Extract text content
        const content = message?.content || '';

        // Extract tool calls — OpenAI returns arguments as JSON string
        let toolCalls: LLMToolCall[] | undefined;
        if (message?.tool_calls?.length) {
          toolCalls = message.tool_calls.map((tc: any) => {
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(tc.function.arguments || '{}');
            } catch {
              // If JSON parse fails, wrap raw string as input
              args = { input: tc.function.arguments };
            }
            return {
              id: tc.id,
              name: tc.function.name,
              arguments: args,
            };
          });

          logger.info('OpenAI native tool call', {
            model: this.model,
            toolCount: toolCalls!.length,
            tools: toolCalls!.map(tc => tc.name),
            finishReason,
          });
        }

        // Map OpenAI finish_reason to unified stop reason
        let stopReason: string | undefined;
        if (finishReason === 'tool_calls') {
          stopReason = 'tool_use';
        } else if (finishReason === 'stop') {
          stopReason = 'end_turn';
        } else {
          stopReason = finishReason || undefined;
        }

        return {
          content,
          model: data.model || this.model,
          inputTokens: data.usage?.prompt_tokens || 0,
          outputTokens: data.usage?.completion_tokens || 0,
          responseTimeMs,
          failed: false,
          toolCalls: toolCalls?.length ? toolCalls : undefined,
          stopReason,
        };
      } catch (error: any) {
        if (attempt < MAX_RETRIES) {
          const baseDelay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
          const jitter = baseDelay * 0.3 * (Math.random() * 2 - 1);
          const delayMs = Math.max(1000, Math.round(baseDelay + jitter));
          logger.warn(`OpenAI API error, retrying in ${delayMs / 1000}s`, {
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
          failureReason: error.message || 'Unknown OpenAI error',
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
   * Format LLMMessage[] to OpenAI's message format.
   * Handles tool result messages (role:'tool') and assistant tool call messages.
   */
  private formatMessages(messages: LLMMessage[]): any[] {
    return messages.map(m => {
      // Tool result messages → OpenAI role:'tool' with tool_call_id
      if (m.role === 'tool' && m.toolCallId) {
        return {
          role: 'tool',
          tool_call_id: m.toolCallId,
          content: m.content || '',
        };
      }

      // Assistant messages with tool calls → include tool_calls array
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map(tc => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          })),
        };
      }

      // User messages with image content blocks (e.g., screenshot observations)
      if (m.role === 'user' && m.contentBlocks?.length) {
        const content: any[] = [];
        for (const block of m.contentBlocks) {
          if (block.type === 'image' && block.data && block.mediaType) {
            content.push({
              type: 'image_url',
              image_url: { url: `data:${block.mediaType};base64,${block.data}` },
            });
          } else if (block.type === 'text' && block.text) {
            content.push({ type: 'text', text: block.text });
          }
        }
        if (content.length > 0) {
          return { role: 'user', content };
        }
      }

      // Regular messages
      return { role: m.role === 'tool' ? 'user' : m.role, content: m.content };
    });
  }
}
