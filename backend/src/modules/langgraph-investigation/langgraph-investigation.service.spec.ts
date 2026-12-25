import Anthropic from '@anthropic-ai/sdk';
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import type { DynamicStructuredTool } from '@langchain/core/tools';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { ConfigService } from '@nestjs/config';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantStore } from '../assistant/assistant.store';
import type { ToolContext } from '../assistant/tools';
import { AskService } from '../documents/ask.service';
import { ToolCallingModel } from '../langchain-assistant/langchain-assistant.service';
import { ThreadStore } from '../langgraph-memory/thread.store';
import { TemporaryModelError } from '../langgraph-recovery/langgraph-recovery.service';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import { LangGraphInvestigationService } from './langgraph-investigation.service';

type Kind = 'baseline' | 'hypotheses' | 'verdict' | 'report' | 'tester';
type Reply = AIMessage | Error;

/** Fake Claude per node; the tester's tool calls run the real campaign tools. */
class TestService extends LangGraphInvestigationService {
  replies: Record<Kind, Reply[]> = {
    baseline: [],
    hypotheses: [],
    verdict: [],
    report: [],
    tester: [],
  };
  calls: Record<Kind, number> = {
    baseline: 0,
    hypotheses: 0,
    verdict: 0,
    report: 0,
    tester: 0,
  };
  sent: Record<Kind, BaseMessage[][]> = {
    baseline: [],
    hypotheses: [],
    verdict: [],
    report: [],
    tester: [],
  };

  protected retryPolicy = {
    maxAttempts: 3,
    initialInterval: 1,
    jitter: false,
    retryOn: (e: unknown) => e instanceof TemporaryModelError,
    logWarning: false,
  };

  protected bindModel(tools: DynamicStructuredTool[]): ToolCallingModel {
    const names = tools.map((t) => t.name);
    const kind: Kind = names.includes('submit_baseline')
      ? 'baseline'
      : names.includes('submit_hypotheses')
        ? 'hypotheses'
        : names.includes('submit_verdict')
          ? 'verdict'
          : names.length === 0
            ? 'report'
            : 'tester';
    return {
      invoke: (messages: BaseMessage[]) => {
        this.calls[kind]++;
        this.sent[kind].push([...messages]);
        const next = this.replies[kind].shift();
        if (!next) throw new Error(`no more fake ${kind} replies`);
        return next instanceof Error
          ? Promise.reject(next)
          : Promise.resolve(next);
      },
    } as unknown as ToolCallingModel;
  }
}

const text = (t: string) =>
  new AIMessage({ content: t, response_metadata: { stop_reason: 'end_turn' } });
let callId = 0;
const call = (name: string, args: object) =>
  new AIMessage({
    content: '',
    tool_calls: [{ id: `c_${++callId}`, name, args, type: 'tool_call' }],
    response_metadata: { stop_reason: 'tool_use' },
  });
const baseline = (dropFound: boolean) =>
  call('submit_baseline', {
    drop_found: dropFound,
    ...(dropFound ? { campaign_id: 'CMP-0104' } : {}),
    compare_with: dropFound ? ['CMP-0102', 'CMP-0103'] : [],
    summary: dropFound
      ? 'Q4 completed at 50% against 74-81% before.'
      : 'Completion has been steady.',
  });
const hypotheses = (...statements: string[]) =>
  call('submit_hypotheses', {
    hypotheses: statements.map((s) => ({
      statement: s,
      test: `Check: ${s}`,
    })),
  });
const verdict = (v: string, evidence = `Verdict ${v}.`) =>
  call('submit_verdict', { verdict: v, evidence });
const apiError = (status: number, message = `status ${status}`) =>
  Object.assign(new Error(message), { status });

