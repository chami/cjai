/**
 * Module 7, step 4 (documents): the assessment report PDFs.
 *
 *   tool      search_reports { query, top_k? }    semantic search (Module 5's tool)
 *   resource  cjai://reports/{participant_id}      a participant's full report text
 *
 * The reports live in the documents store (data/cjai.db), not per
 * organisation, so every access is limited to this organisation's
 * participants: their reports are listed, read and searched; anyone else's
 * are "not found".
 */
import {
  McpError,
  type ReadResourceResult,
  type Resource,
  type ResourceTemplate,
} from '@modelcontextprotocol/sdk/types.js';
import type { ReportPassage } from '../modules/assistant/tools';
import type { DocumentRow } from '../modules/documents/vector.store';
import { RESOURCE_NOT_FOUND, type ResourceDeps } from './campaign-resources';

/** What the server needs from the documents store (easy to fake in tests). */
export interface ReportDocuments {
  /** Best passages for a query, among these participants' reports only. */
  search(
    query: string,
    topK: number,
    participantIds: string[],
  ): Promise<ReportPassage[]>;
  /** Every stored document (filtered here by participant). */
  list(): DocumentRow[];
  /** A document's full text. */
  text(documentId: string): string | undefined;
}

export const REPORT_TEMPLATE = 'cjai://reports/{participant_id}';
const REPORT_URI = /^cjai:\/\/reports\/(P-\d{4})$/;
const reportUri = (participantId: string) => `cjai://reports/${participantId}`;

/** This organisation's participants: id → name. */
function participants({ db, ctx }: ResourceDeps): Map<string, string> {
  const rows = db()
    .prepare('SELECT id, full_name FROM participants WHERE client_id = ?')
    .all(ctx.clientId) as { id: string; full_name: string }[];
  return new Map(rows.map((r) => [r.id, r.full_name]));
}

/** This organisation's processed reports, grouped by participant. */
function ownReports(docs: ReportDocuments, deps: ResourceDeps) {
  const own = participants(deps);
  const byParticipant = new Map<string, DocumentRow[]>();
  for (const d of docs.list())
    if (d.status === 'processed' && d.participantId && own.has(d.participantId))
      byParticipant.set(d.participantId, [
        ...(byParticipant.get(d.participantId) ?? []),
        d,
      ]);
  return { own, byParticipant };
}

export function listReportResources(
  docs: ReportDocuments,
  deps: ResourceDeps,
): Resource[] {
  const { own, byParticipant } = ownReports(docs, deps);
  return [...byParticipant.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, rows]) => ({
      uri: reportUri(id),
      name: `report-${id}`,
      title: `${own.get(id)}: ${[...new Set(rows.map((r) => r.assessment ?? r.name))].join(', ')}`,
      description: `The full text of ${own.get(id)}'s assessment report${rows.length > 1 ? 's' : ''}.`,
      mimeType: 'text/plain',
    }));
}

export function reportTemplates(): ResourceTemplate[] {
  return [
    {
      uriTemplate: REPORT_TEMPLATE,
      name: 'report',
      title: 'Assessment report by participant',
      description:
        "The full text of one participant's assessment report, e.g. cjai://reports/P-1001.",
      mimeType: 'text/plain',
    },
  ];
}

/** The report text for a cjai://reports/… URI, or "not found". */
export function readReport(
  uri: string,
  docs: ReportDocuments,
  deps: ResourceDeps,
): ReadResourceResult {
  const id = REPORT_URI.exec(uri)?.[1];
  const rows = id ? ownReports(docs, deps).byParticipant.get(id) : undefined;
  if (!rows?.length)
    // Another organisation's participant looks exactly like a missing one.
    throw new McpError(RESOURCE_NOT_FOUND, `Resource not found: ${uri}`, {
      uri,
    });
  const text = rows
    .map((d) => `# ${d.name}\n\n${docs.text(d.id) ?? ''}`.trim())
    .join('\n\n');
  return { contents: [{ uri, mimeType: 'text/plain', text }] };
}
