import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fork } from 'child_process';
import { join } from 'path';
import { AssessmentDbSource } from './assessment-db.source';
import type { QueryJob, QueryReply } from './query-process';
import type { QueryResult } from './scoped-db';

export const DEFAULT_QUERY_TIMEOUT_MS = 5_000;

/** The query ran past its time limit and was stopped. */
export class QueryTimeoutError extends Error {
  constructor(ms: number) {
    super(
      `The query took longer than ${ms / 1000} s and was stopped. ` +
        'Filter on indexed columns (client_id, status, competency_id, ' +
        'participant_id) and avoid joins or functions that read every row.',
    );
  }
}

/**
 * Runs `job` in a child process and kills it if the query runs longer than
 * `timeoutMs` (counted from when the process is ready, so start-up time does
 * not eat into it). Resolves with the rows, rejects with the SQLite error, or
 * with QueryTimeoutError.
 */
export function runInChildProcess(
  job: QueryJob,
  timeoutMs: number,
): Promise<QueryResult> {
  // Compiled app: query-process.js. Tests and ts-node: query-process.ts,
  // loaded through ts-node.
  const ts = __filename.endsWith('.ts');
  const child = fork(join(__dirname, `query-process.${ts ? 'ts' : 'js'}`), {
    execArgv: ts ? ['--require', 'ts-node/register/transpile-only'] : [],
    serialization: 'advanced', // keeps numbers, nulls and BigInts as they are
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });

  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    child.on('message', (reply: QueryReply) => {
      if ('ready' in reply) {
        child.send(job);
        timer = setTimeout(() => {
          // Killing the process stops SQLite mid-query and frees the file.
          // Report the timeout once it has exited (see 'exit' below).
          timedOut = true;
          child.kill('SIGKILL');
        }, timeoutMs);
        return;
      }
      finish(() =>
        reply.ok ? resolve(reply.result) : reject(new Error(reply.message)),
      );
    });
    child.once('error', (e) => finish(() => reject(e)));
    child.once('exit', (code) =>
      finish(() =>
        reject(
          timedOut
            ? new QueryTimeoutError(timeoutMs)
            : new Error(`Query process exited (code ${code})`),
        ),
      ),
    );
  });
}

/**
 * Runs Claude's SQL for one client: in its own process, read-only, locked to
 * the client, at most maxRows rows, and killed after SQL_QUERY_TIMEOUT_MS
 * (default 5 s).
 */
@Injectable()
export class QueryRunner {
  private readonly timeoutMs: number;

  constructor(
    private readonly source: AssessmentDbSource,
    config: ConfigService,
  ) {
    this.timeoutMs =
      Number(config.get('SQL_QUERY_TIMEOUT_MS')) || DEFAULT_QUERY_TIMEOUT_MS;
  }

  run(sql: string, clientId: string, maxRows: number): Promise<QueryResult> {
    return runInChildProcess(
      { dbPath: this.source.path(), clientId, sql, maxRows },
      this.timeoutMs,
    );
  }
}
