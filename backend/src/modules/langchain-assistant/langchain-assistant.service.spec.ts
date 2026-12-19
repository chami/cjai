import Anthropic from '@anthropic-ai/sdk';
import {
  AIMessage,
  BaseMessage,
  SystemMessage,
  ToolMessage,
} from '@langchain/core/messages';
import { ConfigService } from '@nestjs/config';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantStore } from '../assistant/assistant.store';
import type { ToolContext } from '../assistant/tools';
import { AskService } from '../documents/ask.service';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from '../sql/assessment-db.source';
import { SqlService } from '../sql/sql.service';
import {
  LangChainAssistantService,
  MAX_TURNS,
  ToolCallingModel,
} from './langchain-assistant.service';
import { langChainTools } from './langchain-tools';

type Tools = ReturnType<typeof langChainTools>;

/** The service with a fake model: replies come from a list, calls are recorded. */
class TestService extends LangChainAssistantService {
  replies: AIMessage[] = [];
  /** The messages of each model call, copied at the time of the call. */
  calls: BaseMessage[][] = [];
  boundTools: string[] = [];

  protected bindModel(tools: Tools): ToolCallingModel {
    this.boundTools = tools.map((t) => t.name);
    return {
      invoke: (messages: BaseMessage[]) => {
        this.calls.push([...messages]);
        const next = this.replies.shift();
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

describe('LangChainAssistantService', () => {
  let db: DatabaseSync;
  let store: AssistantStore;
  let assistant: AssistantService;
  let logs: { record: jest.Mock };
  let service: TestService;
  const admin: ToolContext = { clientId: 'C-01', role: 'admin' };
  const viewer: ToolContext = { clientId: 'C-01', role: 'viewer' };
  const ask = (content: string, ctx: ToolContext = admin) =>
    service.chat([{ role: 'user', content }], ctx);
  const toolMessages = (call: number) =>
    service.calls[call].filter(
      (m): m is ToolMessage => m instanceof ToolMessage,
    );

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
      {} as Anthropic, // the hand-written loop is not used here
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

  it('answers straight away when no tool is needed, with the cached system prompt', async () => {
    service.replies = [answer('Hello!')];

    const reply = await ask('hi');

    expect(reply).toEqual({
      reply: 'Hello!',
      toolCalls: [],
      pendingActions: [],
      turns: 1,
      stopReason: 'end_turn',
    });
    const [system] = service.calls[0];
    expect(system).toBeInstanceOf(SystemMessage);
    const [block] = system.content as unknown as {
      text: string;
      cache_control: unknown;
    }[];
    expect(block.text).toContain('Lumen Freight');
    expect(block.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('binds only the tools the role may use', async () => {
    service.replies = [answer('ok')];
    await ask('hi', viewer);
    expect(service.boundTools).toEqual([
      'list_participants',
      'get_participant_scores',
      'query_data',
      'search_reports',
    ]);
    service.replies = [answer('ok')];
    await ask('hi', admin);
    expect(service.boundTools).toContain('send_reminder');
  });

  it('runs tool calls as LangChain tools and sends back ToolMessages', async () => {
    service.replies = [
      callTools(
        { id: 'call_a', name: 'list_participants', args: { limit: 2 } },
        { id: 'call_b', name: 'list_participants', args: { name: 'feld' } },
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
    // Second model call: the AIMessage with the calls, then one ToolMessage
    // per call, matched by tool_call_id.
    const results = toolMessages(1);
    expect(results.map((m) => m.tool_call_id)).toEqual(['call_a', 'call_b']);
    expect(results.every((m) => m.status !== 'error')).toBe(true);
    expect(JSON.parse(results[0].content as string)).toMatchObject({
      count: 2,
    });
    expect(logs.record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'tool', model: 'list_participants' }),
    );
  });

  it('turns invalid input into a clear error the model can fix', async () => {
    service.replies = [
      callTools({
        id: 'call_1',
        name: 'get_participant_scores',
        args: { participant_id: 'Rowan Feld' },
      }),
      answer('Let me look that up.'),
    ];

    const reply = await ask("Rowan's scores?");

    expect(reply.toolCalls[0]).toMatchObject({ isError: true, attempts: 0 });
    const [result] = toolMessages(1);
    expect(result.status).toBe('error');
    expect(result.content).toMatch(
      /invalid input for get_participant_scores.*does not match the format/,
    );
  });

  it('refuses a tool the role may not use, even if the model calls it', async () => {
    service.replies = [
      callTools({
        id: 'call_1',
        name: 'send_reminder',
        args: { participant_ids: ['P-1001'] },
      }),
      answer('Your role cannot send reminders.'),
    ];

    const reply = await ask('Remind P-1001', viewer);

    expect(reply.toolCalls[0].output).toMatch(
      /not allowed for the viewer role/,
    );
    expect(reply.pendingActions).toEqual([]);
  });

  it('reports an unknown tool', async () => {
    service.replies = [
      callTools({ id: 'call_1', name: 'delete_everything', args: {} }),
      answer('Sorry.'),
    ];
    const reply = await ask('x');
    expect(reply.toolCalls[0].output).toMatch(
      /unknown tool "delete_everything"/,
    );
  });

  it('prepares a reminder for approval, and the shared approval runs it', async () => {
    const open = (
      db
        .prepare(
          "SELECT participant_id FROM assignments WHERE client_id = 'C-01' AND status = 'not_started' LIMIT 1",
        )
        .get() as { participant_id: string }
    ).participant_id;
    service.replies = [
      callTools({
        id: 'call_1',
        name: 'send_reminder',
        args: { participant_ids: [open] },
      }),
      answer('One reminder is waiting for your approval.'),
    ];

    const reply = await ask('Remind them');

    const [action] = reply.pendingActions;
    expect(action).toMatchObject({ tool: 'send_reminder', status: 'pending' });
    expect(store.reminders('C-01')).toEqual([]);
    const done = await assistant.approve(action.id, admin);
    expect(done.status).toBe('done');
    expect(store.reminders('C-01').length).toBeGreaterThan(0);
  });

  it(`stops after ${MAX_TURNS} model calls`, async () => {
    service.replies = Array.from({ length: MAX_TURNS + 2 }, (_, i) =>
      callTools({
        id: `call_${i}`,
        name: 'list_participants',
        args: { limit: 1 },
      }),
    );
    const reply = await ask('loop');
    expect(service.calls).toHaveLength(MAX_TURNS);
    expect(reply.reply).toMatch(/stopped after too many steps/);
  });

  it('rejects an unknown organisation before calling the model', async () => {
    await expect(
      ask('hi', { clientId: 'C-99', role: 'admin' }),
    ).rejects.toThrow('Unknown client "C-99"');
    expect(service.calls).toEqual([]);
  });
});
