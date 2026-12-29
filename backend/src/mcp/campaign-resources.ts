/**
 * Module 7, step 2: MCP resources.
 *
 * Tools are actions the model chooses to call. Resources are data the client
 * reads and puts in front of the model as context (in Claude Code, by
 * @-mentioning them), identified by a URI:
 *
 *   cjai://campaigns/schema           what the campaign data means (fixed)
 *   cjai://campaigns/{campaign_id}    one campaign: settings, totals, departments
 *
 * resources/list names the concrete ones (the schema, and each of this
 * organisation's campaigns); resources/templates/list gives the pattern, so a
 * client can build a URI itself; resources/read returns the content.
 *
 * Every read is filtered by the organisation fixed at startup, as the tools
 * are: another organisation's campaign is "not found".
 */
import type {
  ReadResourceResult,
  Resource,
  ResourceTemplate,
} from '@modelcontextprotocol/sdk/types.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import type { DatabaseSync } from 'node:sqlite';
import { CAMPAIGN_SCHEMA } from '../modules/assessment-data/campaigns';
import type { ToolContext } from '../modules/assistant/tools';

/** The MCP spec's error code for a resource that does not exist. */
export const RESOURCE_NOT_FOUND = -32002;

export const SCHEMA_URI = 'cjai://campaigns/schema';
export const CAMPAIGN_URI_TEMPLATE = 'cjai://campaigns/{campaign_id}';
const CAMPAIGN_URI = /^cjai:\/\/campaigns\/(CMP-\d{4})$/;
const campaignUri = (id: string) => `cjai://campaigns/${id}`;

const pct = (part: number, whole: number) =>
  whole ? Math.round((1000 * part) / whole) / 10 : null;

export interface ResourceDeps {
  db: () => DatabaseSync;
  ctx: ToolContext;
}

/** resources/list: the schema, then this organisation's campaigns, oldest first. */
export function listResources({ db, ctx }: ResourceDeps): Resource[] {
  const campaigns = db()
    .prepare(
      `SELECT id, name, launched_on FROM campaigns
        WHERE client_id = ? ORDER BY launched_on`,
    )
    .all(ctx.clientId) as { id: string; name: string; launched_on: string }[];
  return [
    {
      uri: SCHEMA_URI,
      name: 'campaign-schema',
      title: 'Campaign data definitions',
      description:
        'The campaign tables and what each column and status means. Read it before interpreting campaign numbers.',
      mimeType: 'text/plain',
    },
    ...campaigns.map((c) => ({
      uri: campaignUri(c.id),
      name: c.id,
      title: c.name,
      description: `Campaign launched ${c.launched_on}: settings, completion totals and completion by department.`,
      mimeType: 'application/json',
    })),
  ];
}

/** resources/templates/list: how to build a campaign URI. */
export function resourceTemplates(): ResourceTemplate[] {
  return [
    {
      uriTemplate: CAMPAIGN_URI_TEMPLATE,
      name: 'campaign',
      title: 'Campaign by ID',
      description:
        'One campaign of this organisation, e.g. cjai://campaigns/CMP-0104: settings, completion totals and completion by department.',
      mimeType: 'application/json',
    },
  ];
}

/** resources/read: the content for one URI, or a "not found" error. */
export function readResource(
  uri: string,
  { db, ctx }: ResourceDeps,
): ReadResourceResult {
  if (uri === SCHEMA_URI)
    return {
      contents: [
        {
          uri,
          mimeType: 'text/plain',
          text:
            'Campaign data (SQLite). Completion rate = completed invitations / all invitations.\n' +
            CAMPAIGN_SCHEMA.trim(),
        },
      ],
    };

  const id = CAMPAIGN_URI.exec(uri)?.[1];
  const campaign = id
    ? (db()
        .prepare(
          `SELECT id, name, assessment_id, launched_on, closes_on,
                  CAST(julianday(closes_on) - julianday(launched_on) AS INTEGER) AS window_days,
                  reminder_sender
             FROM campaigns WHERE id = ? AND client_id = ?`,
        )
        .get(id, ctx.clientId) as Record<string, unknown> | undefined)
    : undefined;
  if (!campaign)
    // Another organisation's campaign looks exactly like a missing one.
    throw new McpError(RESOURCE_NOT_FOUND, `Resource not found: ${uri}`, {
      uri,
    });

  const departments = db()
    .prepare(
      `SELECT p.department, COUNT(*) AS invited,
              SUM(i.status = 'completed') AS completed
         FROM campaign_invitations i
         JOIN participants p ON p.id = i.participant_id AND p.client_id = i.client_id
        WHERE i.client_id = ? AND i.campaign_id = ?
        GROUP BY 1 ORDER BY 1`,
    )
    .all(ctx.clientId, id!) as {
    department: string;
    invited: number;
    completed: number;
  }[];
  const invited = departments.reduce((n, d) => n + d.invited, 0);
  const completed = departments.reduce((n, d) => n + d.completed, 0);

  return {
    contents: [
      {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            ...campaign,
            invited,
            completed,
            completion_rate: pct(completed, invited),
            by_department: departments.map((d) => ({
              ...d,
              completion_rate: pct(d.completed, d.invited),
            })),
          },
          null,
          2,
        ),
      },
    ],
  };
}
