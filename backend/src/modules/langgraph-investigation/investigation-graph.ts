/**
 * Module 6 deliverable: an agent that investigates why campaign completion
 * rates dropped. It brings together the earlier steps:
 *
 *   START → measure ──no drop──────────────────────────────► write_report → END
 *             └─drop─► hypothesize → review ──none approved──►    ▲
 *                          ▲            └──► test_hypothesis ─────┤ all tested
 *                          │                   ▲    │ more        │
 *                          │                   └────┘             │
 *                          └── none supported, one more round ────┘
 *
 * - measure:          runs list_campaigns (our code, not Claude) and asks
 *                     Claude whether and how much completion dropped.
 * - hypothesize:      Claude proposes testable causes (planning, step 4).
 * - review:           pauses for a person to approve, edit or remove them
 *                     (human-in-the-loop with interrupt, step 3).
 * - test_hypothesis:  a read-only sub-agent (step 1) tests one hypothesis
 *                     with the campaign tools, then Claude gives a verdict.
 * - write_report:     the findings, from the verdicts only.
 *
 * With a checkpointer, every node's result is saved (steps 2 and 5): a run
 * waits at review across requests, and one that stops can be resumed.
 */
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import {
  Annotation,
  END,
  interrupt,
  START,
  StateGraph,
  type BaseCheckpointSaver,
  type RetryPolicy,
  type StateSnapshot,
} from '@langchain/langgraph';
import { JsonSchema, toApiSchema } from '../assistant/json-schema';
import type { ToolCallRecord } from '../assistant/tool-registry';
import {
  finalText,
  type ToolCallingModel,
} from '../langchain-assistant/langchain-assistant.service';
import { callForArgs } from '../langgraph-planner/planner-graph';
import {
  baselinePrompt,
  hypothesisPrompt,
  investigationSoFar,
  REPORT_PROMPT,
  testTask,
  VERDICT_PROMPT,
} from './investigation-prompts';

/** Longest hypothesis texts (the review form uses the same limits). */
export const MAX_STATEMENT = 400;
export const MAX_TEST = 800;

/** Hypotheses in one round, and rounds at most. */
export const MAX_HYPOTHESES = 5;
export const MAX_ROUNDS = 2;

export interface Baseline {
  dropFound: boolean;
  /** The campaign that dropped. */
  campaignId?: string;
  /** Earlier campaigns to compare it with. */
  compareWith: string[];
  summary: string;
}

export type HypothesisStatus =
  | 'proposed' // by Claude, waiting for review
  | 'approved' // by the reviewer, waiting to be tested
  | 'dropped' // removed by the reviewer
  | 'supported'
  | 'rejected'
  | 'inconclusive';

export interface Hypothesis {
  id: number;
  round: number;
  statement: string;
  test: string;
  status: HypothesisStatus;
  /** Who wrote it as it stands: Claude, or the reviewer (added or edited). */
  author: 'agent' | 'reviewer';
  /** The verdict's evidence (when tested). */
  evidence?: string;
  /** What the tester found, in full (when tested). */
  findings?: string;
  /** Why it could not be tested. */
  error?: string;
}

/** What the run waits on at review. Saved with the interrupt. */
export interface ReviewRequest {
  kind: 'review_hypotheses';
  hypotheses: Hypothesis[];
}

/**
 * The reviewer's answer: the hypotheses to test, as they should be tested.
 * Keep an id to approve (or edit) a proposed one; leave it out to add one.
 * Proposed hypotheses not in the list are dropped. An empty list tests none.
 */
export interface ReviewDecision {
  hypotheses: { id?: number; statement: string; test: string }[];
}

export type InvestigationRecord = ToolCallRecord & {
  /** The hypothesis being tested; 0 for the measure step. */
  hypothesis: number;
  turn: number;
};

