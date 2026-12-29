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
 *
 * Step 6, authentication: every request to /mcp needs a bearer token
 * (Authorization: Bearer …), checked by the SDK's requireBearerAuth with
 * our verifier. No or bad token: 401; missing the required scope: 403. A
 * session belongs to the token that opened it, and its MCP server is built
 * for that caller (organisation, role, scopes).
 *
 * Step 7: each token may make at most rateLimit.perMinute requests a minute
 * (429 with Retry-After beyond that), and every refused request (401, 403,
 * 404, 429…) goes to the audit log, so a run of bad tokens can be spotted.
 * Bodies over 100 KB are refused (413) by the SDK's JSON parser.
 */
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuditSink } from './audit-log';

export interface HttpAppOptions {
  /** A new MCP server for one session, built for the caller's token. */
  newServer: (auth: AuthInfo) => Server;
  /** Checks bearer tokens; every /mcp request needs one. */
  verifier: OAuthTokenVerifier;
  /** Scopes a token needs to use /mcp at all. Default none beyond a valid token. */
  requiredScopes?: string[];
  /** The host the app will listen on. Default 127.0.0.1 (local only). */
  host?: string;
  /** Host names to accept when not bound to localhost (DNS rebinding check). */
  allowedHosts?: string[];
  /** Sessions open at once, at most. Default 50. */
  maxSessions?: number;
  /** Requests per token per minute, at most. Default 120. */
  rateLimit?: { perMinute: number };
  /** Where refused requests are recorded (step 7). */
  audit?: AuditSink;
  log?: (message: string) => void;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  server: Server;
  /** The token that opened the session (its public ID). */
  tokenId: string;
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

  // Step 7: record every refused /mcp request, with the token if known.
  // (Registered first, so it also sees what the bearer check refuses.)
  app.use('/mcp', (req: Request, res: Response, next: NextFunction) => {
    res.on('finish', () => {
      if (res.statusCode < 400) return;
      opts.audit?.({
        transport: 'http',
        tokenId: req.auth?.clientId,
        method: 'http',
        target: `${req.method} ${res.statusCode}`,
        outcome: 'refused',
      });
    });
    next();
  });

  // Authentication first: no valid token, no further (401, or 403 for scope).
  app.use(
    '/mcp',
    requireBearerAuth({
      verifier: opts.verifier,
      requiredScopes: opts.requiredScopes,
    }),
  );
  /** The verified token of a request that got past requireBearerAuth. */
  const authOf = (req: Request) => req.auth as AuthInfo;

  // Step 7: at most perMinute requests per token in each minute. A fixed
  // window per token: simple, and enough to stop runaway clients and fast
  // scraping. (Several server instances would need a shared store.)
  const perMinute = opts.rateLimit?.perMinute ?? 120;
  const windows = new Map<string, { start: number; count: number }>();
  app.use('/mcp', (req: Request, res: Response, next: NextFunction) => {
    const tokenId = authOf(req).clientId;
    const now = Date.now();
    let window = windows.get(tokenId);
    if (!window || now - window.start >= 60_000) {
      window = { start: now, count: 0 };
      windows.set(tokenId, window);
    }
    if (++window.count > perMinute) {
      const wait = Math.ceil((window.start + 60_000 - now) / 1000);
      res.set('Retry-After', String(wait));
      return refuse(
        res,
        429,
        `Too many requests: at most ${perMinute} a minute per token. Try again in ${wait} s.`,
      );
    }
    next();
  });

  /**
   * The session for this request, if the caller may use it. A session
   * belongs to the token that opened it: another token, even a valid one,
   * may not use its ID (a leaked session ID is not enough).
   */
  const sessionFor = (req: Request, res: Response, id: string) => {
    const session = sessions.get(id);
    // 404 tells the client its session is gone: start a new one.
    if (!session) return void refuse(res, 404, 'Session not found.');
    if (session.tokenId !== authOf(req).clientId)
      return void refuse(res, 403, 'This session belongs to another token.');
    return session;
  };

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
        const session = sessionFor(req, res, id);
        return session?.transport.handleRequest(req, res, req.body);
      }
      if (!isInitializeRequest(req.body))
        return refuse(
          res,
          400,
          'No session: send initialize first, without an Mcp-Session-Id header.',
        );
      if (sessions.size >= maxSessions)
        return refuse(res, 503, 'Too many open sessions. Try again later.');

      const auth = authOf(req);
      const server = opts.newServer(auth);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sessionId) => {
          sessions.set(sessionId, {
            transport,
            server,
            tokenId: auth.clientId,
          });
          log(
            `session ${sessionId} opened for ${auth.clientId} (${sessions.size} open)`,
          );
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
    const session = sessionFor(req, res, id);
    await session?.transport.handleRequest(req, res);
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
