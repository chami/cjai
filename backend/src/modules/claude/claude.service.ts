import Anthropic from '@anthropic-ai/sdk';
import {
  BadGatewayException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { toolFuncs, tools } from '../agent/agent.tools';
import {
  ChatRequestDto,
  ChatResponseDto,
  CountTokensResponseDto,
} from './dto/chat.dto';
import { trimHistory } from './history';
import { computeCost, contextWindowFor, MODELS } from './pricing';
import { UsageTracker } from './usage.tracker';

export type StreamEvent =
  | { type: 'meta'; model: string; trimmed: number; contextWindow: number }
  | { type: 'delta'; text: string }
  | {
      type: 'tool';
      name: string;
      input: Record<string, unknown>;
      output: string;
      isError: boolean;
    }
  | ({ type: 'done' } & Omit<ChatResponseDto, 'reply'>)
  | { type: 'error'; status: number; message: string };

const DEFAULT_MAX_TOKENS = 16_000;
const MAX_TOOL_TURNS = 10;

@Injectable()
export class ClaudeService {
  private readonly logger = new Logger(ClaudeService.name);
  private readonly defaultModel: string;
  private readonly contextBudget: number;

  constructor(
    private readonly client: Anthropic,
    config: ConfigService,
    private readonly tracker: UsageTracker = new UsageTracker(),
  ) {
    this.defaultModel =
      config.get<string>('ANTHROPIC_MODEL') ?? 'claude-opus-5-5';
    this.contextBudget = Number(
      config.get<string>('CONTEXT_BUDGET_TOKENS') ?? 150_000,
    );
  }

  /** Models we know prices for, plus the server default. */
  getConfig() {
    return {
      defaultModel: this.defaultModel,
      contextBudget: this.contextBudget,
      models: Object.entries(MODELS).map(([id, m]) => ({ id, ...m })),
    };
  }

  getUsage() {
    return this.tracker.snapshot();
  }

  private prepare(req: ChatRequestDto) {
    const model = req.model ?? this.defaultModel;
    const { messages, dropped } = trimHistory(req.messages, this.contextBudget);
    return {
      model,
      dropped,
      params: {
        model,
        max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        system: req.system || undefined,
        messages,
      },
    };
  }

  private finish(
    model: string,
    res: Anthropic.Message,
    dropped: number,
  ): Omit<ChatResponseDto, 'reply'> {
    if (res.stop_reason === 'refusal') {
      throw new BadGatewayException('Claude declined to answer this request');
    }
    const used = res.model || model;
    const inputTokens = res.usage.input_tokens;
    const outputTokens = res.usage.output_tokens;
    const costUsd = computeCost(used, inputTokens, outputTokens);
    this.tracker.record(used, inputTokens, outputTokens, costUsd);
    return {
      model: used,
      usage: { inputTokens, outputTokens, costUsd },
      contextWindow: contextWindowFor(used),
      trimmed: dropped,
      stopReason: res.stop_reason,
    };
  }

  async chat(req: ChatRequestDto): Promise<ChatResponseDto> {
    const { model, dropped, params } = this.prepare(req);
    try {
      const res = await this.client.messages.create(params);
      return {
        reply: res.content
          .flatMap((b) => (b.type === 'text' ? [b.text] : []))
          .join(''),
        ...this.finish(model, res, dropped),
      };
    } catch (err) {
      throw this.toHttpException(err);
    }
  }

  /** Streams text deltas, then a final `done` event with usage and cost. */
  async *chatStream(
    req: ChatRequestDto,
    signal?: AbortSignal,
  ): AsyncGenerator<StreamEvent> {
    const { model, dropped, params } = this.prepare(req);
    yield {
      type: 'meta',
      model,
      trimmed: dropped,
      contextWindow: contextWindowFor(model),
    };
    try {
      const messages: Anthropic.MessageParam[] = [...params.messages];
      let inputTokens = 0;
      let outputTokens = 0;
      let costUsd = 0;

      for (let turn = 1; turn <= MAX_TOOL_TURNS; turn++) {
        const stream = this.client.messages.stream(
          { ...params, messages, tools },
          { signal },
        );
        for await (const event of stream) {
          if (
            event.type === 'content_block_delta' &&
            event.delta.type === 'text_delta'
          ) {
            yield { type: 'delta', text: event.delta.text };
          }
        }
        const final = await stream.finalMessage();
        const result = this.finish(model, final, dropped);
        inputTokens += result.usage.inputTokens;
        outputTokens += result.usage.outputTokens;
        costUsd += result.usage.costUsd;

        if (final.stop_reason !== 'tool_use' || turn === MAX_TOOL_TURNS) {
          yield {
            type: 'done',
            ...result,
            usage: { inputTokens, outputTokens, costUsd },
          };
          return;
        }

        messages.push({ role: 'assistant', content: final.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const block of final.content) {
          if (block.type !== 'tool_use') continue;
          let output: string;
          let isError = false;
          try {
            const fn = toolFuncs[block.name];
            if (!fn) throw new Error(`unknown tool ${block.name}`);
            output = await fn(block.input);
          } catch (e) {
            output = `Error: ${(e as Error).message}`; // let the model see it
            isError = true;
          }
          yield {
            type: 'tool',
            name: block.name,
            input: block.input as Record<string, unknown>,
            output,
            isError,
          };
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: output,
            is_error: isError,
          });
        }
        messages.push({ role: 'user', content: results });
      }
    } catch (err) {
      if (signal?.aborted) return;
      const e = this.toHttpException(err);
      yield { type: 'error', status: e.getStatus(), message: e.message };
    }
  }

  /** Exact input token count for the next request (messages.countTokens). */
  async countTokens(req: ChatRequestDto): Promise<CountTokensResponseDto> {
    const { model, params } = this.prepare(req);
    try {
      const res = await this.client.messages.countTokens({
        model,
        system: params.system,
        messages: params.messages,
      });
      return {
        inputTokens: res.input_tokens,
        contextWindow: contextWindowFor(model),
      };
    } catch (err) {
      throw this.toHttpException(err);
    }
  }

  private toHttpException(err: unknown): HttpException {
    if (err instanceof HttpException) return err;
    if (err instanceof Anthropic.RateLimitError) {
      return new HttpException('Claude rate limit reached, retry later', 429);
    }
    if (err instanceof Anthropic.AuthenticationError) {
      this.logger.error('Anthropic authentication failed');
      return new ServiceUnavailableException('Claude is not configured');
    }
    if (err instanceof Anthropic.BadRequestError) {
      return new HttpException(err.message, 400);
    }
    if (err instanceof Anthropic.APIError) {
      this.logger.error(`Anthropic API error ${err.status}: ${err.message}`);
      return new BadGatewayException('Claude request failed');
    }
    // Missing key surfaces as a plain Error from the SDK
    this.logger.error(err instanceof Error ? err.message : String(err));
    return new ServiceUnavailableException('Claude is not configured');
  }
}
