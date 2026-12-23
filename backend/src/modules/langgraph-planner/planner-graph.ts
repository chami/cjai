/**
 * Module 6, step 4: reasoning and planning (plan-and-execute).
 *
 *   START → planner → executor → replanner ──steps left──► executor
 *                                    └──enough evidence──► write_answer → END
 *
 * - planner:   Claude writes the plan (2-5 steps) before doing anything.
 * - executor:  carries out the next step with a read-only sub-agent (the
 *              step 1 graph), and records what it found.
 * - replanner: looks at the results and decides to finish, or to continue,
 *              possibly rewriting the steps not done yet.
 * - write_answer: writes the conclusion from the step results only.
 *
 * The plan is part of the state: every step's status and result can be
 * seen, and (with a checkpointer) saved like everything else.
 */
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import {
  Annotation,
  END,
  START,
  StateGraph,
  type BaseCheckpointSaver,
  type RetryPolicy,
} from '@langchain/langgraph';
import { JsonSchema, toApiSchema, validate } from '../assistant/json-schema';
import type { ToolCallRecord } from '../assistant/tool-registry';
import {
  finalText,
  type ToolCallingModel,
} from '../langchain-assistant/langchain-assistant.service';
import {
  ANSWER_PROMPT,
  executorTask,
  planSoFar,
  plannerPrompt,
  replannerPrompt,
} from './planner-prompts';

/** Steps carried out at most, however often the plan is revised. */
export const MAX_STEPS = 6;
/** Steps in one plan (or one revision of the remaining steps). */
export const MAX_PLAN_SIZE = 5;

export interface PlanStep {
  id: number;
  task: string;
  /** failed (step 5): the step could not be done; `error` says why. */
  status: 'pending' | 'done' | 'dropped' | 'failed';
  /** What the executor found (when done). */
  result?: string;
  /** Why the step failed (step 5). */
  error?: string;
}

export type StepRecord = ToolCallRecord & { step: number; turn: number };

export const PlannerState = Annotation.Root({
  question: Annotation<string>(),
  /** The current plan. Each update replaces it. */
  plan: Annotation<PlanStep[]>({
    reducer: (_current, update) => update,
    default: () => [],
  }),
  /** Every tool call made by the executor, tagged with its step. */
  records: Annotation<StepRecord[]>({
    reducer: (current, update) => current.concat(update),
    default: () => [],
  }),
  /** Claude calls so far, from every node. Updates are added up. */
  modelCalls: Annotation<number>({
    reducer: (current, update) => current + update,
    default: () => 0,
  }),
  /** How many times the replanner rewrote the remaining steps. */
  replans: Annotation<number>({
    reducer: (current, update) => current + update,
    default: () => 0,
  }),
  answer: Annotation<string>({
    reducer: (_current, update) => update,
    default: () => '',
  }),
});

export type PlannerStateType = typeof PlannerState.State;

// ----------------------------------------------- tools for structured replies

const STEP_TEXT: JsonSchema = { type: 'string', minLength: 5, maxLength: 300 };

export const SUBMIT_PLAN_SCHEMA: JsonSchema & { type: 'object' } = {
  type: 'object',
  additionalProperties: false,
  required: ['steps'],
  properties: {
    steps: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_PLAN_SIZE,
      items: STEP_TEXT,
      description: `The investigation steps in order, 1-${MAX_PLAN_SIZE}.`,
    },
  },
};

export const UPDATE_PLAN_SCHEMA: JsonSchema & { type: 'object' } = {
  type: 'object',
  additionalProperties: false,
  required: ['decision', 'reason'],
  properties: {
    decision: {
      type: 'string',
      enum: ['continue', 'finish'],
      description: 'finish when the results answer the question',
    },
    reason: {
      type: 'string',
      maxLength: 500,
      description: 'One sentence on why.',
    },
    remaining_steps: {
      type: 'array',
      maxItems: MAX_PLAN_SIZE,
      items: STEP_TEXT,
      description:
        'Only with continue: the steps still to do, replacing the ones not done yet. Leave out to keep them.',
    },
  },
};

