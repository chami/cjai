import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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
const VOYAGE_BATCH = 128;

/** Embeddings from Ollama (local) or Voyage AI (hosted). */
@Injectable()
export class EmbeddingsService {
  /** Default model id, "provider:model". */
  readonly defaultModel: string;
  private readonly ollamaUrl: string;
  private readonly voyageKey?: string;

  constructor(config: ConfigService) {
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
    return provider === 'voyage'
      ? this.embedVoyage(texts, kind, name)
      : this.embedOllama(texts, kind, name);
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
  ): Promise<Float32Array[]> {
    const prefix = model.startsWith('nomic-embed-text')
      ? `search_${kind}: `
      : '';
    const out: Float32Array[] = [];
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
      const json = (await res.json()) as { embeddings: number[][] };
      json.embeddings.forEach((e) => out.push(Float32Array.from(e)));
    }
    return out;
  }

  private async embedVoyage(
    texts: string[],
    kind: 'document' | 'query',
    model: string,
  ): Promise<Float32Array[]> {
    if (!this.voyageKey)
      throw new ServiceUnavailableException('VOYAGE_API_KEY is not configured');
    const out: Float32Array[] = [];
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
      };
      json.data
        .sort((a, b) => a.index - b.index)
        .forEach((d) => out.push(Float32Array.from(d.embedding)));
    }
    return out;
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
