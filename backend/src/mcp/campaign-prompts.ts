/**
 * Module 7, step 3: MCP prompts (and argument completion).
 *
 * A prompt is a ready-made conversation start the USER picks (in Claude Code
 * it is a slash command, e.g. /mcp__cjai-campaigns__investigate_drop). The
 * server fills it in with the user's arguments and returns messages, which
 * can embed resources, so the model starts with the data and a method:
 *
 *   investigate_drop   [campaign_id]            how to investigate a drop
 *   compare_campaigns  campaign_a, campaign_b   what to compare, and how
 *
 * completion/complete suggests values for those arguments (and for the
 * resource template's {campaign_id}) as the user types: this organisation's
 * campaign IDs, matched by ID or by name ("Q4" finds CMP-0104).
 *
 * Bad arguments are protocol errors (InvalidParams): the user picked the
 * prompt, so the user sees the message and fixes it.
 */
import {
  ErrorCode,
  McpError,
  type CompleteRequest,
  type CompleteResult,
  type GetPromptResult,
  type Prompt,
  type PromptMessage,
} from '@modelcontextprotocol/sdk/types.js';
import {
  CAMPAIGN_URI_TEMPLATE,
  readResource,
  SCHEMA_URI,
  type ResourceDeps,
} from './campaign-resources';

interface CampaignRow {
  id: string;
  name: string;
}

export const PROMPTS: Prompt[] = [
  {
    name: 'investigate_drop',
    title: 'Investigate a completion drop',
    description:
      'Find out why a campaign completed less than earlier ones: confirm the drop, test hypotheses with the campaign tools, and write a report with evidence.',
    arguments: [
      {
        name: 'campaign_id',
        description:
          'The campaign that dropped, e.g. CMP-0104. Leave empty for the most recent one.',
        required: false,
      },
    ],
  },
  {
    name: 'compare_campaigns',
    title: 'Compare two campaigns',
    description:
      'Compare two campaigns side by side (settings, completion, departments, timing, reminders) and list the differences that could explain a gap.',
    arguments: [
      {
        name: 'campaign_a',
        description: 'The earlier campaign, e.g. CMP-0103.',
        required: true,
      },
      {
        name: 'campaign_b',
        description: 'The later campaign, e.g. CMP-0104.',
        required: true,
      },
    ],
  },
];

/** Which arguments take a campaign ID (for completion). */
const CAMPAIGN_ARGUMENTS: Record<string, string[]> = {
  investigate_drop: ['campaign_id'],
  compare_campaigns: ['campaign_a', 'campaign_b'],
};

const invalid = (message: string) =>
  new McpError(ErrorCode.InvalidParams, message);

/** This organisation's campaigns, oldest first. */
function campaigns({ db, ctx }: ResourceDeps): CampaignRow[] {
  return db()
    .prepare(
      'SELECT id, name FROM campaigns WHERE client_id = ? ORDER BY launched_on',
    )
    .all(ctx.clientId) as unknown as CampaignRow[];
}

/** The campaign with this ID, if it is this organisation's; else a helpful error. */
function ownCampaign(
  id: string,
  all: CampaignRow[],
  argument: string,
): CampaignRow {
  const found = all.find((c) => c.id === id.trim().toUpperCase());
  if (found) return found;
  throw invalid(
    all.length
      ? `${argument}: unknown campaign "${id}". This organisation's campaigns: ${all.map((c) => c.id).join(', ')}.`
      : 'This organisation has no campaigns.',
  );
}

/** A user message that carries a resource (its content, read now). */
function resourceMessage(uri: string, deps: ResourceDeps): PromptMessage {
  const [content] = readResource(uri, deps).contents as {
    uri: string;
    mimeType: string;
    text: string;
  }[];
  return {
    role: 'user',
    content: { type: 'resource', resource: content },
  };
}

const text = (t: string): PromptMessage => ({
  role: 'user',
  content: { type: 'text', text: t },
});

const RULES = `Rules:
- Quote numbers with their sample sizes (e.g. "32% of 31").
- A factor that was the same in earlier campaigns is not a cause of the drop, even if it looks bad now.
- Treat groups under 10 people as unreliable.
- Use only what the tools and resources show; say what you could not check.`;

