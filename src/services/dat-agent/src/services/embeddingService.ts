// ============================================================================
// Embedding Service — OpenAI text-embedding-3-small wrapper
// Graceful fallback: returns null if no API key or on any failure
// ============================================================================

import { logger } from '../index';
import { EmbeddingResult, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } from '../types';

const OPENAI_API_URL = 'https://api.openai.com/v1/embeddings';
const TIMEOUT_MS = 15000; // 15s timeout

export class EmbeddingService {
  private apiKey: string | null;

  constructor() {
    this.apiKey = process.env.OPENAI_API_KEY || null;
  }

  /**
   * Check if embeddings are available (API key configured).
   */
  isAvailable(): boolean {
    return !!this.apiKey && this.apiKey.length > 0;
  }

  /**
   * Embed a single text string.
   * Returns null on any failure (no API key, network error, invalid response).
   */
  async embed(text: string): Promise<EmbeddingResult | null> {
    if (!this.isAvailable()) return null;

    try {
      const response = await fetch(OPENAI_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: EMBEDDING_MODEL,
          input: text.slice(0, 8000), // ~2K tokens safety limit
          dimensions: EMBEDDING_DIMENSIONS,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorBody = await response.text().catch(() => 'unknown');
        logger.warn('Embedding API error', { status: response.status, body: errorBody.slice(0, 200) });
        return null;
      }

      const data = await response.json() as any;
      const embedding = data?.data?.[0]?.embedding;
      if (!embedding || !Array.isArray(embedding)) {
        logger.warn('Embedding API returned invalid response');
        return null;
      }

      return {
        vector: embedding,
        model: EMBEDDING_MODEL,
        dimensions: embedding.length,
        tokensUsed: data?.usage?.total_tokens || 0,
      };
    } catch (error: any) {
      logger.warn('Embedding failed', { error: error.message });
      return null;
    }
  }

  /**
   * Embed multiple texts in a single batch API call.
   * Returns an array of results (null entries for failures).
   */
  async embedBatch(texts: string[]): Promise<(EmbeddingResult | null)[]> {
    if (!this.isAvailable() || texts.length === 0) {
      return texts.map(() => null);
    }

    try {
      const response = await fetch(OPENAI_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: EMBEDDING_MODEL,
          input: texts.map(t => t.slice(0, 8000)),
          dimensions: EMBEDDING_DIMENSIONS,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        logger.warn('Batch embedding API error', { status: response.status });
        return texts.map(() => null);
      }

      const data = await response.json() as any;
      const embeddings = data?.data;
      if (!Array.isArray(embeddings)) {
        return texts.map(() => null);
      }

      // Sort by index (API returns in order but be safe)
      embeddings.sort((a: any, b: any) => a.index - b.index);

      return embeddings.map((item: any) => {
        if (!item?.embedding || !Array.isArray(item.embedding)) return null;
        return {
          vector: item.embedding,
          model: EMBEDDING_MODEL,
          dimensions: item.embedding.length,
          tokensUsed: Math.round((data?.usage?.total_tokens || 0) / texts.length),
        };
      });
    } catch (error: any) {
      logger.warn('Batch embedding failed', { error: error.message });
      return texts.map(() => null);
    }
  }
}
