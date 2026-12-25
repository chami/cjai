import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import { runQuery, scopeToClient } from './scoped-db';

describe('scopeToClient', () => {
  let db: DatabaseSync;
  // The real tables, seen without the views (a second connection).
  let raw: DatabaseSync;

  beforeAll(() => {
    raw = new DatabaseSync(':memory:');
    seedAssessmentDatabase(raw);
  });
  afterAll(() => raw.close());

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    scopeToClient(db, 'C-02');
  });
  afterEach(() => db.close());

  const one = (sql: string) =>
    runQuery(db, sql, 'C-02', 1000).rows[0] as Record<string, unknown>;
  const rawCount = (sql: string) =>
    (raw.prepare(sql).get('C-02') as { n: number }).n;

  it('binds :clientKey to the client id', () => {
    expect(
      one('SELECT COUNT(*) AS n FROM participants WHERE client_id = :clientKey')
        .n,
    ).toBe(
      rawCount('SELECT COUNT(*) AS n FROM participants WHERE client_id = ?'),
    );
  });

  it('keeps other clients out even when the SQL forgets or breaks the filter', () => {
    for (const table of ['participants', 'assignments', 'scores']) {
      const expected = rawCount(
        `SELECT COUNT(*) AS n FROM ${table} WHERE client_id = ?`,
      );
      expect(one(`SELECT COUNT(*) AS n FROM ${table}`).n).toBe(expected);
      expect(
        one(
          `SELECT COUNT(*) AS n FROM ${table} WHERE client_id = :clientKey OR 1 = 1`,
        ).n,
      ).toBe(expected);
    }
    expect(
      one("SELECT COUNT(*) AS n FROM participants WHERE client_id = 'C-01'").n,
    ).toBe(0);
    expect(runQuery(db, 'SELECT id FROM clients', 'C-02', 10).rows).toEqual([
      { id: 'C-02' },
    ]);
  });

  it('leaves the shared catalogue readable', () => {
    expect(one('SELECT COUNT(*) AS n FROM assessments').n).toBe(3);
    expect(one('SELECT COUNT(*) AS n FROM competencies').n).toBe(17);
  });

  it('refuses reading the real tables past the views', () => {
    for (const sql of [
      'SELECT COUNT(*) FROM main.participants',
      'SELECT full_name FROM main.participants',
      'SELECT (SELECT COUNT(*) FROM main.scores) AS n',
      'WITH x AS (SELECT * FROM main.assignments) SELECT COUNT(*) FROM x',
    ]) {
      expect(() => runQuery(db, sql, 'C-02', 10)).toThrow(
        /not authorized|prohibited/,
      );
    }
  });

  it('refuses tables that are not part of Ask Data, such as campaigns', () => {
    for (const sql of [
      'SELECT COUNT(*) FROM campaigns',
      'SELECT * FROM main.campaign_invitations',
      'SELECT (SELECT COUNT(*) FROM campaign_reminders) AS n',
    ]) {
      expect(() => runQuery(db, sql, 'C-02', 10)).toThrow(
        /not authorized|prohibited/,
      );
    }
  });

  it('refuses writes, PRAGMA, ATTACH and schema reads', () => {
    for (const sql of [
      'DELETE FROM main.scores',
      "UPDATE main.participants SET full_name = 'x'",
      'CREATE TABLE t (a)',
      'PRAGMA table_info(scores)',
      "ATTACH 'other.db' AS other",
      'SELECT name FROM sqlite_master',
    ]) {
      expect(() => runQuery(db, sql, 'C-02', 10)).toThrow(
        /not authorized|prohibited/,
      );
    }
  });

  it('returns columns and stops at the row limit', () => {
    const r = runQuery(db, 'SELECT id, full_name FROM participants', 'C-02', 3);
    expect(r.columns).toEqual(['id', 'full_name']);
    expect(r.rows).toHaveLength(3);
    expect(r.truncated).toBe(true);

    const all = runQuery(db, 'SELECT id FROM assessments', 'C-02', 10);
    expect(all.truncated).toBe(false);
    expect(all.rows).toHaveLength(3);
  });
});
