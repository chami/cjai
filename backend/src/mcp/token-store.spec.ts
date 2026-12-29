import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { TokenStore, tokenVerifier } from './token-store';

describe('MCP token store', () => {
  let dir: string;
  let store: TokenStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cjai-tokens-'));
    store = new TokenStore(join(dir, 'tokens.json'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('issues a random token once and stores only its hash', () => {
    const a = store.issue({ clientId: 'C-01', role: 'viewer', user: 'ana' });
    const b = store.issue({ clientId: 'C-01', role: 'viewer', user: 'ana' });
    expect(a.token).toMatch(/^cjai_mcp_[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);

    const file = readFileSync(join(dir, 'tokens.json'), 'utf8');
    expect(file).not.toContain(a.token);
    expect(file).toContain(a.record.hash);
    expect(a.record).toMatchObject({
      clientId: 'C-01',
      role: 'viewer',
      scopes: ['campaigns:read'],
      user: 'ana',
    });
  });

  it('gives admins reports:read by default, and checks scopes and days', () => {
    const admin = store.issue({ clientId: 'C-01', role: 'admin', user: 'bo' });
    expect(admin.record.scopes).toEqual(['campaigns:read', 'reports:read']);
    expect(() =>
      store.issue({
        clientId: 'C-01',
        role: 'viewer',
        user: 'x',
        scopes: ['everything' as never],
      }),
    ).toThrow(/Scopes must be/);
    expect(() =>
      store.issue({ clientId: 'C-01', role: 'viewer', user: 'x', days: 365 }),
    ).toThrow(/days must be between 1 and 90/);
  });

  it('finds a token by its value, and nothing for anything else', () => {
    const { token, record } = store.issue({
      clientId: 'C-01',
      role: 'viewer',
      user: 'ana',
    });
    expect(store.find(token)?.id).toBe(record.id);
    expect(store.find(token.slice(0, -1) + 'x')).toBeUndefined();
    expect(store.find(record.hash)).toBeUndefined(); // the hash is not a token
    expect(store.find('')).toBeUndefined();
  });

  it('revokes at once', () => {
    const { token, record } = store.issue({
      clientId: 'C-01',
      role: 'viewer',
      user: 'ana',
    });
    expect(store.revoke(record.id)).toBe(true);
    expect(store.find(token)).toBeUndefined();
    expect(store.revoke(record.id)).toBe(false);
  });

  it('verifies into the identity the server uses', async () => {
    const { token, record } = store.issue({
      clientId: 'C-02',
      role: 'admin',
      user: 'bo',
      days: 7,
    });
    const verifier = tokenVerifier(store, (id) => id === 'C-02');
    const auth = await verifier.verifyAccessToken(token);
    expect(auth).toMatchObject({
      clientId: record.id,
      scopes: ['campaigns:read', 'reports:read'],
      expiresAt: Math.floor(Date.parse(record.expiresAt) / 1000),
      extra: {
        caller: {
          tokenId: record.id,
          clientId: 'C-02',
          role: 'admin',
          user: 'bo',
        },
      },
    });

    await expect(
      Promise.resolve().then(() => verifier.verifyAccessToken('cjai_mcp_nope')),
    ).rejects.toThrow('Unknown or revoked token');
    const gone = tokenVerifier(store, () => false);
    await expect(
      Promise.resolve().then(() => gone.verifyAccessToken(token)),
    ).rejects.toThrow('no longer exists');
  });
});
