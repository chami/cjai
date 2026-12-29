/**
 * Module 7, step 7: the audit log. One JSON line per MCP request and per
 * refused HTTP request, appended to a file (default backend/data/mcp-audit.jsonl):
 * who (token, user, organisation, role), what (method and target), when,
 * how it went, and whether returned data looked like a prompt injection.
 *
 * What it never holds: tokens, argument values (a search query may name a
 * person), or returned content. It records that P-1001's report was read and
 * by whom, not what it said.
 */
import { appendFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';

export type AuditOutcome =
  /** Answered. */
  | 'ok'
  /** Answered with a tool error the model can act on (bad input, unknown ID). */
  | 'error'
  /** Refused: not found, invalid request, or an HTTP refusal (401, 403, 429…). */
  | 'refused'
  /** Failed inside the server (details in the server log, not here). */
  | 'failed';

export interface AuditEvent {
  time: string;
  transport: 'stdio' | 'http';
  /** The token's public ID (HTTP); absent on stdio. */
  tokenId?: string;
  user?: string;
  organisation?: string;
  role?: string;
  /** The MCP method (tools/call, resources/read…) or "http" for a refusal. */
  method: string;
  /** Tool or prompt name, resource URI, or the HTTP status. */
  target?: string;
  /** Names of the arguments sent, never their values. */
  argumentKeys?: string[];
  outcome: AuditOutcome;
  /** Instruction-like phrases found in the data returned (see injection.ts). */
  flagged?: string[];
  durationMs?: number;
}

/** What the MCP server knows about a request; the caller adds who it was. */
export type RequestAudit = Pick<
  AuditEvent,
  'method' | 'target' | 'argumentKeys' | 'outcome' | 'flagged' | 'durationMs'
>;

/** Where audit events go. A function, so tests can collect them. */
export type AuditSink = (event: Omit<AuditEvent, 'time'>) => void;

/** An append-only JSON-lines file. */
export function fileAuditSink(path: string): AuditSink {
  mkdirSync(dirname(path), { recursive: true });
  return (event) =>
    appendFileSync(
      path,
      `${JSON.stringify({ time: new Date().toISOString(), ...event })}\n`,
      { mode: 0o600 },
    );
}
