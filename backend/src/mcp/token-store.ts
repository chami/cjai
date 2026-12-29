/**
 * Module 7, step 6: access tokens for the HTTP server.
 *
 * A token says WHO is calling: an organisation, a role, a user, and scopes
 * (what they may use). It is a random secret, shown once when issued; the
 * store keeps only its SHA-256 hash, so the token file cannot be used to log
 * in. Every token expires (the SDK's bearer middleware refuses one that
 * does not), and can be revoked at once: the file is read on each check.
 *
 *   campaigns:read   the campaign tools, resources, reports and prompts
 *   reports:read     the assessment report PDFs: individuals' feedback, so
 *                    personal data (search_reports, cjai://reports/...)
 *
 * Issue, list and revoke with: npm run mcp:token (scripts/mcp-token.ts).
 */
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import type { DatabaseSync } from 'node:sqlite';
import { dirname } from 'path';
import type { Role } from '../modules/assistant/tools';
import type { CampaignServerOptions } from './campaign-mcp-server';
import type { ReportDocuments } from './report-documents';

export const SCOPES = ['campaigns:read', 'reports:read'] as const;
export type Scope = (typeof SCOPES)[number];

/** What each role gets unless the issuer says otherwise. */
export const DEFAULT_SCOPES: Record<Role, Scope[]> = {
  viewer: ['campaigns:read'],
  admin: ['campaigns:read', 'reports:read'],
};

export const MAX_DAYS = 90;
const PREFIX = 'cjai_mcp_';

export interface TokenRecord {
  /** Public ID, safe to show and log (e.g. tok_3f9a1c2b). */
  id: string;
  /** SHA-256 of the token, hex. The token itself is never stored. */
  hash: string;
  /** The organisation the token acts for, e.g. C-01. */
  clientId: string;
  role: Role;
  scopes: Scope[];
  /** Who it was issued to, for the log and audit. */
  user: string;
  createdAt: string;
  expiresAt: string;
}

/** Who is calling, as the server uses it (from AuthInfo.extra). */
export interface Caller {
  tokenId: string;
  clientId: string;
  role: Role;
  user: string;
  scopes: string[];
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class TokenStore {
  constructor(private readonly path: string) {}

  private read(): TokenRecord[] {
    if (!existsSync(this.path)) return [];
    return JSON.parse(readFileSync(this.path, 'utf8')) as TokenRecord[];
  }

  private write(records: TokenRecord[]) {
    mkdirSync(dirname(this.path), { recursive: true });
    // Owner-only where the OS supports it. The file holds hashes, not tokens.
    writeFileSync(this.path, `${JSON.stringify(records, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  /** Creates a token. The returned token is the only copy: show it once. */
  issue(input: {
    clientId: string;
    role: Role;
    user: string;
    scopes?: Scope[];
    days?: number;
    now?: Date;
  }): { token: string; record: TokenRecord } {
    const days = input.days ?? 30;
    if (!(days > 0 && days <= MAX_DAYS))
      throw new Error(`days must be between 1 and ${MAX_DAYS}.`);
    const scopes = input.scopes ?? DEFAULT_SCOPES[input.role];
    const unknown = scopes.filter((s) => !SCOPES.includes(s));
    if (unknown.length || !scopes.length)
      throw new Error(`Scopes must be some of: ${SCOPES.join(', ')}.`);

    const now = input.now ?? new Date();
    const token = PREFIX + randomBytes(32).toString('base64url');
    const record: TokenRecord = {
      id: `tok_${randomBytes(4).toString('hex')}`,
      hash: sha256(token),
      clientId: input.clientId,
      role: input.role,
      scopes: [...new Set(scopes)],
      user: input.user,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
    };
    this.write([...this.read(), record]);
    return { token, record };
  }

  list(): TokenRecord[] {
    return this.read();
  }

  /** Revokes a token by its public ID. Takes effect on the next request. */
  revoke(id: string): boolean {
    const records = this.read();
    const kept = records.filter((r) => r.id !== id);
    if (kept.length === records.length) return false;
    this.write(kept);
    return true;
  }

  /** The record for a token, or undefined. Expiry is checked by the caller. */
  find(token: string): TokenRecord | undefined {
    if (!token.startsWith(PREFIX)) return undefined;
    const hash = Buffer.from(sha256(token), 'hex');
    // Compare in constant time, so response times leak nothing.
    return this.read().find((r) => {
      const stored = Buffer.from(r.hash, 'hex');
      return stored.length === hash.length && timingSafeEqual(stored, hash);
    });
  }
}

/**
 * The verifier the SDK's requireBearerAuth calls for every HTTP request.
 * isOrganisation checks the organisation still exists.
 */
export function tokenVerifier(
  store: TokenStore,
  isOrganisation: (clientId: string) => boolean,
): OAuthTokenVerifier {
  return {
    verifyAccessToken(token: string): Promise<AuthInfo> {
      const record = store.find(token);
      if (!record) throw new InvalidTokenError('Unknown or revoked token');
      if (!isOrganisation(record.clientId))
        throw new InvalidTokenError(
          'The token’s organisation no longer exists',
        );
      const caller: Caller = {
        tokenId: record.id,
        clientId: record.clientId,
        role: record.role,
        user: record.user,
        scopes: record.scopes,
      };
      return Promise.resolve({
        token,
        clientId: record.id,
        scopes: record.scopes,
        // Seconds since the epoch; the middleware refuses expired tokens.
        expiresAt: Math.floor(Date.parse(record.expiresAt) / 1000),
        extra: { caller },
      });
    },
  };
}

/** The caller behind a request the bearer middleware let through. */
export const callerOf = (auth: AuthInfo): Caller =>
  (auth.extra as { caller: Caller }).caller;

/**
 * Authorization: what a caller's session gets. The organisation and role
 * come from the token; the report PDFs (personal data) only with
 * reports:read. Everything else filters by ctx as before.
 */
export function serverOptionsFor(
  caller: Caller,
  data: {
    db: () => DatabaseSync;
    documents?: ReportDocuments;
    organisationName(clientId: string): string | undefined;
  },
): CampaignServerOptions {
  const organisation = data.organisationName(caller.clientId);
  // The verifier already checked this; refuse rather than serve a blank name.
  if (!organisation) throw new Error(`Unknown organisation ${caller.clientId}`);
  return {
    db: data.db,
    ctx: { clientId: caller.clientId, role: caller.role },
    organisation,
    documents: caller.scopes.includes('reports:read')
      ? data.documents
      : undefined,
  };
}
