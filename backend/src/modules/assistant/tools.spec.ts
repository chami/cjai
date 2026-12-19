import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import type { SqlAnswer } from '../sql/dto/sql.dto';
import {
  buildAssistantTools,
  CURRENT_CAMPAIGN_START,
  QueuedReminder,
  ReadTool,
  ToolDeps,
  ToolInputError,
  WriteTool,
} from './tools';

describe('assistant tools', () => {
  let db: DatabaseSync;
  let deps: ToolDeps & {
    queueReminders: jest.Mock;
    askData: jest.Mock;
    searchReports: jest.Mock;
  };
  const C01 = { clientId: 'C-01', role: 'admin' as const };
  const C02 = { clientId: 'C-02', role: 'admin' as const };
  const one = <T>(sql: string, ...p: string[]) =>
    db.prepare(sql).get(...p) as T;
  const find = (name: string) => {
    const t = buildAssistantTools(deps).find((x) => x.definition.name === name);
    if (!t) throw new Error(`no tool ${name}`);
    return t;
  };
  const tool = (name: string) => find(name) as ReadTool;
  const write = (name: string) => find(name) as WriteTool;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    deps = {
      db: () => db,
      askData: jest.fn(),
      searchReports: jest.fn().mockResolvedValue([]),
      queueReminders: jest.fn((rows: QueuedReminder[]) =>
        Promise.resolve({ queued: rows.length, alreadyQueued: 0 }),
      ),
      today: () => '2026-12-14',
    };
  });
  afterEach(() => db.close());

  it('lets viewers read and only admins send reminders', () => {
    const roles = Object.fromEntries(
      buildAssistantTools(deps).map((t) => [t.definition.name, t.roles]),
    );
    expect(roles).toEqual({
      list_participants: ['viewer', 'admin'],
      get_participant_scores: ['viewer', 'admin'],
      query_data: ['viewer', 'admin'],
      search_reports: ['viewer', 'admin'],
      send_reminder: ['admin'],
    });
  });

  it('defines five tools with unique names and object schemas', () => {
    const defs = buildAssistantTools(deps).map((t) => t.definition);
    expect(defs.map((d) => d.name)).toEqual([
      'list_participants',
      'get_participant_scores',
      'query_data',
      'search_reports',
      'send_reminder',
    ]);
    for (const d of defs) {
      expect(d.description!.length).toBeGreaterThan(50);
      expect(d.input_schema.type).toBe('object');
    }
  });

  describe('list_participants', () => {
    it('lists only the caller organisation, filtered by status', async () => {
      const res = (await tool('list_participants').run(
        { status: 'not_completed', limit: 100 },
        C02,
      )) as {
        count: number;
        rows: { participant_id: string; status: string }[];
      };

      const expected = one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM assignments WHERE client_id = 'C-02' AND status <> 'completed'",
      ).n;
      expect(res.count).toBe(expected);
      for (const r of res.rows) {
        expect(r.status).not.toBe('completed');
        const owner = one<{ client_id: string }>(
          'SELECT client_id FROM participants WHERE id = ?',
          r.participant_id,
        );
        expect(owner.client_id).toBe('C-02');
      }
    });

    it('matches a department case-insensitively and filters by campaign', async () => {
      const dept = one<{ department: string }>(
        "SELECT department FROM participants WHERE client_id = 'C-01' LIMIT 1",
      ).department;
      const res = (await tool('list_participants').run(
        { department: dept.toUpperCase(), campaign: 'current' },
        C01,
      )) as { rows: { department: string; assigned_on: string }[] };
      for (const r of res.rows) {
        expect(r.department).toBe(dept);
        expect(r.assigned_on >= CURRENT_CAMPAIGN_START).toBe(true);
      }
    });

    it('names the real departments when given an unknown one', async () => {
      await expect(
        tool('list_participants').run({ department: 'Astrology' }, C01),
      ).rejects.toThrow(/No department "Astrology". Departments here: /);
    });

    it('caps the rows and says so', async () => {
      const res = (await tool('list_participants').run({ limit: 2 }, C01)) as {
        count: number;
        truncated: boolean;
      };
      expect(res).toMatchObject({ count: 2, truncated: true });
    });
  });

  describe('get_participant_scores', () => {
    it('returns scores for a participant of the organisation', async () => {
      const p = one<{ participant_id: string; client_id: string }>(
        "SELECT a.participant_id, a.client_id FROM assignments a WHERE a.status = 'completed' LIMIT 1",
      );
      const res = (await tool('get_participant_scores').run(
        { participant_id: p.participant_id },
        { clientId: p.client_id, role: 'viewer' },
      )) as {
        assessments: { status: string; scores: unknown[] }[];
      };
      const done = res.assessments.filter((a) => a.status === 'completed');
      expect(done.length).toBeGreaterThan(0);
      for (const a of done) expect(a.scores.length).toBeGreaterThan(0);
    });

    it("refuses another organisation's participant", async () => {
      const other = one<{ id: string }>(
        "SELECT id FROM participants WHERE client_id = 'C-02' LIMIT 1",
      ).id;
      await expect(
        tool('get_participant_scores').run({ participant_id: other }, C01),
      ).rejects.toThrow(ToolInputError);
    });
  });

  describe('query_data', () => {
    it('passes the question and the caller organisation to Ask Data', async () => {
      const answer: SqlAnswer = {
        question: 'q',
        clientId: 'C-01',
        status: 'answered',
        sql: 'SELECT 1',
        columns: ['n'],
        rows: Array.from({ length: 60 }, (_, n) => ({ n })),
        rowCount: 60,
        truncated: false,
        attempts: 1,
      };
      deps.askData.mockResolvedValue(answer);
      const res = (await tool('query_data').run(
        { question: 'How many?' },
        C01,
      )) as {
        rows: unknown[];
        truncated: boolean;
      };
      expect(deps.askData).toHaveBeenCalledWith('How many?', 'C-01');
      expect(res.rows).toHaveLength(50);
      expect(res.truncated).toBe(true);
    });
  });

  describe('search_reports', () => {
    it("limits the search to the organisation's participants", async () => {
      await tool('search_reports').run({ query: 'strengths', top_k: 3 }, C01);
      const [query, topK, ids] = deps.searchReports.mock.calls[0] as [
        string,
        number,
        string[],
      ];
      expect(query).toBe('strengths');
      expect(topK).toBe(3);
      const count = one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM participants WHERE client_id = 'C-01'",
      ).n;
      expect(ids).toHaveLength(count);
    });

    it('does not search at all for an organisation with no participants', async () => {
      const res = await tool('search_reports').run(
        { query: 'x' },
        { clientId: 'C-99', role: 'viewer' },
      );
      expect(res).toEqual({ passages: [] });
      expect(deps.searchReports).not.toHaveBeenCalled();
    });
  });

  describe('list_participants name filter', () => {
    it('finds people by part of their name, in any case', async () => {
      const res = (await tool('list_participants').run(
        { name: 'fELD' },
        C01,
      )) as {
        rows: { participant_id: string; full_name: string }[];
      };
      expect(res.rows.length).toBeGreaterThan(0);
      expect(res.rows.map((r) => r.participant_id)).toContain('P-1002');
      for (const r of res.rows)
        expect(r.full_name.toLowerCase()).toContain('feld');
    });

    it('treats % and _ as plain characters, not wildcards', async () => {
      for (const name of ['%%', '__']) {
        const res = (await tool('list_participants').run({ name }, C01)) as {
          count: number;
        };
        expect(res.count).toBe(0);
      }
    });
  });

  describe('send_reminder', () => {
    const remind = () => write('send_reminder');
    const openFor = (clientId: string) =>
      one<{ participant_id: string }>(
        `SELECT participant_id FROM assignments
         WHERE client_id = '${clientId}' AND status IN ('not_started','in_progress') LIMIT 1`,
      ).participant_id;

    it('prepares a plan for open assignments only, and changes nothing', async () => {
      const pid = openFor('C-01');
      const { summary, plan } = await remind().prepare(
        { participant_ids: [pid] },
        C01,
      );

      expect(summary).toMatch(/^Send \d+ reminders?: /);
      expect(plan.items.length).toBeGreaterThan(0);
      for (const i of plan.items) {
        expect(i.participantId).toBe(pid);
        const status = one<{ status: string }>(
          'SELECT status FROM assignments WHERE id = ?',
          i.assignmentId,
        ).status;
        expect(['not_started', 'in_progress']).toContain(status);
      }
      expect(deps.queueReminders).not.toHaveBeenCalled();
    });

    it("prepares nothing if any ID is another organisation's", async () => {
      const mine = openFor('C-01');
      const theirs = one<{ id: string }>(
        "SELECT id FROM participants WHERE client_id = 'C-02' LIMIT 1",
      ).id;
      await expect(
        remind().prepare({ participant_ids: [mine, theirs] }, C01),
      ).rejects.toThrow(`Not participants in this organisation: ${theirs}`);
    });

    it('refuses when nothing is open', async () => {
      const finished = one<{ participant_id: string } | undefined>(
        `SELECT participant_id FROM assignments WHERE client_id = 'C-01'
         GROUP BY participant_id
         HAVING SUM(status IN ('not_started','in_progress')) = 0 LIMIT 1`,
      );
      if (!finished) return; // the seed always has one, but don't fail if not
      await expect(
        remind().prepare({ participant_ids: [finished.participant_id] }, C01),
      ).rejects.toThrow(/Nothing was prepared/);
    });

    it('commit queues the planned reminders with the action id and today', async () => {
      const pid = openFor('C-01');
      const { plan } = await remind().prepare({ participant_ids: [pid] }, C01);

      const result = await remind().commit(plan, C01, 'ACT-1');

      const rows = deps.queueReminders.mock.calls[0][0] as QueuedReminder[];
      expect(rows).toHaveLength(plan.items.length);
      expect(rows[0]).toMatchObject({
        clientId: 'C-01',
        actionId: 'ACT-1',
        participantId: pid,
        queuedOn: '2026-12-14',
      });
      expect(rows[0].message).toMatch(/^Hi \w+, a reminder to complete your /);
      expect(result).toEqual({
        queued: rows.length,
        already_queued_today: 0,
        no_longer_open: [],
      });
    });

    it('uses the message the user gave', async () => {
      const pid = openFor('C-01');
      const { plan } = await remind().prepare(
        { participant_ids: [pid], message: '  Please finish by Friday.  ' },
        C01,
      );
      await remind().commit(plan, C01, 'ACT-1');
      const rows = deps.queueReminders.mock.calls[0][0] as QueuedReminder[];
      expect(rows.every((r) => r.message === 'Please finish by Friday.')).toBe(
        true,
      );
    });

    it('commit skips anyone who finished after the plan was made', async () => {
      const pid = openFor('C-01');
      const { plan } = await remind().prepare({ participant_ids: [pid] }, C01);
      // They complete everything before the admin approves.
      db.prepare(
        "UPDATE assignments SET status = 'completed' WHERE participant_id = ?",
      ).run(pid);

      const result = await remind().commit(plan, C01, 'ACT-1');

      expect(deps.queueReminders.mock.calls[0][0]).toEqual([]);
      expect(result).toMatchObject({ queued: 0, no_longer_open: [pid] });
    });
  });
});
