import Anthropic from '@anthropic-ai/sdk';
import { AIMessage, BaseMessage, ToolMessage } from '@langchain/core/messages';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { ConfigService } from '@nestjs/config';
import { rmSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantStore } from '../assistant/assistant.store';
import type { ToolContext } from '../assistant/tools';
import { AskService } from '../documents/ask.service';
import { ToolCallingModel } from '../langchain-assistant/langchain-assistant.service';
import { ThreadStore } from '../langgraph-memory/thread.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import { LangGraphApprovalService } from './langgraph-approval.service';

/** Fake Claude: replies from a list, records what it was sent. */
const fake = { replies: [] as AIMessage[], calls: [] as BaseMessage[][] };

class TestService extends LangGraphApprovalService {
  protected bindModel() {
    return {
      invoke: (messages: BaseMessage[]) => {
        fake.calls.push([...messages]);
        const next = fake.replies.shift();
        if (!next) throw new Error('no more fake replies');
        return Promise.resolve(next);
      },
    } as unknown as ToolCallingModel;
  }
}

const answer = (text: string) =>
  new AIMessage({
    content: text,
    response_metadata: { stop_reason: 'end_turn' },
  });
const callTools = (...calls: { id: string; name: string; args: object }[]) =>
  new AIMessage({
    content: '',
    tool_calls: calls.map((c) => ({ ...c, type: 'tool_call' as const })),
    response_metadata: { stop_reason: 'tool_use' },
  });
const remind = (id: string, pid: string) =>
  callTools({ id, name: 'send_reminder', args: { participant_ids: [pid] } });

