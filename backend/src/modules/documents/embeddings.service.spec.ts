import { ConfigService } from '@nestjs/config';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { EmbeddingsService, parseModelId } from './embeddings.service';

const cfg = (env: Record<string, string> = {}) =>
  ({ get: (k: string) => env[k] }) as unknown as ConfigService;

describe('parseModelId', () => {
  it('parses provider prefixes and defaults bare names to Ollama', () => {
    expect(parseModelId('voyage:voyage-3.5')).toEqual({
      provider: 'voyage',
      name: 'voyage-3.5',
    });
    expect(parseModelId('ollama:nomic-embed-text:latest')).toEqual({
      provider: 'ollama',
      name: 'nomic-embed-text:latest',
    });
    expect(parseModelId('nomic-embed-text')).toEqual({
      provider: 'ollama',
      name: 'nomic-embed-text',
    });
  });
});

describe('EmbeddingsService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('calls Voyage with the document input_type and returns vectors in order', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { index: 1, embedding: [2, 2] },
          { index: 0, embedding: [1, 1] },
        ],
      }),
    } as Response);
    const svc = new EmbeddingsService(cfg({ VOYAGE_API_KEY: 'k' }));
    const out = await svc.embed(['a', 'b'], 'document', 'voyage:voyage-3.5');
    expect(out.map((v) => v[0])).toEqual([1, 2]);
    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body).toMatchObject({ model: 'voyage-3.5', input_type: 'document' });
  });

  it('refuses Voyage without a key', async () => {
    const svc = new EmbeddingsService(cfg());
    await expect(
      svc.embed(['a'], 'document', 'voyage:voyage-3.5'),
    ).rejects.toThrow('VOYAGE_API_KEY');
  });

  it('lists Voyage models only when a key is set, and tolerates Ollama being down', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('down'));
    const withKey = await new EmbeddingsService(
      cfg({ VOYAGE_API_KEY: 'k' }),
    ).listModels();
    expect(withKey.models.every((m) => m.provider === 'voyage')).toBe(true);
    expect(withKey.errors).toHaveLength(1);
    const noKey = await new EmbeddingsService(cfg()).listModels();
    expect(noKey.models).toHaveLength(0);
    expect(noKey.errors).toHaveLength(2);
  });
});

describe('EmbeddingsService logging', () => {
  afterEach(() => jest.restoreAllMocks());
  const logStore = () =>
    new LlmLogStore({ get: () => ':memory:' } as unknown as ConfigService);

  it('logs Voyage calls with the tokens Voyage reports', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ index: 0, embedding: [1, 2, 3] }],
        usage: { total_tokens: 7 },
      }),
    } as Response);
    const logs = logStore();
    const svc = new EmbeddingsService(cfg({ VOYAGE_API_KEY: 'k' }), logs);
    await svc.embed(['hello'], 'query', 'voyage:voyage-3.5');

    expect(logs.list()[0]).toMatchObject({
      kind: 'embedding',
      model: 'voyage:voyage-3.5',
      inputTokens: 7,
      response: '1 vector × 3 dimensions',
      messages: [{ role: 'query', content: 'hello' }],
    });
    logs.onModuleDestroy();
  });

  it('logs Ollama calls with prompt_eval_count summed over batches', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(
      async () =>
        ({
          ok: true,
          json: async () => ({
            embeddings: Array.from({ length: 32 }, () => [0, 1]),
            prompt_eval_count: 100,
          }),
        }) as Response,
    );
    const logs = logStore();
    const svc = new EmbeddingsService(cfg(), logs);
    await svc.embed(
      Array.from({ length: 40 }, (_, i) => `text ${i}`),
      'document',
      'ollama:all-minilm',
    );
    expect(logs.list()[0]).toMatchObject({ inputTokens: 200 });
    logs.onModuleDestroy();
  });
});
