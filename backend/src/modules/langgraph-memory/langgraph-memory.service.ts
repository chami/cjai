/**
 * Module 6, step 2: the LangGraph Assistant with memory.
 *
 * The same graph as step 1, compiled with a checkpointer. LangGraph saves
 * the whole state (every message, tool call and tool result) after each
 * node, under a thread id. A new message only has to say which thread:
 * LangGraph loads the saved state, appends the message and runs from there.
 *
 *   step 1: the page sends the whole conversation (text only) every time
 *   step 2: the page sends { threadId, message }; the server remembers the rest
 *
 * Threads are owned: ThreadStore records which organisation and role
 * started each one, and nobody else can continue or read it.
 */
import {
  BaseMessage,
  HumanMessage,
  ToolMessage,
} from '@langchain/core/messages';
import type { RunnableConfig } from '@langchain/core/runnables';
import type { BaseCheckpointSaver, StateSnapshot } from '@langchain/langgraph';
import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantStore, toView } from '../assistant/assistant.store';
import type { ToolCallRecord } from '../assistant/tool-registry';
import type { ToolContext } from '../assistant/tools';
import {
  finalText,
  LangChainAssistantService,
  ToolCallingModel,
} from '../langchain-assistant/langchain-assistant.service';
import { langChainTools } from '../langchain-assistant/langchain-tools';
import {
  buildAssistantGraph,
  lastAiMessage,
  MAX_TURNS,
  type AssistantStateType,
  type GraphDeps,
} from '../langgraph-assistant/assistant-graph';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { MemoryReply, ThreadEntry, ThreadView } from './dto/memory.dto';
import { ThreadStore } from './thread.store';

/** What the service needs from a compiled graph with memory. */
export interface ThreadGraph {
  invoke(input: unknown, config: RunnableConfig): Promise<AssistantStateType>;
  getState(config: RunnableConfig): Promise<StateSnapshot>;
}

/** Nest token for the LangGraph checkpointer. */
export const CHECKPOINTER = Symbol('LANGGRAPH_CHECKPOINTER');

/**
 * Only the last this many user turns are sent to Claude. Everything is still
 * saved; this keeps long conversations from growing the cost of every call.
 */
export const MAX_CONTEXT_TURNS = 10;

@Injectable()
export class LangGraphMemoryService extends LangChainAssistantService {
  constructor(
    assistant: AssistantService,
    source: AssessmentDbSource,
    config: ConfigService,
    protected readonly actions: AssistantStore,
    protected readonly threads: ThreadStore,
    @Inject(CHECKPOINTER) protected readonly checkpointer: BaseCheckpointSaver,
    @Optional() logs?: LlmLogStore,
  ) {
    super(assistant, source, config, logs);
  }

  /** Continues a conversation (or starts one) with one new message. */
  async chatInThread(
    message: string,
    threadId: string | undefined,
    ctx: ToolContext,
  ): Promise<MemoryReply> {
    const organisation = this.organisation(ctx.clientId);
    const thread = threadId
      ? this.ownThread(threadId, ctx)
      : this.threads.create(ctx, message);

    const graph = this.graphFor(ctx, organisation);
    const config = {
      configurable: { thread_id: thread.id }, // which saved state to use
      recursionLimit: MAX_TURNS * 2 + 2,
    };
    // How many tool records the thread had before this message, so the
    // reply lists only this message's tool calls.
    const before = (await graph.getState(config)).values?.records?.length ?? 0;

    // Only the new message goes in. LangGraph loads the saved state first and
    // appends it (the messages reducer); `turns` starts again at 0.
    const final = await graph.invoke(
      { messages: [new HumanMessage(message)], turns: 0 },
      config,
    );
    this.threads.touch(thread.id);

    const records = final.records.slice(before);
    const last = lastAiMessage(final.messages);
    const stoppedEarly = !!last?.tool_calls?.length;
    return {
      threadId: thread.id,
      reply: stoppedEarly
        ? 'I stopped after too many steps without finishing. Try a narrower question.'
        : last
          ? finalText(last)
          : '',
      toolCalls: records.map((r) => toolCallView(r, r.turn)),
      pendingActions: records.flatMap((r) =>
        r.pendingAction ? [r.pendingAction] : [],
      ),
      turns: final.turns,
      stopReason: String(last?.response_metadata?.stop_reason ?? ''),
    };
  }

  /** A saved conversation, for the page to show again (e.g. after a refresh). */
  async thread(threadId: string, ctx: ToolContext): Promise<ThreadView> {
    const thread = this.ownThread(threadId, ctx);
    const graph = this.graphFor(ctx, '', false);
    const state = await graph.getState({
      configurable: { thread_id: thread.id },
    });
    const messages = (state.values?.messages ?? []) as BaseMessage[];

    const entries: ThreadEntry[] = [];
    let turn = 0;
    for (const m of messages) {
      const current = entries.at(-1);
      if (m.getType() === 'human') {
        entries.push({
          question: String(m.content),
          reply: '',
          toolCalls: [],
          pendingActions: [],
        });
        turn = 0;
      } else if (m.getType() === 'ai' && current) {
        turn++;
        const ai = m as Parameters<typeof finalText>[0];
        if (!ai.tool_calls?.length) current.reply = finalText(ai);
      } else if (m instanceof ToolMessage && current) {
        const record = m.artifact as ToolCallRecord | undefined;
        if (!record) continue;
        current.toolCalls.push(toolCallView(record, turn));
        if (record.pendingAction) {
          // Show the action as it is now: it may have been approved since.
          const now = this.actions.get(record.pendingAction.id, ctx.clientId);
          current.pendingActions.push(now ? toView(now) : record.pendingAction);
        }
      }
    }
    return { threadId: thread.id, title: thread.title, entries };
  }

  protected ownThread(threadId: string, ctx: ToolContext) {
    const thread = this.threads.get(threadId, ctx);
    // Someone else's thread looks the same as a missing one.
    if (!thread) throw new NotFoundException(`No conversation ${threadId}`);
    return thread;
  }

  /** The graph for this caller, with the system prompt, a context limit and memory. */
  protected graphFor(
    ctx: ToolContext,
    organisation: string,
    connect = true,
  ): ThreadGraph {
    return this.buildGraph(this.graphDeps(ctx, organisation, connect));
  }

  /** Which graph to run. Step 2 runs the step 1 graph; step 3 overrides this. */
  protected buildGraph(deps: GraphDeps): ThreadGraph {
    return buildAssistantGraph(deps) as unknown as ThreadGraph;
  }

  protected graphDeps(
    ctx: ToolContext,
    organisation: string,
    connect: boolean,
  ): GraphDeps {
    const registry = this.assistant.registry;
    const tools = langChainTools(registry, ctx);
    const bound = connect ? this.bindModel(tools) : undefined;
    const model = {
      invoke: (messages: BaseMessage[]) => this.invoke(bound!, messages),
    } as unknown as ToolCallingModel;
    return {
      model,
      tools: new Map(tools.map((t) => [t.name, t])),
      registry,
      ctx,
      onToolCall: (r) => this.logToolCall(r, ctx),
      // Built fresh for every message, so today's date and role apply.
      system: this.startMessages(organisation, [], ctx)[0],
      maxContextTurns: MAX_CONTEXT_TURNS,
      checkpointer: this.checkpointer,
    };
  }
}

export function toolCallView(r: ToolCallRecord, turn: number) {
  return {
    name: r.name,
    input: r.input,
    output: r.output,
    isError: r.isError,
    durationMs: r.durationMs,
    attempts: r.attempts,
    turn,
  };
}
