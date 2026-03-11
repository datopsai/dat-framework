// ============================================================================
// Gemini Adapter — Google Generative AI API wrapper with function calling
// Implements LLMProviderAdapter for Google's Gemini generateContent API
// ============================================================================

import { LLMMessage, LLMGenerateResult, LLMProviderAdapter, LLMProviderConfig, LLMToolDefinition, LLMToolCall } from '../../types';
import { logger } from '../../index';

const MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 5000;

export class GeminiAdapter implements LLMProviderAdapter {
  private apiKey: string;
  private model: string;
  private endpointUrl: string | undefined;

  constructor(config: LLMProviderConfig) {
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.endpointUrl = config.endpointUrl;
  }

  /**
   * Build the API URL. Gemini embeds the model name in the URL path
   * (unlike Anthropic/OpenAI where it goes in the request body).
   * If endpointUrl is set (BYOK), use it directly.
   */
  private getApiUrl(): string {
    if (this.endpointUrl) return this.endpointUrl;
    return `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
  }

  async generate(messages: LLMMessage[], maxTokens: number = 4096, tools?: LLMToolDefinition[]): Promise<LLMGenerateResult> {
    if (!this.apiKey) {
      return {
        content: 'LLM not configured. No Google API key available.',
        model: 'none',
        inputTokens: 0,
        outputTokens: 0,
        responseTimeMs: 0,
        failed: true,
        failureReason: 'No Google API key configured',
      };
    }

    const startTime = Date.now();

    // Separate system prompt from conversation messages
    const systemMessage = messages.find(m => m.role === 'system');
    const conversationMessages = messages.filter(m => m.role !== 'system');

    // Build system_instruction (separate field)
    // Strip the <!--DYNAMIC_CONTEXT--> delimiter — Gemini doesn't use prompt caching
    const systemContent = (systemMessage?.content || '').replace('<!--DYNAMIC_CONTEXT-->', '\n');

    // Gemini requires alternating user/model roles — merge consecutive same-role messages
    const mergedMessages = this.mergeConsecutiveRoles(conversationMessages);

    // Build Gemini contents array with function call/response support
    const contents = this.formatContents(mergedMessages);

    // Convert tool definitions to Gemini functionDeclarations format
    const geminiTools = tools?.length ? [{
      functionDeclarations: tools.map(t => ({
        name: t.name,
        description: t.description,
        parameters: this.convertToGeminiSchema(t.inputSchema),
      })),
    }] : undefined;

    const requestBodyObj: any = {
      contents,
      generationConfig: {
        maxOutputTokens: maxTokens,
        temperature: 1.0,
      },
    };
    if (systemContent) {
      requestBodyObj.system_instruction = { parts: [{ text: systemContent }] };
    }
    if (geminiTools) {
      requestBodyObj.tools = geminiTools;
    }

    const requestBody = JSON.stringify(requestBodyObj);
    const apiUrl = this.getApiUrl();

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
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
          logger.warn(`Gemini rate limited (429), retrying in ${delayMs / 1000}s`, {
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
            failureReason: `Gemini API HTTP ${response.status}: ${errorText.slice(0, 200)}`,
          };
        }

        const data = await response.json() as any;

        // Check for safety-filtered response
        const finishReason = data.candidates?.[0]?.finishReason;
        if (finishReason === 'SAFETY') {
          return {
            content: '',
            model: this.model,
            inputTokens: data.usageMetadata?.promptTokenCount || 0,
            outputTokens: 0,
            responseTimeMs,
            failed: true,
            failureReason: 'Gemini safety filter triggered — response blocked',
          };
        }

        // Parse response parts — may contain text AND functionCall
        const parts = data.candidates?.[0]?.content?.parts || [];
        const textParts = parts.filter((p: any) => p.text).map((p: any) => p.text);
        const fnCallParts = parts.filter((p: any) => p.functionCall);

        const textContent = textParts.join('');

        // Extract function calls
        let toolCalls: LLMToolCall[] | undefined;
        if (fnCallParts.length > 0) {
          toolCalls = fnCallParts.map((p: any, i: number) => ({
            id: `gemini_${Date.now()}_${i}`,  // Gemini doesn't provide IDs — generate one
            name: p.functionCall.name,
            arguments: p.functionCall.args || {},
          }));

          logger.info('Gemini native function call', {
            model: this.model,
            toolCount: toolCalls!.length,
            tools: toolCalls!.map(tc => tc.name),
            finishReason,
          });
        }

        const inputTokens = data.usageMetadata?.promptTokenCount || 0;
        const outputTokens = data.usageMetadata?.candidatesTokenCount || 0;

        // Map Gemini finish reasons to unified stop reason
        let stopReason: string | undefined;
        if (fnCallParts.length > 0) {
          stopReason = 'tool_use';
        } else if (finishReason === 'STOP' || finishReason === 'MAX_TOKENS') {
          stopReason = 'end_turn';
        } else {
          stopReason = finishReason || undefined;
        }

        logger.info('Gemini response', {
          model: this.model,
          inputTokens,
          outputTokens,
          responseTimeMs,
          hasToolCalls: (toolCalls?.length || 0) > 0,
        });

        return {
          content: textContent,
          model: this.model,
          inputTokens,
          outputTokens,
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
          logger.warn(`Gemini API error, retrying in ${delayMs / 1000}s`, {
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
          failureReason: error.message || 'Unknown Gemini error',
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
   * Format LLMMessage[] to Gemini contents array.
   * Handles functionCall (model) and functionResponse (user) parts.
   */
  private formatContents(messages: LLMMessage[]): any[] {
    return messages.map(m => {
      // Tool result messages → functionResponse part in user turn
      if (m.role === 'tool' && m.toolCalls?.length) {
        return {
          role: 'user',
          parts: [{
            functionResponse: {
              name: m.toolCalls[0].name,
              response: { result: m.content },
            },
          }],
        };
      }

      // Fallback for tool messages without toolCalls metadata — use toolCallId to reconstruct
      if (m.role === 'tool') {
        return {
          role: 'user',
          parts: [{ text: m.content }],
        };
      }

      // Assistant messages with tool calls → functionCall parts
      if ((m.role === 'assistant') && m.toolCalls?.length) {
        return {
          role: 'model',
          parts: m.toolCalls.map(tc => ({
            functionCall: { name: tc.name, args: tc.arguments },
          })),
        };
      }

      // User messages with image content blocks (e.g., screenshot observations)
      if (m.role === 'user' && m.contentBlocks?.length) {
        const parts: any[] = [];
        for (const block of m.contentBlocks) {
          if (block.type === 'image' && block.data && block.mediaType) {
            parts.push({ inlineData: { mimeType: block.mediaType, data: block.data } });
          } else if (block.type === 'text' && block.text) {
            parts.push({ text: block.text });
          }
        }
        if (parts.length > 0) {
          return { role: 'user', parts };
        }
      }

      // Regular messages
      return {
        role: m.role === 'assistant' ? 'model' : m.role,
        parts: [{ text: m.content }],
      };
    });
  }

  /**
   * Convert JSON Schema to Gemini-compatible schema.
   * Gemini has slightly different schema format (no $schema, additionalProperties handling).
   */
  private convertToGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
    if (!schema || typeof schema !== 'object') {
      return { type: 'OBJECT', properties: {} };
    }

    // Clone and clean up for Gemini compatibility
    const cleaned: Record<string, unknown> = { ...schema };
    delete cleaned['$schema'];
    delete cleaned['additionalProperties'];

    // Gemini expects uppercase type names in some configurations
    // but v1beta generally accepts lowercase — keep as-is for compatibility
    return cleaned;
  }

  /**
   * Merge consecutive messages with the same role.
   * Gemini requires strictly alternating user/model roles in the contents array.
   * If two consecutive messages have the same role, merge their content.
   */
  private mergeConsecutiveRoles(messages: LLMMessage[]): LLMMessage[] {
    if (messages.length === 0) return [];

    const merged: LLMMessage[] = [{ ...messages[0] }];

    for (let i = 1; i < messages.length; i++) {
      const prev = merged[merged.length - 1];
      const curr = messages[i];

      // Map tool role to user for merge comparison
      const prevRole = prev.role === 'tool' ? 'user' : prev.role;
      const currRole = curr.role === 'tool' ? 'user' : curr.role;

      if (currRole === prevRole && !curr.toolCalls?.length && !prev.toolCalls?.length) {
        // Merge into previous message (simple text merge)
        prev.content += '\n\n' + curr.content;
      } else {
        merged.push({ ...curr });
      }
    }

    return merged;
  }
}
