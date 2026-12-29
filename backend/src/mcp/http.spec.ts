import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { mkdtempSync, rmSync } from 'fs';
import type { Server as HttpServer } from 'http';
import { request } from 'http';
import type { AddressInfo } from 'net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedAssessmentDatabase } from '../modules/assessment-data/seed';
import type { AuditEvent } from './audit-log';
import { createCampaignMcpServer } from './campaign-mcp-server';
import { createMcpHttpApp, type HttpAppOptions } from './http-app';
import type { ReportDocuments } from './report-documents';
import {
  callerOf,
  serverOptionsFor,
  TokenStore,
  tokenVerifier,
} from './token-store';

/**
 * Module 7 steps 5 and 6: the server over Streamable HTTP, with bearer
 * tokens, on a random local port. The app is wired as http.ts wires it.
 */
describe('MCP over Streamable HTTP', () => {
  let db: DatabaseSync;
  let dir: string;
  let tokens: TokenStore;
  let listener: HttpServer;
  let url: URL;
  let mcp: ReturnType<typeof createMcpHttpApp>;
  const logs: string[] = [];
  const t: Record<string, { token: string; id: string }> = {};

  /** A fake documents store: only whether it is offered matters here. */
  const documents: ReportDocuments = {
    list: () => [],
    text: () => undefined,
    search: () => Promise.resolve([]),
  };

  const start = async (
    maxSessions?: number,
    more: Partial<HttpAppOptions> = {},
  ) => {
    mcp = createMcpHttpApp({
      verifier: tokenVerifier(tokens, (id) => ['C-01', 'C-02'].includes(id)),
      requiredScopes: ['campaigns:read'],
      newServer: (auth) =>
        createCampaignMcpServer(
          serverOptionsFor(callerOf(auth), {
            db: () => db,
            documents,
            organisationName: (id) =>
              ({ 'C-01': 'Lumen Freight', 'C-02': 'Harbor & Pine Foods' })[id],
          }),
        ),
      maxSessions,
      log: (m) => logs.push(m),
      ...more,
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

  /** An MCP client sending this bearer token on every request. */
  const connect = async (token: string) => {
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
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
    new Promise<{
      status: number;
      body: string;
      wwwAuthenticate?: string;
    }>((ok, fail) => {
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
          res.on('end', () =>
            ok({
              status: res.statusCode ?? 0,
              body: text,
              wwwAuthenticate: res.headers['www-authenticate'],
            }),
          );
        },
      );
      req.on('error', fail);
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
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
  const toolNames = async (client: Client) =>
    (await client.listTools()).tools.map((x) => x.name);
  const campaignIds = async (client: Client) => {
    const r = await client.callTool({ name: 'list_campaigns', arguments: {} });
    const rows = JSON.parse(
      ((r as CallToolResult).content[0] as { text: string }).text,
    ) as { id: string }[];
    return rows.map((x) => x.id);
  };

  beforeAll(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
  });
  afterAll(() => db.close());
  beforeEach(async () => {
    logs.length = 0;
    dir = mkdtempSync(join(tmpdir(), 'cjai-mcp-http-'));
    tokens = new TokenStore(join(dir, 'tokens.json'));
    const issue = (name: string, input: Parameters<TokenStore['issue']>[0]) => {
      const { token, record } = tokens.issue(input);
      t[name] = { token, id: record.id };
    };
    issue('lumenViewer', { clientId: 'C-01', role: 'viewer', user: 'ana' });
    issue('lumenAdmin', { clientId: 'C-01', role: 'admin', user: 'bo' });
    issue('harborViewer', { clientId: 'C-02', role: 'viewer', user: 'cy' });
    issue('reportsOnly', {
      clientId: 'C-01',
      role: 'admin',
      user: 'dee',
      scopes: ['reports:read'],
    });
    issue('expired', {
      clientId: 'C-01',
      role: 'viewer',
      user: 'ed',
      days: 30,
      now: new Date(Date.now() - 40 * 86_400_000),
    });
    await start();
  });
  afterEach(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('transport (step 5)', () => {
    it('serves the same tools, resources and prompts as stdio', async () => {
      const { client, transport } = await connect(t.lumenViewer.token);
      expect(transport.sessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(mcp.sessions.size).toBe(1);
      expect(await toolNames(client)).toHaveLength(5);
      expect((await client.listPrompts()).prompts).toHaveLength(2);
      expect(await campaignIds(client)).toContain('CMP-0104');
      await client.close();
    });

    it('keeps sessions apart, and ends one on DELETE', async () => {
      const a = await connect(t.lumenViewer.token);
      const b = await connect(t.lumenViewer.token);
      expect(a.transport.sessionId).not.toBe(b.transport.sessionId);
      expect(mcp.sessions.size).toBe(2);

      const ended = a.transport.sessionId!; // the client forgets it on terminate
      await a.transport.terminateSession(); // DELETE /mcp
      expect(mcp.sessions.size).toBe(1);
      expect(logs.some((l) => /session .* closed \(1 open\)/.test(l))).toBe(
        true,
      );
      expect(await toolNames(b.client)).toHaveLength(5);
      const gone = await raw(
        'POST',
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { ...bearer(t.lumenViewer.token), 'mcp-session-id': ended },
      );
      expect(gone.status).toBe(404);
      await a.client.close();
      await b.client.close();
    });

    it('refuses requests outside a session', async () => {
      const auth = bearer(t.lumenViewer.token);
      const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
      const noSession = await raw('POST', list, auth);
      expect(noSession.status).toBe(400);
      expect(noSession.body).toContain('send initialize first');
      expect(
        (await raw('POST', list, { ...auth, 'mcp-session-id': 'nope' })).status,
      ).toBe(404);
      expect((await raw('GET', undefined, auth)).status).toBe(400);
      expect((await raw('DELETE', undefined, auth)).status).toBe(400);
    });

    it('refuses a Host header other than localhost (DNS rebinding)', async () => {
      const res = await raw('POST', initialize, {
        ...bearer(t.lumenViewer.token),
        host: 'evil.example',
      });
      expect(res.status).toBe(403);
      expect(mcp.sessions.size).toBe(0);
    });

    it('caps the number of open sessions', async () => {
      await stop();
      await start(1);
      const first = await connect(t.lumenViewer.token);
      const second = await raw('POST', initialize, bearer(t.lumenViewer.token));
      expect(second.status).toBe(503);
      await first.client.close();
    });

    it('has a health check that needs no token and reveals no data', async () => {
      const res = await new Promise<string>((ok) =>
        request(new URL('/health', url), (r) => {
          let text = '';
          r.on('data', (d: Buffer) => (text += d.toString()));
          r.on('end', () => ok(text));
        }).end(),
      );
      expect(JSON.parse(res)).toEqual({ ok: true, sessions: 0 });
    });
  });

  describe('limits and audit (step 7)', () => {
    it('rate-limits each token: 429 with Retry-After, other tokens unaffected', async () => {
      await stop();
      const audit: Omit<AuditEvent, 'time'>[] = [];
      await start(undefined, {
        rateLimit: { perMinute: 3 },
        audit: (e) => audit.push(e),
      });
      const auth = bearer(t.lumenViewer.token);
      const statuses: number[] = [];
      let retryAfter = '';
      for (let i = 0; i < 4; i++) {
        const res = await new Promise<{ status: number; retry?: string }>(
          (ok, fail) => {
            const req = request(
              url,
              {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  accept: 'application/json, text/event-stream',
                  ...auth,
                },
              },
              (r) => {
                r.resume();
                r.on('end', () =>
                  ok({
                    status: r.statusCode ?? 0,
                    retry: r.headers['retry-after'] as string | undefined,
                  }),
                );
              },
            );
            req.on('error', fail);
            req.end(JSON.stringify(initialize));
          },
        );
        statuses.push(res.status);
        if (res.retry) retryAfter = res.retry;
      }
      expect(statuses).toEqual([200, 200, 200, 429]);
      expect(Number(retryAfter)).toBeGreaterThan(0);
      // Another token has its own allowance.
      const other = await raw('POST', initialize, bearer(t.harborViewer.token));
      expect(other.status).toBe(200);
      // The refusal is in the audit log, with the token, not the token value.
      expect(audit).toContainEqual(
        expect.objectContaining({
          method: 'http',
          target: 'POST 429',
          tokenId: t.lumenViewer.id,
          outcome: 'refused',
        }),
      );
      expect(JSON.stringify(audit)).not.toContain(t.lumenViewer.token);
    });

    it('audits refused tokens too (no token ID known)', async () => {
      await stop();
      const audit: Omit<AuditEvent, 'time'>[] = [];
      await start(undefined, { audit: (e) => audit.push(e) });
      await raw('POST', initialize, bearer('cjai_mcp_made-up'));
      expect(audit).toEqual([
        {
          transport: 'http',
          tokenId: undefined,
          method: 'http',
          target: 'POST 401',
          outcome: 'refused',
        },
      ]);
    });

    it('refuses bodies over 100 KB (413)', async () => {
      const big = { ...initialize, padding: 'x'.repeat(150_000) };
      const res = await raw('POST', big, bearer(t.lumenViewer.token));
      expect(res.status).toBe(413);
      expect(mcp.sessions.size).toBe(0);
    });
  });

  describe('authentication and authorization (step 6)', () => {
    it('needs a bearer token: none or a bad one is 401, with WWW-Authenticate', async () => {
      for (const headers of [
        {},
        { authorization: 'Basic dXNlcjpwYXNz' },
        bearer('cjai_mcp_made-up'),
      ]) {
        const res = await raw('POST', initialize, headers);
        expect(res.status).toBe(401);
        expect(res.wwwAuthenticate).toMatch(/^Bearer error="invalid_token"/);
      }
      expect(mcp.sessions.size).toBe(0);
    });

    it('refuses an expired token', async () => {
      const res = await raw('POST', initialize, bearer(t.expired.token));
      expect(res.status).toBe(401);
      expect(res.body).toContain('Token has expired');
    });

    it('refuses a token without campaigns:read (403, insufficient scope)', async () => {
      const res = await raw('POST', initialize, bearer(t.reportsOnly.token));
      expect(res.status).toBe(403);
      expect(res.wwwAuthenticate).toContain('insufficient_scope');
    });

    it('one server, many organisations: each session sees its token’s', async () => {
      const lumen = await connect(t.lumenViewer.token);
      const harbor = await connect(t.harborViewer.token);
      expect(await campaignIds(lumen.client)).toEqual([
        'CMP-0101',
        'CMP-0102',
        'CMP-0103',
        'CMP-0104',
      ]);
      expect(await campaignIds(harbor.client)).toEqual([
        'CMP-0201',
        'CMP-0202',
        'CMP-0203',
        'CMP-0204',
      ]);
      expect(lumen.client.getInstructions()).toContain('Lumen Freight');
      expect(harbor.client.getInstructions()).toContain('Harbor & Pine Foods');
      await lumen.client.close();
      await harbor.client.close();
    });

    it('offers the report PDFs only with reports:read', async () => {
      const viewer = await connect(t.lumenViewer.token);
      const admin = await connect(t.lumenAdmin.token);
      expect(await toolNames(viewer.client)).not.toContain('search_reports');
      expect(await toolNames(admin.client)).toContain('search_reports');

      const denied = await viewer.client.callTool({
        name: 'search_reports',
        arguments: { query: 'development areas' },
      });
      expect(denied.isError).toBe(true);
      expect(
        ((denied as CallToolResult).content[0] as { text: string }).text,
      ).toContain('unknown tool');
      await viewer.client.close();
      await admin.client.close();
    });

    it('binds a session to its token: another token cannot use its ID', async () => {
      const ana = await connect(t.lumenViewer.token);
      const stolen = ana.transport.sessionId!;
      const res = await raw(
        'POST',
        { jsonrpc: '2.0', id: 9, method: 'tools/list' },
        { ...bearer(t.lumenAdmin.token), 'mcp-session-id': stolen },
      );
      expect(res.status).toBe(403);
      expect(res.body).toContain('belongs to another token');
      // Without any token, the session ID alone gets nothing either.
      const bare = await raw(
        'POST',
        { jsonrpc: '2.0', id: 9, method: 'tools/list' },
        { 'mcp-session-id': stolen },
      );
      expect(bare.status).toBe(401);
      await ana.client.close();
    });

    it('takes a revoked token out at its next request, even mid-session', async () => {
      const ana = await connect(t.lumenViewer.token);
      expect(await toolNames(ana.client)).toHaveLength(5);
      tokens.revoke(t.lumenViewer.id);
      await expect(ana.client.listTools()).rejects.toThrow(
        /401|invalid_token|revoked/i,
      );
      await ana.client.close().catch(() => undefined);
    });
  });
});
