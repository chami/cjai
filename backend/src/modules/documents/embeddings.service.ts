import {
  BadGatewayException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { describeVectors, previewTexts } from '../llm-log/preview';

export interface ModelOption {
  /** "provider:model", the value sent to the upload endpoint. */
  id: string;
  provider: 'ollama' | 'voyage';
  name: string;
}

export interface ModelList {
  models: ModelOption[];
  default: string;
  /** Providers that could not be listed (e.g. Ollama not running). */
  errors: string[];
}

const VOYAGE_MODELS = [
  'voyage-3.5',
  'voyage-3.5-lite',
  'voyage-3-large',
  'voyage-code-3',
  'voyage-finance-2',
  'voyage-law-2',
];
const OLLAMA_BATCH = 32;

/** Vectors plus the input tokens the provider reported, if it did. */
interface Embedded {
  vectors: Float32Array[];
  tokens?: number;
}
const VOYAGE_BATCH = 128;

/** Embeddings from Ollama (local) or Voyage AI (hosted). */
@Injectable()
export class EmbeddingsService {
  /** Default model id, "provider:model". */
  readonly defaultModel: string;
  private readonly ollamaUrl: string;
  private readonly voyageKey?: string;

  constructor(
    config: ConfigService,
    @Optional() private readonly logs?: LlmLogStore,
  ) {
    this.defaultModel =
      config.get<string>('EMBEDDING_DEFAULT_MODEL') ??
      `ollama:${config.get<string>('OLLAMA_EMBEDDING_MODEL') ?? 'nomic-embed-text'}`;
    this.ollamaUrl = (
      config.get<string>('OLLAMA_BASE_URL') ?? 'http://localhost:11434'
    ).replace(/\/$/, '');
    this.voyageKey = config.get<string>('VOYAGE_API_KEY');
  }

  /** Models the user can pick: Voyage (if a key is set) and embedding models installed in Ollama. */
  async listModels(): Promise<ModelList> {
    const models: ModelOption[] = [];
    const errors: string[] = [];

    if (this.voyageKey)
      for (const name of VOYAGE_MODELS)
        models.push({ id: `voyage:${name}`, provider: 'voyage', name });
    else errors.push('Voyage AI: VOYAGE_API_KEY is not set');

    try {
      for (const name of await this.ollamaModels())
        models.push({ id: `ollama:${name}`, provider: 'ollama', name });
    } catch {
      errors.push(`Ollama: cannot reach ${this.ollamaUrl}`);
    }
    return { models, default: this.defaultModel, errors };
  }

  /** Embed texts. Returns one vector per input, in order. */
  async embed(
    texts: string[],
    kind: 'document' | 'query' = 'document',
    modelId = this.defaultModel,
  ): Promise<Float32Array[]> {
    const { provider, name } = parseModelId(modelId);
    const run = () =>
      provider === 'voyage'
        ? this.embedVoyage(texts, kind, name)
        : this.embedOllama(texts, kind, name);
    if (!this.logs) return (await run()).vectors;
    const { vectors } = await this.logs.track(
      {
        kind: 'embedding',
        model: `${provider}:${name}`,
        messages: previewTexts(kind, texts),
      },
      run,
      (r) => ({ ...describeVectors(r.vectors), inputTokens: r.tokens }),
    );
    return vectors;
  }

  private async ollamaModels(): Promise<string[]> {
    const res = await fetch(`${this.ollamaUrl}/api/tags`);
    const { models } = (await res.json()) as { models: { name: string }[] };
    const checked = await Promise.all(
      models.map(async ({ name }) => {
        try {
          const r = await fetch(`${this.ollamaUrl}/api/show`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: name }),
          });
          const info = (await r.json()) as { capabilities?: string[] };
          // Older Ollama versions omit capabilities: keep the model.
          return !info.capabilities || info.capabilities.includes('embedding')
            ? name
            : null;
        } catch {
          return name;
        }
      }),
    );
    return checked.filter((n): n is string => n !== null);
  }

  /** nomic-embed-text expects a task prefix on the text. */
  private async embedOllama(
    texts: string[],
    kind: 'document' | 'query',
    model: string,
  ): Promise<Embedded> {
    const prefix = model.startsWith('nomic-embed-text')
      ? `search_${kind}: `
      : '';
    const out: Float32Array[] = [];
    let tokens: number | undefined;
    for (let i = 0; i < texts.length; i += OLLAMA_BATCH) {
      let res: Response;
      try {
        res = await fetch(`${this.ollamaUrl}/api/embed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            input: texts.slice(i, i + OLLAMA_BATCH).map((t) => prefix + t),
          }),
        });
      } catch {
        throw new BadGatewayException(
          `Cannot reach Ollama at ${this.ollamaUrl}. Is it running?`,
        );
      }
      if (!res.ok) {
        const hint = res.status === 404 ? ` (run: ollama pull ${model})` : '';
        throw new BadGatewayException(
          `Ollama embedding failed (${res.status})${hint}`,
        );
      }
      const json = (await res.json()) as {
        embeddings: number[][];
        prompt_eval_count?: number;
      };
      json.embeddings.forEach((e) => out.push(Float32Array.from(e)));
      if (json.prompt_eval_count !== undefined) {
        tokens = (tokens ?? 0) + json.prompt_eval_count;
      }
    }
    return { vectors: out, tokens };
  }

  private async embedVoyage(
    texts: string[],
    kind: 'document' | 'query',
    model: string,
  ): Promise<Embedded> {
    if (!this.voyageKey)
      throw new ServiceUnavailableException('VOYAGE_API_KEY is not configured');
    const out: Float32Array[] = [];
    let tokens: number | undefined;
    for (let i = 0; i < texts.length; i += VOYAGE_BATCH) {
      let res: Response;
      try {
        res = await fetch('https://api.voyageai.com/v1/embeddings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.voyageKey}`,
          },
          body: JSON.stringify({
            model,
            input: texts.slice(i, i + VOYAGE_BATCH),
            input_type: kind,
          }),
        });
      } catch {
        throw new BadGatewayException('Cannot reach Voyage AI');
      }
      if (!res.ok) {
        const hint =
          res.status === 429 ? ' (rate limited, try again shortly)' : '';
        throw new BadGatewayException(
          `Voyage embedding failed (${res.status})${hint}`,
        );
      }
      const json = (await res.json()) as {
        data: { index: number; embedding: number[] }[];
        usage?: { total_tokens?: number };
      };
      json.data
        .sort((a, b) => a.index - b.index)
        .forEach((d) => out.push(Float32Array.from(d.embedding)));
      if (json.usage?.total_tokens !== undefined) {
        tokens = (tokens ?? 0) + json.usage.total_tokens;
      }
    }
    return { vectors: out, tokens };
  }
}

/** "voyage:voyage-3.5" -> provider + name. A bare name means Ollama. */
export function parseModelId(id: string): {
  provider: 'ollama' | 'voyage';
  name: string;
} {
  const m = /^(ollama|voyage):(.+)$/.exec(id);
  if (m) return { provider: m[1] as 'ollama' | 'voyage', name: m[2] };
  return { provider: 'ollama', name: id };
}
