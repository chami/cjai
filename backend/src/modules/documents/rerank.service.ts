import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { Candidate } from './context-assembly';

/**
 * Second-stage ranking. Vector search is fast but coarse: it compares one
 * vector per chunk with one per question. A reranker reads the question and
 * each chunk together, so it orders the top candidates much more accurately.
 *
 * Uses Voyage AI's rerank endpoint (needs VOYAGE_API_KEY). Set
 * ASK_RERANK_MODEL=off to disable. Any failure falls back to the vector order.
 */
@Injectable()
export class RerankService {
  private readonly logger = new Logger(RerankService.name);
  private readonly key?: string;
  private readonly model: string;

  constructor(
    config: ConfigService,
    private readonly logs?: LlmLogStore,
  ) {
    this.key = config.get<string>('VOYAGE_API_KEY');
    this.model = config.get<string>('ASK_RERANK_MODEL') ?? 'rerank-2.5';
  }

  get enabled(): boolean {
    return !!this.key && this.model !== 'off';
  }

  /**
   * Returns the same candidates ordered by relevance to the query, with
   * `score` replaced by the reranker's relevance score (0..1).
   */
  async rerank(query: string, candidates: Candidate[]): Promise<Candidate[]> {
    if (!this.enabled || candidates.length < 2) return candidates;
    const t0 = Date.now();
    // What was sent: the query, then every candidate passage in order.
    const sent = [
      { role: 'query', content: query },
      ...candidates.map((c, i) => ({
        role: `document ${i + 1}`,
        content: c.chunk.text,
      })),
    ];
    try {
      const res = await fetch('https://api.voyageai.com/v1/rerank', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.key}`,
        },
        body: JSON.stringify({
          model: this.model,
          query,
          documents: candidates.map((c) => c.chunk.text),
        }),
      });
      if (!res.ok) throw new Error(`Voyage rerank failed (${res.status})`);
      const json = (await res.json()) as {
        data: { index: number; relevance_score: number }[];
        usage?: { total_tokens?: number };
      };
      const out = json.data
        .filter((d) => candidates[d.index])
        .sort((a, b) => b.relevance_score - a.relevance_score)
        .map((d) => ({
          chunk: candidates[d.index].chunk,
          score: d.relevance_score,
        }));
      this.logs?.record({
        kind: 'rerank',
        model: this.model,
        messages: sent,
        // "passage number: relevance", best first
        response: json.data
          .slice()
          .sort((a, b) => b.relevance_score - a.relevance_score)
          .map((d) => `${d.index + 1}: ${d.relevance_score.toFixed(3)}`)
          .join('\n'),
        inputTokens: json.usage?.total_tokens,
        durationMs: Date.now() - t0,
        status: 'ok',
      });
      return out.length ? out : candidates;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Reranking failed, keeping vector order: ${msg}`);
      this.logs?.record({
        kind: 'rerank',
        model: this.model,
        messages: sent,
        durationMs: Date.now() - t0,
        status: 'error',
        error: msg,
      });
      return candidates;
    }
  }
}
