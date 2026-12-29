/**
 * Module 6 deliverable: the investigation agent's data tools.
 *
 * Four read-only tools, each measuring one thing an analyst would check when
 * completion drops. They are purpose-built instead of free SQL, because:
 *   - every query is ours and parameterised, and filters by the caller's
 *     organisation (ctx), never by anything Claude sends;
 *   - results are small, labelled tables Claude can cite as evidence;
 *   - a wrong campaign ID gets an error that lists the valid ones, so Claude
 *     can fix its call (another organisation's IDs look unknown).
 *
 * They plug into the Module 5 ToolRegistry, so input validation, time limits
 * and retries come for free.
 */
import type { DatabaseSync } from 'node:sqlite';
import { ToolRegistry } from '../assistant/tool-registry';
import {
  ToolInputError,
  type ReadTool,
  type ToolContext,
} from '../assistant/tools';

export interface CampaignToolDeps {
  /** Read-only connection to the assessment database. */
  db: () => DatabaseSync;
}

type Row = Record<string, unknown>;
const placeholders = (n: number) => Array(n).fill('?').join(', ');
const pct = (part: number, whole: number) =>
  whole ? Math.round((1000 * part) / whole) / 10 : null;

/** Campaign IDs look like CMP-0104. */
const CAMPAIGN_IDS = {
  type: 'array',
  minItems: 1,
  maxItems: 8,
  items: { type: 'string', pattern: '^CMP-\\d{4}$' },
  description:
    'Campaign IDs from list_campaigns, e.g. ["CMP-0103", "CMP-0104"]. Pass the campaign in question and earlier ones to compare.',
} as const;

/**
 * The campaigns, checked to belong to the caller's organisation, in launch
 * order. An unknown ID is a mistake Claude can fix, so say what would work.
 */
function ownCampaigns(db: DatabaseSync, ids: string[], ctx: ToolContext) {
  const unique = [...new Set(ids)];
  const rows = db
    .prepare(
      `SELECT id, name, launched_on, closes_on FROM campaigns
        WHERE client_id = ? AND id IN (${placeholders(unique.length)})
        ORDER BY launched_on`,
    )
    .all(ctx.clientId, ...unique) as {
    id: string;
    name: string;
    launched_on: string;
    closes_on: string;
  }[];
  if (rows.length < unique.length) {
    const found = new Set(rows.map((r) => r.id));
    const known = (
      db
        .prepare(
          'SELECT id FROM campaigns WHERE client_id = ? ORDER BY launched_on',
        )
        .all(ctx.clientId) as { id: string }[]
    ).map((r) => r.id);
    throw new ToolInputError(
      `Unknown campaign ${unique.filter((id) => !found.has(id)).join(', ')}. ` +
        (known.length
          ? `This organisation's campaigns: ${known.join(', ')}.`
          : 'This organisation has no campaigns.'),
    );
  }
  return rows;
}

// ------------------------------------------------------------ list_campaigns

export function listCampaignsTool(
  deps: CampaignToolDeps,
): ReadTool<Record<string, never>> {
  return {
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 5_000,
    retries: 1,
    definition: {
      name: 'list_campaigns',
      description:
        "List the organisation's assessment campaigns, oldest first: dates, window length in days, the address reminders were sent from, " +
        'how many people were invited and completed, and the completion rate (%). Start here: it shows whether and when completion dropped, ' +
        'and the campaign IDs the other tools need.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
    },
    async run(_input, ctx) {
      const rows = deps
        .db()
        .prepare(
          `SELECT c.id, c.name, c.assessment_id, c.launched_on, c.closes_on,
                  CAST(julianday(c.closes_on) - julianday(c.launched_on) AS INTEGER) AS window_days,
                  c.reminder_sender,
                  COUNT(i.id) AS invited,
                  SUM(i.status = 'completed') AS completed
             FROM campaigns c
             LEFT JOIN campaign_invitations i
               ON i.campaign_id = c.id AND i.client_id = c.client_id
            WHERE c.client_id = ?
            GROUP BY c.id
            ORDER BY c.launched_on`,
        )
        .all(ctx.clientId) as Row[];
      if (!rows.length) return 'This organisation has no campaigns.';
      return rows.map((r) => ({
        ...r,
        completion_rate: pct(Number(r.completed), Number(r.invited)),
      }));
    },
  };
}

