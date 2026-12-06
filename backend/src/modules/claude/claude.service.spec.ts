import Anthropic from '@anthropic-ai/sdk';
import { ConfigService } from '@nestjs/config';
import { ClaudeService, StreamEvent } from './claude.service';
import { trimHistory } from './history';
import { computeCost } from './pricing';

describe('ClaudeService', () => {
  const create = jest.fn();
  const stream = jest.fn();
  const countTokens = jest.fn();
  const client = {
    messages: { create, stream, countTokens },
  } as unknown as Anthropic;
  const make = (env: Record<string, string> = {}) =>
    new ClaudeService(client, new ConfigService(env));

  beforeEach(() => jest.resetAllMocks());

  it('returns text, usage, cost and records totals', async () => {
    const service = make();
    create.mockResolvedValue({
      content: [
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'there' },
      ],
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 },
    });

    const res = await service.chat({
      messages: [{ role: 'user', content: 'hi' }],
      system: 'be brief',
    });

    expect(res).toMatchObject({
      reply: 'Hello there',
      model: 'claude-opus-5-5',
      usage: { inputTokens: 1_000_000, outputTokens: 1_000_000, costUsd: 24 },
      trimmed: 0,
      stopReason: 'end_turn',
    });
    expect(create.mock.calls[0][0]).toMatchObject({ system: 'be brief' });
    expect(service.getUsage().total).toMatchObject({
      requests: 1,
      costUsd: 24,
    });
  });

  it('maps unexpected errors to 503 and rate limits to 429', async () => {
    const service = make();
    create.mockRejectedValueOnce(new Error('no key'));
    await expect(
      service.chat({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ status: 503 });

    create.mockRejectedValueOnce(
      new Anthropic.RateLimitError(429, {}, 'slow down', new Headers()),
    );
    await expect(
      service.chat({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('streams meta, deltas and a done event with cost', async () => {
    const events = [
      {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'He' },
      },
      { type: 'message_start' },
      {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'llo' },
      },
    ];
    stream.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        for (const e of events) yield e;
      },
      finalMessage: () =>
        Promise.resolve({
          model: 'claude-sonnet-5-5',
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 2 },
        }),
    });

    const out: StreamEvent[] = [];
    for await (const e of make().chatStream({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'claude-sonnet-5-5',
    })) {
      out.push(e);
    }

    expect(out.map((e) => e.type)).toEqual(['meta', 'delta', 'delta', 'done']);
    expect(
      out.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join(''),
    ).toBe('Hello');
    expect(out[3]).toMatchObject({
      usage: { inputTokens: 10, outputTokens: 2 },
    });
  });

  it('runs a requested tool, continues, and sums usage across turns', async () => {
    const turn = (
      stop_reason: string,
      content: unknown[],
      text?: string,
    ) => ({
      async *[Symbol.asyncIterator]() {
        if (text) {
          yield {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text },
          };
        }
      },
      finalMessage: () =>
        Promise.resolve({
          model: 'claude-sonnet-5-5',
          stop_reason,
          content,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
    });
    stream
      .mockReturnValueOnce(
        turn('tool_use', [
          {
            type: 'tool_use',
            id: 't1',
            name: 'get_ticket_price',
            input: { city: 'Paris' },
          },
        ]),
      )
      .mockReturnValueOnce(turn('end_turn', [], 'It costs $720'));

    const out: StreamEvent[] = [];
    for await (const e of make().chatStream({
      messages: [{ role: 'user', content: 'Paris fare?' }],
      model: 'claude-sonnet-5-5',
    })) {
      out.push(e);
    }

    expect(out.map((e) => e.type)).toEqual(['meta', 'tool', 'delta', 'done']);
    expect(out[1]).toMatchObject({
      name: 'get_ticket_price',
      isError: false,
      output: JSON.stringify({ city: 'Paris', priceUsd: 720 }),
    });
    expect(out[3]).toMatchObject({
      usage: { inputTokens: 20, outputTokens: 10 },
    });
  });

  it('emits an error event when the stream fails', async () => {
    stream.mockImplementation(() => {
      throw new Error('boom');
    });
    const out: StreamEvent[] = [];
    for await (const e of make().chatStream({
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      out.push(e);
    }
    expect(out[out.length - 1]).toMatchObject({ type: 'error', status: 503 });
  });

  it('counts tokens via the API', async () => {
    countTokens.mockResolvedValue({ input_tokens: 42 });
    await expect(
      make().countTokens({ messages: [{ role: 'user', content: 'hi' }] }),
    ).resolves.toMatchObject({ inputTokens: 42 });
  });
});

describe('trimHistory', () => {
  const m = (role: 'user' | 'assistant', n: number) => ({
    role,
    content: 'x'.repeat(n),
  });

  it('keeps everything under budget', () => {
    const msgs = [m('user', 40), m('assistant', 40)];
    expect(trimHistory(msgs, 1000)).toEqual({ messages: msgs, dropped: 0 });
  });

  it('drops oldest turns, keeps the last, and starts with a user turn', () => {
    const msgs = [
      m('user', 400),
      m('assistant', 400),
      m('user', 400),
      m('assistant', 400),
      m('user', 40),
    ];
    const { messages, dropped } = trimHistory(msgs, 150);
    expect(dropped).toBe(4);
    expect(messages).toEqual([msgs[4]]);
    expect(messages[0].role).toBe('user');
  });
});

describe('computeCost', () => {
  it('prices known models and returns 0 for unknown', () => {
    expect(computeCost('claude-haiku-5-5', 1_000_000, 1_000_000)).toBeCloseTo(
      0.6,
    );
    expect(computeCost('mystery', 5, 5)).toBe(0);
  });
});