describe('campaign investigation agent', () => {
  let db: DatabaseSync;
  let store: AssistantStore;
  let threads: ThreadStore;
  let checkpointer: SqliteSaver;
  let service: TestService;
  let make: () => TestService;
  const viewer: ToolContext = { clientId: 'C-01', role: 'viewer' };

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    const config = { get: () => undefined } as unknown as ConfigService;
    const memory = { get: () => ':memory:' } as unknown as ConfigService;
    const source = { get: () => db } as unknown as AssessmentDbSource;
    store = new AssistantStore(memory);
    threads = new ThreadStore(memory);
    checkpointer = SqliteSaver.fromConnString(':memory:');
    const assistant = new AssistantService(
      {} as Anthropic,
      source,
      store,
      { ask: jest.fn() } as unknown as SqlService,
      { search: jest.fn().mockResolvedValue([]) } as unknown as AskService,
      config,
    );
    make = () =>
      new TestService(assistant, source, config, threads, checkpointer);
    service = make();
  });
  afterEach(() => {
    db.close();
    store.onModuleDestroy();
    threads.onModuleDestroy();
  });

  it('measures the drop, proposes hypotheses, and waits for a review', async () => {
    service.replies.baseline = [baseline(true)];
    service.replies.hypotheses = [
      hypotheses('Reminders did not arrive', 'The window was shorter'),
    ];

    const view = await service.start('Why did completion drop?', viewer);

    expect(view).toMatchObject({
      status: 'waiting_for_review',
      baseline: { dropFound: true, campaignId: 'CMP-0104' },
      rounds: 1,
    });
    expect(view.hypotheses.map((h) => [h.id, h.status])).toEqual([
      [1, 'proposed'],
      [2, 'proposed'],
    ]);
    // list_campaigns ran in code, with the real data, before Claude judged it.
    expect(view.toolCalls).toHaveLength(1);
    expect(view.toolCalls[0]).toMatchObject({
      name: 'list_campaigns',
      hypothesis: 0,
    });
    const shown = service.sent.baseline[0].at(-1)!.content as string;
    expect(shown).toContain('"completion_rate":50');
    expect(service.calls.tester).toBe(0); // nothing tested before the review
  });

  it('tests what the reviewer approved, edited or added, and drops the rest', async () => {
    service.replies.baseline = [baseline(true)];
    service.replies.hypotheses = [
      hypotheses('Reminders did not arrive', 'Sales got worse', 'Bad weather'),
    ];
    const waiting = await service.start('Why did completion drop?', viewer);

    // Tester for hypothesis 1: a real tool call, then findings.
    service.replies.tester = [
      call('reminder_delivery', {
        campaign_ids: ['CMP-0103', 'CMP-0104'],
        by_department: true,
      }),
      text('- Q4 Operations: most reminders bounced.'),
      text('- Window was 14 days in Q4, 28 before.'),
    ];
    service.replies.verdict = [
      verdict('supported', 'Operations bounce rate 98% in Q4.'),
      verdict('supported', 'Window halved to 14 days.'),
    ];
    service.replies.report = [text('**Summary.** Two causes.')];

    const done = await service.review(
      waiting.investigationId,
      {
        hypotheses: [
          // 1: approved as is.
          {
            id: 1,
            statement: 'Reminders did not arrive',
            test: 'Check: Reminders did not arrive',
          },
          // 2 and 3 left out (dropped); a new one added.
          {
            statement: 'The Q4 window was shorter',
            test: 'completion_timing for Q3 and Q4',
          },
        ],
      },
      viewer,
    );

    expect(done.status).toBe('done');
    expect(done.hypotheses.map((h) => [h.id, h.status, h.author])).toEqual([
      [1, 'supported', 'agent'],
      [2, 'dropped', 'agent'],
      [3, 'dropped', 'agent'],
      [4, 'supported', 'reviewer'],
    ]);
    expect(done.hypotheses[0].evidence).toBe(
      'Operations bounce rate 98% in Q4.',
    );
    expect(done.report).toBe('**Summary.** Two causes.');
    // The tester's tool call ran on the real data, tagged with its hypothesis.
    const reminder = done.toolCalls.find(
      (c) => c.name === 'reminder_delivery',
    )!;
    expect(reminder.hypothesis).toBe(1);
    expect(reminder.output).toContain('bounce_rate');
    // The tester was told what to test, with the campaigns to compare.
    const task = service.sent.tester[0].at(-1)!.content as string;
    expect(task).toContain('Hypothesis 1: Reminders did not arrive');
    expect(task).toContain('CMP-0104');
    // The report saw the verdicts and what the reviewer removed.
    const shown = service.sent.report[0].at(-1)!.content as string;
    expect(shown).toContain('[supported] Reminders did not arrive');
    expect(shown).toContain('removed by the reviewer');
    expect(shown).toContain('- Bad weather');
  });

  it('goes straight to the report when there is no drop', async () => {
    const harbor: ToolContext = { clientId: 'C-02', role: 'viewer' };
    service.replies.baseline = [baseline(false)];
    service.replies.report = [text('No drop: completion has been steady.')];

    const view = await service.start('Did completion drop?', harbor);

    expect(view).toMatchObject({
      status: 'done',
      hypotheses: [],
      report: 'No drop: completion has been steady.',
    });
    expect(service.calls.hypotheses).toBe(0);
  });

  it('tests nothing if the reviewer removes every hypothesis', async () => {
    service.replies.baseline = [baseline(true)];
    service.replies.hypotheses = [hypotheses('Reminders did not arrive')];
    const waiting = await service.start('Why?', viewer);
    service.replies.report = [text('Nothing was tested.')];

    const done = await service.review(
      waiting.investigationId,
      { hypotheses: [] },
      viewer,
    );

    expect(done.status).toBe('done');
    expect(done.hypotheses[0].status).toBe('dropped');
    expect(service.calls.tester).toBe(0);
  });

  it('keeps waiting across a restart, and refuses the wrong calls', async () => {
    service.replies.baseline = [baseline(true)];
    service.replies.hypotheses = [hypotheses('Reminders did not arrive')];
    const { investigationId: id } = await service.start('Why?', viewer);

    await expect(service.resume(id, viewer)).rejects.toThrow(
      /waiting for a review/,
    );
    await expect(
      service.view(id, { clientId: 'C-02', role: 'viewer' }),
    ).rejects.toThrow(/No investigation/);

    // A new service (as after a restart) finds it waiting where it was.
    const after = make();
    expect((await after.view(id, viewer)).status).toBe('waiting_for_review');
    after.replies.tester = [text('- Bounced.')];
    after.replies.verdict = [verdict('supported')];
    after.replies.report = [text('Done.')];
    const done = await after.review(
      id,
      {
        hypotheses: [
          {
            id: 1,
            statement: 'Reminders did not arrive',
            test: 'reminder_delivery',
          },
        ],
      },
      viewer,
    );
    expect(done.status).toBe('done');
    expect(after.calls.baseline + after.calls.hypotheses).toBe(0); // not redone

    await expect(after.review(id, { hypotheses: [] }, viewer)).rejects.toThrow(
      /not waiting for a review/,
    );
  });

  it('proposes a second round when nothing is supported', async () => {
    service.replies.baseline = [baseline(true)];
    service.replies.hypotheses = [
      hypotheses('Bad weather'),
      hypotheses('Reminders did not arrive'),
    ];
    const { investigationId: id } = await service.start('Why?', viewer);
    service.replies.tester = [text('- Nothing to do with weather.')];
    service.replies.verdict = [verdict('rejected')];

    const again = await service.review(
      id,
      {
        hypotheses: [
          { id: 1, statement: 'Bad weather', test: 'Check: Bad weather' },
        ],
      },
      viewer,
    );

    expect(again).toMatchObject({ status: 'waiting_for_review', rounds: 2 });
    expect(again.hypotheses.map((h) => [h.id, h.round, h.status])).toEqual([
      [1, 1, 'rejected'],
      [2, 2, 'proposed'],
    ]);
    // Round 2 was told what had been rejected.
    const shown = service.sent.hypotheses[1].at(-1)!.content as string;
    expect(shown).toContain('[rejected] Bad weather');
  });

  it('marks a hypothesis inconclusive on a permanent error, and carries on', async () => {
    service.replies.baseline = [baseline(true)];
    service.replies.hypotheses = [hypotheses('First idea', 'Second idea')];
    const { investigationId: id } = await service.start('Why?', viewer);
    service.replies.tester = [
      apiError(400, 'Bad request'),
      text('- Found it.'),
    ];
    service.replies.verdict = [verdict('supported')];
    service.replies.report = [text('Report.')];

    const done = await service.review(
      id,
      {
        hypotheses: [
          { id: 1, statement: 'First idea', test: 'Check: First idea' },
          { id: 2, statement: 'Second idea', test: 'Check: Second idea' },
        ],
      },
      viewer,
    );

    expect(done.status).toBe('done');
    expect(done.hypotheses[0]).toMatchObject({
      status: 'inconclusive',
      error: 'Claude request failed: Bad request',
    });
    expect(done.hypotheses[1].status).toBe('supported');
  });

  it('stops when retries run out, and resumes without redoing finished work', async () => {
    service.replies.baseline = [baseline(true)];
    service.replies.hypotheses = [hypotheses('First idea')];
    const { investigationId: id } = await service.start('Why?', viewer);
    // Each try re-runs the whole node: the tester, then the verdict.
    service.replies.tester = [
      text('- Found it.'),
      text('- Found it.'),
      text('- Found it.'),
    ];
    service.replies.verdict = [
      apiError(529, 'Overloaded'),
      apiError(529, 'Overloaded'),
      apiError(529, 'Overloaded'),
    ];

    const stopped = await service.review(
      id,
      {
        hypotheses: [
          { id: 1, statement: 'First idea', test: 'Check: First idea' },
        ],
      },
      viewer,
    );
    expect(stopped).toMatchObject({
      status: 'stopped',
      stoppedAt: 'test_hypothesis',
      temporaryErrors: 3,
    });
    expect(stopped.hypotheses[0].status).toBe('approved'); // not lost
    expect(service.calls.tester).toBe(3); // the tester ran on every try

    // Claude is back. The test node runs again (tester and verdict).
    service.replies.tester = [text('- Found it.')];
    service.replies.verdict = [verdict('supported')];
    service.replies.report = [text('Report.')];
    const done = await service.resume(id, viewer);

    expect(done).toMatchObject({ status: 'done', report: 'Report.' });
    expect(service.calls.baseline).toBe(1);
    expect(service.calls.hypotheses).toBe(1);
  });
});