// ------------------------------------------------------ completion_breakdown

interface BreakdownInput {
  campaign_ids: string[];
  by: 'department' | 'level';
}

export function completionBreakdownTool(
  deps: CampaignToolDeps,
): ReadTool<BreakdownInput> {
  return {
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 5_000,
    retries: 1,
    definition: {
      name: 'completion_breakdown',
      description:
        'Completion rate for each campaign, split by department or by level. One row per campaign and group: invited, completed, completion_rate (%). ' +
        'Compare the campaign that dropped with earlier ones: a group that fell much more than the rest points to a cause; ' +
        'a group that was always low is not a cause of a drop. Small groups (under 10 invited) are unreliable.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['campaign_ids', 'by'],
        properties: {
          campaign_ids: CAMPAIGN_IDS,
          by: {
            type: 'string',
            enum: ['department', 'level'],
            description: 'Split by department or by level.',
          },
        },
      },
    },
    async run(input, ctx) {
      const db = deps.db();
      const campaigns = ownCampaigns(db, input.campaign_ids, ctx);
      // The column name comes from the enum above, never from free text.
      const column = input.by === 'level' ? 'p.level' : 'p.department';
      const rows = db
        .prepare(
          `SELECT i.campaign_id, ${column} AS grp,
                  COUNT(*) AS invited, SUM(i.status = 'completed') AS completed
             FROM campaign_invitations i
             JOIN participants p ON p.id = i.participant_id AND p.client_id = i.client_id
            WHERE i.client_id = ? AND i.campaign_id IN (${placeholders(campaigns.length)})
            GROUP BY 1, 2
            ORDER BY 2, 1`,
        )
        .all(ctx.clientId, ...campaigns.map((c) => c.id)) as {
        campaign_id: string;
        grp: string;
        invited: number;
        completed: number;
      }[];
      const nameOf = new Map(campaigns.map((c) => [c.id, c.name]));
      return rows.map((r) => ({
        campaign_id: r.campaign_id,
        campaign: nameOf.get(r.campaign_id),
        [input.by]: r.grp,
        invited: r.invited,
        completed: r.completed,
        completion_rate: pct(r.completed, r.invited),
      }));
    },
  };
}

// --------------------------------------------------------- completion_timing

interface CampaignsInput {
  campaign_ids: string[];
}

