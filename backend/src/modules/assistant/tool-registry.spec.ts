import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import type { ActionSink } from './assistant.store';
import { validate } from './json-schema';
import {
  isTemporary,
  MAX_RESULT_CHARS,
  ToolRegistry,
  toResultText,
  toToolResult,
} from './tool-registry';
import {
  AssistantTool,
  buildAssistantTools,
  ReadTool,
  ToolInputError,
  WriteTool,
} from './tools';

/** A minimal tool for testing the registry on its own. */
const fakeTool = (
  name: string,
  run: ReadTool['run'],
  extra: Partial<ReadTool> = {},
): ReadTool => ({
  effect: 'read',
  roles: ['viewer', 'admin'],
  ...extra,
  definition: {
    name,
    description: `Test tool ${name}`,
    input_schema: { type: 'object', properties: {} },
  },
  run,
});

const ctx = { clientId: 'C-01', role: 'admin' as const };
const call = (name: string, input: unknown = {}) => ({
  id: 'toolu_1',
  name,
  input,
});

describe('ToolRegistry', () => {
  it('lists definitions in registration order', () => {
    const reg = new ToolRegistry().register(
      fakeTool('b', async () => 1),
      fakeTool('a', async () => 2),
    );
    expect(reg.definitions(ctx).map((d) => d.name)).toEqual(['b', 'a']);
  });

  it('refuses two tools with the same name', () => {
    const reg = new ToolRegistry().register(fakeTool('a', async () => 1));
    expect(() => reg.register(fakeTool('a', async () => 2))).toThrow(
      'registered twice',
    );
  });

  it('runs the named tool with the input and the context', async () => {
    const run = jest.fn().mockResolvedValue({ ok: true });
    const reg = new ToolRegistry().register(fakeTool('a', run));

    const r = await reg.execute(call('a', { x: 1 }), ctx);

    expect(run).toHaveBeenCalledWith({ x: 1 }, ctx);
    expect(r).toMatchObject({
      toolUseId: 'toolu_1',
      name: 'a',
      output: '{"ok":true}',
      isError: false,
    });
  });

  it('answers an unknown tool with an error listing the real ones', async () => {
    const reg = new ToolRegistry().register(fakeTool('a', async () => 1));
    const r = await reg.execute(call('nope'), ctx);
    expect(r.isError).toBe(true);
    expect(r.output).toBe('Error: unknown tool "nope". Available tools: a.');
  });

  it('passes a ToolInputError message on to Claude', async () => {
    const reg = new ToolRegistry().register(
      fakeTool('a', async () => {
        throw new ToolInputError('No department "X". Departments here: Y.');
      }),
    );
    const r = await reg.execute(call('a'), ctx);
    expect(r).toMatchObject({
      isError: true,
      output: 'Error: No department "X". Departments here: Y.',
    });
  });

  it('turns any other failure into an error result instead of throwing', async () => {
    const reg = new ToolRegistry().register(
      fakeTool('a', async () => {
        throw new Error('database is locked');
      }),
    );
    const r = await reg.execute(call('a'), ctx);
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/the tool failed \(database is locked\)/);
    expect(r.output).toMatch(/Do not retry/);
  });

  it('treats a missing input as an empty object', async () => {
    const run = jest.fn().mockResolvedValue('ok');
    const reg = new ToolRegistry().register(fakeTool('a', run));
    await reg.execute(call('a', undefined), ctx);
    expect(run).toHaveBeenCalledWith({}, ctx);
  });

  it('runs the real assessment tools by name', async () => {
    const db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    const reg = new ToolRegistry().register(
      ...buildAssistantTools({
        db: () => db,
        askData: jest.fn(),
        searchReports: jest.fn(),
        queueReminders: jest.fn(),
        today: () => '2026-12-14',
      }),
    );
    expect(reg.names()).toEqual([
      'list_participants',
      'get_participant_scores',
      'query_data',
      'search_reports',
      'send_reminder',
    ]);

    const r = await reg.execute(
      call('list_participants', { status: 'completed', limit: 3 }),
      ctx,
    );
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.output)).toMatchObject({ count: 3, truncated: true });
    db.close();
  });
});

