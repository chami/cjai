import Anthropic from '@anthropic-ai/sdk';
import { LlmLogStore } from './llm-log.store';

/**
 * The response as readable text: text blocks as they are, and tool calls as
 * "[tool_use name] {input}" so replies that only call a tool are not logged
 * as empty.
 */
export function textOf(content: unknown): string {
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const b of content as {
    type?: string;
    text?: string;
    name?: string;
    input?: unknown;
  }[]) {
    if (b.type === 'text' && b.text) {
      out += b.text; // adjacent text blocks are one reply, as before
    } else if (b.type === 'tool_use') {
      if (out) out += '\n\n';
      out += `[tool_use ${b.name}] ${JSON.stringify(b.input ?? {}, null, 2)}`;
    }
  }
  return out;
}

/** The system prompt as plain text, also when sent as (cached) text blocks. */
export const systemOf = (system: unknown): string | null => {
  if (system == null) return null;
  if (typeof system === 'string') return system;
  if (
    Array.isArray(system) &&
    system.every((b: { type?: string }) => b?.type === 'text')
  ) {
    return system.map((b: { text: string }) => b.text).join('\n\n');
  }
  return JSON.stringify(system);
};

/** Token counts from an Anthropic `usage` object, cache included. */
export const tokensOf = (usage: Partial<Anthropic.Usage> | undefined) => ({
  inputTokens: usage?.input_tokens,
  outputTokens: usage?.output_tokens,
  cacheReadTokens: usage?.cache_read_input_tokens ?? undefined,
  cacheWriteTokens: usage?.cache_creation_input_tokens ?? undefined,
});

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
    tools: body.tools,
  });
  const failure = (e: unknown) => (e instanceof Error ? e.message : String(e));

  // Returns the SDK's own promise unchanged, so its extra methods keep
  // working: messages.stream() calls create({ stream: true }).withResponse()
  // internally, which a plain async wrapper would break. Logging happens on
  // the side.
  messages.create = ((body: CreateBody, options?: never) => {
    const t0 = Date.now();
    const call = create(body, options);
    // Streamed calls are logged when the stream ends (messages.stream below).
    if ((body as { stream?: boolean }).stream) return call;
    call.then(
      (res) => {
        const msg = res as Partial<Anthropic.Message>;
        logs.record({
          ...sent(body),
          response: textOf(msg.content),
          ...tokensOf(msg.usage),
          durationMs: Date.now() - t0,
          status: 'ok',
        });
      },
      (e: unknown) =>
        logs.record({
          ...sent(body),
          durationMs: Date.now() - t0,
          status: 'error',
          error: failure(e),
        }),
    );
    return call;
  }) as typeof messages.create;

  messages.stream = ((body: StreamBody, options?: never) => {
    const t0 = Date.now();
    const s = stream(body, options);
    s.finalMessage().then(
      (res) =>
        logs.record({
          ...sent(body),
          response: textOf(res.content),
          ...tokensOf(res.usage),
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
