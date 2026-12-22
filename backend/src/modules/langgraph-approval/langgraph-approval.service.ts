/**
 * Module 6, step 3: approval as a pause inside the graph.
 *
 * Builds on step 2 (threads, ownership, checkpoints, reload), with the
 * approval graph instead of the plain one:
 *
 *   chat:    runs until Claude answers, or until a write is prepared; then the
 *            run pauses (interrupt) and the reply says what is waiting.
 *   decide:  resumes the paused run with approve or reject. The action is done
 *            or dropped inside the graph, Claude is told the real outcome, and
 *            its follow-up comes back in the same reply.
 */
import { HumanMessage } from '@langchain/core/messages';
import type { RunnableConfig } from '@langchain/core/runnables';
import { Command } from '@langchain/langgraph';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ActionView, toView } from '../assistant/assistant.store';
import type { ToolContext } from '../assistant/tools';
import { finalText } from '../langchain-assistant/langchain-assistant.service';
import {
  type AssistantStateType,
  type GraphDeps,
  lastAiMessage,
  MAX_TURNS,
} from '../langgraph-assistant/assistant-graph';
import { ThreadView } from '../langgraph-memory/dto/memory.dto';
import {
  LangGraphMemoryService,
  type ThreadGraph,
  toolCallView,
} from '../langgraph-memory/langgraph-memory.service';
import { buildApprovalGraph, Decision, waitingFor } from './approval-graph';
import { ApprovalReply, DecisionReply } from './dto/approval.dto';

@Injectable()
export class LangGraphApprovalService extends LangGraphMemoryService {
  /** Threads with a run in progress: one run per conversation at a time. */
  private readonly busy = new Set<string>();

  /** The step 3 graph: agent, tools and the approval node that pauses. */
  protected buildGraph(deps: GraphDeps): ThreadGraph {
    return buildApprovalGraph({
      ...deps,
      approver: { decide: (a, d, ctx) => this.applyDecision(a, d, ctx) },
    }) as unknown as ThreadGraph;
  }

  async chatInThread(
    message: string,
    threadId: string | undefined,
    ctx: ToolContext,
  ): Promise<ApprovalReply> {
    const organisation = this.organisation(ctx.clientId);
    const thread = threadId
      ? this.ownThread(threadId, ctx)
      : this.threads.create(ctx, message);

    return this.exclusive(thread.id, async () => {
      const graph = this.graphFor(ctx, organisation);
      const config = this.configFor(thread.id);
      const snapshot = await graph.getState(config);
      const waiting = waitingFor(snapshot);
      if (waiting.length)
        throw new ConflictException(
          `Action ${waiting[0].id} is waiting for your decision. Approve or reject it first.`,
        );
      const before = snapshot.values?.records?.length ?? 0;

      await graph.invoke(
        { messages: [new HumanMessage(message)], turns: 0 },
        config,
      );
      this.threads.touch(thread.id);
      return this.replyAfterRun(graph, thread.id, before, ctx);
    });
  }

  /**
   * Resumes a paused run with the person's decision on the action it is
   * waiting for. Only the role allowed to use the tool may decide.
   */
  async decide(
    threadId: string,
    actionId: string,
    decision: Decision,
    ctx: ToolContext,
  ): Promise<DecisionReply> {
    const thread = this.ownThread(threadId, ctx);
    const organisation = this.organisation(ctx.clientId);

    return this.exclusive(thread.id, async () => {
      const graph = this.graphFor(ctx, organisation);
      const config = this.configFor(thread.id);
      const snapshot = await graph.getState(config);
      const [next] = waitingFor(snapshot);
      if (!next)
        throw new ConflictException(
          'Nothing in this conversation is waiting for a decision.',
        );
      if (next.id !== actionId)
        throw new ConflictException(
          `Decide on ${next.id} first: actions are decided in order.`,
        );
      const tool = this.assistant.registry.get(next.tool);
      if (!tool?.roles.includes(ctx.role))
        throw new ForbiddenException(
          `The ${ctx.role} role cannot approve or reject ${next.tool}.`,
        );
      const before = snapshot.values?.records?.length ?? 0;
      // The paused run's turn count carries on when it resumes; the reply
      // counts only the Claude calls made after the decision.
      const turnsBefore = snapshot.values?.turns ?? 0;

      // Resume: interrupt() in the approval node returns `decision`.
      await graph.invoke(new Command({ resume: decision }), config);
      this.threads.touch(thread.id);

      const reply = await this.replyAfterRun(
        graph,
        thread.id,
        before,
        ctx,
        turnsBefore,
      );
      const action = toView(this.actions.get(actionId, ctx.clientId)!);
      // Something new to show if the run finished (Claude answered) or Claude
      // made new tool calls. If it only paused at the next action prepared in
      // the same step, that card is already on the page.
      const movedOn = !reply.waitingFor || reply.toolCalls.length > 0;
      return movedOn ? { action, followUp: reply } : { action };
    });
  }

