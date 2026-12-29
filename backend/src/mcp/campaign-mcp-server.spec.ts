import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { seedAssessmentDatabase } from '../modules/assessment-data/seed';
import type { ToolContext } from '../modules/assistant/tools';
import { createCampaignMcpServer, SERVER_NAME } from './campaign-mcp-server';
import { RESOURCE_NOT_FOUND } from './campaign-resources';

/** The text of a tool result (our tools return one text block). */
const textOf = (r: unknown) =>
  ((r as CallToolResult).content[0] as { text: string }).text;

/**
 * The server through a real MCP client, as Claude Code would use it. The
 * in-memory transport carries the same JSON-RPC messages as stdio, without
 * a separate process.
 */
describe('campaign MCP server', () => {
  let db: DatabaseSync;
  let client: Client;
  const calls: string[] = [];

  const connect = async (ctx: ToolContext, organisation: string) => {
    const server = createCampaignMcpServer(
      { db: () => db, ctx, organisation },
      (c) => calls.push(`${c.name}:${c.isError ? 'error' : 'ok'}`),
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), c.connect(clientSide)]);
    return c;
  };

  beforeAll(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
  });
  beforeEach(async () => {
    calls.length = 0;
    client = await connect(
      { clientId: 'C-01', role: 'viewer' },
      'Lumen Freight',
    );
  });
  afterEach(() => client.close());
  afterAll(() => db.close());

  it('introduces itself on initialize: name, capabilities, instructions', () => {
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
    expect(client.getServerCapabilities()).toEqual({
      tools: {},
      resources: {},
      prompts: {},
      completions: {},
    });
    expect(client.getInstructions()).toContain('Lumen Freight');
  });

  describe('prompts (step 3)', () => {
    /** The messages of a prompt, as [kind, text or uri]. */
    const messagesOf = async (name: string, args?: Record<string, string>) => {
      const r = await client.getPrompt({ name, arguments: args });
      return {
        description: r.description,
        messages: r.messages.map((m) => {
          const c = m.content as
            | { type: 'text'; text: string }
            | { type: 'resource'; resource: { uri: string; text: string } };
          return c.type === 'text'
            ? ['text', c.text]
            : ['resource', c.resource.uri, c.resource.text];
        }),
      };
    };

    it('lists the two prompts with their arguments', async () => {
      const { prompts } = await client.listPrompts();
      expect(
        prompts.map((p) => [
          p.name,
          p.arguments?.map((a) => `${a.name}${a.required ? '*' : ''}`),
        ]),
      ).toEqual([
        ['investigate_drop', ['campaign_id']],
        ['compare_campaigns', ['campaign_a*', 'campaign_b*']],
      ]);
    });

    it('investigate_drop: the latest campaign by default, with its data and a method', async () => {
      const { description, messages } = await messagesOf('investigate_drop');
      expect(description).toContain('CMP-0104');
      // The schema and the campaign are embedded, read now from this organisation.
      expect(messages.map((m) => m.slice(0, 2))).toEqual([
        ['resource', 'cjai://campaigns/schema'],
        ['resource', 'cjai://campaigns/CMP-0104'],
        ['text', expect.stringContaining('Investigate why CMP-0104')],
      ]);
      expect(JSON.parse(messages[1][2])).toMatchObject({ completion_rate: 50 });
      expect(messages[2][1]).toContain('list 3-5 distinct hypotheses');
      expect(messages[2][1]).toContain('not a cause of the drop');
    });

    it('investigate_drop: a chosen campaign, matched loosely', async () => {
      const { messages } = await messagesOf('investigate_drop', {
        campaign_id: ' cmp-0103 ',
      });
      expect(messages[1][1]).toBe('cjai://campaigns/CMP-0103');
    });

    it('compare_campaigns: both campaigns embedded', async () => {
      const { messages } = await messagesOf('compare_campaigns', {
        campaign_a: 'CMP-0103',
        campaign_b: 'CMP-0104',
      });
      expect(messages.map((m) => m.slice(0, 2))).toEqual([
        ['resource', 'cjai://campaigns/CMP-0103'],
        ['resource', 'cjai://campaigns/CMP-0104'],
        ['text', expect.stringContaining('Compare CMP-0103')],
      ]);
    });

    it('refuses bad arguments with a message the user can act on', async () => {
      const refused = (name: string, args?: Record<string, string>) =>
        expect(client.getPrompt({ name, arguments: args })).rejects.toThrow(
          expect.objectContaining({ code: ErrorCode.InvalidParams }) as Error,
        );
      await refused('investigate_drop', { campaign_id: 'CMP-0204' }); // not ours
      await expect(
        client.getPrompt({
          name: 'investigate_drop',
          arguments: { campaign_id: 'CMP-0204' },
        }),
      ).rejects.toThrow(/campaigns: CMP-0101, CMP-0102, CMP-0103, CMP-0104/);
      await refused('compare_campaigns', { campaign_a: 'CMP-0104' });
      await refused('compare_campaigns', {
        campaign_a: 'CMP-0104',
        campaign_b: 'CMP-0104',
      });
      await refused('delete_everything');
    });

    it('completes campaign arguments by ID or by name, most recent first', async () => {
      const values = async (
        ref:
          | { type: 'ref/prompt'; name: string }
          | { type: 'ref/resource'; uri: string },
        name: string,
        value: string,
      ) =>
        (await client.complete({ ref, argument: { name, value } })).completion
          .values;
      const prompt = { type: 'ref/prompt' as const, name: 'compare_campaigns' };

      expect(await values(prompt, 'campaign_a', 'CMP-01')).toEqual([
        'CMP-0104',
        'CMP-0103',
        'CMP-0102',
        'CMP-0101',
      ]);
      expect(await values(prompt, 'campaign_b', 'q4')).toEqual(['CMP-0104']);
      // The resource template's {campaign_id} too.
      expect(
        await values(
          { type: 'ref/resource', uri: 'cjai://campaigns/{campaign_id}' },
          'campaign_id',
          'cmp-0102',
        ),
      ).toEqual(['CMP-0102']);
      // Never another organisation's IDs, and nothing for other arguments.
      expect(await values(prompt, 'campaign_a', 'CMP-02')).toEqual([]);
      expect(
        await values({ type: 'ref/prompt', name: 'other' }, 'x', ''),
      ).toEqual([]);
    });
  });

  describe('resources (step 2)', () => {
    const readText = async (uri: string, c = client) => {
      const r = await c.readResource({ uri });
      return (r.contents[0] as { text: string }).text;
    };

    it("lists the schema and this organisation's campaigns", async () => {
      const { resources } = await client.listResources();
      // Step 4 adds a report per campaign after these (see reports.spec.ts).
      expect(
        resources
          .filter((r) => r.uri.startsWith('cjai://campaigns/'))
          .map((r) => [r.uri, r.mimeType]),
      ).toEqual([
        ['cjai://campaigns/schema', 'text/plain'],
        ['cjai://campaigns/CMP-0101', 'application/json'],
        ['cjai://campaigns/CMP-0102', 'application/json'],
        ['cjai://campaigns/CMP-0103', 'application/json'],
        ['cjai://campaigns/CMP-0104', 'application/json'],
      ]);
      expect(resources[4].title).toBe('Q4 2026 development check-in');
    });

    it('offers a URI template for any campaign', async () => {
      const { resourceTemplates } = await client.listResourceTemplates();
      expect(resourceTemplates[0]).toMatchObject({
        uriTemplate: 'cjai://campaigns/{campaign_id}',
        mimeType: 'application/json',
      });
      // Step 4 adds cjai://campaign-reports/{campaign_id} after it.
      expect(resourceTemplates.map((t) => t.uriTemplate)).toEqual([
        'cjai://campaigns/{campaign_id}',
        'cjai://campaign-reports/{campaign_id}',
      ]);
    });

    it('reads one campaign: settings, totals and departments', async () => {
      const q4 = JSON.parse(await readText('cjai://campaigns/CMP-0104')) as {
        window_days: number;
        reminder_sender: string;
        invited: number;
        completion_rate: number;
        by_department: { department: string; completion_rate: number }[];
      };
      expect(q4).toMatchObject({
        window_days: 14,
        invited: 100,
        completion_rate: 50,
        reminder_sender: 'noreply@mailer.talentcloud.example',
      });
      const ops = q4.by_department.find((d) => d.department === 'Operations')!;
      expect(ops.completion_rate).toBeLessThan(40);
    });

    it('reads the schema, so the model knows what the columns mean', async () => {
      const text = await readText('cjai://campaigns/schema');
      expect(text).toContain('CREATE TABLE campaign_invitations');
      expect(text).toContain('expired:   the campaign closed first');
    });

    it("treats another organisation's campaign, and unknown URIs, as not found", async () => {
      for (const uri of [
        'cjai://campaigns/CMP-0204', // Harbor & Pine's
        'cjai://campaigns/CMP-9999',
        'cjai://campaigns/../participants',
        'file:///etc/passwd',
      ]) {
        await expect(client.readResource({ uri })).rejects.toMatchObject({
          code: RESOURCE_NOT_FOUND,
        });
      }
      const harbor = await connect(
        { clientId: 'C-02', role: 'viewer' },
        'Harbor & Pine Foods',
      );
      const { resources } = await harbor.listResources();
      expect(resources.map((r) => r.uri)).not.toContain(
        'cjai://campaigns/CMP-0104',
      );
      const own = JSON.parse(
        await readText('cjai://campaigns/CMP-0204', harbor),
      ) as { id: string };
      expect(own.id).toBe('CMP-0204');
      await harbor.close();
    });
  });

  it('lists the campaign tools with their JSON schemas, marked read-only', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'list_campaigns',
      'completion_breakdown',
      'completion_timing',
      'reminder_delivery',
      'campaign_report', // step 4; search_reports only with documents
    ]);
    const breakdown = tools.find((t) => t.name === 'completion_breakdown')!;
    expect(breakdown.inputSchema).toMatchObject({
      type: 'object',
      required: ['campaign_ids', 'by'],
    });
    for (const t of tools)
      expect(t.annotations).toMatchObject({ readOnlyHint: true });
  });

  it('calls a tool and returns its result as text', async () => {
    const result = await client.callTool({
      name: 'list_campaigns',
      arguments: {},
    });
    expect(result.isError).toBe(false);
    const rows = JSON.parse(textOf(result)) as {
      id: string;
      completion_rate: number;
    }[];
    expect(rows.map((r) => [r.id, r.completion_rate])).toEqual([
      ['CMP-0101', 81],
      ['CMP-0102', 80],
      ['CMP-0103', 74],
      ['CMP-0104', 50],
    ]);
    expect(calls).toEqual(['list_campaigns:ok']);
  });

  it('returns bad arguments as a tool error the model can fix, not a protocol error', async () => {
    const result = await client.callTool({
      name: 'completion_breakdown',
      arguments: { campaign_ids: ['Q4'], by: 'team' },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/campaign_ids\[0\]/);
    expect(textOf(result)).toMatch(/by/);

    const unknown = await client.callTool({
      name: 'drop_table',
      arguments: {},
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('unknown tool');
  });

  it('only ever sees the organisation it was started for', async () => {
    const other = await client.callTool({
      name: 'completion_timing',
      arguments: { campaign_ids: ['CMP-0204'] }, // Harbor & Pine's
    });
    expect(other.isError).toBe(true);
    expect(textOf(other)).toContain('Unknown campaign CMP-0204');

    // Extra arguments (e.g. a client_id) are refused by the schema.
    const sneaky = await client.callTool({
      name: 'list_campaigns',
      arguments: { client_id: 'C-02' },
    });
    expect(sneaky.isError).toBe(true);

    const harbor = await connect(
      { clientId: 'C-02', role: 'viewer' },
      'Harbor & Pine Foods',
    );
    const rows = JSON.parse(
      textOf(await harbor.callTool({ name: 'list_campaigns', arguments: {} })),
    ) as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual([
      'CMP-0201',
      'CMP-0202',
      'CMP-0203',
      'CMP-0204',
    ]);
    await harbor.close();
  });
});

/**
 * End to end over stdio: starts src/mcp/main.ts as its own process, exactly
 * as Claude Code does from .mcp.json, on a seeded database file.
 */
describe('campaign MCP server over stdio', () => {
  const backend = resolve(__dirname, '..', '..');
  let dir: string;
  let dbPath: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cjai-mcp-'));
    dbPath = join(dir, 'assessments.db');
    const db = new DatabaseSync(dbPath);
    seedAssessmentDatabase(db);
    db.close();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const start = (env: Record<string, string>) =>
    new StdioClientTransport({
      command: process.execPath,
      args: ['-r', 'ts-node/register/transpile-only', 'src/mcp/main.ts'],
      cwd: backend,
      env: {
        ...(Object.fromEntries(
          Object.entries(process.env).filter(([, v]) => v !== undefined),
        ) as Record<string, string>),
        ASSESSMENT_DATABASE_PATH: dbPath,
        // No documents database here: the server runs without documents.
        DOCUMENTS_DATABASE_PATH: join(dir, 'missing.db'),
        // Step 7: the audit log goes to the temp folder, not backend/data.
        MCP_AUDIT_PATH: join(dir, 'audit.jsonl'),
        ...env,
      },
      stderr: 'pipe',
    });

  it('starts, lists and calls tools, and logs to stderr only', async () => {
    const transport = start({ MCP_CLIENT_ID: 'C-01' });
    let stderr = '';
    transport.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    const client = new Client({ name: 'stdio-test', version: '1.0.0' });
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(5);
    const { resources } = await client.listResources();
    expect(resources).toHaveLength(9); // schema, 4 campaigns, 4 reports
    const result = await client.callTool({
      name: 'reminder_delivery',
      arguments: { campaign_ids: ['CMP-0104'], by_department: true },
    });
    const ops = (
      JSON.parse(textOf(result)) as {
        department: string;
        bounce_rate: number;
      }[]
    ).find((r) => r.department === 'Operations')!;
    expect(ops.bounce_rate).toBeGreaterThan(85);

    await client.close();
    expect(stderr).toContain('ready: Lumen Freight (C-01)');
    expect(stderr).toContain('reminder_delivery ok');
    // One audit line per data request; argument values are not in it.
    const audit = readFileSync(join(dir, 'audit.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(audit).toContainEqual(
      expect.objectContaining({
        transport: 'stdio',
        organisation: 'C-01',
        method: 'tools/call',
        target: 'reminder_delivery',
        argumentKeys: ['campaign_ids', 'by_department'],
        outcome: 'ok',
      }),
    );
    expect(JSON.stringify(audit)).not.toContain('CMP-0104');
  }, 60_000); // starts a real ts-node process: slow when the whole suite runs at once

  it('refuses to start for an unknown organisation', async () => {
    const transport = start({ MCP_CLIENT_ID: 'C-99' });
    let stderr = '';
    transport.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    const client = new Client({ name: 'stdio-test', version: '1.0.0' });
    await expect(client.connect(transport)).rejects.toThrow();
    expect(stderr).toContain('Unknown organisation C-99');
  }, 60_000); // starts a real ts-node process: slow when the whole suite runs at once
});
