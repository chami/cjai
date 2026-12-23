/**
 * Module 5 with LangChain: the Assistant's chat loop, written with
 * LangChain instead of the Anthropic SDK.
 *
 *   ChatAnthropic.bindTools(tools)     ← the model, told which tools exist
 *   model.invoke(messages)             → AIMessage (text and/or tool_calls)
 *   tool.invoke(toolCall)              → ToolMessage (the result)
 *   append both, invoke again, until the AIMessage has no tool_calls.
 *
 * Compare with assistant/assistant.service.ts (the hand-written version):
 * same tools, same prompt, same safety rules, same reply shape. LangChain
 * replaces the API calls and the message formats; approvals, reminders and
 * the tool registry are shared with the hand-written version.
 */
import { ChatAnthropic } from '@langchain/anthropic';
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import type { Runnable } from '@langchain/core/runnables';
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantReply, ChatMessageDto } from '../assistant/dto/assistant.dto';
import { systemPrompt } from '../assistant/prompt';
import type { ToolCallRecord } from '../assistant/tool-registry';
import type { ToolContext } from '../assistant/tools';
import { LangChainLogHandler } from '../llm-log/langchain-log.handler';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { langChainTools, runToolCall } from './langchain-tools';

/** Claude calls per user message, as in the hand-written version. */
export const MAX_TURNS = 8;

/** A chat model with tools bound: takes messages, returns an AIMessage. */
export type ToolCallingModel = Runnable<BaseMessage[], AIMessage>;

@Injectable()
export class LangChainAssistantService {
  protected readonly logger = new Logger(LangChainAssistantService.name);
  private readonly model: string;

  constructor(
    protected readonly assistant: AssistantService,
    private readonly source: AssessmentDbSource,
    private readonly config: ConfigService,
    @Optional() private readonly logs?: LlmLogStore,
  ) {
    this.model =
      config.get<string>('ASSISTANT_MODEL') ??
      config.get<string>('ANTHROPIC_MODEL') ??
      'claude-opus-5-5';
  }

  /**
   * How often LangChain itself retries a failed model call. Undefined keeps
   * LangChain's default; a subclass that retries in its own way sets 0.
   */
  protected modelRetries?: number;

  /**
   * The model with these tools bound. LangChain turns each tool into the
   * Anthropic tool format. Overridable in tests.
   */
  protected bindModel(
    tools: ReturnType<typeof langChainTools>,
  ): ToolCallingModel {
    const chat = new ChatAnthropic({
      model: this.model,
      maxTokens: 4096,
      apiKey: this.config.get<string>('ANTHROPIC_API_KEY'),
      ...(this.modelRetries === undefined
        ? {}
        : { maxRetries: this.modelRetries }),
      // Every model call is logged (AI Logs page), as for the other pages.
      callbacks: this.logs ? [new LangChainLogHandler(this.logs)] : [],
    });
    // With no tools (e.g. writing a final answer), use the model as it is.
    return (tools.length
      ? chat.bindTools(tools)
      : chat) as unknown as ToolCallingModel;
  }

  async chat(
    history: ChatMessageDto[],
    ctx: ToolContext,
  ): Promise<AssistantReply> {
    if (history.at(-1)?.role !== 'user')
      throw new BadRequestException('The last message must be from the user.');
    const organisation = this.organisation(ctx.clientId);

    const registry = this.assistant.registry;
    const tools = langChainTools(registry, ctx);
    const byName = new Map(tools.map((t) => [t.name, t]));
    const model = this.bindModel(tools);

    const messages = this.startMessages(organisation, history, ctx);
    const reply: AssistantReply = {
      reply: '',
      toolCalls: [],
      pendingActions: [],
      turns: 0,
      stopReason: '',
    };

    while (reply.turns < MAX_TURNS) {
      reply.turns++;
      // 1. Ask the model.
      const ai = await this.invoke(model, messages);
      // The whole AIMessage goes back unchanged: its tool calls (and any
      // thinking) must come before the ToolMessages that answer them.
      messages.push(ai);
      reply.stopReason = String(ai.response_metadata?.stop_reason ?? '');

      // 2. No tool calls: this is the answer.
      const calls = ai.tool_calls ?? [];
      if (calls.length === 0) {
        reply.reply = finalText(ai);
        return reply;
      }

      // 3. Run the calls at the same time; each becomes a ToolMessage.
      const results = await Promise.all(
        calls.map((c) => runToolCall(c, byName, registry, ctx)),
      );
      for (const { record } of results) {
        this.logToolCall(record, ctx);
        reply.toolCalls.push({
          name: record.name,
          input: record.input,
          output: record.output,
          isError: record.isError,
          durationMs: record.durationMs,
          attempts: record.attempts,
          turn: reply.turns,
        });
        if (record.pendingAction)
          reply.pendingActions.push(record.pendingAction);
      }
      // 4. Send them back, all after the AIMessage, then ask again.
      messages.push(...results.map((r) => r.message));
    }

    reply.reply =
      'I stopped after too many steps without finishing. Try a narrower question.';
    return reply;
  }

  /** The system prompt (cached) and the conversation so far, as LangChain messages. */
  protected startMessages(
    organisation: string,
    history: ChatMessageDto[],
    ctx: ToolContext,
  ): BaseMessage[] {
    return [
      // Content blocks so the system prompt can be cached.
      new SystemMessage({
        content: [
          {
            type: 'text',
            text: systemPrompt(
              organisation,
              new Date().toISOString().slice(0, 10),
              ctx.role,
            ),
            cache_control: { type: 'ephemeral' },
          },
        ],
      }),
      ...history.map((m) =>
        m.role === 'user'
          ? new HumanMessage(m.content)
          : new AIMessage(m.content),
      ),
    ];
  }

  protected async invoke(
    model: ToolCallingModel,
    messages: BaseMessage[],
  ): Promise<AIMessage> {
    try {
      return await model.invoke(messages);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`LangChain model call failed (${status}): ${message}`);
      if (status === 401 || /api key/i.test(message))
        throw new ServiceUnavailableException('Claude is not configured');
      throw new BadGatewayException('Claude request failed');
    }
  }

  /** The organisation's name; 404 for an unknown client id. */
  protected organisation(clientId: string): string {
    const row = this.source
      .get()
      .prepare('SELECT name FROM clients WHERE id = ?')
      .get(clientId) as { name: string } | undefined;
    if (!row) throw new NotFoundException(`Unknown client "${clientId}"`);
    return row.name;
  }

  /** Each tool call is a row on the Logs page (type "Tool"). */
  protected logToolCall(r: ToolCallRecord, ctx: ToolContext) {
    this.logs?.record({
      kind: 'tool',
      model: r.name,
      messages: [
        { role: 'client', content: ctx.clientId },
        { role: 'user role', content: ctx.role },
        { role: 'via', content: 'langchain' },
        { role: 'input', content: r.input },
      ],
      response: r.output,
      durationMs: r.durationMs,
      status: r.isError ? 'error' : 'ok',
      error: r.isError ? r.output : undefined,
    });
  }
}

/** The answer text, with a note when it was cut short or declined. */
export function finalText(ai: AIMessage): string {
  const text = (
    typeof ai.content === 'string'
      ? ai.content
      : ai.content
          .flatMap((b) =>
            b.type === 'text' && typeof b.text === 'string' ? [b.text] : [],
          )
          .join('')
  ).trim();
  switch (ai.response_metadata?.stop_reason) {
    case 'max_tokens':
      return `${text}\n\n(The answer was cut short.)`;
    case 'refusal':
      return text || 'Claude declined to answer this request.';
    default:
      return text;
  }
}
