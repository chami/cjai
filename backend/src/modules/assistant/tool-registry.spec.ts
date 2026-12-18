import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { validate } from './json-schema';
import {
  MAX_RESULT_CHARS,
  ToolRegistry,
  toResultText,
  toToolResult,
} from './tool-registry';
import { AssistantTool, buildAssistantTools, ToolInputError } from './tools';

/** A minimal tool for testing the registry on its own. */
const fakeTool = (name: string, run: AssistantTool['run']): AssistantTool => ({
  definition: {
    name,
    description: `Test tool ${name}`,
    input_schema: { type: 'object', properties: {} },
  },
  run,
});

const ctx = { clientId: 'C-01' };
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
    expect(reg.definitions().map((d) => d.name)).toEqual(['b', 'a']);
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
  const strictTool = (run: AssistantTool['run']): AssistantTool => ({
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
      .definitions();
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
    });
    for (const t of tools) {
      expect(t.definition.input_schema.additionalProperties).toBe(false);
      expect(
        validate(t.definition.input_schema, { client_id: 'C-02' }),
      ).toContain('client_id: is not a known field');
    }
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
      }),
    ).toEqual({
      type: 'tool_result',
      tool_use_id: 'toolu_9',
      content: 'Error: x',
      is_error: true,
    });
  });
});
