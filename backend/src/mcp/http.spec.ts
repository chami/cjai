import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Server as HttpServer } from 'http';
import { request } from 'http';
import type { AddressInfo } from 'net';
import { DatabaseSync } from 'node:sqlite';
import { seedAssessmentDatabase } from '../modules/assessment-data/seed';
import { createCampaignMcpServer } from './campaign-mcp-server';
import { createMcpHttpApp } from './http-app';

/** Module 7 step 5: the server over Streamable HTTP, on a random local port. */
describe('MCP over Streamable HTTP', () => {
  let db: DatabaseSync;
  let listener: HttpServer;
  let url: URL;
  let mcp: ReturnType<typeof createMcpHttpApp>;
  const logs: string[] = [];

  const start = async (maxSessions?: number) => {
    mcp = createMcpHttpApp({
      newServer: () =>
        createCampaignMcpServer({
          db: () => db,
          ctx: { clientId: 'C-01', role: 'viewer' },
          organisation: 'Lumen Freight',
        }),
      maxSessions,
      log: (m) => logs.push(m),
    });
    listener = await new Promise<HttpServer>((ok) => {
      const l = mcp.app.listen(0, '127.0.0.1', () => ok(l));
    });
    url = new URL(
      `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`,
    );
  };
  const stop = async () => {
    await mcp.closeAll();
    await new Promise((ok) => listener.close(ok));
  };

  const connect = async () => {
    const transport = new StreamableHTTPClientTransport(url);
    const client = new Client({ name: 'http-test', version: '1.0.0' });
    await client.connect(transport);
    return { client, transport };
  };

  /** A raw HTTP request, to check what the endpoint refuses. */
  const raw = (
    method: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    new Promise<{ status: number; body: string }>((ok, fail) => {
      const req = request(
        url,
        {
          method,
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.on('data', (d: Buffer) => (text += d.toString()));
          res.on('end', () => ok({ status: res.statusCode ?? 0, body: text }));
        },
      );
      req.on('error', fail);
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  const initialize = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'raw', version: '1' },
    },
  };

  beforeAll(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
  });
  afterAll(() => db.close());
  beforeEach(async () => {
    logs.length = 0;
    await start();
  });
  afterEach(() => stop());

  it('serves the same tools, resources and prompts as stdio', async () => {
    const { client, transport } = await connect();
    expect(transport.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(mcp.sessions.size).toBe(1);

    expect((await client.listTools()).tools).toHaveLength(5);
    expect((await client.listPrompts()).prompts).toHaveLength(2);
    const result = await client.callTool({
      name: 'list_campaigns',
      arguments: {},
    });
    const rows = JSON.parse(
      ((result as CallToolResult).content[0] as { text: string }).text,
    ) as { id: string }[];
    expect(rows.map((r) => r.id)).toContain('CMP-0104');
    await client.close();
  });

  it('keeps sessions apart, and ends one on DELETE', async () => {
    const a = await connect();
    const b = await connect();
    expect(a.transport.sessionId).not.toBe(b.transport.sessionId);
    expect(mcp.sessions.size).toBe(2);

    const ended = a.transport.sessionId!; // the client forgets it on terminate
    await a.transport.terminateSession(); // DELETE /mcp
    expect(mcp.sessions.size).toBe(1);
    expect(logs.some((l) => /session .* closed \(1 open\)/.test(l))).toBe(true);

    // The other session still works; the ended one is gone (404).
    expect((await b.client.listTools()).tools).toHaveLength(5);
    const gone = await raw(
      'POST',
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { 'mcp-session-id': ended },
    );
    expect(gone.status).toBe(404);
    await a.client.close();
    await b.client.close();
  });

  it('refuses requests outside a session', async () => {
    const noSession = await raw('POST', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(noSession.status).toBe(400);
    expect(noSession.body).toContain('send initialize first');

    const unknown = await raw(
      'POST',
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { 'mcp-session-id': 'not-a-session' },
    );
    expect(unknown.status).toBe(404);

    expect((await raw('GET')).status).toBe(400);
    expect((await raw('DELETE')).status).toBe(400);
  });

  it('refuses a Host header other than localhost (DNS rebinding)', async () => {
    const res = await raw('POST', initialize, { host: 'evil.example' });
    expect(res.status).toBe(403);
    expect(mcp.sessions.size).toBe(0);
  });

  it('caps the number of open sessions', async () => {
    await stop();
    await start(1);
    const first = await connect();
    const second = await raw('POST', initialize);
    expect(second.status).toBe(503);
    expect(mcp.sessions.size).toBe(1);
    await first.client.close();
  });

  it('has a health check that reveals no data', async () => {
    const res = await new Promise<string>((ok) =>
      request(new URL('/health', url), (r) => {
        let t = '';
        r.on('data', (d: Buffer) => (t += d.toString()));
        r.on('end', () => ok(t));
      }).end(),
    );
    expect(JSON.parse(res)).toEqual({ ok: true, sessions: 0 });
  });
});