/**
 * The planner's and replanner's tools. Claude "calls" them only to hand back
 * structured data; nothing runs.
 */
export const planTools = {
  submitPlan: tool(async () => '', {
    name: 'submit_plan',
    description: 'Submit the investigation plan.',
    schema: toApiSchema(SUBMIT_PLAN_SCHEMA) as unknown as Record<
      string,
      unknown
    >,
  }),
  updatePlan: tool(async () => '', {
    name: 'update_plan',
    description:
      'Decide whether to finish or continue, and revise the remaining steps.',
    schema: toApiSchema(UPDATE_PLAN_SCHEMA) as unknown as Record<
      string,
      unknown
    >,
  }),
};

/**
 * Asks the model for one tool call and returns its checked arguments. If the
 * model answers in prose or with invalid arguments, it is told and gets one
 * more try (the API does not allow forcing a tool on every model).
 */
export async function callForArgs<T>(
  model: ToolCallingModel,
  messages: BaseMessage[],
  name: string,
  schema: JsonSchema,
): Promise<{ args: T; calls: number }> {
  let sent = messages;
  for (let calls = 1; calls <= 2; calls++) {
    const ai = await model.invoke(sent);
    const call = ai.tool_calls?.find((c) => c.name === name);
    const problems = call ? validate(schema, call.args) : [];
    if (call && !problems.length) return { args: call.args as T, calls };
    sent = [
      ...sent,
      ai,
      call
        ? new ToolMessage({
            tool_call_id: call.id ?? name,
            content: `Invalid: ${problems.join('; ')}. Call ${name} again.`,
            status: 'error',
          })
        : new HumanMessage(`Reply by calling ${name}.`),
    ];
  }
  throw new Error(`The model did not call ${name} correctly.`);
}

// --------------------------------------------------------------------- graph

export interface PlannerDeps {
  /** Bound to submit_plan. */
  planModel: ToolCallingModel;
  /** Bound to update_plan. */
  replanModel: ToolCallingModel;
  /** No tools: writes the final answer. */
  answerModel: ToolCallingModel;
  /** Carries out one step with the read-only sub-agent. */
  runStep(task: string): Promise<{
    result: string;
    records: (ToolCallRecord & { turn: number })[];
    modelCalls: number;
  }>;
  organisation: string;
  today: string;
  /**
   * Step 5 (retry and recovery), all optional:
   * - retryPolicy: run a node again when it fails for a temporary reason.
   * - isTemporary: which errors are temporary. A step that fails for any
   *   other reason is marked failed instead of stopping the run.
   * - checkpointer: save the state after every node, so a run that stops
   *   can be resumed from where it stopped.
   */
  retryPolicy?: RetryPolicy;
  isTemporary?: (e: unknown) => boolean;
  checkpointer?: BaseCheckpointSaver;
}

