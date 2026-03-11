// ============================================================================
// LLM Provider Factory — creates the right adapter based on config
// ============================================================================

import { LLMProviderAdapter, LLMProviderConfig, LLMProviderType } from '../../types';
import { AnthropicAdapter } from './anthropic';
import { OpenAIAdapter } from './openai';
import { GeminiAdapter } from './gemini';

/**
 * What provider type is used when no BYOK config is set?
 * Used by LLMProvider constructor to expose providerType without duplicating detection logic.
 */
export function getDefaultProviderType(): LLMProviderType {
  return process.env.GOOGLE_API_KEY ? 'google' : 'anthropic';
}

/**
 * What model name is used when no BYOK config is set?
 * Used by LLMProvider constructor to expose modelName for model-aware behavior.
 */
export function getDefaultModelName(): string {
  const override = process.env.AGENT_DEFAULT_MODEL;
  if (override) return override;
  return process.env.GOOGLE_API_KEY ? 'gemini-2.5-flash-lite' : 'claude-haiku-4-5-20251001';
}

/**
 * Create an LLM provider adapter for the given config.
 */
export function createLLMProvider(config: LLMProviderConfig): LLMProviderAdapter {
  switch (config.provider) {
    case 'openai':
      return new OpenAIAdapter(config);
    case 'google':
      return new GeminiAdapter(config);
    case 'anthropic':
    default:
      return new AnthropicAdapter(config);
  }
}

/**
 * Create the platform default provider using env var key.
 * Gemini is preferred (higher rate limits: 15 RPM, 250K TPM, 1000 RPD).
 * Falls back to Anthropic if no GOOGLE_API_KEY is set.
 */
export function createDefaultProvider(): LLMProviderAdapter {
  const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY || '';
  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
  const model = process.env.AGENT_DEFAULT_MODEL || '';

  // Gemini is the default platform provider (higher rate limits)
  if (GOOGLE_API_KEY) {
    const geminiModel = model || 'gemini-2.5-flash-lite';
    return new GeminiAdapter({
      provider: 'google',
      apiKey: GOOGLE_API_KEY,
      model: geminiModel,
    });
  }

  // Fallback to Anthropic if no Google key
  const anthropicModel = model || 'claude-haiku-4-5-20251001';
  return new AnthropicAdapter({
    provider: 'anthropic',
    apiKey: ANTHROPIC_API_KEY,
    model: anthropicModel,
  });
}
