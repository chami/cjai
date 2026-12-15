import { Embeddings, EmbeddingsParams } from '@langchain/core/embeddings';
import { OllamaEmbeddings } from '@langchain/ollama';
import { parseModelId } from '../documents/embeddings.service';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { describeVectors, previewTexts } from '../llm-log/preview';

const VOYAGE_BATCH = 128;

/** LangChain `Embeddings` for the Voyage AI REST API. */
export class VoyageEmbeddings extends Embeddings {
  /** Input tokens Voyage reported for the most recent call (for the log). */
  lastTokens?: number;

  constructor(
    private readonly opts: { apiKey: string; model: string },
    params: EmbeddingsParams = {},
  ) {
    super(params);
  }

  private async call(texts: string[], inputType: 'document' | 'query') {
    const out: number[][] = [];
    let tokens: number | undefined;
    for (let i = 0; i < texts.length; i += VOYAGE_BATCH) {
      const res = await fetch('https://api.voyageai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.opts.apiKey}`,
        },
        body: JSON.stringify({
          model: this.opts.model,
          input: texts.slice(i, i + VOYAGE_BATCH),
          input_type: inputType,
        }),
      });
      if (!res.ok) throw new Error(`Voyage embedding failed (${res.status})`);
      const json = (await res.json()) as {
        data: { index: number; embedding: number[] }[];
        usage?: { total_tokens?: number };
      };
      json.data
        .sort((a, b) => a.index - b.index)
        .forEach((d) => out.push(d.embedding));
      if (json.usage?.total_tokens !== undefined) {
        tokens = (tokens ?? 0) + json.usage.total_tokens;
      }
    }
    this.lastTokens = tokens;
    return out;
  }

  embedDocuments(texts: string[]) {
    return this.call(texts, 'document');
  }

  async embedQuery(text: string) {
    return (await this.call([text], 'query'))[0];
  }
}

/**
 * nomic-embed-text was trained with task prefixes. Documents were stored with
 * "search_document: ", so queries must use "search_query: ".
 */
export class PrefixedEmbeddings extends Embeddings {
  constructor(
    private readonly inner: Embeddings,
    private readonly prefixes: { document: string; query: string },
  ) {
    super({});
  }

  embedDocuments(texts: string[]) {
    return this.inner.embedDocuments(
      texts.map((t) => this.prefixes.document + t),
    );
  }

  embedQuery(text: string) {
    return this.inner.embedQuery(this.prefixes.query + text);
  }
}

/** Logs every embedding call made through another `Embeddings` object. */
export class LoggedEmbeddings extends Embeddings {
  constructor(
    private readonly inner: Embeddings,
    private readonly model: string,
    private readonly logs: LlmLogStore,
  ) {
    super({});
  }

  /** Only Voyage reports tokens; LangChain's Ollama client does not. */
  private reportedTokens(): number | undefined {
    return this.inner instanceof VoyageEmbeddings
      ? this.inner.lastTokens
      : undefined;
  }

  embedDocuments(texts: string[]) {
    return this.logs.track(
      {
        kind: 'embedding',
        model: this.model,
        messages: previewTexts('document', texts),
      },
      () => this.inner.embedDocuments(texts),
      (v) => ({ ...describeVectors(v), inputTokens: this.reportedTokens() }),
    );
  }

  embedQuery(text: string) {
    return this.logs.track(
      {
        kind: 'embedding',
        model: this.model,
        messages: previewTexts('query', [text]),
      },
      () => this.inner.embedQuery(text),
      (v) => ({ ...describeVectors([v]), inputTokens: this.reportedTokens() }),
    );
  }
}

/** Build the LangChain embeddings object for a stored "provider:model" id. */
export function embeddingsFor(
  modelId: string,
  env: { ollamaUrl: string; voyageKey?: string },
): Embeddings {
  const { provider, name } = parseModelId(modelId);
  if (provider === 'voyage') {
    if (!env.voyageKey) throw new Error('VOYAGE_API_KEY is not configured');
    return new VoyageEmbeddings({ apiKey: env.voyageKey, model: name });
  }
  const ollama = new OllamaEmbeddings({ model: name, baseUrl: env.ollamaUrl });
  return name.startsWith('nomic-embed-text')
    ? new PrefixedEmbeddings(ollama, {
        document: 'search_document: ',
        query: 'search_query: ',
      })
    : ollama;
}
