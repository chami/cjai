/**
 * Module 7, step 5: the MCP server over Streamable HTTP.
 *
 * One endpoint, /mcp, instead of a process per user:
 *   POST   /mcp   client → server messages (initialize, tools/call, ...);
 *                  the reply is JSON, or an SSE stream for long answers
 *   GET    /mcp   an SSE stream for messages the server starts
 *   DELETE /mcp   end the session
 *
 * Sessions: initialize (sent without a session) creates one; the reply
 * carries its ID in the Mcp-Session-Id header, and the client sends that
 * header on every later request. Each session has its own MCP Server
 * instance (protocol state such as the negotiated version is per session);
 * the databases are shared, read-only.
 *
 * The app comes from the SDK's createMcpExpressApp: it parses JSON and, when
 * bound to localhost, checks the Host header against DNS rebinding (a web
 * page in your browser must not be able to reach a local MCP server).
 */
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';

export interface HttpAppOptions {
  /** A new MCP server, one per session. */
  newServer: () => Server;
  /** The host the app will listen on. Default 127.0.0.1 (local only). */
  host?: string;
  /** Host names to accept when not bound to localhost (DNS rebinding check). */
  allowedHosts?: string[];
  /** Sessions open at once, at most. Default 50. */
  maxSessions?: number;
  log?: (message: string) => void;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  server: Server;
}

const SESSION_HEADER = 'mcp-session-id';

export function createMcpHttpApp(opts: HttpAppOptions) {
  const log = opts.log ?? (() => {});
  const maxSessions = opts.maxSessions ?? 50;
  const app = createMcpExpressApp({
    host: opts.host ?? '127.0.0.1',
    allowedHosts: opts.allowedHosts,
  });
  const sessions = new Map<string, Session>();

  /** A JSON-RPC error with an HTTP status, for requests we refuse ourselves. */
  const refuse = (res: Response, status: number, message: string) =>
    res.status(status).json({
      jsonrpc: '2.0',
      error: { code: -32000, message },
      id: null,
    });

  /** Runs a handler; an unexpected error becomes a 500, not a crash. */
  const guarded =
    (handler: (req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      try {
        await handler(req, res);
      } catch (e) {
        log(`error: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) refuse(res, 500, 'Internal server error.');
      }
    };

  // POST: a new session (initialize), or a message in an existing one.
  app.post(
    '/mcp',
    guarded(async (req, res) => {
      const id = req.header(SESSION_HEADER);
      if (id) {
        const session = sessions.get(id);
        // 404 tells the client its session is gone: start a new one.
        if (!session) return refuse(res, 404, 'Session not found.');
        return session.transport.handleRequest(req, res, req.body);
      }
      if (!isInitializeRequest(req.body))
        return refuse(
          res,
          400,
          'No session: send initialize first, without an Mcp-Session-Id header.',
        );
      if (sessions.size >= maxSessions)
        return refuse(res, 503, 'Too many open sessions. Try again later.');

      const server = opts.newServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sessionId) => {
          sessions.set(sessionId, { transport, server });
          log(`session ${sessionId} opened (${sessions.size} open)`);
        },
      });
      // Set before connect: the server chains its own clean-up after it.
      transport.onclose = () => {
        const sessionId = transport.sessionId;
        if (sessionId && sessions.delete(sessionId))
          log(`session ${sessionId} closed (${sessions.size} open)`);
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    }),
  );

  // GET (server-to-client stream) and DELETE (end the session) need a session.
  const inSession = guarded(async (req, res) => {
    const id = req.header(SESSION_HEADER);
    if (!id) return refuse(res, 400, 'Missing Mcp-Session-Id header.');
    const session = sessions.get(id);
    if (!session) return refuse(res, 404, 'Session not found.');
    await session.transport.handleRequest(req, res);
  });
  app.get('/mcp', inSession);
  app.delete('/mcp', inSession);

  // For load balancers and quick checks; says nothing about the data.
  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true, sessions: sessions.size });
  });

  /** Closes every session (on shutdown). */
  const closeAll = async () => {
    await Promise.all([...sessions.values()].map((s) => s.transport.close()));
    sessions.clear();
  };

  return { app, sessions, closeAll };
}
