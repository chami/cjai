import Anthropic from '@anthropic-ai/sdk';
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import type { DynamicStructuredTool } from '@langchain/core/tools';
import { ConfigService } from '@nestjs/config';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantStore } from '../assistant/assistant.store';
import type { ToolContext } from '../assistant/tools';
import { AskService } from '../documents/ask.service';
import { ToolCallingModel } from '../langchain-assistant/langchain-assistant.service';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import { LangGraphPlannerService } from './langgraph-planner.service';
import { MAX_STEPS } from './planner-graph';

type Kind = 'plan' | 'replan' | 'answer' | 'exec';

/** Fake Claude: a reply list per node, chosen by the tools it was given. */
class TestService extends LangGraphPlannerService {
  replies: Record<Kind, AIMessage[]> = {
    plan: [],
    replan: [],
    answer: [],
    exec: [],
  };
  sent: Record<Kind, BaseMessage[][]> = {
    plan: [],
    replan: [],
    answer: [],
    exec: [],
  };
  execTools: string[] = [];

  protected bindModel(tools: DynamicStructuredTool[]): ToolCallingModel {
    const names = tools.map((t) => t.name);
    const kind: Kind = names.includes('submit_plan')
      ? 'plan'
      : names.includes('update_plan')
        ? 'replan'
        : names.length === 0
          ? 'answer'
          : 'exec';
    if (kind === 'exec') this.execTools = names;
    return {
      invoke: (messages: BaseMessage[]) => {
        this.sent[kind].push([...messages]);
        const next = this.replies[kind].shift();
        if (!next) throw new Error(`no more fake ${kind} replies`);
        return Promise.resolve(next);
      },
    } as unknown as ToolCallingModel;
  }
}

const text = (t: string) =>
  new AIMessage({ content: t, response_metadata: { stop_reason: 'end_turn' } });
const call = (name: string, args: object, id = `c_${name}`) =>
  new AIMessage({
    content: '',
    tool_calls: [{ id, name, args, type: 'tool_call' }],
    response_metadata: { stop_reason: 'tool_use' },
  });
const plan = (...steps: string[]) => call('submit_plan', { steps });
const finish = () =>
  call('update_plan', { decision: 'finish', reason: 'Enough.' });
const carryOn = (remaining_steps?: string[]) =>
  call('update_plan', {
    decision: 'continue',
    reason: 'More needed.',
    ...(remaining_steps ? { remaining_steps } : {}),
  });