describe('ToolRegistry input validation', () => {
  const strictTool = (run: ReadTool['run']): ReadTool => ({
    effect: 'read',
    roles: ['viewer', 'admin'],
    definition: {
      name: 'pick',
      description: 'Test tool with rules',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', pattern: '^P-\\d{4}$' },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          status: { type: 'string', enum: ['open', 'done'] },
        },
      },
    },
    run,
  });

  it('does not run the tool when the input is invalid, and lists every problem', async () => {
    const run = jest.fn();
    const reg = new ToolRegistry().register(strictTool(run));

    const r = await reg.execute(
      call('pick', {
        id: 'Rowan',
        limit: 500,
        status: 'closed',
        client_id: 'C-02',
      }),
      ctx,
    );

    expect(run).not.toHaveBeenCalled();
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/^Error: invalid input for pick\./);
    expect(r.output).toContain('id: "Rowan" does not match the format');
    expect(r.output).toContain('limit: must be at most 100');
    expect(r.output).toContain('status: must be one of open, done');
    expect(r.output).toContain('client_id: is not a known field');
    expect(r.output).toMatch(/Nothing was run; fix the input/);
  });

  it('reports a missing required field', async () => {
    const reg = new ToolRegistry().register(strictTool(jest.fn()));
    const r = await reg.execute(call('pick', {}), ctx);
    expect(r.output).toContain('id: is required');
  });

  it('runs the tool when the input is valid', async () => {
    const run = jest.fn().mockResolvedValue('ok');
    const reg = new ToolRegistry().register(strictTool(run));
    const r = await reg.execute(call('pick', { id: 'P-1001', limit: 5 }), ctx);
    expect(r.isError).toBe(false);
    expect(run).toHaveBeenCalledWith({ id: 'P-1001', limit: 5 }, ctx);
  });

  it('sends Claude strict definitions without the rules strict mode does not accept', () => {
    const [def] = new ToolRegistry()
      .register(strictTool(jest.fn()))
      .definitions(ctx);
    expect(def.strict).toBe(true);
    expect(def.input_schema).toEqual({
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string' },
        limit: { type: 'integer' },
        status: { type: 'string', enum: ['open', 'done'] },
      },
    });
  });

  it('gives every real tool a schema that rejects unknown fields', () => {
    const tools = buildAssistantTools({
      db: jest.fn(),
      askData: jest.fn(),
      searchReports: jest.fn(),
      queueReminders: jest.fn(),
      today: () => '2026-12-14',
    });
    for (const t of tools) {
      expect(t.definition.input_schema.additionalProperties).toBe(false);
      expect(
        validate(t.definition.input_schema, { client_id: 'C-02' }),
      ).toContain('client_id: is not a known field');
    }
  });
});

describe('ToolRegistry roles', () => {
  const viewer = { clientId: 'C-01', role: 'viewer' as const };
  const reg = () =>
    new ToolRegistry().register(
      fakeTool('read', async () => 'data'),
      fakeTool('remind', async () => 'sent', { roles: ['admin'] }),
    );

  it("shows Claude only the tools the user's role may use", () => {
    expect(
      reg()
        .definitions(viewer)
        .map((d) => d.name),
    ).toEqual(['read']);
    expect(
      reg()
        .definitions(ctx)
        .map((d) => d.name),
    ).toEqual(['read', 'remind']);
  });

  it('refuses a call the role does not allow, without running it', async () => {
    const run = jest.fn();
    const r = await new ToolRegistry()
      .register(fakeTool('remind', run, { roles: ['admin'] }))
      .execute(call('remind'), viewer);

    expect(run).not.toHaveBeenCalled();
    expect(r).toMatchObject({ isError: true, attempts: 0 });
    expect(r.output).toBe(
      'Error: remind is not allowed for the viewer role. Nothing was run. Tell the user their role cannot do this.',
    );
  });

  it('runs it for a role that is allowed', async () => {
    const r = await reg().execute(call('remind'), ctx);
    expect(r).toMatchObject({ isError: false, output: 'sent' });
  });

  it('lists only allowed tools when Claude names an unknown one', async () => {
    const r = await reg().execute(call('nope'), viewer);
    expect(r.output).toBe('Error: unknown tool "nope". Available tools: read.');
  });
});

