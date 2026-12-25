import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../assessment-data/seed';
import type { ToolRegistry } from '../assistant/tool-registry';
import type { ToolContext } from '../assistant/tools';
import { campaignRegistry } from './campaign-tools';

/**
 * The campaign tools, called through the registry as Claude's calls arrive,
 * on the seeded data. Each test checks a tool shows what an investigator
 * needs to see.
 */
describe('campaign tools', () => {
  let db: DatabaseSync;
  let registry: ToolRegistry;
  const lumen: ToolContext = { clientId: 'C-01', role: 'viewer' };
  const harbor: ToolContext = { clientId: 'C-02', role: 'viewer' };
  const corvid: ToolContext = { clientId: 'C-03', role: 'viewer' };

  /** Runs a call and returns the parsed rows (or throws with the error). */
  const call = async (name: string, input: unknown, ctx = lumen) => {
    const r = await registry.execute({ id: 't1', name, input }, ctx);
    if (r.isError) throw new Error(r.output);
    return JSON.parse(r.output) as Record<string, any>[];
  };

  beforeAll(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    registry = campaignRegistry({ db: () => db });
  });
  afterAll(() => db.close());

  it('are all read-only, and open to viewers', () => {
    expect(registry.names('viewer')).toEqual([
      'list_campaigns',
      'completion_breakdown',
      'completion_timing',
      'reminder_delivery',
    ]);
    for (const n of registry.names())
      expect(registry.get(n)!.effect).toBe('read');
  });

  it('list_campaigns shows the drop, the shorter window and the new sender', async () => {
    const rows = await call('list_campaigns', {});
    expect(rows.map((r) => r.id)).toEqual([
      'CMP-0101',
      'CMP-0102',
      'CMP-0103',
      'CMP-0104',
    ]);
    const q4 = rows[3];
    expect(q4).toMatchObject({ window_days: 14, invited: 100, completed: 50 });
    expect(q4.completion_rate).toBe(50);
    expect(rows[0].window_days).toBe(28);
    expect(q4.reminder_sender).not.toBe(rows[0].reminder_sender);
  });

  it("list_campaigns only shows the caller's organisation", async () => {
    const rows = await call('list_campaigns', {}, harbor);
    expect(rows.map((r) => r.id)).toEqual([
      'CMP-0201',
      'CMP-0202',
      'CMP-0203',
      'CMP-0204',
    ]);
    const none = await registry.execute(
      { id: 't1', name: 'list_campaigns', input: {} },
      corvid,
    );
    expect(none.output).toContain('no campaigns');
  });

  it("refuses another organisation's campaign as unknown, listing the valid ones", async () => {
    await expect(
      call('completion_timing', { campaign_ids: ['CMP-0201'] }, lumen),
    ).rejects.toThrow(
      "Unknown campaign CMP-0201. This organisation's campaigns: CMP-0101, CMP-0102, CMP-0103, CMP-0104.",
    );
  });

  it('checks the input before running anything', async () => {
    await expect(
      call('completion_breakdown', { campaign_ids: ['Q4'], by: 'team' }),
    ).rejects.toThrow(/campaign_ids\[0\].*pattern|by.*one of/s);
  });

  it('completion_breakdown shows Operations fell far more than the rest', async () => {
    const rows = await call('completion_breakdown', {
      campaign_ids: ['CMP-0103', 'CMP-0104'],
      by: 'department',
    });
    const rate = (id: string, dept: string) =>
      rows.find((r) => r.campaign_id === id && r.department === dept)!
        .completion_rate as number;
    const opsDrop =
      rate('CMP-0103', 'Operations') - rate('CMP-0104', 'Operations');
    const engDrop =
      rate('CMP-0103', 'Engineering') - rate('CMP-0104', 'Engineering');
    expect(opsDrop).toBeGreaterThan(30);
    expect(opsDrop).toBeGreaterThan(engDrop + 20);
  });

  it('completion_timing shows late finishers before, none in Q4, and part-way expiries', async () => {
    const rows = await call('completion_timing', {
      campaign_ids: ['CMP-0104', 'CMP-0103'],
    });
    // In launch order, whatever order they were asked for.
    expect(rows.map((r) => r.campaign_id)).toEqual(['CMP-0103', 'CMP-0104']);
    const [q3, q4] = rows;
    expect(q3.share_done_after_day_14).toBeGreaterThan(20);
    expect(q4.share_done_after_day_14).toBe(0);
    expect(q4.window_days).toBe(14);
    expect(q4.expired_after_starting).toBeGreaterThan(
      q3.expired_after_starting,
    );
  });

  it('reminder_delivery shows Q4 bounces, concentrated in Operations', async () => {
    const overall = await call('reminder_delivery', {
      campaign_ids: ['CMP-0103', 'CMP-0104'],
    });
    expect(overall.map((r) => r.department)).toEqual([undefined, undefined]);
    expect(overall[0].bounce_rate).toBeLessThan(5);
    expect(overall[1].bounce_rate).toBeGreaterThan(20);

    const split = await call('reminder_delivery', {
      campaign_ids: ['CMP-0104'],
      by_department: true,
    });
    const bounce = (dept: string) =>
      split.find((r) => r.department === dept)!.bounce_rate as number;
    expect(bounce('Operations')).toBeGreaterThan(85);
    expect(bounce('Engineering')).toBeLessThan(5);
  });
});
