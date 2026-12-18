/**
 * Module 5, step 3: the chat loop.
 *
 *   1. Send the conversation + the tool definitions to Claude.
 *   2. Claude answers in text → done.
 *      Claude asks for tools (stop_reason "tool_use") →
 *   3. run every tool_use block through the registry (at the same time),
 *   4. send all the tool_result blocks back in one user message,
 *   5. go to 1. Stop after MAX_TURNS Claude calls.
 *
 * The loop knows nothing about what any tool does: it only moves blocks
 * between Claude and the registry.
 */
import Anthropic from '@anthropic-ai/sdk';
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
import { AskService } from '../documents/ask.service';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import { AssistantReply, ChatMessageDto } from './dto/assistant.dto';
import { systemPrompt } from './prompt';
import { ToolCallRecord, ToolRegistry, toToolResult } from './tool-registry';
import { buildAssistantTools, ToolContext } from './tools';

/** Claude calls per user message: enough for a few rounds of tools. */
export const MAX_TURNS = 8;

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  private readonly model: string;
  readonly registry: ToolRegistry;

  constructor(
    private readonly client: Anthropic,
    private readonly source: AssessmentDbSource,
    sql: SqlService,
    ask: AskService,
    config: ConfigService,
    @Optional() private readonly logs?: LlmLogStore,
  ) {
    this.model =
      config.get<string>('ASSISTANT_MODEL') ??
      config.get<string>('ANTHROPIC_MODEL') ??
      'claude-opus-5-5';
    this.registry = new ToolRegistry().register(
      ...buildAssistantTools({
        db: () => source.get(),
        askData: (question, clientId) => sql.ask(question, clientId),
        searchReports: (query, topK, participantIds) =>
          ask.search(query, topK, { participantIds }),
        // The reminders table comes with the approval step. Until then the
        // tool fails, and the registry tells Claude it is unavailable.
        queueReminders: () =>
          Promise.reject(new Error('reminders are not set up yet')),
      }),
    );
  }

  async chat(
    history: ChatMessageDto[],
    ctx: ToolContext,
  ): Promise<AssistantReply> {
    if (history.at(-1)?.role !== 'user')
      throw new BadRequestException('The last message must be from the user.');
    const organisation = this.organisation(ctx.clientId);

    // Same for every request of this organisation, so cache it. The cached
    // prefix is tools + system, which is why the tool order must not change.
    const system: Anthropic.TextBlockParam[] = [
      {
        type: 'text',
        text: systemPrompt(
          organisation,
          new Date().toISOString().slice(0, 10),
          ctx.role,
        ),
        cache_control: { type: 'ephemeral' },
      },
    ];
    const tools = this.registry.definitions(ctx);
    const messages: Anthropic.MessageParam[] = history.map((m) => ({
      role: m.role,
      content: m.content,
    }));
    const reply: AssistantReply = {
      reply: '',
      toolCalls: [],
      turns: 0,
      stopReason: '',
    };

    while (reply.turns < MAX_TURNS) {
      reply.turns++;
      // 1. Ask Claude.
      const res = await this.callClaude(system, tools, messages);
      // Claude's whole reply goes back into the history unchanged: the
      // tool_use blocks (and any thinking blocks) must be there for the
      // tool_result blocks that follow.
      messages.push({ role: 'assistant', content: res.content });
      reply.stopReason = res.stop_reason ?? '';

      const calls = res.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );

      // 2. No tools requested: this is the answer.
      if (res.stop_reason !== 'tool_use' || calls.length === 0) {
        reply.reply = this.finalText(res);
        return reply;
      }

      // 3. Run every requested tool. They do not depend on each other, so
      //    run them at the same time. execute() never throws.
      const records = await Promise.all(
        calls.map((c) => this.registry.execute(c, ctx)),
      );
      for (const r of records) {
        this.logToolCall(r, ctx);
        reply.toolCalls.push({
          name: r.name,
          input: r.input,
          output: r.output,
          isError: r.isError,
          durationMs: r.durationMs,
          attempts: r.attempts,
          turn: reply.turns,
        });
      }
      this.logger.debug(
        `turn ${reply.turns}: ${records.map((r) => r.name + (r.isError ? ' (error)' : '')).join(', ')}`,
      );

      // 4. Every tool_use gets its tool_result, all in one user message.
      messages.push({ role: 'user', content: records.map(toToolResult) });
    }

    reply.reply =
      'I stopped after too many steps without finishing. Try a narrower question.';
    return reply;
  }

  private finalText(res: Anthropic.Message): string {
    const text = res.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('')
      .trim();
    switch (res.stop_reason) {
      case 'max_tokens':
        return `${text}\n\n(The answer was cut short.)`;
      case 'refusal':
        return text || 'Claude declined to answer this request.';
      default:
        return text;
    }
  }

  /** The organisation's name; 404 for an unknown client id. */
  private organisation(clientId: string): string {
    const row = this.source
      .get()
      .prepare('SELECT name FROM clients WHERE id = ?')
      .get(clientId) as { name: string } | undefined;
    if (!row) throw new NotFoundException(`Unknown client "${clientId}"`);
    return row.name;
  }

  /** Each tool call is a row on the Logs page (type "Tool"). */
  private logToolCall(r: ToolCallRecord, ctx: ToolContext) {
    this.logs?.record({
      kind: 'tool',
      model: r.name,
      messages: [
        { role: 'client', content: ctx.clientId },
        { role: 'user role', content: ctx.role },
        { role: 'input', content: r.input },
        { role: 'attempts', content: r.attempts },
      ],
      response: r.output,
      durationMs: r.durationMs,
      status: r.isError ? 'error' : 'ok',
      error: r.isError ? r.output : undefined,
    });
  }

  private async callClaude(
    system: Anthropic.TextBlockParam[],
    tools: Anthropic.Tool[],
    messages: Anthropic.MessageParam[],
  ): Promise<Anthropic.Message> {
    try {
      return await this.client.messages.create({
        model: this.model,
        max_tokens: 4096,
        system,
        tools,
        tool_choice: { type: 'auto' },
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError)
        throw new ServiceUnavailableException('Claude is not configured');
      if (err instanceof Anthropic.APIError) {
        this.logger.error(`Anthropic API error ${err.status}: ${err.message}`);
        throw new BadGatewayException('Claude request failed');
      }
      this.logger.error(err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException('Claude is not configured');
    }
  }
}
