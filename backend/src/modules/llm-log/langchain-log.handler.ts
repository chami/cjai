import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseMessage } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import { LlmLogStore } from './llm-log.store';

interface Pending {
  t0: number;
  model: string;
  system: string | null;
  messages: { role: string; content: unknown }[];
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
  ) {
    const params = extraParams?.invocation_params as
      { model?: string } | undefined;
    const sent = messages[0] ?? [];
    const system = sent.find((m) => m.type === 'system');
    this.pending.set(runId, {
      t0: Date.now(),
      model: params?.model ?? 'unknown',
      system: system ? String(system.content) : null,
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
            usage_metadata?: { input_tokens: number; output_tokens: number };
          };
        }
      | undefined;
    this.logs.record({
      model: p.model,
      system: p.system,
      messages: p.messages,
      response: gen?.text ?? '',
      inputTokens: gen?.message?.usage_metadata?.input_tokens,
      outputTokens: gen?.message?.usage_metadata?.output_tokens,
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
