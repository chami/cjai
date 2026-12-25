/**
 * Module 6, step 5: retry and recovery, on the planning agent from step 4.
 *
 * 1. Classify: a model error is temporary (rate limit, overloaded, server
 *    error, dropped connection) or permanent (bad request, bad API key...).
 * 2. Retry: every node has a retry policy. A node that fails for a temporary
 *    reason runs again, after 1 s, then 2 s (3 tries in all).
 * 3. Fall back: a plan step that fails for a permanent reason is marked
 *    failed instead of stopping the run; the replanner works around it and
 *    the answer says what could not be checked.
 * 4. Resume: the run saves a checkpoint after every node. If it still stops
 *    (retries used up, a permanent error outside a step, a crash), resume
 *    continues from the node that stopped; finished steps are not redone.
 */
import { BaseMessage } from '@langchain/core/messages';
import type {
  BaseCheckpointSaver,
  RetryPolicy,
  StateSnapshot,
} from '@langchain/langgraph';
import {
  BadGatewayException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AssistantService } from '../assistant/assistant.service';
import type { ToolContext } from '../assistant/tools';
import type { ToolCallingModel } from '../langchain-assistant/langchain-assistant.service';
import { CHECKPOINTER } from '../langgraph-memory/langgraph-memory.service';
import { ThreadStore } from '../langgraph-memory/thread.store';
import { LangGraphPlannerService } from '../langgraph-planner/langgraph-planner.service';
import {
  buildPlannerGraph,
  type PlannerDeps,
  type PlannerStateType,
} from '../langgraph-planner/planner-graph';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { RecoveryView } from './dto/recovery.dto';

/** A model error worth trying again a moment later. */
export class TemporaryModelError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const TEMPORARY_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529]);
const TEMPORARY_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EPIPE',
]);

/**
 * Temporary: the same call may well work a moment later (rate limited,
 * overloaded, a server error, the connection dropped). Permanent: it will
 * fail the same way again (bad request, bad API key, a bug).
 */
export function isTemporaryError(err: unknown): boolean {
  const e = err as {
    status?: unknown;
    code?: unknown;
    name?: unknown;
    response?: { status?: unknown };
  } | null;
  const status = e?.status ?? e?.response?.status;
  if (typeof status === 'number') return TEMPORARY_STATUS.has(status);
  if (typeof e?.code === 'string' && TEMPORARY_CODES.has(e.code)) return true;
  return typeof e?.name === 'string' && /Connection|Timeout/.test(e.name);
}

/**
 * How nodes are retried: 3 tries, waiting 1 s then 2 s, only for temporary
 * model errors. Shared with the investigation agent (step 6).
 */
export const RECOVERY_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  initialInterval: 1000,
  backoffFactor: 2,
  maxInterval: 8000,
  jitter: true,
  retryOn: (e) => e instanceof TemporaryModelError,
  logWarning: false,
};

/**
 * Wraps a model so its errors keep their kind: temporary ones become
 * TemporaryModelError (retried), permanent ones become the usual HTTP errors
 * (not retried).
 */
export function classifyModelErrors(model: ToolCallingModel): ToolCallingModel {
  return {
    invoke: async (messages: BaseMessage[]) => {
      try {
        return await model.invoke(messages);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isTemporaryError(err))
          throw new TemporaryModelError(
            `Claude is busy or unreachable (${message})`,
            (err as { status?: number }).status,
          );
        if (err instanceof HttpException) throw err;
        const status = (err as { status?: number })?.status;
        if (status === 401 || /api key/i.test(message))
          throw new ServiceUnavailableException('Claude is not configured');
        throw new BadGatewayException(`Claude request failed: ${message}`);
      }
    },
  } as unknown as ToolCallingModel;
}

/** Errors this run saw and retried, for the reply. */
interface RunStats {
  temporaryErrors: number;
}

@Injectable()
export class LangGraphRecoveryService extends LangGraphPlannerService {
  /** Investigations with a run in progress: one at a time each. */
  private readonly busy = new Set<string>();

  /** How nodes are retried. Tests replace it so they do not wait. */
  protected retryPolicy: RetryPolicy = RECOVERY_RETRY_POLICY;

  /**
   * LangChain does not retry on its own here: the graph's retry policy is the
   * one place retries happen. (Otherwise each of the graph's 3 tries would
   * hide LangChain's own 6, and an outage takes minutes to report.)
   */
  protected modelRetries = 0;

