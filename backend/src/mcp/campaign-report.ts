/**
 * Module 7, step 4 (reporting): a campaign report, as a tool and a resource.
 *
 *   tool      campaign_report { campaign_id, compare_with? }
 *   resource  cjai://campaign-reports/{campaign_id}
 *
 * A markdown report on one campaign against earlier ones: the headline rate,
 * what changed in its settings, completion by department, timing and
 * reminder delivery. It is built by our code from the four campaign tools
 * (same queries, same organisation filter), not written by a model: the
 * numbers are exact, and it lists what changed without deciding causes.
 */
import type { ReadTool, ToolContext } from '../modules/assistant/tools';
import { ToolInputError } from '../modules/assistant/tools';
import {
  completionBreakdownTool,
  completionTimingTool,
  listCampaignsTool,
  reminderDeliveryTool,
  type CampaignToolDeps,
} from '../modules/langgraph-investigation/campaign-tools';

export const CAMPAIGN_REPORT_TEMPLATE = 'cjai://campaign-reports/{campaign_id}';
export const CAMPAIGN_REPORT_URI = /^cjai:\/\/campaign-reports\/(CMP-\d{4})$/;
export const campaignReportUri = (id: string) =>
  `cjai://campaign-reports/${id}`;

export interface ReportDeps extends CampaignToolDeps {
  organisation: string;
  /** Today's date (YYYY-MM-DD); a function so tests can fix it. */
  today: () => string;
}

interface Campaign {
  id: string;
  name: string;
  assessment_id: string;
  launched_on: string;
  window_days: number;
  reminder_sender: string;
  invited: number;
  completed: number;
}
interface DeptRow {
  campaign_id: string;
  department: string;
  invited: number;
  completed: number;
}
interface TimingRow {
  campaign_id: string;
  invited: number;
  completed: number;
  done_days_15_21: number | null;
  done_days_22_28: number | null;
  expired_after_starting: number | null;
  expired_never_started: number | null;
}
interface ReminderRow {
  campaign_id: string;
  department: string;
  sent: number;
  bounced: number;
}

const pct = (part: number, whole: number) =>
  whole ? Math.round((1000 * part) / whole) / 10 : null;
const rate = (part: number, whole: number) =>
  whole ? `${pct(part, whole)}% (${part} of ${whole})` : '—';
const points = (change: number) =>
  `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(Math.round(change * 10) / 10)} pts`;
const sum = <T>(rows: T[], f: (r: T) => number | null) =>
  rows.reduce((n, r) => n + (f(r) ?? 0), 0);

