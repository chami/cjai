import Anthropic from '@anthropic-ai/sdk';
import { LlmLogStore } from './llm-log.store';

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .flatMap((b: { type?: string; text?: string }) =>
          b.type === 'text' && b.text ? [b.text] : [],
        )
        .join('')
    : '';

const systemOf = (system: unknown): string | null =>
  system == null
    ? null
    : typeof system === 'string'
      ? system
      : JSON.stringify(system);

/**
 * Wraps messages.create and messages.stream so every request sent to Claude,
 * and its response, is written to the log table. Callers are unchanged.
 */
export function instrumentAnthropic(
  client: Anthropic,
  logs: LlmLogStore,
): Anthropic {
  const messages = client.messages;
  const create = messages.create.bind(messages);
  const stream = messages.stream.bind(messages);

  type CreateBody = Parameters<typeof messages.create>[0];
  type StreamBody = Parameters<typeof messages.stream>[0];

  const sent = (body: CreateBody | StreamBody) => ({
    model: String(body.model),
    system: systemOf(body.system),
    messages: body.messages,
  });
  const failure = (e: unknown) => (e instanceof Error ? e.message : String(e));

  messages.create = (async (body: CreateBody, options?: never) => {
    const t0 = Date.now();
    try {
      const res = await create(body, options);
      const msg = res as Partial<Anthropic.Message>;
      logs.record({
        ...sent(body),
        response: textOf(msg.content),
        inputTokens: msg.usage?.input_tokens,
        outputTokens: msg.usage?.output_tokens,
        durationMs: Date.now() - t0,
        status: 'ok',
      });
      return res;
    } catch (e) {
      logs.record({
        ...sent(body),
        durationMs: Date.now() - t0,
        status: 'error',
        error: failure(e),
      });
      throw e;
    }
  }) as typeof messages.create;

  messages.stream = ((body: StreamBody, options?: never) => {
    const t0 = Date.now();
    const s = stream(body, options);
    s.finalMessage().then(
      (res) =>
        logs.record({
          ...sent(body),
          response: textOf(res.content),
          inputTokens: res.usage.input_tokens,
          outputTokens: res.usage.output_tokens,
          durationMs: Date.now() - t0,
          status: 'ok',
        }),
      (e: unknown) =>
        logs.record({
          ...sent(body),
          durationMs: Date.now() - t0,
          status: 'error',
          error: failure(e),
        }),
    );
    return s;
  }) as typeof messages.stream;

  return client;
}
