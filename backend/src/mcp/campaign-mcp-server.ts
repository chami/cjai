/**
 * Module 7: an MCP server exposing the campaign tools (step 1), campaign
 * resources (step 2, campaign-resources.ts) and prompts with argument
 * completion (step 3, campaign-prompts.ts), and reporting and documents
 * (step 4, campaign-report.ts and report-documents.ts).
 *
 * MCP (Model Context Protocol) lets any MCP client (Claude Code, Claude
 * Desktop, another agent) discover and call tools that live outside it:
 *
 *   client (Claude Code) ⇄ JSON-RPC over a transport (stdio here) ⇄ this server
 *
 * The client sends `initialize`, then `tools/list` (what can I call?) and
 * `tools/call` (call this one with these arguments). This server answers
 * those two requests with the four campaign tools from Module 6.
 *
 * It uses the SDK's lower-level Server instead of McpServer.registerTool,
 * because the tools already have JSON schemas, validation, time limits and
 * retries in our ToolRegistry: they keep one definition, shared by the app
 * and this server.
 *
 * Who is asking (organisation, role) is fixed when the server starts, never
 * taken from the client's arguments. Step 6 replaces that with per-user
 * authentication.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  CompleteRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type { DatabaseSync } from 'node:sqlite';
import {
  searchReportsTool,
  ToolInputError,
  type ToolContext,
  type ToolDeps,
} from '../modules/assistant/tools';
import { campaignRegistry } from '../modules/langgraph-investigation/campaign-tools';
import { complete, getPrompt, PROMPTS } from './campaign-prompts';
import {
  buildCampaignReport,
  CAMPAIGN_REPORT_TEMPLATE,
  CAMPAIGN_REPORT_URI,
  campaignReportTool,
  campaignReportUri,
} from './campaign-report';
import {
  listResources,
  readResource,
  RESOURCE_NOT_FOUND,
  resourceTemplates,
} from './campaign-resources';
import {
  listReportResources,
  readReport,
  reportTemplates,
  type ReportDocuments,
} from './report-documents';

export const SERVER_NAME = 'cjai-campaigns';
export const SERVER_VERSION = '0.1.0';

export interface CampaignServerOptions {
  /** Read-only connection to the assessment database. */
  db: () => DatabaseSync;
  /** The organisation and role every call runs as. */
  ctx: ToolContext;
  /** The organisation's name, for the instructions and reports. */
  organisation: string;
  /**
   * Step 4: the assessment report PDFs. Without it, the server offers no
   * document search or report resources (e.g. no documents database).
   */
  documents?: ReportDocuments;
  /** Today's date (YYYY-MM-DD), for report headers. Default: the clock. */
  today?: () => string;
}

/** Called for each tool call as it finishes (for logging to stderr). */
export type CallLogger = (entry: {
  name: string;
  isError: boolean;
  durationMs: number;
}) => void;

