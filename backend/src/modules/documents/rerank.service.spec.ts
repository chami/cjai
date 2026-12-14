import { ConfigService } from '@nestjs/config';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { RerankService } from './rerank.service';
import { SearchableChunk } from './vector.store';

const cand = (id: string, score: number) => ({
  chunk: { id, text: `text ${id}` } as SearchableChunk,
  score,
});

const svc = (
  env: Record<string, string> = { VOYAGE_API_KEY: 'k' },
  logs?: LlmLogStore,
) =>
  new RerankService(
    { get: (k: string) => env[k] } as unknown as ConfigService,
    logs,
  );

describe('RerankService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('is disabled without a key or when set to off', () => {
    expect(svc({}).enabled).toBe(false);
    expect(svc({ VOYAGE_API_KEY: 'k', ASK_RERANK_MODEL: 'off' }).enabled).toBe(
      false,
    );
    expect(svc().enabled).toBe(true);
  });

  it('reorders candidates by relevance and uses the new score', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          { index: 0, relevance_score: 0.2 },
          { index: 2, relevance_score: 0.9 },
          { index: 1, relevance_score: 0.5 },
        ],
      }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const out = await svc().rerank('q', [
      cand('a', 0.9),
      cand('b', 0.8),
      cand('c', 0.7),
    ]);

    expect(out.map((c) => [c.chunk.id, c.score])).toEqual([
      ['c', 0.9],
      ['b', 0.5],
      ['a', 0.2],
    ]);
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1]
        .body,
    ) as { query: string; documents: string[] };
    expect(body.query).toBe('q');
    expect(body.documents).toEqual(['text a', 'text b', 'text c']);
  });

  it('keeps the vector order when the API fails', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
    })) as unknown as typeof fetch;
    const input = [cand('a', 0.9), cand('b', 0.8)];
    expect(await svc().rerank('q', input)).toBe(input);
  });

  it('logs the query, passages and ranking, and logs failures too', async () => {
    const logs = { record: jest.fn() } as unknown as LlmLogStore;
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          { index: 0, relevance_score: 0.1 },
          { index: 1, relevance_score: 0.8 },
        ],
        usage: { total_tokens: 42 },
      }),
    })) as unknown as typeof fetch;
    await svc(undefined, logs).rerank('q', [cand('a', 0.9), cand('b', 0.8)]);
    expect(logs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'rerank-2.5',
        status: 'ok',
        inputTokens: 42,
        response: '2: 0.800\n1: 0.100',
        messages: [
          { role: 'query', content: 'q' },
          { role: 'document 1', content: 'text a' },
          { role: 'document 2', content: 'text b' },
        ],
      }),
    );

    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
    })) as unknown as typeof fetch;
    await svc(undefined, logs).rerank('q', [cand('a', 0.9), cand('b', 0.8)]);
    expect(logs.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'error' }),
    );
  });
});
