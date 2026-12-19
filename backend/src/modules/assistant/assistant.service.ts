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
 *
 * Write tools only prepare an action during the chat. approve() and reject()
 * are how a person decides; only approve() runs the tool's commit().
 */
import Anthropic from '@anthropic-ai/sdk';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
import {
  ActionView,
  AssistantStore,
  ReminderRow,
  StoredAction,
  toView,
} from './assistant.store';
import { AssistantReply, ChatMessageDto } from './dto/assistant.dto';
import { systemPrompt } from './prompt';
import { ToolCallRecord, ToolRegistry, toToolResult } from './tool-registry';
import { buildAssistantTools, ToolContext, WriteTool } from './tools';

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
    private readonly store: AssistantStore,
    sql: SqlService,
    ask: AskService,
    config: ConfigService,
    @Optional() private readonly logs?: LlmLogStore,
  ) {
    this.model =
      config.get<string>('ASSISTANT_MODEL') ??
      config.get<string>('ANTHROPIC_MODEL') ??
      'claude-opus-5-5';
    this.registry = new ToolRegistry({ actions: store }).register(
      ...buildAssistantTools({
        db: () => source.get(),
        askData: (question, clientId) => sql.ask(question, clientId),
        searchReports: (query, topK, participantIds) =>
          ask.search(query, topK, { participantIds }),
        queueReminders: (rows) => Promise.resolve(store.queueReminders(rows)),
        today: () => new Date().toISOString().slice(0, 10),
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
      pendingActions: [],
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
        if (r.pendingAction) reply.pendingActions.push(r.pendingAction);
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

  /**
   * Runs a pending action's commit(), once. Calling it again (a double click,
   * a retried request) returns the first result instead of running it twice.
   */
  async approve(actionId: string, ctx: ToolContext): Promise<ActionView> {
    const { action, tool } = this.decidable(actionId, ctx);

    // Only one caller can move it from pending to running.
    if (!this.store.decide(actionId, ctx.clientId, 'running', ctx.role)) {
      const now = this.findAction(actionId, ctx);
      if (now.status === 'done' || now.status === 'running') return toView(now);
      throw new ConflictException(
        `Action ${actionId} is already ${now.status}.`,
      );
    }

    const started = Date.now();
    try {
      const result = await tool.commit(action.plan, ctx, actionId);
      this.store.finish(actionId, { status: 'done', result });
      this.logApproval(action, ctx, started, { result });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.logger.error(`action ${actionId} failed: ${error}`);
      this.store.finish(actionId, { status: 'failed', error });
      this.logApproval(action, ctx, started, { error });
    }
    return toView(this.findAction(actionId, ctx));
  }

  /** Marks a pending action rejected; nothing is done. Safe to repeat. */
  reject(actionId: string, ctx: ToolContext): ActionView {
    this.decidable(actionId, ctx);
    if (!this.store.decide(actionId, ctx.clientId, 'rejected', ctx.role)) {
      const now = this.findAction(actionId, ctx);
      if (now.status !== 'rejected')
        throw new ConflictException(
          `Action ${actionId} is already ${now.status}.`,
        );
    }
    return toView(this.findAction(actionId, ctx));
  }

  /** Reminders queued for this organisation (the outbox). */
  reminders(ctx: ToolContext): ReminderRow[] {
    this.organisation(ctx.clientId);
    return this.store.reminders(ctx.clientId);
  }

  /**
   * The action and its write tool, if this caller may decide it: it must be
   * this organisation's, and the role must be allowed to use the tool.
   */
  private decidable(actionId: string, ctx: ToolContext) {
    const action = this.findAction(actionId, ctx);
    const tool = this.registry.get(action.tool);
    if (tool?.effect !== 'write')
      throw new ConflictException(`${action.tool} cannot be approved.`);
    if (!tool.roles.includes(ctx.role))
      throw new ForbiddenException(
        `The ${ctx.role} role cannot approve or reject ${action.tool}.`,
      );
    return { action, tool: tool as WriteTool };
  }

  private findAction(id: string, ctx: ToolContext): StoredAction {
    // Another organisation's action looks exactly like a missing one.
    const action = this.store.get(id, ctx.clientId);
    if (!action) throw new NotFoundException(`No action ${id}`);
    return action;
  }

  /** The approved run is a row on the Logs page too. */
  private logApproval(
    action: StoredAction,
    ctx: ToolContext,
    started: number,
    outcome: { result?: unknown; error?: string },
  ) {
    this.logs?.record({
      kind: 'tool',
      model: `${action.tool} (approved)`,
      messages: [
        { role: 'client', content: ctx.clientId },
        { role: 'approved by', content: ctx.role },
        { role: 'action', content: action.id },
        { role: 'plan', content: action.plan },
      ],
      response: outcome.error ?? JSON.stringify(outcome.result, null, 2),
      durationMs: Date.now() - started,
      status: outcome.error ? 'error' : 'ok',
      error: outcome.error,
    });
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