/** The report for one campaign, as markdown. Throws ToolInputError for bad IDs. */
export async function buildCampaignReport(
  deps: ReportDeps,
  ctx: ToolContext,
  campaignId: string,
  compareWith?: string[],
): Promise<string> {
  const all = (await listCampaignsTool(deps).run({}, ctx)) as
    Campaign[] | string;
  if (typeof all === 'string' || !all.length)
    throw new ToolInputError('This organisation has no campaigns.');
  const known = all.map((c) => c.id).join(', ');
  const target = all.find((c) => c.id === campaignId);
  if (!target)
    throw new ToolInputError(
      `Unknown campaign ${campaignId}. This organisation's campaigns: ${known}.`,
    );

  // Earlier campaigns: the ones asked for, or else up to 3 launched before it.
  let earlier: Campaign[];
  if (compareWith?.length) {
    const wrong = compareWith.filter(
      (id) => id === target.id || !all.some((c) => c.id === id),
    );
    if (wrong.length)
      throw new ToolInputError(
        `compare_with: ${wrong.join(', ')} cannot be compared (unknown, or the campaign itself). This organisation's campaigns: ${known}.`,
      );
    earlier = all.filter((c) => compareWith.includes(c.id));
  } else
    earlier = all.filter((c) => c.launched_on < target.launched_on).slice(-3);

  const ids = [...earlier.map((c) => c.id), target.id];
  const [depts, timing, reminders] = (await Promise.all([
    completionBreakdownTool(deps).run(
      { campaign_ids: ids, by: 'department' },
      ctx,
    ),
    completionTimingTool(deps).run({ campaign_ids: ids }, ctx),
    reminderDeliveryTool(deps).run(
      { campaign_ids: ids, by_department: true },
      ctx,
    ),
  ])) as [DeptRow[], TimingRow[], ReminderRow[]];

  const isTarget = (r: { campaign_id: string }) => r.campaign_id === target.id;
  const before = <T extends { campaign_id: string }>(rows: T[]) =>
    rows.filter((r) => !isTarget(r));
  const has = earlier.length > 0;
  const lines: string[] = [];

  lines.push(
    `# Campaign report: ${target.name} (${target.id})`,
    `_${deps.organisation} · generated ${deps.today()} · ${has ? `compared with ${earlier.map((c) => c.id).join(', ')}` : 'no earlier campaign to compare with'}_`,
  );

  // Headline
  const eInv = sum(earlier, (c) => c.invited);
  const eDone = sum(earlier, (c) => c.completed);
  lines.push(
    '',
    '## Headline',
    `- This campaign: **${rate(target.completed, target.invited)}**`,
  );
  if (has && eInv) {
    lines.push(
      `- Earlier campaigns: **${rate(eDone, eInv)}**`,
      `- Change: **${points(pct(target.completed, target.invited)! - pct(eDone, eInv)!)}**`,
    );
  }

  // What changed
  if (has) {
    const settings: [string, (c: Campaign) => string][] = [
      ['Window (days)', (c) => String(c.window_days)],
      ['Reminder sender', (c) => c.reminder_sender],
      ['Assessment', (c) => c.assessment_id],
    ];
    const changed = settings.filter(
      ([, f]) => !earlier.every((c) => f(c) === f(target)),
    );
    lines.push('', '## What changed');
    if (!changed.length)
      lines.push('No settings differ from the earlier campaigns.');
    else
      lines.push(
        '| Setting | Earlier | This campaign |',
        '| --- | --- | --- |',
        ...changed.map(
          ([label, f]) =>
            `| ${label} | ${[...new Set(earlier.map(f))].join(', ')} | **${f(target)}** |`,
        ),
      );
  }

  // By department, biggest drop first
  const names = [...new Set(depts.map((d) => d.department))];
  const byDept = names
    .map((department) => {
      const now = depts.find((d) => isTarget(d) && d.department === department);
      const prev = before(depts).filter((d) => d.department === department);
      const pInv = sum(prev, (d) => d.invited);
      const pDone = sum(prev, (d) => d.completed);
      const change =
        now && pInv
          ? pct(now.completed, now.invited)! - pct(pDone, pInv)!
          : null;
      return { department, now, pInv, pDone, change };
    })
    .filter((d) => d.now)
    .sort((a, b) => (a.change ?? 0) - (b.change ?? 0));
  lines.push(
    '',
    '## By department',
    has
      ? '| Department | Earlier | This campaign | Change |'
      : '| Department | This campaign |',
    has ? '| --- | --- | --- | --- |' : '| --- | --- |',
    ...byDept.map((d) => {
      const small = d.now!.invited < 10 ? ' ⚠ small group' : '';
      const nowCell = `${rate(d.now!.completed, d.now!.invited)}${small}`;
      return has
        ? `| ${d.department} | ${rate(d.pDone, d.pInv)} | ${nowCell} | ${d.change === null ? '—' : points(d.change)} |`
        : `| ${d.department} | ${nowCell} |`;
    }),
  );

  // Timing
  const tNow = timing.find(isTarget)!;
  const tPrev = before(timing);
  const late = (rows: TimingRow[]) =>
    rate(
      sum(rows, (r) => (r.done_days_15_21 ?? 0) + (r.done_days_22_28 ?? 0)),
      sum(rows, (r) => r.completed),
    );
  const share = (rows: TimingRow[], f: (r: TimingRow) => number | null) =>
    rate(
      sum(rows, f),
      sum(rows, (r) => r.invited),
    );
  const timingRows: [string, (rows: TimingRow[]) => string][] = [
    ['Completions after day 14 (of completions)', late],
    [
      'Expired after starting (of invited)',
      (rows) => share(rows, (r) => r.expired_after_starting),
    ],
    [
      'Never started (of invited)',
      (rows) => share(rows, (r) => r.expired_never_started),
    ],
  ];
  lines.push(
    '',
    '## Timing',
    has ? '| | Earlier | This campaign |' : '| | This campaign |',
    has ? '| --- | --- | --- |' : '| --- | --- |',
    ...timingRows.map(([label, f]) =>
      has
        ? `| ${label} | ${f(tPrev)} | ${f([tNow])} |`
        : `| ${label} | ${f([tNow])} |`,
    ),
  );

  // Reminders
  const rNow = reminders.filter(isTarget);
  const rPrev = before(reminders);
  const bounced = (rows: ReminderRow[]) =>
    rate(
      sum(rows, (r) => r.bounced),
      sum(rows, (r) => r.sent),
    );
  lines.push(
    '',
    '## Reminders',
    has
      ? `- Bounced: earlier ${bounced(rPrev)}; this campaign **${bounced(rNow)}**`
      : `- Bounced: ${bounced(rNow)}`,
  );
  const hot = rNow
    .filter((r) => r.sent && r.bounced / r.sent > 0.2)
    .sort((a, b) => b.bounced / b.sent - a.bounced / a.sent);
  lines.push(
    hot.length
      ? `- More than 20% bounced in: ${hot.map((r) => `${r.department} ${rate(r.bounced, r.sent)}`).join('; ')}`
      : '- No department had more than 20% of its reminders bounce.',
  );

  lines.push(
    '',
    '---',
    'This report lists what changed; it does not decide causes. Groups under 10 people are unreliable. ' +
      'To test possible causes, use the campaign tools or the investigate_drop prompt.',
  );
  return lines.join('\n');
}

/** The report as a tool: what the model calls for an overview it can share. */
export function campaignReportTool(
  deps: ReportDeps,
): ReadTool<{ campaign_id: string; compare_with?: string[] }> {
  return {
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 10_000,
    retries: 1,
    definition: {
      name: 'campaign_report',
      description:
        'A ready-made markdown report on one campaign compared with earlier ones: headline completion rate, what changed in its settings, ' +
        'completion by department (biggest drop first), timing and reminder delivery. Use it for an overview or something to share. ' +
        'It lists what changed but does not decide causes.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['campaign_id'],
        properties: {
          campaign_id: {
            type: 'string',
            pattern: '^CMP-\\d{4}$',
            description: 'The campaign to report on, e.g. CMP-0104.',
          },
          compare_with: {
            type: 'array',
            maxItems: 3,
            items: { type: 'string', pattern: '^CMP-\\d{4}$' },
            description:
              'Earlier campaigns to compare with. Default: up to 3 launched before it.',
          },
        },
      },
    },
    run: (input, ctx) =>
      buildCampaignReport(deps, ctx, input.campaign_id, input.compare_with),
  };
}
