import Anthropic from '@anthropic-ai/sdk';
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  ToolMessage,
} from '@langchain/core/messages';
import { ConfigService } from '@nestjs/config';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantStore } from '../assistant/assistant.store';
import type { ToolContext } from '../assistant/tools';
import { AskService } from '../documents/ask.service';
import { ToolCallingModel } from '../langchain-assistant/langchain-assistant.service';
import { langChainTools } from '../langchain-assistant/langchain-tools';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import { buildAssistantGraph, MAX_TURNS } from './assistant-graph';
import { LangGraphAssistantService } from './langgraph-assistant.service';

/** A model that answers from a list and records what it was sent. */
function fakeModel(replies: AIMessage[], calls: BaseMessage[][]) {
  return {
    invoke: (messages: BaseMessage[]) => {
      calls.push([...messages]);
      const next = replies.shift();
      if (!next) throw new Error('no more fake replies');
      return Promise.resolve(next);
    },
  } as unknown as ToolCallingModel;
}

class TestService extends LangGraphAssistantService {
  replies: AIMessage[] = [];
  calls: BaseMessage[][] = [];
  boundTools: string[] = [];

  protected bindModel(tools: ReturnType<typeof langChainTools>) {
    this.boundTools = tools.map((t) => t.name);
    return fakeModel(this.replies, this.calls);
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

describe('LangGraph Assistant', () => {
  let db: DatabaseSync;
  let store: AssistantStore;
  let assistant: AssistantService;
  let logs: { record: jest.Mock };
  let service: TestService;
  const admin: ToolContext = { clientId: 'C-01', role: 'admin' };
  const viewer: ToolContext = { clientId: 'C-01', role: 'viewer' };
  const ask = (content: string, ctx: ToolContext = admin) =>
    service.chat([{ role: 'user', content }], ctx);

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    const config = { get: () => undefined } as unknown as ConfigService;
    const source = { get: () => db } as unknown as AssessmentDbSource;
    store = new AssistantStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    logs = { record: jest.fn() };
    assistant = new AssistantService(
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
      logs as unknown as LlmLogStore,
    );
  });
  afterEach(() => {
    db.close();
    store.onModuleDestroy();
  });

  describe('the graph', () => {
    it('goes START → agent → END when the model answers straight away', async () => {
      const calls: BaseMessage[][] = [];
      const graph = buildAssistantGraph({
        model: fakeModel([answer('Hi')], calls),
        tools: new Map(),
        registry: assistant.registry,
        ctx: admin,
      });

      const final = await graph.invoke({ messages: [new HumanMessage('hi')] });

      expect(final.turns).toBe(1);
      expect(final.records).toEqual([]);
      expect(final.messages.map((m) => m.getType())).toEqual(['human', 'ai']);
    });

    it('loops agent → tools → agent, appending messages and records to the state', async () => {
      const calls: BaseMessage[][] = [];
      const tools = langChainTools(assistant.registry, admin);
      const graph = buildAssistantGraph({
        model: fakeModel(
          [
            callTools({
              id: 'c1',
              name: 'list_participants',
              args: { limit: 1 },
            }),
            answer('ok'),
          ],
          calls,
        ),
        tools: new Map(tools.map((t) => [t.name, t])),
        registry: assistant.registry,
        ctx: admin,
      });

      const final = await graph.invoke({
        messages: [new HumanMessage('who?')],
      });

      expect(final.turns).toBe(2);
      expect(final.messages.map((m) => m.getType())).toEqual([
        'human',
        'ai',
        'tool',
        'ai',
      ]);
      expect(final.records).toHaveLength(1);
      expect(final.records[0]).toMatchObject({
        name: 'list_participants',
        turn: 1,
      });
    });

    it('has two nodes and the loop between them', async () => {
      const mermaid = await service.diagram();
      expect(mermaid).toContain('agent');
      expect(mermaid).toContain('tools');
      expect(mermaid).toMatch(/__start__/);
      expect(mermaid).toMatch(/__end__/);
    });
  });

  it('answers straight away when no tool is needed', async () => {
    service.replies = [answer('Hello!')];
    expect(await ask('hi')).toEqual({
      reply: 'Hello!',
      toolCalls: [],
      pendingActions: [],
      turns: 1,
      stopReason: 'end_turn',
    });
  });

  it('runs parallel tool calls in one tools step, then answers', async () => {
    service.replies = [
      callTools(
        { id: 'a', name: 'list_participants', args: { limit: 2 } },
        { id: 'b', name: 'list_participants', args: { name: 'feld' } },
      ),
      answer('Done.'),
    ];

    const reply = await ask('Who?');

    expect(reply.reply).toBe('Done.');
    expect(reply.turns).toBe(2);
    expect(reply.toolCalls.map((c) => [c.name, c.isError, c.turn])).toEqual([
      ['list_participants', false, 1],
      ['list_participants', false, 1],
    ]);
    const sent = service.calls[1].filter(
      (m): m is ToolMessage => m instanceof ToolMessage,
    );
    expect(sent.map((m) => m.tool_call_id)).toEqual(['a', 'b']);
    expect(logs.record).toHaveBeenCalledTimes(2); // each tool call logged
  });

  it('keeps the safety layers: viewers get read tools only and are refused send_reminder', async () => {
    service.replies = [
      callTools({
        id: 'c',
        name: 'send_reminder',
        args: { participant_ids: ['P-1001'] },
      }),
      answer('Your role cannot send reminders.'),
    ];

    const reply = await ask('Remind P-1001', viewer);

    expect(service.boundTools).not.toContain('send_reminder');
    expect(reply.toolCalls[0].output).toMatch(
      /not allowed for the viewer role/,
    );
    expect(reply.pendingActions).toEqual([]);
  });

  it('prepares a reminder for approval', async () => {
    const open = (
      db
        .prepare(
          "SELECT participant_id FROM assignments WHERE client_id = 'C-01' AND status = 'not_started' LIMIT 1",
        )
        .get() as { participant_id: string }
    ).participant_id;
    service.replies = [
      callTools({
        id: 'c',
        name: 'send_reminder',
        args: { participant_ids: [open] },
      }),
      answer('Waiting for your approval.'),
    ];

    const reply = await ask('Remind them');

    expect(reply.pendingActions).toHaveLength(1);
    expect(reply.pendingActions[0].status).toBe('pending');
    expect(store.reminders('C-01')).toEqual([]);
  });

  it(`stops after ${MAX_TURNS} model calls`, async () => {
    service.replies = Array.from({ length: MAX_TURNS + 2 }, (_, i) =>
      callTools({ id: `c${i}`, name: 'list_participants', args: { limit: 1 } }),
    );

    const reply = await ask('loop');

    expect(service.calls).toHaveLength(MAX_TURNS);
    expect(reply.turns).toBe(MAX_TURNS);
    expect(reply.reply).toMatch(/stopped after too many steps/);
  });

  it('rejects an unknown organisation before running the graph', async () => {
    await expect(
      ask('hi', { clientId: 'C-99', role: 'admin' }),
    ).rejects.toThrow('Unknown client "C-99"');
    expect(service.calls).toEqual([]);
  });
});
