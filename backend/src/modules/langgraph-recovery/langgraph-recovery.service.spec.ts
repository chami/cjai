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
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import {
  isTemporaryError,
  LangGraphRecoveryService,
  TemporaryModelError,
} from './langgraph-recovery.service';

type Kind = 'plan' | 'replan' | 'answer' | 'exec';
/** A scripted reply, or an error the fake Claude throws instead. */
type Reply = AIMessage | Error;

/** Fake Claude per node; replies can be errors. Retries do not wait. */
class TestService extends LangGraphRecoveryService {
  replies: Record<Kind, Reply[]> = {
    plan: [],
    replan: [],
    answer: [],
    exec: [],
  };
  calls: Record<Kind, number> = { plan: 0, replan: 0, answer: 0, exec: 0 };
  sent: Record<Kind, BaseMessage[][]> = {
    plan: [],
    replan: [],
    answer: [],
    exec: [],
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
    const kind: Kind = names.includes('submit_plan')
      ? 'plan'
      : names.includes('update_plan')
        ? 'replan'
        : names.length === 0
          ? 'answer'
          : 'exec';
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
const call = (name: string, args: object) =>
  new AIMessage({
    content: '',
    tool_calls: [{ id: `c_${name}`, name, args, type: 'tool_call' }],
    response_metadata: { stop_reason: 'tool_use' },
  });
const plan = (...steps: string[]) => call('submit_plan', { steps });
const finish = () =>
  call('update_plan', { decision: 'finish', reason: 'Enough.' });
/** An API error with an HTTP status, as the SDK throws them. */
const apiError = (status: number, message = `status ${status}`) =>
  Object.assign(new Error(message), { status });
const overloaded = () => apiError(529, 'Overloaded');

describe('LangGraph planner with retry and recovery', () => {
  let db: DatabaseSync;
  let store: AssistantStore;
  let threads: ThreadStore;
  let checkpointer: SqliteSaver;
  let service: TestService;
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
    service = new TestService(assistant, source, config, threads, checkpointer);
  });
  afterEach(() => {
    db.close();
    store.onModuleDestroy();
    threads.onModuleDestroy();
  });

  it('retries a node after temporary errors, then carries on', async () => {
    service.replies.plan = [
      overloaded(),
      overloaded(),
      plan('Count the unfinished'),
    ];
    service.replies.exec = [text('9 unfinished.')];
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];

    const view = await service.start('Why?', viewer);

    expect(view).toMatchObject({
      status: 'done',
      answer: 'Answer.',
      temporaryErrors: 2,
    });
    expect(service.calls.plan).toBe(3);
  });

