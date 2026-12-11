import { Embeddings, EmbeddingsParams } from '@langchain/core/embeddings';
import { OllamaEmbeddings } from '@langchain/ollama';
import { parseModelId } from '../documents/embeddings.service';

const VOYAGE_BATCH = 128;

/** LangChain `Embeddings` for the Voyage AI REST API. */
export class VoyageEmbeddings extends Embeddings {
  constructor(
    private readonly opts: { apiKey: string; model: string },
    params: EmbeddingsParams = {},
  ) {
    super(params);
  }

  private async call(texts: string[], inputType: 'document' | 'query') {
    const out: number[][] = [];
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
      };
      json.data
        .sort((a, b) => a.index - b.index)
        .forEach((d) => out.push(d.embedding));
    }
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