  /** The saved conversation, with the pending card if the run is paused. */
  async thread(threadId: string, ctx: ToolContext): Promise<ThreadView> {
    const view = await super.thread(threadId, ctx);
    const snapshot = await this.graphFor(ctx, '', false).getState(
      this.configFor(view.threadId),
    );
    const [next] = waitingFor(snapshot);
    const last = view.entries.at(-1);
    if (next && last && !last.reply) last.reply = waitingText(next);
    return { ...view, waitingFor: next?.id ?? null };
  }

  /** Approve or reject; if it was already decided (e.g. on a retry), keep that. */
  private async applyDecision(
    action: ActionView,
    decision: Decision,
    ctx: ToolContext,
  ): Promise<ActionView> {
    try {
      return decision === 'approve'
        ? await this.assistant.approve(action.id, ctx)
        : this.assistant.reject(action.id, ctx);
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e;
      return toView(this.actions.get(action.id, ctx.clientId)!);
    }
  }

  /** The reply for the page, from the state the run stopped in. */
  private async replyAfterRun(
    graph: ThreadGraph,
    threadId: string,
    recordsBefore: number,
    ctx: ToolContext,
    turnsBefore = 0,
  ): Promise<ApprovalReply> {
    const snapshot = await graph.getState(this.configFor(threadId));
    const values = snapshot.values as AssistantStateType;
    const [next] = waitingFor(snapshot);
    const records = values.records.slice(recordsBefore);
    const last = lastAiMessage(values.messages);
    const stoppedEarly =
      !next && !!last?.tool_calls?.length && values.turns >= MAX_TURNS;

    return {
      threadId,
      reply: next
        ? waitingText(next)
        : stoppedEarly
          ? 'I stopped after too many steps without finishing. Try a narrower question.'
          : last
            ? finalText(last)
            : '',
      toolCalls: records.map((r) => toolCallView(r, r.turn)),
      // Shown with their current state (approved, rejected, or still waiting).
      pendingActions: records.flatMap((r) => {
        if (!r.pendingAction) return [];
        const now = this.actions.get(r.pendingAction.id, ctx.clientId);
        return [now ? toView(now) : r.pendingAction];
      }),
      turns: values.turns - turnsBefore,
      stopReason: String(last?.response_metadata?.stop_reason ?? ''),
      waitingFor: next?.id ?? null,
    };
  }

  private configFor(threadId: string): RunnableConfig {
    return {
      configurable: { thread_id: threadId },
      recursionLimit: MAX_TURNS * 3 + 3, // agent, tools and approval per turn
    };
  }

  /** Runs fn unless this conversation already has a run in progress. */
  private async exclusive<T>(threadId: string, fn: () => Promise<T>) {
    if (this.busy.has(threadId))
      throw new ConflictException(
        'This conversation is still working. Try again in a moment.',
      );
    this.busy.add(threadId);
    try {
      return await fn();
    } finally {
      this.busy.delete(threadId);
    }
  }
}

function waitingText(action: ActionView): string {
  return `Waiting for your approval: ${action.summary}`;
}
