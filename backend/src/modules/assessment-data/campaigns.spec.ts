import { DatabaseSync } from 'node:sqlite';
import { SEED_TODAY, seedAssessmentDatabase } from './seed';

/**
 * The campaign data has known causes planted in it (see campaigns.ts). These
 * tests pin them down, so the investigation agent always has something real
 * to find.
 */
describe('campaign seed data', () => {
  let db: DatabaseSync;
  const all = <T>(sql: string) => db.prepare(sql).all() as T[];
  const rate = (where: string) =>
    (
      db
        .prepare(
          `SELECT 100.0 * SUM(i.status = 'completed') / COUNT(*) AS pct
             FROM campaign_invitations i
             JOIN campaigns c ON c.id = i.campaign_id
             JOIN participants p ON p.id = i.participant_id
            WHERE ${where}`,
        )
        .get() as { pct: number }
    ).pct;

  beforeAll(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
  });
  afterAll(() => db.close());

  it('leaves the original data as it was', () => {
    const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    expect(n('SELECT COUNT(*) AS n FROM assignments')).toBe(79);
    expect(n('SELECT COUNT(*) AS n FROM scores')).toBe(328);
    // Campaign people are added, but have no assignments.
    expect(
      n(
        `SELECT COUNT(*) AS n FROM assignments a
           JOIN participants p ON p.id = a.participant_id
          WHERE p.id >= 'P-2000'`,
      ),
    ).toBe(0);
    expect(all('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('has four closed campaigns for C-01 and C-02, none for C-03', () => {
    const rows = all<{ client_id: string; n: number; open: number }>(
      `SELECT client_id, COUNT(*) AS n, SUM(closes_on >= '${SEED_TODAY}') AS open
         FROM campaigns GROUP BY client_id`,
    );
    expect(rows).toEqual([
      { client_id: 'C-01', n: 4, open: 0 },
      { client_id: 'C-02', n: 4, open: 0 },
    ]);
  });

  it('keeps invitation dates consistent with their status', () => {
    const wrong = all(
      `SELECT i.id FROM campaign_invitations i
         JOIN campaigns c ON c.id = i.campaign_id
        WHERE (i.status = 'completed') <> (i.completed_on IS NOT NULL)
           OR i.completed_on > c.closes_on
           OR i.started_on > COALESCE(i.completed_on, c.closes_on)
           OR i.client_id <> c.client_id`,
    );
    expect(wrong).toEqual([]);
  });

  it('shows the drop: C-01 Q4 well below Q1 to Q3; C-02 steady', () => {
    const before = rate(`c.client_id = 'C-01' AND c.name NOT LIKE 'Q4%'`);
    const q4 = rate(`c.client_id = 'C-01' AND c.name LIKE 'Q4%'`);
    expect(before).toBeGreaterThan(72);
    expect(q4).toBeLessThan(55);
    expect(rate(`c.client_id = 'C-02' AND c.name LIKE 'Q4%'`)).toBeGreaterThan(
      65,
    );
  });

  it('cause 1: Q4 closed after 14 days, cutting off the usual late finishers', () => {
    const windows = all<{ q4: number; days: number }>(
      `SELECT name LIKE 'Q4%' AS q4,
              julianday(closes_on) - julianday(launched_on) AS days
         FROM campaigns WHERE client_id = 'C-01' ORDER BY launched_on`,
    );
    expect(windows.map((w) => w.days)).toEqual([28, 28, 28, 14]);
    const late = all<{ q4: number; pct: number }>(
      `SELECT c.name LIKE 'Q4%' AS q4,
              100.0 * SUM(julianday(i.completed_on) - julianday(i.invited_on) > 14)
                / COUNT(*) AS pct
         FROM campaign_invitations i JOIN campaigns c ON c.id = i.campaign_id
        WHERE c.client_id = 'C-01' AND i.status = 'completed'
        GROUP BY 1 ORDER BY 1`,
    );
    expect(late[0].pct).toBeGreaterThan(20); // Q1 to Q3
    expect(late[1].pct).toBe(0); // Q4
  });

  it('cause 2: Q4 reminders from a new sender bounced for Operations', () => {
    const rows = all<{ q4: number; ops: number; pct: number }>(
      `SELECT c.name LIKE 'Q4%' AS q4, p.department = 'Operations' AS ops,
              100.0 * SUM(r.delivery = 'bounced') / COUNT(*) AS pct
         FROM campaign_reminders r
         JOIN campaign_invitations i ON i.id = r.invitation_id
         JOIN campaigns c ON c.id = i.campaign_id
         JOIN participants p ON p.id = i.participant_id
        WHERE c.client_id = 'C-01'
        GROUP BY 1, 2`,
    );
    const pct = (q4: number, ops: number) =>
      rows.find((r) => r.q4 === q4 && r.ops === ops)!.pct;
    expect(pct(1, 1)).toBeGreaterThan(85); // Q4, Operations
    expect(pct(1, 0)).toBeLessThan(5); // Q4, everyone else
    expect(pct(0, 1)).toBeLessThan(5); // earlier, Operations
    const senders = all<{ reminder_sender: string }>(
      `SELECT DISTINCT reminder_sender FROM campaigns WHERE client_id = 'C-01'`,
    );
    expect(senders).toHaveLength(2);

    // Operations fell much further than the rest.
    const opsDrop =
      rate(
        `c.client_id = 'C-01' AND c.name NOT LIKE 'Q4%' AND p.department = 'Operations'`,
      ) -
      rate(
        `c.client_id = 'C-01' AND c.name LIKE 'Q4%' AND p.department = 'Operations'`,
      );
    const restDrop =
      rate(
        `c.client_id = 'C-01' AND c.name NOT LIKE 'Q4%' AND p.department <> 'Operations'`,
      ) -
      rate(
        `c.client_id = 'C-01' AND c.name LIKE 'Q4%' AND p.department <> 'Operations'`,
      );
    expect(opsDrop).toBeGreaterThan(restDrop + 20);
  });

  it('red herring: Sales is low in Q4, but was low before too', () => {
    const salesBefore = rate(
      `c.client_id = 'C-01' AND c.name NOT LIKE 'Q4%' AND p.department = 'Sales'`,
    );
    const othersBefore = rate(
      `c.client_id = 'C-01' AND c.name NOT LIKE 'Q4%' AND p.department NOT IN ('Sales')`,
    );
    expect(othersBefore - salesBefore).toBeGreaterThan(15);
  });
});
