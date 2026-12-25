/**
 * Module 6 deliverable: the campaign investigation agent.
 *
 * Runs the graph in investigation-graph.ts with everything from steps 1-5:
 *   - a read-only sub-agent per hypothesis (step 1), with the campaign tools;
 *   - saved per investigation, across requests and restarts (step 2);
 *   - pauses for a person to review the hypotheses (step 3);
 *   - plans, tests and concludes (step 4);
 *   - retries temporary errors, works around permanent ones, resumes (step 5).
 */
import {
  BaseMessage,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import {
  Command,
  type BaseCheckpointSaver,
  type RetryPolicy,
  type StateSnapshot,
} from '@langchain/langgraph';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DatabaseSync } from 'node:sqlite';
import { AssistantService } from '../assistant/assistant.service';
import type { ToolContext } from '../assistant/tools';
import {
  finalText,
  type ToolCallingModel,
} from '../langchain-assistant/langchain-assistant.service';
import { langChainTools } from '../langchain-assistant/langchain-tools';
import {
  buildAssistantGraph,
  lastAiMessage,
  MAX_TURNS,
} from '../langgraph-assistant/assistant-graph';
import { CHECKPOINTER } from '../langgraph-memory/langgraph-memory.service';
import { ThreadStore } from '../langgraph-memory/thread.store';
import { LangGraphPlannerService } from '../langgraph-planner/langgraph-planner.service';
import {
  classifyModelErrors,
  RECOVERY_RETRY_POLICY,
  TemporaryModelError,
} from '../langgraph-recovery/langgraph-recovery.service';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { campaignRegistry } from './campaign-tools';
import { InvestigationView } from './dto/investigation.dto';
import {
  buildInvestigationGraph,
  investigationTools,
  waitingForReview,
  type InvestigationStateType,
  type ReviewDecision,
} from './investigation-graph';
import { testerPrompt } from './investigation-prompts';

interface RunStats {
  temporaryErrors: number;
}

@Injectable()
export class LangGraphInvestigationService extends LangGraphPlannerService {
  /** Retries happen in one place: the graph's retry policy (step 5). */
  protected modelRetries = 0;
  /** How nodes are retried. Tests replace it so they do not wait. */
  protected retryPolicy: RetryPolicy = RECOVERY_RETRY_POLICY;

  /** Investigations with a run in progress: one at a time each. */
  private readonly busy = new Set<string>();
  private readonly db: () => DatabaseSync;

  constructor(
    assistant: AssistantService,
    source: AssessmentDbSource,
    config: ConfigService,
    private readonly threads: ThreadStore,
    @Inject(CHECKPOINTER) private readonly checkpointer: BaseCheckpointSaver,
    @Optional() logs?: LlmLogStore,
  ) {
    super(assistant, source, config, logs);
    this.db = () => source.get();
  }

  /** Starts an investigation. It runs until the hypotheses need a review. */
  async start(question: string, ctx: ToolContext): Promise<InvestigationView> {
    const organisation = this.organisation(ctx.clientId);
    const thread = this.threads.create(ctx, question);
    return this.run(thread.id, ctx, organisation, { question });
  }

  /** The reviewer's decision on the proposed hypotheses; testing goes on. */
  async review(
    id: string,
    decision: ReviewDecision,
    ctx: ToolContext,
  ): Promise<InvestigationView> {
    this.own(id, ctx);
    const organisation = this.organisation(ctx.clientId);
    const snapshot = await this.snapshot(id, organisation, ctx);
    if (!waitingForReview(snapshot))
      throw new ConflictException(
        'This investigation is not waiting for a review.',
      );
    return this.run(id, ctx, organisation, new Command({ resume: decision }));
  }

  /** Continues a stopped investigation from the node where it stopped. */
  async resume(id: string, ctx: ToolContext): Promise<InvestigationView> {
    this.own(id, ctx);
    const organisation = this.organisation(ctx.clientId);
    const snapshot = await this.snapshot(id, organisation, ctx);
    if (waitingForReview(snapshot))
      throw new ConflictException(
        'This investigation is waiting for a review of its hypotheses: send the review instead.',
      );
    if (!snapshot.next.length)
      throw new ConflictException(
        'This investigation has not stopped part-way: there is nothing to resume.',
      );
    return this.run(id, ctx, organisation, null);
  }

  /** An investigation as it stands now. */
  async view(id: string, ctx: ToolContext): Promise<InvestigationView> {
    this.own(id, ctx);
    const snapshot = await this.snapshot(id, '', ctx);
    if (!snapshot.values?.question)
      throw new NotFoundException(`No investigation ${id}`);
    return this.toView(id, snapshot, { temporaryErrors: 0 });
  }

