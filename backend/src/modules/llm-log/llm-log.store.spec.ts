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
});