  constructor(
    assistant: AssistantService,
    source: AssessmentDbSource,
    config: ConfigService,
    private readonly threads: ThreadStore,
    @Inject(CHECKPOINTER) private readonly checkpointer: BaseCheckpointSaver,
    @Optional() logs?: LlmLogStore,
  ) {
    super(assistant, source, config, logs);
  }

  /** Starts an investigation. It is saved as it goes, so it can be resumed. */
  async start(question: string, ctx: ToolContext): Promise<RecoveryView> {
    const organisation = this.organisation(ctx.clientId);
    const thread = this.threads.create(ctx, question);
    return this.run(thread.id, ctx, organisation, { question });
  }

  /** Continues a stopped investigation from the node where it stopped. */
  async resume(id: string, ctx: ToolContext): Promise<RecoveryView> {
    const thread = this.own(id, ctx);
    const organisation = this.organisation(ctx.clientId);
    const snapshot = await this.graph(organisation, ctx).graph.getState(
      this.configFor(thread.id),
    );
    if (!snapshot.next.length)
      throw new ConflictException(
        'This investigation has not stopped part-way: there is nothing to resume.',
      );
    // null input: no new data, just carry on from the saved checkpoint.
    return this.run(thread.id, ctx, organisation, null);
  }

  /** An investigation as it stands now. */
  async view(id: string, ctx: ToolContext): Promise<RecoveryView> {
    const thread = this.own(id, ctx);
    const snapshot = await this.graph('', ctx).graph.getState(
      this.configFor(thread.id),
    );
    if (!snapshot.values?.question)
      throw new NotFoundException(`No investigation ${id}`);
    return this.toView(thread.id, snapshot, { temporaryErrors: 0 });
  }

  private async run(
    id: string,
    ctx: ToolContext,
    organisation: string,
    input: { question: string } | null,
  ): Promise<RecoveryView> {
    if (this.busy.has(id))
      throw new ConflictException('This investigation is already running.');
    this.busy.add(id);
    try {
      const { graph, stats } = this.graph(organisation, ctx);
      const config = this.configFor(id);
      let error: unknown;
      try {
        await graph.invoke(input, config);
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

  /** The step 4 graph with the step 5 settings: retries, fallback, checkpoints. */
  private graph(organisation: string, ctx: ToolContext) {
    const stats: RunStats = { temporaryErrors: 0 };
    const deps = this.plannerDeps(
      organisation,
      new Date().toISOString().slice(0, 10),
      ctx,
    );
    // Count temporary errors as they pass (each one leads to a retry, unless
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
    const runStep: PlannerDeps['runStep'] = async (task) => {
      try {
        return await deps.runStep(task);
      } catch (e) {
        if (e instanceof TemporaryModelError) stats.temporaryErrors++;
        throw e;
      }
    };
    const graph = buildPlannerGraph({
      ...deps,
      planModel: counted(deps.planModel),
      replanModel: counted(deps.replanModel),
      answerModel: counted(deps.answerModel),
      runStep,
      retryPolicy: this.retryPolicy,
      isTemporary: (e) => e instanceof TemporaryModelError,
      checkpointer: this.checkpointer,
    });
    return { graph, stats };
  }

  /** Model errors keep their kind (see classifyModelErrors). */
  protected guarded(model: ToolCallingModel): ToolCallingModel {
    return classifyModelErrors(model);
  }

  private toView(
    id: string,
    snapshot: StateSnapshot,
    stats: RunStats,
    error?: unknown,
  ): RecoveryView {
    const state = snapshot.values as PlannerStateType;
    const stoppedAt = snapshot.next[0];
    // A reloaded error is a plain object (saved in the checkpoint), not an Error.
    const reason = error ?? snapshot.tasks.find((t) => t.error)?.error;
    const message = (reason as { message?: unknown } | undefined)?.message;
    return {
      ...this.toAnswer(state),
      investigationId: id,
      status: stoppedAt ? 'stopped' : 'done',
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

  private own(id: string, ctx: ToolContext) {
    const thread = this.threads.get(id, ctx);
    if (!thread) throw new NotFoundException(`No investigation ${id}`);
    return thread;
  }

  private configFor(id: string) {
    return { configurable: { thread_id: id }, recursionLimit: 40 };
  }
}