export const InvestigationState = Annotation.Root({
  question: Annotation<string>(),
  baseline: Annotation<Baseline | null>({
    reducer: (_current, update) => update,
    default: () => null,
  }),
  /** Every hypothesis so far, in every status. Each update replaces it. */
  hypotheses: Annotation<Hypothesis[]>({
    reducer: (_current, update) => update,
    default: () => [],
  }),
  rounds: Annotation<number>({
    reducer: (current, update) => current + update,
    default: () => 0,
  }),
  records: Annotation<InvestigationRecord[]>({
    reducer: (current, update) => current.concat(update),
    default: () => [],
  }),
  modelCalls: Annotation<number>({
    reducer: (current, update) => current + update,
    default: () => 0,
  }),
  report: Annotation<string>({
    reducer: (_current, update) => update,
    default: () => '',
  }),
});

export type InvestigationStateType = typeof InvestigationState.State;

// ----------------------------------------------- tools for structured replies

const CAMPAIGN_ID: JsonSchema = { type: 'string', pattern: '^CMP-\\d{4}$' };
const TEXT = (max: number): JsonSchema => ({
  type: 'string',
  minLength: 5,
  maxLength: max,
});

export const SUBMIT_BASELINE_SCHEMA: JsonSchema & { type: 'object' } = {
  type: 'object',
  additionalProperties: false,
  required: ['drop_found', 'compare_with', 'summary'],
  properties: {
    drop_found: { type: 'boolean' },
    campaign_id: {
      ...CAMPAIGN_ID,
      description: 'The campaign that dropped. Leave out if none did.',
    },
    compare_with: {
      type: 'array',
      maxItems: 3,
      items: CAMPAIGN_ID,
      description: 'Earlier campaigns to compare it with.',
    },
    summary: TEXT(800),
  },
};

export const SUBMIT_HYPOTHESES_SCHEMA: JsonSchema & { type: 'object' } = {
  type: 'object',
  additionalProperties: false,
  required: ['hypotheses'],
  properties: {
    hypotheses: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_HYPOTHESES,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['statement', 'test'],
        properties: {
          statement: TEXT(MAX_STATEMENT),
          test: TEXT(MAX_TEST),
        },
      },
    },
  },
};

export const SUBMIT_VERDICT_SCHEMA: JsonSchema & { type: 'object' } = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'evidence'],
  properties: {
    verdict: {
      type: 'string',
      enum: ['supported', 'rejected', 'inconclusive'],
    },
    evidence: TEXT(800),
  },
};

const structured = (name: string, description: string, schema: JsonSchema) =>
  tool(async () => '', {
    name,
    description,
    schema: toApiSchema(schema) as unknown as Record<string, unknown>,
  });

/** Claude "calls" these only to hand back structured data; nothing runs. */
export const investigationTools = {
  submitBaseline: structured(
    'submit_baseline',
    'Submit whether completion dropped, and which campaigns to compare.',
    SUBMIT_BASELINE_SCHEMA,
  ),
  submitHypotheses: structured(
    'submit_hypotheses',
    'Submit the hypotheses to test.',
    SUBMIT_HYPOTHESES_SCHEMA,
  ),
  submitVerdict: structured(
    'submit_verdict',
    'Submit the verdict on one hypothesis.',
    SUBMIT_VERDICT_SCHEMA,
  ),
};

// --------------------------------------------------------------------- graph

export interface InvestigationDeps {
  /** Runs list_campaigns for the caller's organisation (no model involved). */
  listCampaigns(): Promise<ToolCallRecord>;
  /** Bound to submit_baseline, submit_hypotheses and submit_verdict. */
  baselineModel: ToolCallingModel;
  hypothesisModel: ToolCallingModel;
  verdictModel: ToolCallingModel;
  /** No tools: writes the report. */
  reportModel: ToolCallingModel;
  /** Tests one hypothesis with the read-only campaign tools (a sub-agent). */
  runTest(task: string): Promise<{
    findings: string;
    records: (ToolCallRecord & { turn: number })[];
    modelCalls: number;
    /** True if it ran out of turns before finishing. */
    unfinished: boolean;
  }>;
  organisation: string;
  today: string;
  /** Step 5: retries, which errors are temporary, and saving the state. */
  retryPolicy?: RetryPolicy;
  isTemporary?: (e: unknown) => boolean;
  checkpointer?: BaseCheckpointSaver;
}

