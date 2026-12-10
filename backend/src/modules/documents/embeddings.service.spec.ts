import { ConfigService } from '@nestjs/config';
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