/** prompts/get: the filled-in prompt, or InvalidParams. */
export function getPrompt(
  name: string,
  args: Record<string, string> | undefined,
  deps: ResourceDeps,
): GetPromptResult {
  const all = campaigns(deps);
  const uriOf = (id: string) =>
    CAMPAIGN_URI_TEMPLATE.replace('{campaign_id}', id);

  if (name === 'investigate_drop') {
    const wanted = args?.campaign_id?.trim();
    if (!all.length) throw invalid('This organisation has no campaigns.');
    const campaign = wanted
      ? ownCampaign(wanted, all, 'campaign_id')
      : all[all.length - 1];
    return {
      description: `Investigate why ${campaign.id} (${campaign.name}) completed less than earlier campaigns.`,
      messages: [
        resourceMessage(SCHEMA_URI, deps),
        resourceMessage(uriOf(campaign.id), deps),
        text(`Investigate why ${campaign.id} (${campaign.name}) completed less than earlier campaigns. The data definitions and the campaign's summary are attached above.

Work like an analyst, in this order:
1. Confirm the drop with list_campaigns: compare ${campaign.id} with up to 3 earlier campaigns. If it did not drop, say so and stop.
2. Before testing anything, list 3-5 distinct hypotheses (who was affected, timing and window, communication).
3. Test each one with completion_breakdown, completion_timing and reminder_delivery, comparing ${campaign.id} with the earlier campaigns.
4. Give each a verdict: supported, rejected or inconclusive, with the key numbers.
5. Write the report: **Summary**, ## Causes, ## Ruled out, ## Not settled, ## Suggested actions.

${RULES}`),
      ],
    };
  }

  if (name === 'compare_campaigns') {
    if (!args?.campaign_a || !args?.campaign_b)
      throw invalid('compare_campaigns needs campaign_a and campaign_b.');
    const a = ownCampaign(args.campaign_a, all, 'campaign_a');
    const b = ownCampaign(args.campaign_b, all, 'campaign_b');
    if (a.id === b.id)
      throw invalid('campaign_a and campaign_b must be different campaigns.');
    return {
      description: `Compare ${a.id} with ${b.id}.`,
      messages: [
        resourceMessage(uriOf(a.id), deps),
        resourceMessage(uriOf(b.id), deps),
        text(`Compare ${a.id} (${a.name}) with ${b.id} (${b.name}). Their summaries are attached above.

1. Settings: what changed (window length, reminder sender, assessment)?
2. Completion overall and by department: which groups moved most, and which were already different?
3. Use completion_timing and reminder_delivery on both campaigns for what the summaries do not show.
4. End with a short table of the differences, and which could explain the gap in completion.

${RULES}`),
      ],
    };
  }

  throw invalid(
    `Unknown prompt "${name}". Prompts: ${PROMPTS.map((p) => p.name).join(', ')}.`,
  );
}

/**
 * completion/complete: campaign IDs for a prompt argument, or for the
 * resource template's {campaign_id}. Matches the start of the ID, or any
 * part of the name, ignoring case.
 */
export function complete(
  params: CompleteRequest['params'],
  deps: ResourceDeps,
): CompleteResult {
  const { ref, argument } = params;
  const takesCampaign =
    ref.type === 'ref/prompt'
      ? (CAMPAIGN_ARGUMENTS[ref.name] ?? []).includes(argument.name)
      : ref.uri === CAMPAIGN_URI_TEMPLATE && argument.name === 'campaign_id';
  if (!takesCampaign) return { completion: { values: [] } };

  const typed = argument.value.trim().toLowerCase();
  const values = campaigns(deps)
    .filter(
      (c) =>
        c.id.toLowerCase().startsWith(typed) ||
        c.name.toLowerCase().includes(typed),
    )
    .map((c) => c.id)
    .reverse(); // most recent first
  return {
    completion: {
      values: values.slice(0, 100),
      total: values.length,
      hasMore: values.length > 100,
    },
  };
}
