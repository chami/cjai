import { ConfigService } from '@nestjs/config';
import { LlmLogStore } from './llm-log.store';

describe('LlmLogStore', () => {
  const make = () =>
    new LlmLogStore({ get: () => ':memory:' } as unknown as ConfigService);

  it('records, lists newest first, and deletes', () => {
    const store = make();
    store.record({
      model: 'm',
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      response: 'hello',
      inputTokens: 3,
      outputTokens: 2,
      durationMs: 12,
      status: 'ok',
    });
    store.record({
      model: 'm',
      messages: [],
      durationMs: 1,
      status: 'error',
      error: 'boom',
    });

    const logs = store.list();
    expect(logs.map((l) => l.status)).toEqual(['error', 'ok']);
    expect(logs[1].messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(logs[1].system).toBe('sys');

    expect(store.remove(logs[0].id)).toBe(true);
    expect(store.remove(logs[0].id)).toBe(false);
    expect(store.clear()).toBe(1);
    expect(store.list()).toEqual([]);
    store.onModuleDestroy();
  });

  it('stores the call kind, defaulting to llm', () => {
    const store = make();
    store.record({ model: 'm', messages: [], durationMs: 1, status: 'ok' });
    store.record({
      kind: 'tool',
      model: 'calculator',
      messages: [],
      durationMs: 1,
      status: 'ok',
    });
    expect(store.list().map((l) => [l.kind, l.model])).toEqual([
      ['tool', 'calculator'],
      ['llm', 'm'],
    ]);
    store.onModuleDestroy();
  });

  it('track() logs the result and returns it unchanged', async () => {
    const store = make();
    const out = await store.track(
      {
        kind: 'tool',
        model: 'calc',
        messages: [{ role: 'input', content: '1+1' }],
      },
      () => Promise.resolve(2),
      (n) => ({ response: String(n) }),
    );
    expect(out).toBe(2);
    expect(store.list()[0]).toMatchObject({
      kind: 'tool',
      model: 'calc',
      response: '2',
      status: 'ok',
    });
    store.onModuleDestroy();
  });

  it('track() logs a failure and rethrows it', async () => {
    const store = make();
    await expect(
      store.track(
        { kind: 'embedding', model: 'e', messages: [] },
        () => Promise.reject(new Error('down')),
        () => ({}),
      ),
    ).rejects.toThrow('down');
    expect(store.list()[0]).toMatchObject({
      kind: 'embedding',
      status: 'error',
      error: 'down',
    });
    store.onModuleDestroy();
  });
});

describe('LlmLogStore cache tokens', () => {
  it('stores cache read and write tokens', () => {
    const store = new LlmLogStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    store.record({
      model: 'm',
      messages: [],
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 3000,
      cacheWriteTokens: 0,
      durationMs: 1,
      status: 'ok',
    });
    expect(store.list()[0]).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 3000,
      cacheWriteTokens: 0,
    });
    store.onModuleDestroy();
  });
});

describe('LlmLogStore tools', () => {
  const make = () =>
    new LlmLogStore({ get: () => ':memory:' } as unknown as ConfigService);
  const call = {
    model: 'claude-opus-5-5',
    messages: [],
    durationMs: 1,
    status: 'ok' as const,
  };

  it('stores the tool definitions sent with a call', () => {
    const store = make();
    const tools = [
      { name: 'list_participants', input_schema: { type: 'object' } },
    ];
    store.record({ ...call, tools });
    expect(store.list()[0].tools).toEqual(tools);
  });

  it('stores null when no tools were sent', () => {
    const store = make();
    store.record(call);
    store.record({ ...call, tools: [] });
    expect(store.list().map((l) => l.tools)).toEqual([null, null]);
  });
});

describe('LlmLogStore prices', () => {
  const make = () =>
    new LlmLogStore({ get: () => ':memory:' } as unknown as ConfigService);
  const base = { messages: [], durationMs: 1, status: 'ok' as const };

  it('adds an estimated price to each listed call', () => {
    const store = make();
    store.record({
      ...base,
      model: 'claude-opus-5-5',
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 2000,
    });
    const [log] = store.list();
    // 1000 x $4 + 200 x $20 + 2000 x $0.20, per million tokens
    expect(log.costUsd).toBeCloseTo(0.0084, 10);
  });

  it('is 0 for local models and null when there is no price', () => {
    const store = make();
    store.record({
      ...base,
      kind: 'embedding',
      model: 'ollama:nomic-embed-text',
      inputTokens: 50,
    });
    store.record({ ...base, kind: 'tool', model: 'list_participants' });
    store.record({ ...base, model: 'some-unknown-model', inputTokens: 10 });
    expect(store.list().map((l) => l.costUsd)).toEqual([null, null, 0]);
  });
});
