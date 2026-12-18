import Anthropic from '@anthropic-ai/sdk';
import { instrumentAnthropic, systemOf, textOf, tokensOf } from './instrument';
import { LlmLogStore } from './llm-log.store';

describe('textOf', () => {
  it('joins text blocks as before', () => {
    expect(
      textOf([
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'world' },
      ]),
    ).toBe('Hello world');
  });

  it('logs a reply that only calls a tool', () => {
    expect(
      textOf([
        {
          type: 'tool_use',
          id: 'tu_1',
          name: 'submit_query',
          input: { sql: 'SELECT 1' },
        },
      ]),
    ).toBe('[tool_use submit_query] {\n  "sql": "SELECT 1"\n}');
  });

  it('keeps text and tool calls in order', () => {
    expect(
      textOf([
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', name: 'get_time', input: {} },
      ]),
    ).toBe('Let me check.\n\n[tool_use get_time] {}');
  });

  it('returns an empty string for missing content', () => {
    expect(textOf(undefined)).toBe('');
  });
});

describe('systemOf', () => {
  it('keeps a string and joins text blocks (with cache_control)', () => {
    expect(systemOf('plain')).toBe('plain');
    expect(
      systemOf([
        { type: 'text', text: 'A', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'B' },
      ]),
    ).toBe('A\n\nB');
    expect(systemOf(undefined)).toBeNull();
  });
});

describe('tokensOf', () => {
  it('reads input, output and cache tokens', () => {
    expect(
      tokensOf({
        input_tokens: 86,
        output_tokens: 241,
        cache_read_input_tokens: 3100,
        cache_creation_input_tokens: null,
      }),
    ).toEqual({
      inputTokens: 86,
      outputTokens: 241,
      cacheReadTokens: 3100,
      cacheWriteTokens: undefined,
    });
  });
});

describe('instrumentAnthropic', () => {
  /** Like the SDK's APIPromise: a promise with extra methods. */
  class FakeApiPromise<T> extends Promise<T> {
    withResponse() {
      return this.then((data) => ({ data, response: {} }));
    }
  }
  const message = {
    content: [{ type: 'text', text: 'hi' }],
    usage: { input_tokens: 3, output_tokens: 1 },
  };
  const setup = (result: () => Promise<unknown>) => {
    const create = jest.fn(
      () => new FakeApiPromise((res, rej) => result().then(res, rej)),
    );
    const client = {
      messages: { create, stream: jest.fn() },
    } as unknown as Anthropic;
    const logs = { record: jest.fn() };
    instrumentAnthropic(client, logs as unknown as LlmLogStore);
    return { client, logs };
  };
  const body = {
    model: 'm',
    max_tokens: 10,
    messages: [{ role: 'user' as const, content: 'q' }],
  };

  it("keeps the SDK promise's extra methods (stream() relies on withResponse)", async () => {
    const { client } = setup(() => Promise.resolve(message));
    const call = client.messages.create(body);
    expect(
      typeof (call as unknown as FakeApiPromise<unknown>).withResponse,
    ).toBe('function');
    await expect(call).resolves.toBe(message);
  });

  it('logs a finished call with its tokens', async () => {
    const { client, logs } = setup(() => Promise.resolve(message));
    await client.messages.create(body);
    await new Promise((r) => setImmediate(r));
    expect(logs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'm',
        response: 'hi',
        inputTokens: 3,
        status: 'ok',
      }),
    );
  });

  it('logs the tools sent with the request', async () => {
    const { client, logs } = setup(() => Promise.resolve(message));
    const tools = [
      {
        name: 'list_participants',
        description: 'List.',
        input_schema: { type: 'object' as const, properties: {} },
      },
    ];
    await client.messages.create({ ...body, tools });
    await new Promise((r) => setImmediate(r));
    expect(logs.record).toHaveBeenCalledWith(
      expect.objectContaining({ tools }),
    );
  });

  it('logs a failed call and still rejects for the caller', async () => {
    const { client, logs } = setup(() => Promise.reject(new Error('boom')));
    await expect(client.messages.create(body)).rejects.toThrow('boom');
    await new Promise((r) => setImmediate(r));
    expect(logs.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'error', error: 'boom' }),
    );
  });

  it('leaves streamed calls to the stream logger', async () => {
    const { client, logs } = setup(() => Promise.resolve({}));
    await client.messages.create({ ...body, stream: true });
    await new Promise((r) => setImmediate(r));
    expect(logs.record).not.toHaveBeenCalled();
  });
});
