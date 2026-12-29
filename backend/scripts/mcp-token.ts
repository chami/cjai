/**
 * Issue, list and revoke access tokens for the MCP HTTP server (Module 7,
 * step 6). Tokens are stored as hashes in MCP_TOKENS_PATH (default
 * backend/data/mcp-tokens.json); a new token is printed once, here only.
 *
 *   npm run mcp:token -- issue --client C-01 --role viewer --user ana [--days 30] [--scopes campaigns:read,reports:read]
 *   npm run mcp:token -- list
 *   npm run mcp:token -- revoke tok_3f9a1c2b
 */
import { existsSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'path';
import { TokenStore, type Scope } from '../src/mcp/token-store';
import { ROLES, type Role } from '../src/modules/assistant/tools';

const store = new TokenStore(
  resolve(
    process.env.MCP_TOKENS_PATH ??
      resolve(__dirname, '..', 'data', 'mcp-tokens.json'),
  ),
);
const [command, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

/** The organisation must exist, or the token would be useless. */
function checkOrganisation(clientId: string) {
  const path = resolve(
    process.env.ASSESSMENT_DATABASE_PATH ??
      resolve(__dirname, '..', 'data', 'assessments.db'),
  );
  if (!existsSync(path)) return; // nothing to check against
  const db = new DatabaseSync(path, { readOnly: true });
  const row = db.prepare('SELECT name FROM clients WHERE id = ?').get(clientId);
  db.close();
  if (!row) fail(`Unknown organisation ${clientId}.`);
}

if (command === 'issue') {
  const clientId = flag('client') ?? fail('--client is required, e.g. C-01.');
  const role = (flag('role') ?? 'viewer') as Role;
  if (!ROLES.includes(role))
    fail(`--role must be one of: ${ROLES.join(', ')}.`);
  const user =
    flag('user') ?? fail('--user is required (who the token is for).');
  checkOrganisation(clientId);
  try {
    const { token, record } = store.issue({
      clientId,
      role,
      user,
      days: flag('days') ? Number(flag('days')) : undefined,
      scopes: flag('scopes')
        ?.split(',')
        .map((s) => s.trim()) as Scope[] | undefined,
    });
    console.log(
      `Issued ${record.id} for ${record.user}: ${record.clientId}, ${record.role}, ` +
        `${record.scopes.join(' ')}, expires ${record.expiresAt}`,
    );
    console.log('Token (shown once, store it safely):');
    console.log(token);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
} else if (command === 'list') {
  const rows = store.list().map(({ hash: _hash, ...r }) => ({
    ...r,
    expired: Date.parse(r.expiresAt) < Date.now(),
  }));
  if (rows.length) console.table(rows);
  else console.log('No tokens.');
} else if (command === 'revoke') {
  const id = rest[0] ?? fail('Usage: revoke <token id>');
  console.log(store.revoke(id) ? `Revoked ${id}.` : `No token ${id}.`);
} else {
  fail('Usage: mcp:token issue|list|revoke (see scripts/mcp-token.ts)');
}
