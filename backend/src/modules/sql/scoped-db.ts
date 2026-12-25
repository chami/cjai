/**
 * Runs Claude's SQL so it cannot change data or see another client's rows,
 * whatever the SQL says. Built for large data: nothing is copied.
 *
 * 1. Claude's own filter: the SQL must filter every client-owned table by
 *    :clientKey (checked in sql-guard.ts), and runQuery binds the caller's
 *    client id to it. This is what normally does the filtering, using the
 *    client_id indexes.
 * 2. Backstop, filtered views: on the per-question connection, the names
 *    clients, participants, assignments and scores are TEMP views that keep
 *    only the caller's rows (SQLite looks in temp before main). If the SQL's
 *    filter is wrong ("... OR 1=1"), the views still hold. This is SQLite's
 *    stand-in for row-level security in Postgres.
 * 3. Authorizer: SQLite asks it about every operation. It allows only SELECT,
 *    reading columns and calling functions, and refuses reading the real
 *    client-owned tables except through the views (so "main.participants"
 *    fails). Tables outside Ask Data's list are refused. Writes, PRAGMA,
 *    ATTACH and sqlite_master are refused.
 * 4. The connection is opened read-only, and at most maxRows rows are read.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  ALLOWED_TABLES,
  CLIENT_COLUMNS,
  CLIENT_KEY,
  stripLiteralsAndComments,
} from './sql-guard';

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
}

/**
 * SQLite authorizer codes (fixed by SQLite). Node 24 has
 * DatabaseSync.setAuthorizer, but the installed @types/node does not describe
 * it yet, so it is typed here.
 */
const SQLITE_OK = 0;
const SQLITE_DENY = 1;
const SQLITE_READ = 20;
const SQLITE_SELECT = 21;
const SQLITE_FUNCTION = 31;
type Authorizer = (
  action: number,
  table: string | null,
  column: string | null,
  database: string | null,
  viaView: string | null,
) => number;
type WithAuthorizer = { setAuthorizer(cb: Authorizer | null): void };

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Locks a fresh connection to one client. Call once per question on a new
 * connection, and close it afterwards: the views and authorizer stay on it.
 */
export function scopeToClient(db: DatabaseSync, clientId: string): void {
  for (const [table, column] of Object.entries(CLIENT_COLUMNS)) {
    db.exec(
      `CREATE TEMP VIEW ${table} AS
         SELECT * FROM main.${table} WHERE ${column} = ${quote(clientId)}`,
    );
  }

  const allowed = new Set([SQLITE_SELECT, SQLITE_READ, SQLITE_FUNCTION]);
  (db as unknown as WithAuthorizer).setAuthorizer(
    (action, table, _column, database, viaView) => {
      if (!allowed.has(action)) return SQLITE_DENY;
      if (action !== SQLITE_READ) return SQLITE_OK;
      const name = table?.toLowerCase() ?? '';
      if (name.startsWith('sqlite_')) return SQLITE_DENY;
      // Only Ask Data's own tables: other tables in the file (e.g. campaigns)
      // have no filtered view here, so they are refused outright. (SQLite
      // names the real table or view on every read, also inside CTEs, but
      // leaves the database empty for COUNT(*), so the name alone decides.)
      if (!ALLOWED_TABLES.includes(name)) return SQLITE_DENY;
      // A real client-owned table may only be read by one of our views.
      if (database === 'main' && !viaView && name in CLIENT_COLUMNS) {
        return SQLITE_DENY;
      }
      return SQLITE_OK;
    },
  );
}

/**
 * Runs one SELECT with :clientKey bound to the client id, and reads at most
 * maxRows rows.
 */
export function runQuery(
  db: DatabaseSync,
  sql: string,
  clientId: string,
  maxRows: number,
): QueryResult {
  const stmt = db.prepare(sql);
  const columns = stmt.columns().map((c) => c.name);
  const rowsOf = stripLiteralsAndComments(sql).includes(`:${CLIENT_KEY}`)
    ? stmt.iterate({ [CLIENT_KEY]: clientId })
    : stmt.iterate();
  const rows: Record<string, unknown>[] = [];
  let truncated = false;
  for (const row of rowsOf) {
    if (rows.length === maxRows) {
      truncated = true;
      break;
    }
    rows.push({ ...(row as Record<string, unknown>) });
  }
  return { columns, rows, truncated };
}
