import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseMessage } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import { currentGraphNode, graphNodeFrom } from './graph-node';
import { systemOf, textOf } from './instrument';
import { LlmLogStore } from './llm-log.store';

interface Pending {
  t0: number;
  model: string;
  system: string | null;
  messages: { role: string; content: unknown }[];
  tools?: unknown[];
  node?: string;
}

const ROLE: Record<string, string> = { human: 'user', ai: 'assistant' };

/** Logs every chat-model call made through LangChain to the same table. */
export class LangChainLogHandler extends BaseCallbackHandler {
  name = 'llm-log';
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly logs: LlmLogStore) {
    super();
  }

  handleChatModelStart(
    llm: unknown,
    messages: BaseMessage[][],
    runId: string,
    _parent?: string,
    extraParams?: Record<string, unknown>,
    _tags?: string[],
    metadata?: Record<string, unknown>,
  ) {
    const params = extraParams?.invocation_params as
      { model?: string; tools?: unknown[] } | undefined;
    const sent = messages[0] ?? [];
    const system = sent.find((m) => m.type === 'system');
    this.pending.set(runId, {
      t0: Date.now(),
      model: params?.model ?? 'unknown',
      // The system prompt may be content blocks (for caching), not a string.
      system: system ? systemOf(system.content) : null,
      // Tools bound with bindTools() arrive in the request parameters.
      tools: params?.tools,
      // Which graph node made this call (e.g. "executor › agent"), if any.
      // LangGraph puts the node path in the run's metadata.
      node: graphNodeFrom(metadata) ?? currentGraphNode(),
      messages: sent
        .filter((m) => m.type !== 'system')
        .map((m) => ({ role: ROLE[m.type] ?? m.type, content: m.content })),
    });
  }

  handleLLMEnd(output: LLMResult, runId: string) {
    const p = this.take(runId);
    if (!p) return;
    const gen = output.generations[0]?.[0] as
      | {
          text?: string;
          message?: {
            content?: unknown;
            tool_calls?: { name: string; args: unknown }[];
            usage_metadata?: {
              input_tokens: number;
              output_tokens: number;
              input_token_details?: {
                cache_read?: number;
                cache_creation?: number;
              };
            };
          };
        }
      | undefined;
    const usage = gen?.message?.usage_metadata;
    const cacheRead = usage?.input_token_details?.cache_read ?? 0;
    const cacheWrite = usage?.input_token_details?.cache_creation ?? 0;
    this.logs.record({
      model: p.model,
      system: p.system,
      messages: p.messages,
      tools: p.tools,
      node: p.node,
      response: responseText(gen),
      // LangChain adds cache tokens into input_tokens; split them out so the
      // columns mean the same as for direct Claude calls.
      inputTokens: usage && usage.input_tokens - cacheRead - cacheWrite,
      outputTokens: usage?.output_tokens,
      cacheReadTokens: usage && cacheRead,
      cacheWriteTokens: usage && cacheWrite,
      durationMs: Date.now() - p.t0,
      status: 'ok',
    });
  }

  handleLLMError(err: unknown, runId: string) {
    const p = this.take(runId);
    if (!p) return;
    this.logs.record({
      model: p.model,
      system: p.system,
      messages: p.messages,
      tools: p.tools,
      node: p.node,
      durationMs: Date.now() - p.t0,
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
  }

  private take(runId: string) {
    const p = this.pending.get(runId);
    this.pending.delete(runId);
    return p;
  }
}

/**
 * The reply as text, tool calls included ("[tool_use name] {args}"), so a
 * reply that only calls tools is not logged as empty.
 */
function responseText(
  gen:
    | {
        text?: string;
        message?: {
          content?: unknown;
          tool_calls?: { name: string; args: unknown }[];
        };
      }
    | undefined,
): string {
  const msg = gen?.message;
  if (!msg) return gen?.text ?? '';
  const text =
    typeof msg.content === 'string' ? msg.content : textOf(msg.content);
  // tool_use blocks in the content are already in textOf's output.
  if (Array.isArray(msg.content) || !msg.tool_calls?.length) return text;
  const calls = msg.tool_calls.map(
    (c) => `[tool_use ${c.name}] ${JSON.stringify(c.args ?? {}, null, 2)}`,
  );
  return [text, ...calls].filter(Boolean).join('\n\n');
}