describe('LangGraph Assistant with approval in the graph', () => {
  const dir = join(tmpdir(), `cjai-approval-${process.pid}-${Date.now()}`);
  const admin: ToolContext = { clientId: 'C-01', role: 'admin' };
  let db: DatabaseSync;
  let store: AssistantStore;
  let threads: ThreadStore;
  let checkpointer: SqliteSaver;
  let service: TestService;
  let n = 0;
  let open: string[];

  /** Builds the service on this test's files (again, to simulate a restart). */
  const start = () => {
    const files = { DATABASE_PATH: join(dir, `app-${n}.db`) };
    const config = {
      get: (k: keyof typeof files) => files[k],
    } as unknown as ConfigService;
    const source = { get: () => db } as unknown as AssessmentDbSource;
    store = new AssistantStore(config);
    threads = new ThreadStore(config);
    checkpointer = SqliteSaver.fromConnString(join(dir, `checkpoints-${n}.db`));
    const assistant = new AssistantService(
      {} as Anthropic,
      source,
      store,
      { ask: jest.fn() } as unknown as SqlService,
      { search: jest.fn().mockResolvedValue([]) } as unknown as AskService,
      config,
    );
    service = new TestService(
      assistant,
      source,
      config,
      store,
      threads,
      checkpointer,
    );
  };
  const stop = () => {
    store.onModuleDestroy();
    threads.onModuleDestroy();
    (checkpointer as unknown as { db: { close(): void } }).db.close();
  };
  /** The last tool result Claude was sent for a tool call id. */
  const resultSent = (toolCallId: string) =>
    fake.calls
      .at(-1)!
      .filter((m): m is ToolMessage => m instanceof ToolMessage)
      .filter((m) => m.tool_call_id === toolCallId);

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    open = (
      db
        .prepare(
          `SELECT DISTINCT participant_id FROM assignments
           WHERE client_id = 'C-01' AND status IN ('not_started','in_progress') LIMIT 2`,
        )
        .all() as { participant_id: string }[]
    ).map((r) => r.participant_id);
    fake.replies = [];
    fake.calls = [];
    n++;
    start();
  });
  afterEach(() => {
    stop();
    db.close();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('runs to the end when nothing needs approval', async () => {
    fake.replies = [
      callTools({ id: 'c1', name: 'list_participants', args: { limit: 1 } }),
      answer('Here is one.'),
    ];
    const reply = await service.chatInThread('Who?', undefined, admin);
    expect(reply).toMatchObject({
      reply: 'Here is one.',
      waitingFor: null,
      turns: 2,
    });
  });

  it('pauses at a prepared reminder, before Claude is asked again', async () => {
    fake.replies = [remind('c1', open[0])];

    const reply = await service.chatInThread('Remind them', undefined, admin);

    const [action] = reply.pendingActions;
    expect(reply.waitingFor).toBe(action.id);
    expect(action.status).toBe('pending');
    expect(reply.reply).toMatch(
      /^Waiting for your approval: Send \d+ reminder/,
    );
    expect(fake.calls).toHaveLength(1); // paused: Claude not called again
    expect(store.reminders('C-01')).toEqual([]);
  });

  it('approving resumes the run: done once, and Claude is told the real outcome', async () => {
    fake.replies = [remind('c1', open[0])];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind them',
      undefined,
      admin,
    );
    fake.replies = [answer('Done: the reminder is queued.')];

    const decided = await service.decide(
      threadId,
      pendingActions[0].id,
      'approve',
      admin,
    );

    expect(decided.action.status).toBe('done');
    expect(store.reminders('C-01').length).toBeGreaterThan(0);
    expect(decided.followUp).toMatchObject({
      reply: 'Done: the reminder is queued.',
      waitingFor: null,
      turns: 1, // only the Claude call made after the decision
    });
    // The "awaiting approval" result was replaced, not added to.
    const results = resultSent('c1');
    expect(results).toHaveLength(1);
    expect(String(results[0].content)).toMatch(
      /^The user approved this and it was done/,
    );
  });

  it('rejecting resumes the run without doing anything', async () => {
    fake.replies = [remind('c1', open[0])];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind them',
      undefined,
      admin,
    );
    fake.replies = [answer('OK, nothing was sent.')];

    const decided = await service.decide(
      threadId,
      pendingActions[0].id,
      'reject',
      admin,
    );

    expect(decided.action.status).toBe('rejected');
    expect(store.reminders('C-01')).toEqual([]);
    expect(String(resultSent('c1')[0].content)).toBe(
      'The user rejected this action. Nothing was done.',
    );
    expect(decided.followUp?.reply).toBe('OK, nothing was sent.');
  });

  it('accepts a decision once', async () => {
    fake.replies = [remind('c1', open[0])];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind them',
      undefined,
      admin,
    );
    fake.replies = [answer('Done.')];
    await service.decide(threadId, pendingActions[0].id, 'approve', admin);

    await expect(
      service.decide(threadId, pendingActions[0].id, 'approve', admin),
    ).rejects.toThrow(
      'Nothing in this conversation is waiting for a decision.',
    );
    expect(fake.calls).toHaveLength(2);
  });

  it('refuses a new message while an action is waiting', async () => {
    fake.replies = [remind('c1', open[0])];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind them',
      undefined,
      admin,
    );
    await expect(
      service.chatInThread('Anything else?', threadId, admin),
    ).rejects.toThrow(
      `Action ${pendingActions[0].id} is waiting for your decision`,
    );
  });

  it('asks for each of several actions in turn, then lets Claude answer', async () => {
    fake.replies = [
      callTools(
        {
          id: 'c1',
          name: 'send_reminder',
          args: { participant_ids: [open[0]] },
        },
        {
          id: 'c2',
          name: 'send_reminder',
          args: { participant_ids: [open[1]] },
        },
      ),
    ];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind both',
      undefined,
      admin,
    );
    const [first, second] = pendingActions;
    expect(pendingActions).toHaveLength(2);

    await expect(
      service.decide(threadId, second.id, 'approve', admin),
    ).rejects.toThrow(`Decide on ${first.id} first`);
    const one = await service.decide(threadId, first.id, 'approve', admin);
    expect(one.followUp).toBeUndefined(); // still waiting, on the second

    fake.replies = [answer('First sent, second skipped.')];
    const two = await service.decide(threadId, second.id, 'reject', admin);

    expect(two.followUp?.reply).toBe('First sent, second skipped.');
    expect(
      store.reminders('C-01').every((r) => r.participantId === open[0]),
    ).toBe(true);
    expect(String(resultSent('c1')[0].content)).toMatch(/approved/);
    expect(String(resultSent('c2')[0].content)).toMatch(/rejected/);
  });

  it('keeps the thread private: a viewer cannot decide on an admin thread', async () => {
    fake.replies = [remind('c1', open[0])];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind them',
      undefined,
      admin,
    );
    await expect(
      service.decide(threadId, pendingActions[0].id, 'approve', {
        clientId: 'C-01',
        role: 'viewer',
      }),
    ).rejects.toThrow('No conversation');
    expect(store.reminders('C-01')).toEqual([]);
  });

  it('shows the waiting card again when the conversation is reloaded', async () => {
    fake.replies = [remind('c1', open[0])];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind them',
      undefined,
      admin,
    );

    const view = await service.thread(threadId, admin);

    expect(view.waitingFor).toBe(pendingActions[0].id);
    expect(view.entries[0].reply).toMatch(/^Waiting for your approval/);
    expect(view.entries[0].pendingActions[0].status).toBe('pending');
  });

  it('resumes after a restart', async () => {
    fake.replies = [remind('c1', open[0])];
    const { threadId, pendingActions } = await service.chatInThread(
      'Remind them',
      undefined,
      admin,
    );

    stop();
    start(); // new objects, same files: the paused run is still saved

    fake.replies = [answer('Done after the restart.')];
    const decided = await service.decide(
      threadId,
      pendingActions[0].id,
      'approve',
      admin,
    );
    expect(decided.action.status).toBe('done');
    expect(decided.followUp?.reply).toBe('Done after the restart.');
  });
});
