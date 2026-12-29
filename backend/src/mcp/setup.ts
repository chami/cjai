/**
 * What both entry points need before serving: the databases (read-only), the
 * organisation, and the documents store. stdio (main.ts) and HTTP (http.ts)
 * then differ only in how messages travel.
 *
 * Settings (environment):
 *   MCP_CLIENT_ID              organisation every call runs as (required)
 *   ASSESSMENT_DATABASE_PATH   default backend/data/assessments.db
 *   DOCUMENTS_DATABASE_PATH    report PDFs (step 4), default backend/data/cjai.db;
 *                              if missing, the server runs without documents
 *   OLLAMA_BASE_URL, VOYAGE_API_KEY, EMBEDDING_DEFAULT_MODEL
 *                              embeddings for search_reports, as for the app
 *                              (the reports were embedded with Ollama, which
 *                              needs no key)
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { ConfigService } from '@nestjs/config';
import { existsSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'path';
import { AskService } from '../modules/documents/ask.service';
import { EmbeddingsService } from '../modules/documents/embeddings.service';
import { VectorStore } from '../modules/documents/vector.store';
import { fileAuditSink } from './audit-log';
import type { CallLogger, CampaignServerOptions } from './campaign-mcp-server';
import type { ReportDocuments } from './report-documents';

/**
 * Step 7: the audit log, MCP_AUDIT_PATH (default backend/data/mcp-audit.jsonl).
 * One JSON line per data request and per refused HTTP request.
 */
export const openAuditLog = () => {
  const path = resolve(
    process.env.MCP_AUDIT_PATH ?? dataFile('mcp-audit.jsonl'),
  );
  return { path, sink: fileAuditSink(path) };
};

/** Step 7: an unexpected error's details go to the server log only. */
export const logInternalError = (error: unknown, where: string) =>
  log(
    `internal error in ${where}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );

/** Logs go to stderr: on stdio, stdout belongs to the protocol. */
export const log = (message: string) =>
  console.error(`[cjai-campaigns] ${message}`);

export const logCall: CallLogger = (c) =>
  log(`${c.name} ${c.isError ? 'failed' : 'ok'} in ${c.durationMs} ms`);

const dataFile = (name: string) => resolve(__dirname, '..', '..', 'data', name);

/**
 * The report PDFs, through the app's own document classes: the store opened
 * read-only, and AskService.search() for retrieval (it never calls Claude,
 * so no Claude client is given).
 */
function openDocuments(): { documents: ReportDocuments; path: string } | null {
  const path = resolve(
    process.env.DOCUMENTS_DATABASE_PATH ?? dataFile('cjai.db'),
  );
  if (!existsSync(path)) return null;
  const settings: Record<string, string | undefined> = {
    ...process.env,
    DATABASE_PATH: path,
    DATABASE_READ_ONLY: 'true',
  };
  const config = {
    get: (key: string) => settings[key],
  } as unknown as ConfigService;
  const store = new VectorStore(config);
  const ask = new AskService(
    store,
    new EmbeddingsService(config),
    undefined as unknown as Anthropic,
    config,
  );
  return {
    path,
    documents: {
      search: (query, topK, participantIds) =>
        ask.search(query, topK, { participantIds }),
      list: () => store.list(),
      text: (id) => store.documentText(id),
    },
  };
}

/** The shared, read-only data both entry points serve from. */
export interface ServerData {
  db: DatabaseSync;
  documents?: ReportDocuments;
  /** An organisation's name, or undefined if there is no such organisation. */
  organisationName(clientId: string): string | undefined;
  /** Lines for the startup log. */
  describe: string[];
  close(): void;
}

/** Opens the databases, read-only, or throws saying what is missing. */
export function openServerData(): ServerData {
  const path = resolve(
    process.env.ASSESSMENT_DATABASE_PATH ?? dataFile('assessments.db'),
  );
  if (!existsSync(path))
    throw new Error(
      `No database at ${path}. Run "npm run db:seed" in backend.`,
    );
  // Read-only: nothing this server does can change the data.
  const db = new DatabaseSync(path, { readOnly: true });
  const docs = openDocuments();
  return {
    db,
    documents: docs?.documents,
    organisationName: (clientId) =>
      (
        db.prepare('SELECT name FROM clients WHERE id = ?').get(clientId) as
          { name: string } | undefined
      )?.name,
    describe: [
      `data: ${path} (read-only)`,
      docs
        ? `documents: ${docs.path} (read-only)`
        : 'documents: none (no documents database)',
    ],
    close: () => db.close(),
  };
}

export interface ServerSetup {
  /** What createCampaignMcpServer needs; the same for every session. */
  options: CampaignServerOptions;
  /** Lines for the startup log. */
  describe: string[];
  close(): void;
}

/**
 * stdio: one organisation for the whole process, from MCP_CLIENT_ID. The
 * client that starts the process is trusted (it runs on your machine as
 * you), so there is no token; HTTP uses tokens instead (http.ts).
 */
export function openServerSetup(): ServerSetup {
  const clientId = process.env.MCP_CLIENT_ID?.trim();
  if (!clientId) throw new Error('Set MCP_CLIENT_ID, e.g. C-01.');
  const data = openServerData();
  const organisation = data.organisationName(clientId);
  if (!organisation) {
    data.close();
    throw new Error(`Unknown organisation ${clientId}.`);
  }
  return {
    options: {
      db: () => data.db,
      ctx: { clientId, role: 'viewer' },
      organisation,
      documents: data.documents,
    },
    describe: [`ready: ${organisation} (${clientId})`, ...data.describe],
    close: () => data.close(),
  };
}