describe('LangGraph planning agent', () => {
  let db: DatabaseSync;
  let store: AssistantStore;
  let service: TestService;
  const viewer: ToolContext = { clientId: 'C-01', role: 'viewer' };

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    const config = { get: () => undefined } as unknown as ConfigService;
    const source = { get: () => db } as unknown as AssessmentDbSource;
    store = new AssistantStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    const assistant = new AssistantService(
      {} as Anthropic,
      source,
      store,
      { ask: jest.fn() } as unknown as SqlService,
      { search: jest.fn().mockResolvedValue([]) } as unknown as AskService,
      config,
    );
    service = new TestService(assistant, source, config);
  });
  afterEach(() => {
    db.close();
    store.onModuleDestroy();
  });

  it('plans, carries out each step, reviews, and answers', async () => {
    service.replies.plan = [
      plan('Count unfinished by department', 'Check due dates'),
    ];
    service.replies.exec = [
      call('list_participants', { status: 'not_completed', limit: 5 }),
      text('Step 1: 9 unfinished, most in Operations.'),
      text('Step 2: due dates are all within 30 days.'),
    ];
    service.replies.replan = [carryOn(), finish()];
    service.replies.answer = [
      text('Operations is behind; due dates look normal.'),
    ];

    const result = await service.investigate('Why is completion low?', viewer);

    expect(result.plan).toEqual([
      expect.objectContaining({
        id: 1,
        status: 'done',
        result: 'Step 1: 9 unfinished, most in Operations.',
      }),
      expect.objectContaining({
        id: 2,
        status: 'done',
        result: 'Step 2: due dates are all within 30 days.',
      }),
    ]);
    expect(result.answer).toBe('Operations is behind; due dates look normal.');
    expect(result.toolCalls).toEqual([
      expect.objectContaining({
        name: 'list_participants',
        step: 1,
        isError: false,
      }),
    ]);
    // plan 1 + step 1 (2 calls) + replan 1 + step 2 (1) + replan 1 + answer 1
    expect(result.modelCalls).toBe(7);
    // Step 2 was told what step 1 found.
    const step2Task = service.sent.exec[2].at(-1)!.content as string;
    expect(step2Task).toContain('Step 1: 9 unfinished, most in Operations.');
    expect(step2Task).toContain('Your step: Check due dates');
  });

  it('rewrites the remaining steps when a result changes the picture', async () => {
    service.replies.plan = [plan('Step A', 'Step B')];
    service.replies.exec = [
      text('A found Finance is the outlier.'),
      text('C result.'),
    ];
    service.replies.replan = [carryOn(['Dig into Finance']), finish()];
    service.replies.answer = [text('Answer.')];

    const result = await service.investigate('Why?', viewer);

    expect(result.plan.map((s) => [s.id, s.task, s.status])).toEqual([
      [1, 'Step A', 'done'],
      [2, 'Step B', 'dropped'],
      [3, 'Dig into Finance', 'done'],
    ]);
    expect(result.replans).toBe(1);
  });

  it('stops early when the evidence is already enough', async () => {
    service.replies.plan = [plan('Step A', 'Step B', 'Step C')];
    service.replies.exec = [text('A says it all.')];
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];

    const result = await service.investigate('Why?', viewer);

    expect(result.plan.map((s) => s.status)).toEqual([
      'done',
      'dropped',
      'dropped',
    ]);
    expect(service.sent.exec).toHaveLength(1);
  });

  it(`never carries out more than ${MAX_STEPS} steps`, async () => {
    service.replies.plan = [
      plan('Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5'),
    ];
    service.replies.exec = Array.from({ length: 10 }, (_, i) => text(`r${i}`));
    service.replies.replan = [
      carryOn(),
      carryOn(),
      carryOn(),
      carryOn(),
      carryOn(['More 1', 'More 2', 'More 3']), // only one fits the budget
    ];
    service.replies.answer = [text('Answer.')];

    const result = await service.investigate('Why?', viewer);

    expect(result.plan.filter((s) => s.status === 'done')).toHaveLength(
      MAX_STEPS,
    );
    expect(result.plan.filter((s) => s.status === 'pending')).toEqual([]);
    // After the 6th step it stops without asking the replanner again.
    expect(service.sent.replan).toHaveLength(5);
  });

  it('retries the planner once if it answers in prose or with an invalid plan', async () => {
    service.replies.plan = [text('Here is my plan: …'), plan('Only step')];
    service.replies.exec = [text('done')];
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];

    const result = await service.investigate('Why?', viewer);

    expect(result.plan).toHaveLength(1);
    expect(service.sent.plan).toHaveLength(2);
    expect(service.sent.plan[1].at(-1)!.content).toBe(
      'Reply by calling submit_plan.',
    );
  });

  it('fails clearly if the planner never gives a usable plan', async () => {
    service.replies.plan = [
      call('submit_plan', { steps: [] }),
      call('submit_plan', { steps: [] }),
    ];
    await expect(service.investigate('Why?', viewer)).rejects.toThrow(
      'The investigation could not finish: The model did not call submit_plan correctly.',
    );
  });

  it('carries out steps with read-only tools: nothing can be prepared or changed', async () => {
    service.replies.plan = [plan('Remind everyone')];
    service.replies.exec = [
      call('send_reminder', { participant_ids: ['P-1001'] }),
      text('Cannot send reminders.'),
    ];
    service.replies.replan = [finish()];
    service.replies.answer = [text('Answer.')];

    const result = await service.investigate('Remind them', {
      clientId: 'C-01',
      role: 'admin', // even for an admin
    });

    expect(service.execTools).not.toContain('send_reminder');
    expect(result.toolCalls[0].output).toMatch(/unknown tool "send_reminder"/);
    expect(store.reminders('C-01')).toEqual([]);
  });

  it('rejects an unknown organisation before planning', async () => {
    await expect(
      service.investigate('Why?', { clientId: 'C-99', role: 'viewer' }),
    ).rejects.toThrow('Unknown client "C-99"');
    expect(service.sent.plan).toEqual([]);
  });
});
