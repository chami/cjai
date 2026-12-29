/**
 * Runs the campaign MCP server over Streamable HTTP (steps 5 and 6).
 *
 *   npm run mcp:http                          → http://127.0.0.1:8090/mcp
 *
 * Every request needs a bearer token, which says who is calling: its
 * organisation, role and scopes (see token-store.ts). Issue one with
 *   npm run mcp:token -- issue --client C-01 --role viewer --user ana
 * and connect Claude Code with
 *   claude mcp add --transport http cjai-campaigns-http http://127.0.0.1:8090/mcp
 *     --header "Authorization: Bearer <token>"
 *
 * One server serves every organisation: each session is built for the
 * token that opened it.
 *
 * Settings: as setup.ts (except MCP_CLIENT_ID, which the token replaces), plus
 *   MCP_TOKENS_PATH          default backend/data/mcp-tokens.json
 *   MCP_HTTP_PORT            default 8090
 *   MCP_HTTP_HOST            default 127.0.0.1 (this machine only)
 *   MCP_HTTP_ALLOW_REMOTE    must be "true" to listen on anything else: this
 *                            server speaks plain HTTP, so tokens would cross
 *                            the network readable; put HTTPS in front first
 *   MCP_HTTP_ALLOWED_HOSTS   comma-separated Host names to accept when remote
 *   MCP_RATE_LIMIT_PER_MINUTE  requests per token per minute, default 120
 *   MCP_AUDIT_PATH           audit log, default backend/data/mcp-audit.jsonl
 */
import { existsSync } from 'fs';
import { resolve } from 'path';
import { createCampaignMcpServer } from './campaign-mcp-server';
import { createMcpHttpApp } from './http-app';
import {
  log,
  logCall,
  logInternalError,
  openAuditLog,
  openServerData,
} from './setup';
import {
  callerOf,
  serverOptionsFor,
  TokenStore,
  tokenVerifier,
} from './token-store';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function main() {
  const host = process.env.MCP_HTTP_HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.MCP_HTTP_PORT ?? 8090);
  if (!LOOPBACK.has(host) && process.env.MCP_HTTP_ALLOW_REMOTE !== 'true')
    throw new Error(
      `Refusing to listen on ${host}: this server speaks plain HTTP, so bearer tokens ` +
        'would cross the network unencrypted. Put HTTPS (a reverse proxy) in front, then set ' +
        'MCP_HTTP_ALLOW_REMOTE=true.',
    );

  const tokensPath = resolve(
    process.env.MCP_TOKENS_PATH ??
      resolve(__dirname, '..', '..', 'data', 'mcp-tokens.json'),
  );
  const tokens = new TokenStore(tokensPath);
  const audit = openAuditLog();
  const data = openServerData();

  const { app, closeAll } = createMcpHttpApp({
    verifier: tokenVerifier(tokens, (id) => !!data.organisationName(id)),
    // Every session needs at least this; reports:read adds the documents.
    requiredScopes: ['campaigns:read'],
    // Built per session, for the caller the token names.
    newServer: (auth) => {
      const caller = callerOf(auth);
      return createCampaignMcpServer(
        {
          ...serverOptionsFor(caller, { ...data, db: () => data.db }),
          // Step 7: every data request, labelled with who made it.
          audit: (event) =>
            audit.sink({
              transport: 'http',
              tokenId: caller.tokenId,
              user: caller.user,
              organisation: caller.clientId,
              role: caller.role,
              ...event,
            }),
          onInternalError: logInternalError,
        },
        (c) =>
          logCall({
            ...c,
            name: `${c.name} [${caller.tokenId} ${caller.user}]`,
          }),
      );
    },
    host,
    allowedHosts: process.env.MCP_HTTP_ALLOWED_HOSTS?.split(',')
      .map((h) => h.trim())
      .filter(Boolean),
    log,
    // Step 7: refused requests are audited, and each token is rate limited.
    audit: audit.sink,
    rateLimit: {
      perMinute: Number(process.env.MCP_RATE_LIMIT_PER_MINUTE ?? 120),
    },
  });

  // Express 5 calls this callback with the error when listening fails
  // (e.g. the port is in use), so check it before saying we are listening.
  const listener = app.listen(port, host, (error?: Error) => {
    if (error) {
      log(`cannot listen on ${host}:${port}: ${error.message}`);
      process.exit(1);
    }
    data.describe.forEach(log);
    log(
      existsSync(tokensPath)
        ? `tokens: ${tokensPath} (${tokens.list().length})`
        : `tokens: none yet: issue one with "npm run mcp:token -- issue …" (every request gets 401 until then)`,
    );
    log(`audit: ${audit.path}`);
    log(`listening on http://${host}:${port}/mcp (bearer token required)`);
  });

  const shutdown = () => {
    log('shutting down');
    void closeAll().finally(() =>
      listener.close(() => {
        data.close();
        process.exit(0);
      }),
    );
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

try {
  main();
} catch (e) {
  log(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
