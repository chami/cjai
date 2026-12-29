/**
 * Runs the campaign MCP server over stdio: the client starts this process
 * and talks JSON-RPC on its stdin and stdout.
 *
 *   MCP_CLIENT_ID=C-01 npm run mcp                    (from source)
 *
 * Settings: see setup.ts. For the same server over HTTP, see http.ts.
 *
 * stdout belongs to the protocol: anything else printed there breaks the
 * connection. Logs go to stderr, which clients show as the server's log.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createCampaignMcpServer } from './campaign-mcp-server';
import {
  log,
  logCall,
  logInternalError,
  openAuditLog,
  openServerSetup,
} from './setup';

async function main() {
  const setup = openServerSetup();
  const audit = openAuditLog();
  const { clientId, role } = setup.options.ctx;
  const server = createCampaignMcpServer(
    {
      ...setup.options,
      // stdio has no token: the audit names the organisation it runs as.
      audit: (event) =>
        audit.sink({
          transport: 'stdio',
          organisation: clientId,
          role,
          ...event,
        }),
      onInternalError: logInternalError,
    },
    logCall,
  );

  await server.connect(new StdioServerTransport());
  setup.describe.forEach(log);
  log(`audit: ${audit.path}`);

  const close = () => {
    void server.close().finally(() => {
      setup.close();
      process.exit(0);
    });
  };
  process.stdin.on('close', close);
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
}

main().catch((e: unknown) => {
  log(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