export function createCampaignMcpServer(
  opts: CampaignServerOptions,
  log?: CallLogger,
): Server {
  const today = opts.today ?? (() => new Date().toISOString().slice(0, 10));
  const reportDeps = { db: opts.db, organisation: opts.organisation, today };
  const documents = opts.documents;

  // The four campaign tools (step 1) plus the report (step 4) and, with
  // documents, Module 5's search_reports: one registry, one definition each.
  const registry = campaignRegistry({ db: opts.db }).register(
    campaignReportTool(reportDeps),
  );
  if (documents)
    registry.register(
      searchReportsTool({
        db: opts.db,
        searchReports: (query, topK, ids) => documents.search(query, topK, ids),
        // Not used by search_reports; refused if anything ever calls them.
        askData: () => Promise.reject(new Error('Not available over MCP.')),
        queueReminders: () =>
          Promise.reject(new Error('Not available over MCP.')),
        today,
      } satisfies ToolDeps),
    );

  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      // What this server offers.
      capabilities: { tools: {}, resources: {}, prompts: {}, completions: {} },
      // Read by the client (and shown to its model) when it connects.
      instructions:
        `Assessment campaign data for ${opts.organisation} (read-only). ` +
        'Start with list_campaigns to see completion rates and campaign IDs, then use ' +
        'completion_breakdown, completion_timing and reminder_delivery to find why a campaign ' +
        'completed less than earlier ones. Quote numbers with their sample sizes. ' +
        'Resources: cjai://campaigns/schema explains the data; cjai://campaigns/{campaign_id} ' +
        'summarises one campaign. Prompts: investigate_drop, compare_campaigns. ' +
        'For a shareable overview use campaign_report (also cjai://campaign-reports/{campaign_id}).' +
        (documents
          ? ' For what the assessment reports say, use search_reports, or read cjai://reports/{participant_id}.'
          : ''),
    },
  );

  // tools/list: the same names, descriptions and JSON schemas the app uses.
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: registry.names(opts.ctx.role).map((name): Tool => {
      const { definition } = registry.get(name)!;
      return {
        name: definition.name,
        description: definition.description,
        inputSchema: definition.input_schema as Tool['inputSchema'],
        // Hints for clients: these tools only read, and are safe to repeat.
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      };
    }),
  }));

  // tools/call: validated, timed and retried by the registry, which never
  // throws. A tool error goes back as isError, so the model can correct
  // its call; it is not a protocol error.
  server.setRequestHandler(
    CallToolRequestSchema,
    async (request): Promise<CallToolResult> => {
      const { name, arguments: args } = request.params;
      const record = await registry.execute(
        { id: `mcp-${Date.now()}`, name, input: args ?? {} },
        opts.ctx,
      );
      log?.({
        name,
        isError: record.isError,
        durationMs: record.durationMs,
      });
      return {
        content: [{ type: 'text', text: record.output }],
        isError: record.isError,
      };
    },
  );

  // Resources (step 2): data the client can read as context.
  const resources = { db: opts.db, ctx: opts.ctx };
  // Step 4 adds campaign reports and, with documents, the report PDFs.
  server.setRequestHandler(ListResourcesRequestSchema, () => {
    const campaigns = listResources(resources);
    return {
      resources: [
        ...campaigns,
        ...campaigns
          .filter((r) => r.name.startsWith('CMP-'))
          .map((r) => ({
            uri: campaignReportUri(r.name),
            name: `report-${r.name}`,
            title: `Report: ${r.title}`,
            description: `A markdown report on ${r.name} compared with earlier campaigns.`,
            mimeType: 'text/markdown',
          })),
        ...(documents ? listReportResources(documents, resources) : []),
      ],
    };
  });
  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    resourceTemplates: [
      ...resourceTemplates(),
      {
        uriTemplate: CAMPAIGN_REPORT_TEMPLATE,
        name: 'campaign-report',
        title: 'Campaign report by ID',
        description:
          'A markdown report on one campaign compared with earlier ones, e.g. cjai://campaign-reports/CMP-0104.',
        mimeType: 'text/markdown',
      },
      ...(documents ? reportTemplates() : []),
    ],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const { uri } = request.params;
    // Route by URI; each reader checks the organisation itself.
    const reportOf = CAMPAIGN_REPORT_URI.exec(uri)?.[1];
    if (reportOf) {
      try {
        const text = await buildCampaignReport(reportDeps, opts.ctx, reportOf);
        return { contents: [{ uri, mimeType: 'text/markdown', text }] };
      } catch (e) {
        if (e instanceof ToolInputError)
          // Another organisation's campaign looks like a missing one.
          throw new McpError(RESOURCE_NOT_FOUND, `Resource not found: ${uri}`, {
            uri,
          });
        throw e;
      }
    }
    if (documents && uri.startsWith('cjai://reports/'))
      return readReport(uri, documents, resources);
    return readResource(uri, resources);
  });

  // Prompts (step 3): conversation starters the user picks, with completion
  // of their campaign arguments.
  server.setRequestHandler(ListPromptsRequestSchema, () => ({
    prompts: PROMPTS,
  }));
  server.setRequestHandler(GetPromptRequestSchema, (request) =>
    getPrompt(request.params.name, request.params.arguments, resources),
  );
  server.setRequestHandler(CompleteRequestSchema, (request) =>
    complete(request.params, resources),
  );

  return server;
}
