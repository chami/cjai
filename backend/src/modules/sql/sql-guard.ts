/**
 * First line of defence for SQL written by Claude: a cheap text check that
 * rejects anything that is not a single read-only SELECT over the assessment
 * tables, and (checkClientFilter) SQL that does not filter every client-owned
 * table by :clientKey. It is deliberately strict and gives Claude a clear
 * error message it can fix. The backstop is in scoped-db.ts (filtered views
 * plus an SQLite authorizer), which holds even if a check here is fooled.
 */
import { ASSESSMENT_TABLES } from '../assessment-data/schema';

export class SqlRejectedError extends Error {}

export const ALLOWED_TABLES: readonly string[] = ASSESSMENT_TABLES;

const FORBIDDEN = [
  'insert',
  'update',
  'delete',
  'drop',
  'alter',
  'create',
  'attach',
  'detach',
  'pragma',
  'vacuum',
  'reindex',
  'analyze',
  'begin',
  'commit',
  'rollback',
  'savepoint',
  'release',
  'load_extension',
];

/**
 * Blanks out string literals, quoted identifiers and comments so keywords
 * inside them (a department called 'Drop Shipping') are not mistaken for SQL.
 */
export function stripLiteralsAndComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
    } else if (ch === "'" || ch === '"' || ch === '`') {
      // Doubled quotes ('' or "") are an escaped quote inside the literal.
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === ch && sql[j + 1] === ch) j += 2;
        else if (sql[j] === ch) break;
        else j++;
      }
      out += ch === "'" ? "''" : `${ch}q${ch}`;
      i = j + 1;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** Names defined in a WITH clause, e.g. "WITH open AS (...)" gives ["open"]. */
function cteNames(stripped: string): Set<string> {
  const names = new Set<string>();
  const re =
    /(?:\bwith|,)\s*(?:recursive\s+)?([a-z_]\w*)\s*(?:\([^)]*\))?\s*as\s*\(/gi;
  for (const m of stripped.matchAll(re)) names.add(m[1].toLowerCase());
  return names;
}

/**
 * Returns the cleaned SQL (trimmed, without a trailing semicolon) or throws
 * SqlRejectedError explaining what is wrong.
 */
export function checkSql(sql: string): string {
  const cleaned = sql.trim().replace(/;\s*$/, '').trim();
  if (!cleaned) throw new SqlRejectedError('The query is empty.');
  if (cleaned.length > 5_000) {
    throw new SqlRejectedError('The query is too long (5000 characters max).');
  }

  const stripped = stripLiteralsAndComments(cleaned);
  const lower = stripped.toLowerCase();

  if (lower.includes(';')) {
    throw new SqlRejectedError('Only one statement is allowed.');
  }
  if (!/^\s*(select|with)\b/.test(lower)) {
    throw new SqlRejectedError('Only SELECT queries are allowed.');
  }
  for (const word of FORBIDDEN) {
    if (new RegExp(`\\b${word}\\b`).test(lower)) {
      throw new SqlRejectedError(
        `"${word.toUpperCase()}" is not allowed: the query must only read data.`,
      );
    }
  }
  if (/\bwith\s+recursive\b/.test(lower)) {
    throw new SqlRejectedError('Recursive queries are not allowed.');
  }

  const ctes = cteNames(stripped);
  for (const m of stripped.matchAll(/\b(?:from|join)\s+([a-z_][\w.]*)/gi)) {
    const name = m[1].toLowerCase();
    if (name.includes('.')) {
      throw new SqlRejectedError(
        `Use table names without a schema prefix (got "${m[1]}").`,
      );
    }
    if (!ALLOWED_TABLES.includes(name) && !ctes.has(name)) {
      throw new SqlRejectedError(
        `Unknown table "${m[1]}". Allowed tables: ${ALLOWED_TABLES.join(', ')}.`,
      );
    }
  }
  return cleaned;
}

/** The one parameter Claude may use; the app binds the caller's client id. */
export const CLIENT_KEY = 'clientKey';

/** Client-owned tables and the column that holds the client id. */
export const CLIENT_COLUMNS: Record<string, string> = {
  clients: 'id',
  participants: 'client_id',
  assignments: 'client_id',
  scores: 'client_id',
};

/** Words that can follow a table name but are not an alias. */
const NOT_ALIAS = new Set([
  'where',
  'join',
  'inner',
  'left',
  'right',
  'full',
  'cross',
  'natural',
  'outer',
  'on',
  'using',
  'group',
  'order',
  'limit',
  'having',
  'union',
  'intersect',
  'except',
  'window',
  'as',
]);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Checks that SQL already accepted by checkSql filters every use of a
 * client-owned table with "<table or alias>.<client column> = :clientKey"
 * (a bare "client_id = :clientKey" counts for an unaliased table), and uses
 * no parameter other than :clientKey. Throws SqlRejectedError otherwise.
 *
 * A text check cannot follow every SQL form (comma joins, for example), so
 * it is here to make Claude write the filter; scoped-db.ts enforces it.
 */
export function checkClientFilter(sql: string): void {
  const stripped = stripLiteralsAndComments(sql);

  const params = stripped.match(/\?\d*|(?<![\w:])[:@$][a-z_]\w*/gi) ?? [];
  const wrong = params.filter((p) => p !== `:${CLIENT_KEY}`);
  if (wrong.length) {
    throw new SqlRejectedError(
      `Only the :${CLIENT_KEY} parameter is allowed (found ${wrong.join(', ')}).`,
    );
  }

  const lower = stripped.toLowerCase();
  const key = `:${CLIENT_KEY.toLowerCase()}`;
  // How many filters of each form the query contains; each use of a table
  // needs one of its own.
  const available = new Map<string, number>();
  const count = (re: RegExp) => (lower.match(re) ?? []).length;
  const filters = (qualifier: string | null, column: string) => {
    const col = qualifier
      ? `\\b${escapeRe(qualifier)}\\s*\\.\\s*${column}`
      : `(?<![\\w.])${column}`;
    const id = `${qualifier ?? ''}.${column}`;
    if (!available.has(id)) {
      available.set(
        id,
        count(new RegExp(`${col}\\s*=\\s*${key}\\b`, 'g')) +
          count(new RegExp(`${key}\\s*=\\s*${col}\\b`, 'g')),
      );
    }
    return id;
  };
  const take = (id: string) => {
    const n = available.get(id) ?? 0;
    if (n > 0) available.set(id, n - 1);
    return n > 0;
  };

  const ref = /\b(?:from|join)\s+([a-z_]\w*)(?:\s+(?:as\s+)?([a-z_]\w*))?/g;
  for (const m of lower.matchAll(ref)) {
    const table = m[1];
    const column = CLIENT_COLUMNS[table];
    if (!column) continue;
    const alias = m[2] && !NOT_ALIAS.has(m[2]) ? m[2] : null;
    const qualifier = alias ?? table;
    const ok =
      take(filters(qualifier, column)) ||
      (!alias && take(filters(null, column)));
    if (!ok) {
      throw new SqlRejectedError(
        `Every use of ${table} must be filtered with ${qualifier}.${column} = :${CLIENT_KEY} ` +
          '(also inside subqueries and WITH clauses).',
      );
    }
  }
}