  private async run(
    id: string,
    ctx: ToolContext,
    organisation: string,
    input: { question: string } | Command | null,
  ): Promise<InvestigationView> {
    if (this.busy.has(id))
      throw new ConflictException('This investigation is already running.');
    this.busy.add(id);
    try {
      const { graph, stats } = this.graph(organisation, ctx);
      const config = this.configFor(id);
      let error: unknown;
      try {
        // Returns when it ends, or when it pauses for the review.
        await graph.invoke(input as Parameters<typeof graph.invoke>[0], config);
      } catch (e) {
        // Not lost: everything up to the last finished node is saved.
        error = e;
        this.logger.warn(
          `investigation ${id} stopped: ${e instanceof Error ? e.message : e}`,
        );
      }
      return this.toView(id, await graph.getState(config), stats, error);
    } finally {
      this.busy.delete(id);
    }
  }

  private async snapshot(id: string, organisation: string, ctx: ToolContext) {
    return this.graph(organisation, ctx).graph.getState(this.configFor(id));
  }

  /** The graph, wired to this organisation's data and Claude. */
  private graph(organisation: string, ctx: ToolContext) {
    const stats: RunStats = { temporaryErrors: 0 };
    // Count temporary errors as they pass (each leads to a retry, unless
    // the tries are used up).
    const counted = (model: ToolCallingModel) =>
      ({
        invoke: async (messages: BaseMessage[]) => {
          try {
            return await model.invoke(messages);
          } catch (e) {
            if (e instanceof TemporaryModelError) stats.temporaryErrors++;
            throw e;
          }
        },
      }) as unknown as ToolCallingModel;
    const modelWith = (tools: Parameters<typeof this.bindModel>[0]) =>
      counted(this.guarded(this.bindModel(tools)));

    const today = new Date().toISOString().slice(0, 10);
    const registry = campaignRegistry({ db: this.db });
    const tools = langChainTools(registry, ctx);
    const tester = buildAssistantGraph({
      model: modelWith(tools),
      tools: new Map(tools.map((t) => [t.name, t])),
      registry,
      ctx,
      onToolCall: (r) => this.logToolCall(r, ctx),
      system: new SystemMessage(testerPrompt(organisation, today)),
    });

    const graph = buildInvestigationGraph({
      listCampaigns: async () => {
        const record = await registry.execute(
          { id: 'measure', name: 'list_campaigns', input: {} },
          ctx,
        );
        this.logToolCall(record, ctx);
        return record;
      },
      baselineModel: modelWith([investigationTools.submitBaseline]),
      hypothesisModel: modelWith([investigationTools.submitHypotheses]),
      verdictModel: modelWith([investigationTools.submitVerdict]),
      reportModel: modelWith([]),
      runTest: async (task) => {
        const final = await tester.invoke(
          { messages: [new HumanMessage(task)] },
          { recursionLimit: MAX_TURNS * 2 + 2 },
        );
        const last = lastAiMessage(final.messages);
        const unfinished = !!last?.tool_calls?.length;
        return {
          findings: last && !unfinished ? finalText(last) : '',
          records: final.records,
          modelCalls: final.turns,
          unfinished,
        };
      },
      organisation,
      today,
      retryPolicy: this.retryPolicy,
      isTemporary: (e) => e instanceof TemporaryModelError,
      checkpointer: this.checkpointer,
    });
    return { graph, stats };
  }

  /** Model errors keep their kind: temporary ones are retried (step 5). */
  protected guarded(model: ToolCallingModel): ToolCallingModel {
    return classifyModelErrors(model);
  }

  private toView(
    id: string,
    snapshot: StateSnapshot,
    stats: RunStats,
    error?: unknown,
  ): InvestigationView {
    const state = snapshot.values as InvestigationStateType;
    const waiting = waitingForReview(snapshot);
    const stoppedAt = waiting ? undefined : snapshot.next[0];
    // A reloaded error is a plain object (saved in the checkpoint).
    const reason = error ?? snapshot.tasks.find((t) => t.error)?.error;
    const message = (reason as { message?: unknown } | undefined)?.message;
    return {
      investigationId: id,
      question: state.question,
      status: waiting ? 'waiting_for_review' : stoppedAt ? 'stopped' : 'done',
      baseline: state.baseline ?? undefined,
      hypotheses: state.hypotheses ?? [],
      report: state.report ?? '',
      toolCalls: (state.records ?? []).map((r) => ({
        name: r.name,
        input: r.input,
        output: r.output,
        isError: r.isError,
        durationMs: r.durationMs,
        attempts: r.attempts,
        turn: r.turn,
        hypothesis: r.hypothesis,
      })),
      modelCalls: state.modelCalls ?? 0,
      rounds: state.rounds ?? 0,
      stoppedAt,
      error: stoppedAt
        ? typeof message === 'string'
          ? message
          : reason
            ? String(reason)
            : 'Stopped before finishing.'
        : undefined,
      temporaryErrors: stats.temporaryErrors,
    };
  }

  /** The investigation, if it belongs to this organisation and role. */
  private own(id: string, ctx: ToolContext) {
    const thread = this.threads.get(id, ctx);
    if (!thread) throw new NotFoundException(`No investigation ${id}`);
    return thread;
  }

  private configFor(id: string) {
    return { configurable: { thread_id: id }, recursionLimit: 60 };
  }
}
