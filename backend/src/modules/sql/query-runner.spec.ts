import { mkdtempSync, rmSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { QueryTimeoutError, runInChildProcess } from './query-runner';

// The child process loads the TypeScript through ts-node: allow for start-up.
jest.setTimeout(30_000);

describe('runInChildProcess', () => {
  let dir: string;
  let dbPath: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cjai-query-'));
    dbPath = join(dir, 'assessments.db');
    const db = new DatabaseSync(dbPath);
    seedAssessmentDatabase(db);
    db.close();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const job = (sql: string, clientId = 'C-02') => ({
    dbPath,
    clientId,
    sql,
    maxRows: 100,
  });

  it('runs the query with :clientKey bound and returns the rows', async () => {
    const r = await runInChildProcess(
      job(
        'SELECT COUNT(*) AS n FROM participants WHERE client_id = :clientKey',
      ),
      10_000,
    );
    expect(r).toEqual({ columns: ['n'], rows: [{ n: 60 }], truncated: false });
  });

  it('keeps the per-client lock-down inside the query process', async () => {
    const r = await runInChildProcess(
      job('SELECT COUNT(*) AS n FROM participants'),
      10_000,
    );
    expect(r.rows).toEqual([{ n: 60 }]); // C-02 only, not all 172
    await expect(
      runInChildProcess(job('SELECT COUNT(*) FROM main.participants'), 10_000),
    ).rejects.toThrow(/not authorized|prohibited/);
    await expect(
      runInChildProcess(job('DELETE FROM main.scores'), 10_000),
    ).rejects.toThrow(/not authorized|prohibited/);
  });

  it('passes SQLite errors back', async () => {
    await expect(
      runInChildProcess(job('SELECT nope FROM participants'), 10_000),
    ).rejects.toThrow(/no such column: nope/);
  });

  it('stops a query that runs past the time limit', async () => {
    // About 1.6 billion row combinations: far longer than the limit.
    const slow = job(
      `SELECT COUNT(*) AS n FROM scores a, scores b, scores c, scores d
        WHERE a.client_id = :clientKey AND b.client_id = :clientKey
          AND c.client_id = :clientKey AND d.client_id = :clientKey`,
    );
    const t0 = Date.now();
    await expect(runInChildProcess(slow, 1_500)).rejects.toBeInstanceOf(
      QueryTimeoutError,
    );
    // Stopped at the limit, not when the query would have finished.
    expect(Date.now() - t0).toBeLessThan(8_000);
  });

  it('kills the stopped query so the database file is released', async () => {
    // Its own copy, so deleting it below proves the killed process let go of
    // it (on Windows an open connection locks the file).
    const copy = join(dir, 'copy.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    db.close();

    await expect(
      runInChildProcess(
        {
          ...job('SELECT COUNT(*) FROM scores a, scores b, scores c, scores d'),
          dbPath: copy,
        },
        1_000,
      ),
    ).rejects.toBeInstanceOf(QueryTimeoutError);
    await new Promise((r) => setTimeout(r, 300)); // let the OS close handles
    expect(() => rmSync(copy)).not.toThrow();
  });

  it('keeps the main process free while a query runs', async () => {
    const slow = runInChildProcess(
      job('SELECT COUNT(*) AS n FROM scores a, scores b, scores c, scores d'),
      1_500,
    ).catch((e: unknown) => e);
    // A timer in this process still fires while the query process is busy.
    const ticked = await new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(true), 50),
    );
    expect(ticked).toBe(true);
    expect(await slow).toBeInstanceOf(QueryTimeoutError);
  });
});
