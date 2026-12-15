import { Document } from '@langchain/core/documents';
import { Embeddings } from '@langchain/core/embeddings';
import { BaseRetriever, BaseRetrieverInput } from '@langchain/core/retrievers';
import { cosine } from '../documents/ask.service';
import {
  AskFilter,
  SearchableChunk,
  VectorStore,
} from '../documents/vector.store';

export interface StoreRetrieverInput extends BaseRetrieverInput {
  store: VectorStore;
  /** Returns the LangChain embeddings for a stored "provider:model" id. */
  embeddingsFor: (modelId: string) => Embeddings;
  k: number;
  filter?: AskFilter;
}

/**
 * A LangChain retriever over the chunks saved in SQLite.
 *
 * Documents may have been embedded with different models, and vectors from
 * different models are not comparable. So the question is embedded once per
 * model in use, and each model's chunks are scored against their own vector.
 */
export class StoreRetriever extends BaseRetriever {
  lc_namespace = ['cjai', 'retrievers', 'store'];
  private readonly store: VectorStore;
  private readonly embeddingsFor: (modelId: string) => Embeddings;
  private readonly k: number;
  private readonly filter?: AskFilter;

  constructor(input: StoreRetrieverInput) {
    super(input);
    this.store = input.store;
    this.embeddingsFor = input.embeddingsFor;
    this.k = input.k;
    this.filter = input.filter;
  }

  async _getRelevantDocuments(query: string): Promise<Document[]> {
    const byModel = new Map<string, SearchableChunk[]>();
    for (const c of this.store.searchableChunks(this.filter))
      byModel.set(c.embeddingModel, [
        ...(byModel.get(c.embeddingModel) ?? []),
        c,
      ]);

    const scored: { chunk: SearchableChunk; score: number }[] = [];
    let firstError: unknown;
    for (const [model, group] of byModel) {
      try {
        const q = Float32Array.from(
          await this.embeddingsFor(model).embedQuery(query),
        );
        for (const chunk of group)
          scored.push({ chunk, score: cosine(q, chunk.embedding) });
      } catch (e) {
        firstError ??= e;
      }
    }
    if (byModel.size > 0 && scored.length === 0)
      throw firstError instanceof Error
        ? firstError
        : new Error('Could not embed the question');

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, this.k)
      .map(
        ({ chunk, score }) =>
          new Document({
            pageContent: chunk.text,
            metadata: {
              document: chunk.documentName,
              section: chunk.section ?? undefined,
              score: Number(score.toFixed(3)),
            },
          }),
      );
  }
}