export function buildInvestigationGraph(deps: InvestigationDeps) {
  /** Node: is there a drop, and against what? */
  const measure = async (state: InvestigationStateType) => {
    const record = await deps.listCampaigns();
    const { args, calls } = await callForArgs<{
      drop_found: boolean;
      campaign_id?: string;
      compare_with: string[];
      summary: string;
    }>(
      deps.baselineModel,
      [
        new SystemMessage(baselinePrompt(deps.organisation, deps.today)),
        new HumanMessage(
          `Question: ${state.question}\n\nlist_campaigns:\n${record.output}`,
        ),
      ],
      'submit_baseline',
      SUBMIT_BASELINE_SCHEMA,
    );
    return {
      baseline: {
        // A drop needs a campaign that dropped.
        dropFound: args.drop_found && !!args.campaign_id,
        campaignId: args.campaign_id,
        compareWith: args.compare_with,
        summary: args.summary,
      },
      records: [{ ...record, hypothesis: 0, turn: 0 }],
      modelCalls: calls,
    };
  };

  /** Node: propose causes to test. */
  const hypothesize = async (state: InvestigationStateType) => {
    const round = state.rounds + 1;
    const { args, calls } = await callForArgs<{
      hypotheses: { statement: string; test: string }[];
    }>(
      deps.hypothesisModel,
      [
        new SystemMessage(hypothesisPrompt(deps.organisation)),
        new HumanMessage(
          investigationSoFar(state.question, state.baseline, state.hypotheses),
        ),
      ],
      'submit_hypotheses',
      SUBMIT_HYPOTHESES_SCHEMA,
    );
    const nextId = Math.max(0, ...state.hypotheses.map((h) => h.id)) + 1;
    return {
      hypotheses: [
        ...state.hypotheses,
        ...args.hypotheses.map((h, i) => ({
          id: nextId + i,
          round,
          statement: h.statement,
          test: h.test,
          status: 'proposed' as const,
          author: 'agent' as const,
        })),
      ],
      rounds: 1,
      modelCalls: calls,
    };
  };

  /** Node: a person approves, edits, removes or adds hypotheses. */
  const review = (state: InvestigationStateType) => {
    const proposed = state.hypotheses.filter((h) => h.status === 'proposed');
    // First time: saves the state and stops the run here.
    // On resume: returns the reviewer's decision. (The node runs again from
    // the top, so nothing before this line may have side effects.)
    const decision = interrupt<ReviewRequest, ReviewDecision>({
      kind: 'review_hypotheses',
      hypotheses: proposed,
    });

    const round = state.rounds;
    let nextId = Math.max(0, ...state.hypotheses.map((h) => h.id)) + 1;
    const approved = new Map<number, Hypothesis>();
    for (const h of decision.hypotheses.slice(0, MAX_HYPOTHESES)) {
      const original = h.id && proposed.find((p) => p.id === h.id);
      if (original && !approved.has(original.id)) {
        const edited =
          original.statement !== h.statement || original.test !== h.test;
        approved.set(original.id, {
          ...original,
          statement: h.statement,
          test: h.test,
          status: 'approved',
          author: edited ? 'reviewer' : original.author,
        });
      } else {
        const id = nextId++;
        approved.set(id, {
          id,
          round,
          statement: h.statement,
          test: h.test,
          status: 'approved',
          author: 'reviewer',
        });
      }
    }
    // Proposed ones are approved (as edited) or dropped; added ones go last.
    const known = new Set(state.hypotheses.map((h) => h.id));
    const hypotheses = [
      ...state.hypotheses.map((h) =>
        h.status !== 'proposed'
          ? h
          : (approved.get(h.id) ?? { ...h, status: 'dropped' as const }),
      ),
      ...[...approved.values()].filter((h) => !known.has(h.id)),
    ];
    return { hypotheses };
  };

  /** Node: test the next approved hypothesis. */
  const testHypothesis = async (state: InvestigationStateType) => {
    const h = state.hypotheses.find((x) => x.status === 'approved')!;
    const update = (patch: Partial<Hypothesis>) =>
      state.hypotheses.map((x) => (x.id === h.id ? { ...x, ...patch } : x));

    let run: Awaited<ReturnType<InvestigationDeps['runTest']>>;
    let verdict: {
      args: { verdict: Hypothesis['status']; evidence: string };
      calls: number;
    };
    try {
      run = await deps.runTest(testTask(state.question, state.baseline!, h));
      if (run.unfinished)
        return {
          hypotheses: update({
            status: 'inconclusive',
            error: 'The test did not finish within its turn limit.',
          }),
          records: run.records.map((r) => ({ ...r, hypothesis: h.id })),
          modelCalls: run.modelCalls,
        };
      verdict = await callForArgs(
        deps.verdictModel,
        [
          new SystemMessage(VERDICT_PROMPT),
          new HumanMessage(
            `Hypothesis: ${h.statement}\nHow it was tested: ${h.test}\n\nFindings:\n${run.findings}`,
          ),
        ],
        'submit_verdict',
        SUBMIT_VERDICT_SCHEMA,
      );
    } catch (e) {
      // As in step 5: temporary errors fail the node (retried, then the run
      // stops and can be resumed); anything else is worked around.
      if (!deps.isTemporary || deps.isTemporary(e)) throw e;
      return {
        hypotheses: update({
          status: 'inconclusive',
          error: e instanceof Error ? e.message : String(e),
        }),
      };
    }
    const findings =
      run.findings.length > 2000
        ? `${run.findings.slice(0, 2000)}…`
        : run.findings;
    return {
      hypotheses: update({
        status: verdict.args.verdict,
        evidence: verdict.args.evidence,
        findings,
      }),
      records: run.records.map((r) => ({ ...r, hypothesis: h.id })),
      modelCalls: run.modelCalls + verdict.calls,
    };
  };

  /** Node: the report, from the verdicts only. */
  const writeReport = async (state: InvestigationStateType) => {
    const ai: AIMessage = await deps.reportModel.invoke([
      new SystemMessage(REPORT_PROMPT),
      new HumanMessage(
        investigationSoFar(state.question, state.baseline, state.hypotheses),
      ),
    ]);
    return { report: finalText(ai), modelCalls: 1 };
  };

  // ------------------------------------------------- conditional edges

  const afterMeasure = (state: InvestigationStateType) =>
    state.baseline?.dropFound ? 'hypothesize' : 'write_report';

  const hasApproved = (state: InvestigationStateType) =>
    state.hypotheses.some((h) => h.status === 'approved');

  const afterReview = (state: InvestigationStateType) =>
    hasApproved(state) ? 'test_hypothesis' : 'write_report';

  const afterTest = (state: InvestigationStateType) => {
    if (hasApproved(state)) return 'test_hypothesis';
    // Nothing explained the drop: one more round of hypotheses, if allowed.
    const supported = state.hypotheses.some((h) => h.status === 'supported');
    return !supported && state.rounds < MAX_ROUNDS
      ? 'hypothesize'
      : 'write_report';
  };

  const options = { retryPolicy: deps.retryPolicy };
  return new StateGraph(InvestigationState)
    .addNode('measure', measure, options)
    .addNode('hypothesize', hypothesize, options)
    .addNode('review', review)
    .addNode('test_hypothesis', testHypothesis, options)
    .addNode('write_report', writeReport, options)
    .addEdge(START, 'measure')
    .addConditionalEdges('measure', afterMeasure, [
      'hypothesize',
      'write_report',
    ])
    .addEdge('hypothesize', 'review')
    .addConditionalEdges('review', afterReview, [
      'test_hypothesis',
      'write_report',
    ])
    .addConditionalEdges('test_hypothesis', afterTest, [
      'test_hypothesis',
      'hypothesize',
      'write_report',
    ])
    .addEdge('write_report', END)
    .compile({ checkpointer: deps.checkpointer });
}

/** The hypotheses a paused run waits for a review of, if it is waiting. */
export function waitingForReview(snapshot: StateSnapshot): Hypothesis[] | null {
  for (const t of snapshot.tasks)
    for (const i of t.interrupts ?? []) {
      const request = i.value as ReviewRequest;
      if (request?.kind === 'review_hypotheses') return request.hypotheses;
    }
  return null;
}
