import {
  checkClientFilter,
  checkSql,
  SqlRejectedError,
  stripLiteralsAndComments,
} from './sql-guard';

const rejects = (sql: string, message: RegExp) =>
  expect(() => checkSql(sql)).toThrow(
    expect.objectContaining({
      constructor: SqlRejectedError,
      message: expect.stringMatching(message),
    }),
  );

describe('checkSql', () => {
  it('accepts a SELECT and drops a trailing semicolon', () => {
    expect(checkSql('  SELECT full_name FROM participants LIMIT 5; ')).toBe(
      'SELECT full_name FROM participants LIMIT 5',
    );
  });

  it('accepts joins, aliases and WITH clauses over allowed tables', () => {
    const sql = `WITH open AS (SELECT * FROM assignments WHERE status <> 'completed')
      SELECT p.full_name FROM open o JOIN participants p ON p.id = o.participant_id`;
    expect(checkSql(sql)).toBe(sql.trim());
  });

  it('accepts subqueries in FROM', () => {
    expect(() =>
      checkSql('SELECT n FROM (SELECT COUNT(*) AS n FROM scores) t'),
    ).not.toThrow();
  });

  it.each([
    ['DELETE FROM scores', /only select/i],
    ['UPDATE participants SET level = 1', /only select/i],
    ['PRAGMA table_info(scores)', /only select/i],
    ['SELECT 1; DROP TABLE scores', /one statement/i],
    ['SELECT * FROM scores; SELECT 1', /one statement/i],
    ['WITH x AS (SELECT 1) DELETE FROM scores', /DELETE/],
    ["SELECT load_extension('x')", /LOAD_EXTENSION/],
    ['', /empty/i],
  ])('rejects %p', (sql, message) => rejects(sql, message));

  it('rejects unknown tables and schema prefixes', () => {
    rejects('SELECT * FROM sqlite_master', /unknown table/i);
    rejects('SELECT * FROM documents', /unknown table/i);
    rejects('SELECT * FROM main.participants', /schema prefix/i);
    rejects('SELECT * FROM scores s JOIN temp.x ON 1', /schema prefix/i);
  });

  it('rejects recursive queries', () => {
    rejects(
      'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c) SELECT n FROM c',
      /recursive/i,
    );
  });

  it('ignores keywords inside strings and comments', () => {
    expect(() =>
      checkSql(
        "SELECT * FROM participants WHERE department = 'Drop; Delete' -- update\n/* insert */",
      ),
    ).not.toThrow();
  });
});

describe('stripLiteralsAndComments', () => {
  it('blanks strings (with escaped quotes), identifiers and comments', () => {
    expect(
      stripLiteralsAndComments(`SELECT 'it''s; x', "del" -- c\nFROM t /* d */`),
    ).toBe(`SELECT '', "q"  \nFROM t  `);
  });
});

describe('checkClientFilter', () => {
  const ok = (sql: string) =>
    expect(() => checkClientFilter(sql)).not.toThrow();
  const bad = (sql: string, message: RegExp) =>
    expect(() => checkClientFilter(sql)).toThrow(message);

  it('accepts every client table filtered by :clientKey', () => {
    ok('SELECT full_name FROM participants WHERE client_id = :clientKey');
    ok(
      `SELECT p.full_name FROM participants p
       JOIN assignments AS a ON a.participant_id = p.id
       WHERE p.client_id = :clientKey AND :clientKey = a.client_id`,
    );
    ok('SELECT name FROM clients WHERE id = :clientKey');
    ok('SELECT name FROM assessments');
    ok(
      `SELECT full_name FROM participants WHERE client_id = :clientKey
       AND id IN (SELECT participant_id FROM assignments WHERE client_id = :clientKey)`,
    );
  });

  it('rejects a client table without the filter', () => {
    bad(
      'SELECT full_name FROM participants',
      /participants\.client_id = :clientKey/,
    );
    bad(
      `SELECT p.full_name FROM participants p
       JOIN assignments a ON a.participant_id = p.id
       WHERE p.client_id = :clientKey`,
      /a\.client_id = :clientKey/,
    );
    bad(
      `SELECT * FROM participants WHERE client_id = :clientKey
       AND id IN (SELECT participant_id FROM assignments)`,
      /assignments/,
    );
    bad('SELECT name FROM clients', /clients\.id = :clientKey/);
  });

  it('rejects a hard-coded client id or other parameters', () => {
    bad("SELECT * FROM participants WHERE client_id = 'C-01'", /:clientKey/);
    bad('SELECT * FROM participants WHERE client_id = ?', /found \?/);
    bad(
      'SELECT * FROM participants WHERE client_id = :clientKey AND id = :id',
      /found :id/,
    );
  });

  it('does not count :clientKey inside a string', () => {
    bad(
      "SELECT * FROM participants WHERE full_name = 'client_id = :clientKey'",
      /participants\.client_id/,
    );
  });
});