export function completionTimingTool(
  deps: CampaignToolDeps,
): ReadTool<CampaignsInput> {
  return {
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 5_000,
    retries: 1,
    definition: {
      name: 'completion_timing',
      description:
        'When people finished, for each campaign: completions by days after launch (days 1-7, 8-14, 15-21, 22-28), ' +
        'and of those who did not finish, how many had started (expired part-way) and how many never started. ' +
        'Use it to check whether the window length or the timing of the campaign cost completions.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['campaign_ids'],
        properties: { campaign_ids: CAMPAIGN_IDS },
      },
    },
    async run(input, ctx) {
      const db = deps.db();
      const campaigns = ownCampaigns(db, input.campaign_ids, ctx);
      const rows = db
        .prepare(
          `WITH d AS (
             SELECT campaign_id, status, started_on,
                    julianday(completed_on) - julianday(invited_on) AS days
               FROM campaign_invitations
              WHERE client_id = ? AND campaign_id IN (${placeholders(campaigns.length)})
           )
           SELECT campaign_id,
                  COUNT(*) AS invited,
                  SUM(status = 'completed') AS completed,
                  SUM(days BETWEEN 1 AND 7) AS done_days_1_7,
                  SUM(days BETWEEN 8 AND 14) AS done_days_8_14,
                  SUM(days BETWEEN 15 AND 21) AS done_days_15_21,
                  SUM(days BETWEEN 22 AND 28) AS done_days_22_28,
                  SUM(status = 'expired' AND started_on IS NOT NULL) AS expired_after_starting,
                  SUM(status = 'expired' AND started_on IS NULL) AS expired_never_started
             FROM d GROUP BY campaign_id`,
        )
        .all(ctx.clientId, ...campaigns.map((c) => c.id)) as Row[];
      const byId = new Map(rows.map((r) => [r.campaign_id, r]));
      return campaigns.map((c) => {
        const r = byId.get(c.id) ?? {};
        return {
          campaign_id: c.id,
          campaign: c.name,
          window_days: Math.round(
            (Date.parse(c.closes_on) - Date.parse(c.launched_on)) / 86_400_000,
          ),
          ...r,
          share_done_after_day_14: pct(
            Number(r.done_days_15_21 ?? 0) + Number(r.done_days_22_28 ?? 0),
            Number(r.completed ?? 0),
          ),
        };
      });
    },
  };
}

// --------------------------------------------------------- reminder_delivery

interface ReminderInput {
  campaign_ids: string[];
  by_department?: boolean;
}

export function reminderDeliveryTool(
  deps: CampaignToolDeps,
): ReadTool<ReminderInput> {
  return {
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 5_000,
    retries: 1,
    definition: {
      name: 'reminder_delivery',
      description:
        'Reminder emails for each campaign: the sender address, how many were sent, delivered and bounced, and the bounce rate (%), ' +
        'optionally split by department. Use it to check whether reminders reached people.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['campaign_ids'],
        properties: {
          campaign_ids: CAMPAIGN_IDS,
          by_department: {
            type: 'boolean',
            description: 'Split each campaign by department. Default false.',
          },
        },
      },
    },
    async run(input, ctx) {
      const db = deps.db();
      const campaigns = ownCampaigns(db, input.campaign_ids, ctx);
      const split = input.by_department === true;
      const rows = db
        .prepare(
          `SELECT c.id AS campaign_id, c.reminder_sender AS sender,
                  ${split ? 'p.department' : "'all'"} AS department,
                  COUNT(r.id) AS sent,
                  SUM(r.delivery = 'delivered') AS delivered,
                  SUM(r.delivery = 'bounced') AS bounced
             FROM campaigns c
             JOIN campaign_invitations i ON i.campaign_id = c.id AND i.client_id = c.client_id
             JOIN campaign_reminders r ON r.invitation_id = i.id AND r.client_id = c.client_id
             JOIN participants p ON p.id = i.participant_id AND p.client_id = c.client_id
            WHERE c.client_id = ? AND c.id IN (${placeholders(campaigns.length)})
            GROUP BY 1, 3
            ORDER BY c.launched_on, 3`,
        )
        .all(ctx.clientId, ...campaigns.map((c) => c.id)) as {
        campaign_id: string;
        sender: string;
        department: string;
        sent: number;
        delivered: number;
        bounced: number;
      }[];
      return rows.map((r) => ({
        ...r,
        ...(split ? {} : { department: undefined }),
        bounce_rate: pct(r.bounced, r.sent),
      }));
    },
  };
}

/** The four campaign tools, read-only, in a registry of their own. */
export function campaignTools(deps: CampaignToolDeps): ReadTool[] {
  return [
    listCampaignsTool(deps),
    completionBreakdownTool(deps),
    completionTimingTool(deps),
    reminderDeliveryTool(deps),
  ];
}

export function campaignRegistry(
  deps: CampaignToolDeps,
  opts?: ConstructorParameters<typeof ToolRegistry>[0],
): ToolRegistry {
  return new ToolRegistry(opts).register(...campaignTools(deps));
}