  it('retries a whole step when its sub-agent hits a temporary error', async () => {
    service.replies.plan = [plan('Count the unfinished')];
    service.replies.exec = [
      apiError(429, 'Rate limited'),
      text('9 unfinished.'),
    ];
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];

    const view = await service.start('Why?', viewer);

    expect(view.plan[0]).toMatchObject({
      status: 'done',
      result: '9 unfinished.',
    });
    expect(view.temporaryErrors).toBe(1);
  });

  it('marks a step failed on a permanent error, and works around it', async () => {
    service.replies.plan = [plan('First step', 'Second step')];
    service.replies.exec = [
      apiError(400, 'Bad request'),
      text('Second found it.'),
    ];
    service.replies.replan = [
      call('update_plan', {
        decision: 'continue',
        reason: 'Try the next one.',
      }),
      finish(),
    ];
    service.replies.answer = [
      text('Answer, but the first check was not possible.'),
    ];

    const view = await service.start('Why?', viewer);

    expect(view.status).toBe('done');
    expect(view.plan[0]).toMatchObject({ status: 'failed' });
    expect(view.plan[0].error).toMatch(/Bad request/);
    expect(view.plan[1]).toMatchObject({ status: 'done' });
    expect(service.calls.exec).toBe(2); // a permanent error is not retried
    // The replanner and the answer were told what could not be done.
    const shown = service.sent.replan[0].at(-1)!.content as string;
    expect(shown).toContain('[failed] First step');
    expect(shown).toContain(
      '✗ could not be done: Claude request failed: Bad request',
    );
  });

  it('stops when retries run out, keeps the work, and resumes from there', async () => {
    service.replies.plan = [plan('Only step')];
    service.replies.exec = [text('Step result.')];
    service.replies.replan = [overloaded(), overloaded(), overloaded()];

    const stopped = await service.start('Why?', viewer);

    expect(stopped).toMatchObject({
      status: 'stopped',
      stoppedAt: 'replanner',
      temporaryErrors: 3,
    });
    expect(stopped.error).toMatch(/Claude is busy or unreachable/);
    expect(stopped.plan[0]).toMatchObject({
      status: 'done',
      result: 'Step result.',
    });
    // Reloaded later (e.g. after a restart), it still says why it stopped.
    const reloaded = await service.view(stopped.investigationId, viewer);
    expect(reloaded).toMatchObject({
      status: 'stopped',
      stoppedAt: 'replanner',
    });
    expect(reloaded.error).toMatch(/Claude is busy or unreachable/);

    // Claude is back: resume continues at the replanner.
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];
    const resumed = await service.resume(stopped.investigationId, viewer);

    expect(resumed).toMatchObject({ status: 'done', answer: 'Answer.' });
    expect(service.calls.plan).toBe(1); // the plan was not made again
    expect(service.calls.exec).toBe(1); // the finished step was not redone
  });

  it('does not retry a permanent error outside a step, but can resume it', async () => {
    service.replies.plan = [apiError(401, 'invalid x-api-key')];

    const stopped = await service.start('Why?', viewer);

    expect(stopped).toMatchObject({ status: 'stopped', stoppedAt: 'planner' });
    expect(stopped.error).toBe('Claude is not configured');
    expect(service.calls.plan).toBe(1);

    // After the key is fixed:
    service.replies.plan = [plan('Only step')];
    service.replies.exec = [text('r')];
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];
    expect((await service.resume(stopped.investigationId, viewer)).status).toBe(
      'done',
    );
  });

  it('refuses to resume a finished investigation', async () => {
    service.replies.plan = [plan('Only step')];
    service.replies.exec = [text('r')];
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];
    const done = await service.start('Why?', viewer);

    await expect(service.resume(done.investigationId, viewer)).rejects.toThrow(
      'nothing to resume',
    );
  });

  it('shows an investigation, only to its own organisation and role', async () => {
    service.replies.plan = [apiError(401, 'invalid x-api-key')];
    const { investigationId } = await service.start('Why?', viewer);

    expect((await service.view(investigationId, viewer)).status).toBe(
      'stopped',
    );
    for (const other of [
      { clientId: 'C-02', role: 'viewer' as const },
      { clientId: 'C-01', role: 'admin' as const },
    ]) {
      await expect(service.view(investigationId, other)).rejects.toThrow(
        'No investigation',
      );
      await expect(service.resume(investigationId, other)).rejects.toThrow(
        'No investigation',
      );
    }
  });
});

describe('isTemporaryError', () => {
  it('is true for rate limits, overload, server errors and dropped connections', () => {
    for (const status of [429, 500, 502, 503, 504, 529])
      expect(isTemporaryError({ status })).toBe(true);
    expect(isTemporaryError({ code: 'ECONNRESET' })).toBe(true);
    expect(isTemporaryError({ name: 'APIConnectionTimeoutError' })).toBe(true);
  });

  it('is false for errors a retry will not fix', () => {
    for (const status of [400, 401, 403, 404, 422])
      expect(isTemporaryError({ status })).toBe(false);
    expect(isTemporaryError(new Error('bug'))).toBe(false);
    expect(isTemporaryError(null)).toBe(false);
  });
});
