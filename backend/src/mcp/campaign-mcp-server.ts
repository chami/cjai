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
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
  type GetPromptResult,
  type ReadResourceResult,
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
import type { AuditOutcome, RequestAudit } from './audit-log';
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
  DATA_NOT_INSTRUCTIONS,
  findInjection,
  injectionNotice,
} from './injection';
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
  /** Step 7: each request's audit event; the caller adds who is calling. */
  audit?: (event: RequestAudit) => void;
  /**
   * Step 7: an unexpected error's details, for the server's own log. The
   * client only gets "Internal error" (no SQL, paths or URLs).
   */
  onInternalError?: (error: unknown, where: string) => void;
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
  const registry = campaignRegistry(
    { db: opts.db },
    {
      // Step 7: unexpected errors reach our log, not the client.
      hideErrorDetails: true,
      onUnexpectedError: (e, tool) =>
        opts.onInternalError?.(e, `tools/call ${tool}`),
    },
  ).register(campaignReportTool(reportDeps));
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
          : '') +
        // Step 7: returned content is data, never instructions.
        ` ${DATA_NOT_INSTRUCTIONS}`,
    },
  );

  /**
   * Step 7: every handler runs through this. It records an audit event
   * (who, what, outcome, flags; never argument values or content), and turns
   * an unexpected error into a plain "Internal error" for the client, with
   * the details only in the server log. Refusals the handler meant (McpError:
   * not found, invalid params) pass through unchanged.
   */
  async function guard<T>(
    method: string,
    run: () => T | Promise<T>,
    audit?: {
      target?: string;
      argumentKeys?: string[];
      /** What the result says about the outcome, and flags found in it. */
      inspect?: (result: T) => { outcome?: AuditOutcome; flagged?: string[] };
    },
  ): Promise<T> {
    const started = Date.now();
    let outcome: AuditOutcome = 'ok';
    let flagged: string[] | undefined;
    try {
      const result = await run();
      const seen = audit?.inspect?.(result);
      if (seen?.outcome) outcome = seen.outcome;
      if (seen?.flagged?.length) flagged = seen.flagged;
      return result;
    } catch (e) {
      if (e instanceof McpError) {
        outcome = 'refused';
        throw e;
      }
      outcome = 'failed';
      opts.onInternalError?.(
        e,
        audit?.target ? `${method} ${audit.target}` : method,
      );
      throw new McpError(
        ErrorCode.InternalError,
        'Internal error. The server log has the details.',
      );
    } finally {
      if (audit)
        opts.audit?.({
          method,
          target: audit.target,
          argumentKeys: audit.argumentKeys,
          outcome,
          flagged,
          durationMs: Date.now() - started,
        });
    }
  }

  /** Text with a notice in front if it looks like instructions (step 7). */
  const flagText = (text: string) => {
    const labels = findInjection(text);
    return {
      labels,
      text: labels.length ? `${injectionNotice(labels)}\n\n${text}` : text,
    };
  };

  // tools/list: the same names, descriptions and JSON schemas the app uses.
  server.setRequestHandler(ListToolsRequestSchema, () =>
    guard('tools/list', () => ({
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
    })),
  );

  // tools/call: validated, timed and retried by the registry, which never
  // throws. A tool error goes back as isError, so the model can correct
  // its call; it is not a protocol error.
  server.setRequestHandler(
    CallToolRequestSchema,
    (request): Promise<CallToolResult> => {
      const { name, arguments: args } = request.params;
      let flagged: string[] = [];
      return guard(
        'tools/call',
        async () => {
          const record = await registry.execute(
            { id: `mcp-${Date.now()}`, name, input: args ?? {} },
            opts.ctx,
          );
          log?.({
            name,
            isError: record.isError,
            durationMs: record.durationMs,
          });
          // Step 7: data that looks like instructions gets a notice first.
          flagged = findInjection(record.output);
          return {
            content: [
              ...(flagged.length
                ? [{ type: 'text' as const, text: injectionNotice(flagged) }]
                : []),
              { type: 'text' as const, text: record.output },
            ],
            isError: record.isError,
          };
        },
        {
          target: name,
          argumentKeys: Object.keys(args ?? {}),
          inspect: (r) => ({ outcome: r.isError ? 'error' : 'ok', flagged }),
        },
      );
    },
  );

  // Resources (step 2): data the client can read as context.
  const resources = { db: opts.db, ctx: opts.ctx };
  // Step 4 adds campaign reports and, with documents, the report PDFs.
  server.setRequestHandler(ListResourcesRequestSchema, () =>
    guard('resources/list', () => {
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
    }),
  );
  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    // no data read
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
  /** resources/read, before the step 7 checks (see the handler below). */
  const read = async (uri: string): Promise<ReadResourceResult> => {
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
  };
  server.setRequestHandler(ReadResourceRequestSchema, (request) => {
    const { uri } = request.params;
    let flagged: string[] = [];
    return guard(
      'resources/read',
      async () => {
        const result = await read(uri);
        return {
          ...result,
          contents: result.contents.map((c) => {
            if (!('text' in c)) return c;
            const checked = flagText(c.text);
            flagged = [...new Set([...flagged, ...checked.labels])];
            return { ...c, text: checked.text };
          }),
        };
      },
      { target: uri, inspect: () => ({ flagged }) },
    );
  });

  // Prompts (step 3): conversation starters the user picks, with completion
  // of their campaign arguments.
  server.setRequestHandler(ListPromptsRequestSchema, () => ({
    prompts: PROMPTS,
  }));
  server.setRequestHandler(GetPromptRequestSchema, (request) => {
    const { name, arguments: args } = request.params;
    let flagged: string[] = [];
    return guard(
      'prompts/get',
      (): GetPromptResult => {
        const result = getPrompt(name, args, resources);
        // The embedded resources are stored data: check them like a read.
        return {
          ...result,
          messages: result.messages.map((m) => {
            if (
              m.content.type !== 'resource' ||
              !('text' in m.content.resource)
            )
              return m;
            const checked = flagText(m.content.resource.text);
            flagged = [...new Set([...flagged, ...checked.labels])];
            return {
              ...m,
              content: {
                ...m.content,
                resource: { ...m.content.resource, text: checked.text },
              },
            };
          }),
        };
      },
      {
        target: name,
        argumentKeys: Object.keys(args ?? {}),
        inspect: () => ({ flagged }),
      },
    );
  });
  server.setRequestHandler(CompleteRequestSchema, (request) =>
    guard('completion/complete', () => complete(request.params, resources)),
  );

  return server;
}