export function buildPlannerGraph(deps: PlannerDeps) {
  /** Node: write the plan. */
  const planner = async (state: PlannerStateType) => {
    const { args, calls } = await callForArgs<{ steps: string[] }>(
      deps.planModel,
      [
        new SystemMessage(plannerPrompt(deps.organisation, deps.today)),
        new HumanMessage(state.question),
      ],
      'submit_plan',
      SUBMIT_PLAN_SCHEMA,
    );
    return {
      plan: args.steps.map((task, i) => ({
        id: i + 1,
        task,
        status: 'pending' as const,
      })),
      modelCalls: calls,
    };
  };

  /** Node: carry out the next pending step. */
  const executor = async (state: PlannerStateType) => {
    const step = state.plan.find((s) => s.status === 'pending')!;
    let run: Awaited<ReturnType<PlannerDeps['runStep']>>;
    try {
      run = await deps.runStep(executorTask(state.question, state.plan, step));
    } catch (e) {
      // Temporary (or no fallback set up): fail the node, so the retry
      // policy runs it again, and if that is not enough the run stops and
      // can be resumed. Anything else: work around it.
      if (!deps.isTemporary || deps.isTemporary(e)) throw e;
      const error = e instanceof Error ? e.message : String(e);
      return {
        plan: state.plan.map((s) =>
          s.id === step.id ? { ...s, status: 'failed' as const, error } : s,
        ),
      };
    }
    const result =
      run.result.length > 1500 ? `${run.result.slice(0, 1500)}…` : run.result;
    return {
      plan: state.plan.map((s) =>
        s.id === step.id ? { ...s, status: 'done' as const, result } : s,
      ),
      records: run.records.map((r) => ({ ...r, step: step.id })),
      modelCalls: run.modelCalls,
    };
  };

  /** Node: finish, or continue (possibly with revised remaining steps). */
  const replanner = async (state: PlannerStateType) => {
    // Failed steps count too: a step that keeps failing must not run forever.
    const done = state.plan.filter(
      (s) => s.status === 'done' || s.status === 'failed',
    );
    const drop = (plan: PlanStep[]) =>
      plan.map((s) =>
        s.status === 'pending' ? { ...s, status: 'dropped' as const } : s,
      );
    // Out of steps: stop without asking.
    if (done.length >= MAX_STEPS) return { plan: drop(state.plan) };

    const { args, calls } = await callForArgs<{
      decision: 'continue' | 'finish';
      remaining_steps?: string[];
    }>(
      deps.replanModel,
      [
        new SystemMessage(replannerPrompt(MAX_STEPS)),
        new HumanMessage(planSoFar(state.question, state.plan)),
      ],
      'update_plan',
      UPDATE_PLAN_SCHEMA,
    );
    if (args.decision === 'finish')
      return { plan: drop(state.plan), modelCalls: calls };

    let plan = state.plan;
    let replans = 0;
    if (args.remaining_steps) {
      // Replace the steps not done yet with the revised ones.
      const nextId = Math.max(0, ...plan.map((s) => s.id)) + 1;
      plan = [
        ...drop(plan),
        ...args.remaining_steps.map((task, i) => ({
          id: nextId + i,
          task,
          status: 'pending' as const,
        })),
      ];
      replans = 1;
    }
    // Never more pending steps than the budget allows.
    let room = MAX_STEPS - done.length;
    plan = plan.map((s) =>
      s.status !== 'pending'
        ? s
        : room-- > 0
          ? s
          : { ...s, status: 'dropped' as const },
    );
    return { plan, modelCalls: calls, replans };
  };

  /** Edge: more steps, or write the answer? */
  const next = (state: PlannerStateType) =>
    state.plan.some((s) => s.status === 'pending')
      ? 'executor'
      : 'write_answer';

  /** Node: the conclusion, from the step results only. */
  const answer = async (state: PlannerStateType) => {
    const ai: AIMessage = await deps.answerModel.invoke([
      new SystemMessage(ANSWER_PROMPT),
      new HumanMessage(planSoFar(state.question, state.plan)),
    ]);
    return { answer: finalText(ai), modelCalls: 1 };
  };

  return new StateGraph(PlannerState)
    .addNode('planner', planner, { retryPolicy: deps.retryPolicy })
    .addNode('executor', executor, { retryPolicy: deps.retryPolicy })
    .addNode('replanner', replanner, { retryPolicy: deps.retryPolicy })
    .addNode('write_answer', answer, { retryPolicy: deps.retryPolicy })
    .addEdge(START, 'planner')
    .addEdge('planner', 'executor')
    .addEdge('executor', 'replanner')
    .addConditionalEdges('replanner', next, ['executor', 'write_answer'])
    .addEdge('write_answer', END)
    .compile({ checkpointer: deps.checkpointer });
}
