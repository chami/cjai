/**
 * Runs one query in a separate Node process (started by query-runner.ts).
 *
 * node:sqlite is synchronous: a slow query on the main thread would freeze the
 * whole server, and a worker thread cannot be stopped while SQLite is working
 * (terminate() waits for the query to finish). A child process can be killed
 * at once, which stops the query and releases the database file.
 *
 * The process opens its own read-only connection and applies the same
 * per-client lock-down (views + authorizer) as everywhere else.
 */
import { DatabaseSync } from 'node:sqlite';
import { runQuery, scopeToClient, type QueryResult } from './scoped-db';

export interface QueryJob {
  dbPath: string;
  clientId: string;
  sql: string;
  maxRows: number;
}

export type QueryReply =
  | { ready: true }
  | { ok: true; result: QueryResult }
  | { ok: false; message: string };

function run(job: QueryJob): QueryReply {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(job.dbPath, { readOnly: true });
    scopeToClient(db, job.clientId);
    return {
      ok: true,
      result: runQuery(db, job.sql, job.clientId, job.maxRows),
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  } finally {
    db?.close();
  }
}

// Only when started as a child process with an IPC channel.
if (process.send) {
  process.once('message', (job: QueryJob) => {
    process.send!(run(job), () => process.exit(0));
  });
  process.send({ ready: true }); // the time limit starts now
}