describe('ToolRegistry time limits and retries', () => {
  // retryDelayMs 0: no real waiting in tests.
  const registry = (...tools: AssistantTool[]) =>
    new ToolRegistry({ retryDelayMs: 0 }).register(...tools);
  const never = () => new Promise<never>(() => {});

  it('stops waiting for a slow tool and tells Claude to narrow the request', async () => {
    const reg = registry(fakeTool('slow', never, { timeoutMs: 20 }));
    const r = await reg.execute(call('slow'), ctx);
    expect(r.isError).toBe(true);
    expect(r.attempts).toBe(1); // a timeout is not retried
    expect(r.output).toBe(
      'Error: slow took longer than 0.02 s and was stopped. Try a narrower request (fewer rows, a more specific question), or tell the user it is slow right now.',
    );
  });

  it('retries a read tool after a temporary failure', async () => {
    const run = jest
      .fn()
      .mockRejectedValueOnce(new BadGatewayException('Claude request failed'))
      .mockResolvedValueOnce({ ok: true });
    const reg = registry(fakeTool('read', run, { retries: 2 }));

    const r = await reg.execute(call('read'), ctx);

    expect(r).toMatchObject({
      isError: false,
      output: '{"ok":true}',
      attempts: 2,
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('gives up after the allowed retries and says how many tries it took', async () => {
    const run = jest.fn().mockRejectedValue(new BadGatewayException('down'));
    const reg = registry(fakeTool('read', run, { retries: 2 }));

    const r = await reg.execute(call('read'), ctx);

    expect(run).toHaveBeenCalledTimes(3);
    expect(r.attempts).toBe(3);
    expect(r.output).toBe(
      'Error: the tool failed after 3 tries (down). Do not retry the same call; tell the user it is unavailable.',
    );
  });

  it('does not retry errors a retry cannot fix', async () => {
    for (const error of [
      new ToolInputError('No department "X".'),
      new ServiceUnavailableException('Claude is not configured'),
      new Error('bug'),
    ]) {
      const run = jest.fn().mockRejectedValue(error);
      const reg = registry(fakeTool('read', run, { retries: 3 }));
      await reg.execute(call('read'), ctx);
      expect(run).toHaveBeenCalledTimes(1);
    }
  });

  it('counts 0 attempts when the input was rejected', async () => {
    const run = jest.fn();
    const reg = registry(fakeTool('a', run));
    const r = await reg.execute(call('a', 'not an object'), ctx);
    expect(r.attempts).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('ToolRegistry write tools', () => {
  const fakeWrite = (extra: Partial<WriteTool> = {}): WriteTool => ({
    effect: 'write',
    roles: ['admin'],
    definition: {
      name: 'remind',
      description: 'Test write tool',
      input_schema: { type: 'object', properties: {} },
    },
    prepare: jest.fn().mockResolvedValue({
      summary: 'Send 2 reminders',
      plan: { ids: ['P-1001', 'P-1002'] },
    }),
    commit: jest.fn(),
    ...extra,
  });
  const sink = () => ({
    create: jest.fn((): ReturnType<ActionSink['create']> => ({
      id: 'ACT-1',
      tool: 'remind',
      summary: 'Send 2 reminders',
      status: 'pending',
      createdAt: '2026-12-18T00:00:00Z',
    })),
  });

  it('only prepares: stores the plan as a pending action and never commits', async () => {
    const tool = fakeWrite();
    const actions = sink();
    const reg = new ToolRegistry({ actions }).register(tool);

    const r = await reg.execute(call('remind', {}), ctx);

    expect(tool.prepare).toHaveBeenCalledWith({}, ctx);
    expect(tool.commit).not.toHaveBeenCalled();
    expect(actions.create).toHaveBeenCalledWith({
      clientId: 'C-01',
      tool: 'remind',
      input: {},
      summary: 'Send 2 reminders',
      plan: { ids: ['P-1001', 'P-1002'] },
      requestedBy: 'admin',
    });
    expect(r).toMatchObject({ isError: false, attempts: 1 });
    expect(r.pendingAction).toMatchObject({ id: 'ACT-1', status: 'pending' });
    expect(JSON.parse(r.output)).toMatchObject({
      status: 'awaiting_approval',
      action_id: 'ACT-1',
      summary: 'Send 2 reminders',
    });
  });

  it('stores nothing when prepare finds a problem', async () => {
    const actions = sink();
    const reg = new ToolRegistry({ actions }).register(
      fakeWrite({
        prepare: jest
          .fn()
          .mockRejectedValue(new ToolInputError('Nothing open.')),
      }),
    );
    const r = await reg.execute(call('remind'), ctx);
    expect(r).toMatchObject({ isError: true, output: 'Error: Nothing open.' });
    expect(actions.create).not.toHaveBeenCalled();
  });

  it('never retries a write, even after a temporary failure', async () => {
    const prepare = jest
      .fn()
      .mockRejectedValue(new BadGatewayException('down'));
    const reg = new ToolRegistry({ actions: sink(), retryDelayMs: 0 }).register(
      fakeWrite({ prepare }),
    );
    const r = await reg.execute(call('remind'), ctx);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(r.attempts).toBe(1);
  });

  it('says nothing was done when preparing is too slow', async () => {
    const reg = new ToolRegistry({ actions: sink() }).register(
      fakeWrite({ prepare: () => new Promise(() => {}), timeoutMs: 20 }),
    );
    const r = await reg.execute(call('remind'), ctx);
    expect(r.output).toBe(
      'Error: remind took longer than 0.02 s and was stopped while preparing. Nothing was done. Tell the user it is slow right now.',
    );
  });

  it('cannot be used without an approval store', async () => {
    const tool = fakeWrite();
    const r = await new ToolRegistry()
      .register(tool)
      .execute(call('remind'), ctx);
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/cannot be used here \(no approval store\)/);
    expect(tool.prepare).not.toHaveBeenCalled();
  });
});

describe('isTemporary', () => {
  it('is true for rate limits, upstream failures and dropped connections', () => {
    expect(isTemporary(new BadGatewayException())).toBe(true);
    expect(isTemporary({ status: 429 })).toBe(true);
    expect(isTemporary({ status: 500 })).toBe(true);
    expect(isTemporary({ code: 'ECONNRESET' })).toBe(true);
  });

  it('is false for everything else', () => {
    expect(isTemporary(new ServiceUnavailableException())).toBe(false);
    expect(isTemporary({ status: 400 })).toBe(false);
    expect(isTemporary(new Error('x'))).toBe(false);
    expect(isTemporary(null)).toBe(false);
  });
});

describe('toResultText', () => {
  it('keeps strings and turns everything else into JSON', () => {
    expect(toResultText('hi')).toBe('hi');
    expect(toResultText({ a: 1 })).toBe('{"a":1}');
    expect(toResultText(undefined)).toBe('null');
  });

  it('cuts long results and says so', () => {
    const text = toResultText('x'.repeat(MAX_RESULT_CHARS + 50));
    expect(text.startsWith('x'.repeat(MAX_RESULT_CHARS))).toBe(true);
    expect(text).toMatch(/cut at 8000 characters/);
  });
});

describe('toToolResult', () => {
  it('builds the block Claude expects', () => {
    expect(
      toToolResult({
        toolUseId: 'toolu_9',
        name: 'a',
        input: {},
        output: 'Error: x',
        isError: true,
        durationMs: 1,
        attempts: 1,
      }),
    ).toEqual({
      type: 'tool_result',
      tool_use_id: 'toolu_9',
      content: 'Error: x',
      is_error: true,
    });
  });
});
