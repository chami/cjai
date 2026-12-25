import Anthropic from '@anthropic-ai/sdk';
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from './assessment-db.source';
import { QueryRunner, QueryTimeoutError } from './query-runner';
import { runQuery, scopeToClient } from './scoped-db';
import { MAX_ATTEMPTS, SqlService } from './sql.service';

const toolUse = (name: string, input: object, id = 'tu_1') => ({
  content: [{ type: 'tool_use', id, name, input }],
  stop_reason: 'tool_use',
});
const submit = (sql: string, id?: string) =>
  toolUse('submit_query', { sql, explanation: 'What it returns.' }, id);

/**
 * Stands in for QueryRunner without a worker thread or a file: same
 * lock-down, on a fresh in-memory copy. query-runner.spec.ts tests the worker.
 */
const inMemoryRunner = {
  run: (sql: string, clientId: string, maxRows: number) => {
    const db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    try {
      scopeToClient(db, clientId);
      return Promise.resolve(runQuery(db, sql, clientId, maxRows));
    } catch (e) {
      return Promise.reject(e);
    } finally {
      db.close();
    }
  },
} as unknown as QueryRunner;

describe('SqlService', () => {
  let source: DatabaseSync;
  let create: jest.Mock;
  let service: SqlService;

  beforeAll(() => {
    source = new DatabaseSync(':memory:');
    seedAssessmentDatabase(source);
  });
  afterAll(() => source.close());

  beforeEach(() => {
    create = jest.fn();
    service = new SqlService(
      { messages: { create } } as unknown as Anthropic,
      { get: () => source } as unknown as AssessmentDbSource,
      inMemoryRunner,
      new ConfigService({}),
    );
  });

  it('runs the SQL Claude writes and returns the rows', async () => {
    create.mockResolvedValueOnce(
      submit(
        "SELECT full_name FROM participants WHERE id = 'P-1001' AND client_id = :clientKey;",
      ),
    );
    const r = await service.ask('Who is P-1001?', 'C-01');

    expect(r).toMatchObject({
      status: 'answered',
      sql: "SELECT full_name FROM participants WHERE id = 'P-1001' AND client_id = :clientKey",
      explanation: 'What it returns.',
      columns: ['full_name'],
      rows: [{ full_name: 'Avery Quinlan' }],
      rowCount: 1,
      truncated: false,
      attempts: 1,
    });
    const body = create.mock.calls[0][0];
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.system[0].text).toContain('CREATE TABLE participants');
    expect(body.messages).toEqual([
      { role: 'user', content: 'Who is P-1001?' },
    ]);
  });

  it("only sees the asking client's rows", async () => {
    create.mockResolvedValue(
      submit(
        "SELECT full_name FROM participants WHERE id = 'P-1001' AND client_id = :clientKey",
      ),
    );
    const r = await service.ask('Who is P-1001?', 'C-02'); // P-1001 is in C-01
    expect(r.status).toBe('answered');
    expect(r.rows).toEqual([]);
  });

  it('sends a rejected query back to Claude and uses the fix', async () => {
    create
      .mockResolvedValueOnce(submit('DELETE FROM scores', 'tu_1'))
      .mockResolvedValueOnce(
        submit(
          'SELECT COUNT(*) AS n FROM scores WHERE client_id = :clientKey',
          'tu_2',
        ),
      );
    const r = await service.ask('How many scores?', 'C-01');

    expect(r.status).toBe('answered');
    expect(r.attempts).toBe(2);
    const retry = create.mock.calls[1][0].messages;
    expect(retry).toHaveLength(3);
    expect(retry[2].content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'tu_1',
      is_error: true,
      content: expect.stringContaining('Only SELECT'),
    });
  });

  it('sends SQLite errors back too', async () => {
    create
      .mockResolvedValueOnce(
        submit('SELECT nope FROM participants WHERE client_id = :clientKey'),
      )
      .mockResolvedValueOnce(
        submit(
          'SELECT full_name FROM participants WHERE client_id = :clientKey',
        ),
      );
    const r = await service.ask('Names', 'C-03');
    expect(r.status).toBe('answered');
    expect(create.mock.calls[1][0].messages[2].content[0].content).toMatch(
      /no such column: nope/,
    );
  });

  it('sends a missing :clientKey filter back to Claude', async () => {
    create
      .mockResolvedValueOnce(submit('SELECT COUNT(*) AS n FROM participants'))
      .mockResolvedValueOnce(
        submit(
          'SELECT COUNT(*) AS n FROM participants WHERE client_id = :clientKey',
        ),
      );
    const r = await service.ask('How many people?', 'C-02');
    expect(r).toMatchObject({ status: 'answered', attempts: 2 });
    expect(r.rows).toEqual([{ n: 60 }]);
    expect(create.mock.calls[1][0].messages[2].content[0].content).toMatch(
      /participants\.client_id = :clientKey/,
    );
  });

  it('still only sees its own client if the filter is broken', async () => {
    create.mockResolvedValueOnce(
      submit(
        'SELECT COUNT(*) AS n FROM participants WHERE client_id = :clientKey OR 1 = 1',
      ),
    );
    const r = await service.ask('Everyone?', 'C-02');
    expect(r.rows).toEqual([{ n: 60 }]); // not all 172
  });

  it('sends a timed-out query back to Claude', async () => {
    const runner = {
      run: jest
        .fn()
        .mockRejectedValueOnce(new QueryTimeoutError(5000))
        .mockImplementation(inMemoryRunner.run.bind(inMemoryRunner)),
    } as unknown as QueryRunner;
    const svc = new SqlService(
      { messages: { create } } as unknown as Anthropic,
      { get: () => source } as unknown as AssessmentDbSource,
      runner,
      new ConfigService({}),
    );
    create
      .mockResolvedValueOnce(
        submit(
          'SELECT COUNT(*) AS n FROM scores a, scores b WHERE a.client_id = :clientKey AND b.client_id = :clientKey',
        ),
      )
      .mockResolvedValueOnce(
        submit('SELECT COUNT(*) AS n FROM scores WHERE client_id = :clientKey'),
      );
    const r = await svc.ask('How many scores?', 'C-01');
    expect(r).toMatchObject({ status: 'answered', attempts: 2 });
    expect(create.mock.calls[1][0].messages[2].content[0].content).toMatch(
      /took longer than 5 s and was stopped/,
    );
  });

  it('gives up after MAX_ATTEMPTS', async () => {
    create.mockResolvedValue(submit('DROP TABLE scores'));
    const r = await service.ask('Break it', 'C-01');
    expect(r).toMatchObject({
      status: 'failed',
      attempts: MAX_ATTEMPTS,
      sql: 'DROP TABLE scores',
      rows: [],
    });
    expect(r.reason).toMatch(/Only SELECT/);
    expect(create).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  });

  it('asks again when Claude replies without calling a tool', async () => {
    create
      .mockResolvedValueOnce({
        content: [{ type: 'text', text: 'Here is a query: ...' }],
        stop_reason: 'end_turn',
      })
      .mockResolvedValueOnce(
        submit('SELECT COUNT(*) AS n FROM clients WHERE id = :clientKey'),
      );
    const r = await service.ask('How many clients?', 'C-01');
    expect(r).toMatchObject({
      status: 'answered',
      rows: [{ n: 1 }],
      attempts: 2,
    });
    expect(create.mock.calls[1][0].messages[2]).toEqual({
      role: 'user',
      content: 'Answer by calling submit_query or cannot_answer.',
    });
  });

  it('passes on cannot_answer', async () => {
    create.mockResolvedValueOnce(
      toolUse('cannot_answer', { reason: 'Salaries are not stored.' }),
    );
    const r = await service.ask("What is Avery's salary?", 'C-01');
    expect(r).toMatchObject({
      status: 'cannot_answer',
      reason: 'Salaries are not stored.',
      attempts: 1,
    });
  });

  it('rejects an unknown client without calling Claude', async () => {
    await expect(service.ask('Anything', 'C-99')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('lists clients', () => {
    expect(service.clients().map((c) => c.id)).toEqual([
      'C-03',
      'C-02',
      'C-01',
    ]);
  });

  it('logs each query run as a tool call', async () => {
    const logs = new LlmLogStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    const logged = new SqlService(
      { messages: { create } } as unknown as Anthropic,
      { get: () => source } as unknown as AssessmentDbSource,
      inMemoryRunner,
      new ConfigService({}),
      logs,
    );
    create
      .mockResolvedValueOnce(submit('DELETE FROM scores', 'tu_1'))
      .mockResolvedValueOnce(
        submit('SELECT id FROM clients WHERE id = :clientKey', 'tu_2'),
      );
    await logged.ask('Which client?', 'C-01');

    const [ok, failed] = logs.list();
    expect(failed).toMatchObject({
      kind: 'tool',
      model: 'submit_query',
      status: 'error',
      messages: [
        { role: 'client', content: 'C-01' },
        { role: 'sql', content: 'DELETE FROM scores' },
      ],
    });
    expect(ok).toMatchObject({ kind: 'tool', status: 'ok' });
    expect(ok.response).toContain('"id": "C-01"');
    logs.onModuleDestroy();
  });
});
