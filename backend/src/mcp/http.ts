/**
 * Runs the campaign MCP server over Streamable HTTP (step 5).
 *
 *   MCP_CLIENT_ID=C-01 npm run mcp:http      → http://127.0.0.1:8090/mcp
 *
 * Connect Claude Code to it with:
 *   claude mcp add --transport http cjai-campaigns-http http://127.0.0.1:8090/mcp
 *
 * Settings: as setup.ts, plus
 *   MCP_HTTP_PORT            default 8090
 *   MCP_HTTP_HOST            default 127.0.0.1 (this machine only)
 *   MCP_HTTP_ALLOW_REMOTE    must be "true" to listen on anything else: until
 *                            step 6 there is no authentication, so anyone who
 *                            can reach the port gets this organisation's data
 *   MCP_HTTP_ALLOWED_HOSTS   comma-separated Host names to accept when remote
 */
import { createCampaignMcpServer } from './campaign-mcp-server';
import { createMcpHttpApp } from './http-app';
import { log, logCall, openServerSetup } from './setup';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function main() {
  const host = process.env.MCP_HTTP_HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.MCP_HTTP_PORT ?? 8090);
  if (!LOOPBACK.has(host) && process.env.MCP_HTTP_ALLOW_REMOTE !== 'true')
    throw new Error(
      `Refusing to listen on ${host}: there is no authentication yet (step 6). ` +
        'Use 127.0.0.1, or set MCP_HTTP_ALLOW_REMOTE=true if you accept the risk.',
    );

  const setup = openServerSetup();
  const { app, closeAll } = createMcpHttpApp({
    newServer: () => createCampaignMcpServer(setup.options, logCall),
    host,
    allowedHosts: process.env.MCP_HTTP_ALLOWED_HOSTS?.split(',')
      .map((h) => h.trim())
      .filter(Boolean),
    log,
  });

  const listener = app.listen(port, host, () => {
    setup.describe.forEach(log);
    log(`listening on http://${host}:${port}/mcp`);
  });
  listener.on('error', (e) => {
    log(`cannot listen on ${host}:${port}: ${e.message}`);
    process.exit(1);
  });

  const shutdown = () => {
    log('shutting down');
    void closeAll().finally(() =>
      listener.close(() => {
        setup.close();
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
