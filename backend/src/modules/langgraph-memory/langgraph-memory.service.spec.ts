import Anthropic from '@anthropic-ai/sdk';
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  ToolMessage,
} from '@langchain/core/messages';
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
import { lastTurns } from '../langgraph-assistant/assistant-graph';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import {
  LangGraphMemoryService,
  MAX_CONTEXT_TURNS,
} from './langgraph-memory.service';
import { ThreadStore } from './thread.store';

/** Fake model: replies from a shared list, records what it was sent. */
const fake = { replies: [] as AIMessage[], calls: [] as BaseMessage[][] };

class TestService extends LangGraphMemoryService {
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

describe('LangGraph Assistant with memory', () => {
  const dir = join(tmpdir(), `cjai-memory-${process.pid}-${Date.now()}`);
  const admin: ToolContext = { clientId: 'C-01', role: 'admin' };
  let db: DatabaseSync;
  let store: AssistantStore;
  let threads: ThreadStore;
  let checkpointer: SqliteSaver;
  let service: TestService;

  /** A service as after a (re)start: new objects, same database files. */
  const start = (n: number) => {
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
  const close = () => {
    store.onModuleDestroy();
    threads.onModuleDestroy();
    (checkpointer as unknown as { db: { close(): void } }).db.close();
  };

  let run = 0;
  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    fake.replies = [];
    fake.calls = [];
    start(++run);
  });
  afterEach(() => {
    close();
    db.close();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('starts a thread, and a follow-up sees the earlier tool results', async () => {
    fake.replies = [
      callTools({
        id: 'c1',
        name: 'list_participants',
        args: { name: 'Rowan' },
      }),
      answer('Rowan Feld is P-1002.'),
      answer('Their ID is P-1002, from the earlier lookup.'),
    ];

    const first = await service.chatInThread('Who is Rowan?', undefined, admin);
    expect(first.threadId).toMatch(/^TH-/);
    expect(first.toolCalls).toHaveLength(1);

    const second = await service.chatInThread(
      'What is their ID?',
      first.threadId,
      admin,
    );

    // The model was given the whole conversation, tool result included,
    // though only "What is their ID?" was sent.
    const sent = fake.calls.at(-1)!;
    expect(sent[0].getType()).toBe('system');
    expect(sent.slice(1).map((m) => m.getType())).toEqual([
      'human',
      'ai',
      'tool',
      'ai',
      'human',
    ]);
    const tool = sent.find((m): m is ToolMessage => m instanceof ToolMessage)!;
    expect(String(tool.content)).toContain('P-1002');
    // This reply lists only this message's work.
    expect(second).toMatchObject({
      threadId: first.threadId,
      turns: 1,
      toolCalls: [],
    });
  });

  it('does not save the system prompt in the thread', async () => {
    fake.replies = [answer('Hi')];
    const { threadId } = await service.chatInThread('hi', undefined, admin);
    const graphState = await checkpointer.getTuple({
      configurable: { thread_id: threadId },
    });
    const saved = (graphState?.checkpoint.channel_values.messages ??
      []) as BaseMessage[];
    expect(saved.map((m) => m.getType())).toEqual(['human', 'ai']);
  });

  it('starts the turn count again for every message', async () => {
    fake.replies = [
      callTools({ id: 'a', name: 'list_participants', args: { limit: 1 } }),
      answer('one'),
      callTools({ id: 'b', name: 'list_participants', args: { limit: 1 } }),
      answer('two'),
    ];
    const first = await service.chatInThread('q1', undefined, admin);
    const second = await service.chatInThread('q2', first.threadId, admin);
    expect([first.turns, second.turns]).toEqual([2, 2]);
    expect(second.toolCalls.map((c) => c.turn)).toEqual([1]);
  });

  it('sends Claude only the last turns of a long conversation', async () => {
    let threadId: string | undefined;
    for (let i = 0; i < MAX_CONTEXT_TURNS + 3; i++) {
      fake.replies = [answer(`a${i}`)];
      ({ threadId } = await service.chatInThread(`q${i}`, threadId, admin));
    }
    const humans = fake.calls.at(-1)!.filter((m) => m.getType() === 'human');
    expect(humans).toHaveLength(MAX_CONTEXT_TURNS);
    expect(humans.at(-1)!.content).toBe(`q${MAX_CONTEXT_TURNS + 2}`);
  });

  it('keeps threads private to their organisation and role', async () => {
    fake.replies = [answer('Hi')];
    const { threadId } = await service.chatInThread('hi', undefined, admin);

    for (const other of [
      { clientId: 'C-02', role: 'admin' as const },
      { clientId: 'C-01', role: 'viewer' as const },
    ]) {
      await expect(
        service.chatInThread('more', threadId, other),
      ).rejects.toThrow(`No conversation ${threadId}`);
      await expect(service.thread(threadId, other)).rejects.toThrow(
        'No conversation',
      );
    }
  });

  it('reloads a conversation, with the current state of its actions', async () => {
    const open = (
      db
        .prepare(
          "SELECT participant_id FROM assignments WHERE client_id = 'C-01' AND status = 'not_started' LIMIT 1",
        )
        .get() as { participant_id: string }
    ).participant_id;
    fake.replies = [
      callTools({
        id: 'c1',
        name: 'send_reminder',
        args: { participant_ids: [open] },
      }),
      answer('One reminder is waiting for your approval.'),
    ];
    const reply = await service.chatInThread('Remind them', undefined, admin);
    await service['assistant'].approve(reply.pendingActions[0].id, admin);

    const view = await service.thread(reply.threadId, admin);

    expect(view.title).toBe('Remind them');
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]).toMatchObject({
      question: 'Remind them',
      reply: 'One reminder is waiting for your approval.',
    });
    expect(view.entries[0].toolCalls.map((c) => [c.name, c.turn])).toEqual([
      ['send_reminder', 1],
    ]);
    expect(view.entries[0].pendingActions[0].status).toBe('done');
  });

  it('remembers a conversation after a restart', async () => {
    fake.replies = [answer('Noted: you like tables.')];
    const { threadId } = await service.chatInThread(
      'I like tables.',
      undefined,
      admin,
    );

    // "Restart": close everything and build new objects on the same files.
    const n = run;
    close();
    const files = { DATABASE_PATH: join(dir, `app-${n}.db`) };
    const config = {
      get: (k: keyof typeof files) => files[k],
    } as unknown as ConfigService;
    const source = { get: () => db } as unknown as AssessmentDbSource;
    store = new AssistantStore(config);
    threads = new ThreadStore(config);
    checkpointer = SqliteSaver.fromConnString(join(dir, `checkpoints-${n}.db`));
    service = new TestService(
      new AssistantService(
        {} as Anthropic,
        source,
        store,
        {} as SqlService,
        {} as AskService,
        config,
      ),
      source,
      config,
      store,
      threads,
      checkpointer,
    );

    fake.replies = [answer('Yes, as a table.')];
    await service.chatInThread('Remember what I like?', threadId, admin);

    const sent = fake.calls.at(-1)!.map((m) => String(m.content));
    expect(sent).toContain('I like tables.');
    expect(sent).toContain('Noted: you like tables.');
  });
});

describe('lastTurns', () => {
  const h = (t: string) => new HumanMessage(t);
  const a = (t: string) => new AIMessage(t);

  it('keeps everything when there is no limit or few turns', () => {
    const msgs = [h('1'), a('1'), h('2'), a('2')];
    expect(lastTurns(msgs)).toBe(msgs);
    expect(lastTurns(msgs, 5)).toBe(msgs);
  });

  it('cuts at a user message, keeping whole turns', () => {
    const msgs = [h('1'), a('1'), h('2'), a('2'), h('3'), a('3')];
    expect(lastTurns(msgs, 2).map((m) => m.content)).toEqual([
      '2',
      '2',
      '3',
      '3',
    ]);
  });
});
