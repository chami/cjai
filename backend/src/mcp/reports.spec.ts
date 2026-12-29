import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../modules/assessment-data/seed';
import type { ReportPassage, ToolContext } from '../modules/assistant/tools';
import type { DocumentRow } from '../modules/documents/vector.store';
import { createCampaignMcpServer } from './campaign-mcp-server';
import { RESOURCE_NOT_FOUND } from './campaign-resources';
import type { ReportDocuments } from './report-documents';

/** Module 7 step 4: the campaign report, and the report documents. */
describe('MCP reporting and documents', () => {
  let db: DatabaseSync;
  let otherParticipant: string; // one of Harbor & Pine's (C-02)
  const searches: { query: string; ids: string[] }[] = [];
  const lumen: ToolContext = { clientId: 'C-01', role: 'viewer' };

  const doc = (
    id: string,
    participantId: string,
    name: string,
  ): DocumentRow => ({
    id,
    name: `${participantId}-leadership-360.pdf`,
    mimeType: 'application/pdf',
    size: 1000,
    status: 'processed',
    charCount: 100,
    wordCount: 20,
    chunkCount: 2,
    participantId,
    participantName: name,
    assessment: 'Leadership Potential 360',
    preview: '',
    uploadedAt: '2026-12-01',
  });

  /** A fake documents store: one Lumen Freight report, one Harbor & Pine report. */
  const documents = (): ReportDocuments => ({
    list: () => [
      doc('d1', 'P-1001', 'Avery Quinlan'),
      doc('d2', otherParticipant, 'Someone Else'),
    ],
    text: (id) => (id === 'd1' ? 'Strengths: strategic vision.' : 'Private.'),
    search: (query, topK, ids) => {
      searches.push({ query, ids });
      return Promise.resolve<ReportPassage[]>([
        {
          document: 'P-1001-leadership-360.pdf',
          participantId: 'P-1001',
          participantName: 'Avery Quinlan',
          section: 'Development areas',
          score: 0.81234,
          text: 'Delegation is a development area.',
        },
      ]);
    },
  });

  const connect = async (withDocuments: boolean, ctx = lumen) => {
    const server = createCampaignMcpServer({
      db: () => db,
      ctx,
      organisation:
        ctx.clientId === 'C-01' ? 'Lumen Freight' : 'Harbor & Pine Foods',
      documents: withDocuments ? documents() : undefined,
      today: () => '2026-12-28',
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
  };
  const textOf = (r: unknown) =>
    ((r as CallToolResult).content[0] as { text: string }).text;

  beforeAll(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
    otherParticipant = (
      db
        .prepare("SELECT id FROM participants WHERE client_id = 'C-02' LIMIT 1")
        .get() as {
        id: string;
      }
    ).id;
  });
  afterAll(() => db.close());
  beforeEach(() => (searches.length = 0));

  describe('campaign_report', () => {
    it('reports the drop, what changed, departments, timing and reminders', async () => {
      const client = await connect(false);
      const result = await client.callTool({
        name: 'campaign_report',
        arguments: { campaign_id: 'CMP-0104' },
      });
      expect(result.isError).toBe(false);
      const md = textOf(result);

      expect(md).toContain(
        '# Campaign report: Q4 2026 development check-in (CMP-0104)',
      );
      expect(md).toContain('compared with CMP-0101, CMP-0102, CMP-0103');
      expect(md).toContain('This campaign: **50% (50 of 100)**');
      expect(md).toContain('Earlier campaigns: **78.3% (235 of 300)**');
      expect(md).toContain('Change: **−28.3 pts**');
      // What changed: the window and the sender, not the assessment.
      expect(md).toContain('| Window (days) | 28 | **14** |');
      expect(md).toContain('**noreply@mailer.talentcloud.example**');
      expect(md).not.toContain('| Assessment |');
      // Departments: the biggest drop first.
      const table = md.split('## By department')[1].split('##')[0];
      expect(table.split('\n')[3]).toMatch(/^\| Operations \|/);
      // Timing and reminders.
      expect(md).toMatch(
        /Completions after day 14 \(of completions\) \| [\d.]+% \(\d+ of 235\) \| 0% \(0 of 50\)/,
      );
      expect(md).toContain(
        'More than 20% bounced in: Operations 97.9% (46 of 47)',
      );
      expect(md).toContain('it does not decide causes');
      await client.close();
    });

    it('compares with the campaigns asked for', async () => {
      const client = await connect(false);
      const md = textOf(
        await client.callTool({
          name: 'campaign_report',
          arguments: { campaign_id: 'CMP-0104', compare_with: ['CMP-0103'] },
        }),
      );
      expect(md).toContain('compared with CMP-0103');
      expect(md).toContain('Earlier campaigns: **74% (74 of 100)**');
      await client.close();
    });

    it('says what would work for an unknown campaign or comparison', async () => {
      const client = await connect(false);
      for (const args of [
        { campaign_id: 'CMP-0204' },
        { campaign_id: 'CMP-0104', compare_with: ['CMP-0104'] },
      ]) {
        const r = await client.callTool({
          name: 'campaign_report',
          arguments: args,
        });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain(
          "This organisation's campaigns: CMP-0101, CMP-0102, CMP-0103, CMP-0104",
        );
      }
      await client.close();
    });

    it('is also a resource, for each campaign, and "not found" for others', async () => {
      const client = await connect(false);
      const { resources } = await client.listResources();
      const reports = resources.filter((r) =>
        r.uri.startsWith('cjai://campaign-reports/'),
      );
      expect(reports.map((r) => [r.uri, r.mimeType])).toEqual(
        ['CMP-0101', 'CMP-0102', 'CMP-0103', 'CMP-0104'].map((id) => [
          `cjai://campaign-reports/${id}`,
          'text/markdown',
        ]),
      );
      const read = await client.readResource({
        uri: 'cjai://campaign-reports/CMP-0104',
      });
      const viaTool = textOf(
        await client.callTool({
          name: 'campaign_report',
          arguments: { campaign_id: 'CMP-0104' },
        }),
      );
      expect((read.contents[0] as { text: string }).text).toBe(viaTool);

      // The first campaign has nothing before it: a report on its own.
      const first = await client.readResource({
        uri: 'cjai://campaign-reports/CMP-0101',
      });
      expect((first.contents[0] as { text: string }).text).toContain(
        'no earlier campaign to compare with',
      );

      await expect(
        client.readResource({ uri: 'cjai://campaign-reports/CMP-0204' }),
      ).rejects.toMatchObject({ code: RESOURCE_NOT_FOUND });
      await client.close();
    });
  });

  describe('documents', () => {
    it('without a documents store: no search tool and no report resources', async () => {
      const client = await connect(false);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).not.toContain('search_reports');
      const { resourceTemplates } = await client.listResourceTemplates();
      expect(resourceTemplates.map((t) => t.uriTemplate)).not.toContain(
        'cjai://reports/{participant_id}',
      );
      await client.close();
    });

    it("search_reports searches only this organisation's participants", async () => {
      const client = await connect(true);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain('search_reports');

      const result = await client.callTool({
        name: 'search_reports',
        arguments: { query: 'Avery Quinlan development areas', top_k: 3 },
      });
      expect(result.isError).toBe(false);
      expect(JSON.parse(textOf(result))).toEqual({
        passages: [
          expect.objectContaining({
            participantId: 'P-1001',
            section: 'Development areas',
            score: 0.812,
          }),
        ],
      });
      expect(searches).toHaveLength(1);
      const ids = searches[0].ids;
      expect(ids).toContain('P-1001');
      expect(ids).not.toContain(otherParticipant);
      const own = db
        .prepare(
          "SELECT COUNT(*) AS n FROM participants WHERE client_id = 'C-01'",
        )
        .get() as { n: number };
      expect(ids).toHaveLength(own.n);
      await client.close();
    });

    it("lists and reads this organisation's reports, and only those", async () => {
      const client = await connect(true);
      const { resources } = await client.listResources();
      const reports = resources.filter((r) =>
        r.uri.startsWith('cjai://reports/'),
      );
      expect(reports).toEqual([
        expect.objectContaining({
          uri: 'cjai://reports/P-1001',
          title: 'Avery Quinlan: Leadership Potential 360',
          mimeType: 'text/plain',
        }),
      ]);
      const read = await client.readResource({ uri: 'cjai://reports/P-1001' });
      expect((read.contents[0] as { text: string }).text).toBe(
        '# P-1001-leadership-360.pdf\n\nStrengths: strategic vision.',
      );
      for (const uri of [
        `cjai://reports/${otherParticipant}`, // Harbor & Pine's
        'cjai://reports/P-1002', // ours, but no report stored
        'cjai://reports/../../data',
      ])
        await expect(client.readResource({ uri })).rejects.toMatchObject({
          code: RESOURCE_NOT_FOUND,
        });
      await client.close();

      // Harbor & Pine see their own report, not Lumen Freight's.
      const harbor = await connect(true, { clientId: 'C-02', role: 'viewer' });
      const theirs = (await harbor.listResources()).resources.filter((r) =>
        r.uri.startsWith('cjai://reports/'),
      );
      expect(theirs.map((r) => r.uri)).toEqual([
        `cjai://reports/${otherParticipant}`,
      ]);
      await harbor.close();
    });
  });
});
