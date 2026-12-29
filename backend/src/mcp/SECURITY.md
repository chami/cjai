# cjai-campaigns MCP server: security notes

What the server protects, how, and what is left to do before running it for real users.
Module 7, steps 1–7. Code in this folder; tests in the `*.spec.ts` files beside it.

## What is protected

| Asset | Why it matters |
| --- | --- |
| Each organisation's campaign data | Another organisation must never see it |
| Assessment report text (`reports:read`) | Feedback about named people: personal data |
| Access tokens | Whoever holds one acts as its organisation and role |
| The host | Paths, SQL and internal URLs should not leak through errors |

## Threats and controls

| Threat | Control | Where | Tested in |
| --- | --- | --- | --- |
| Reading another organisation's data | The organisation comes from the token (HTTP) or the operator (stdio), never from arguments. Every query filters by it; another organisation's IDs look "unknown" or "not found" | `serverOptionsFor`, tools, resources, prompts | `http.spec`, `reports.spec`, `campaign-mcp-server.spec` |
| Changing data | Databases opened read-only; only read tools exist | `setup.ts`, `VectorStore` read-only mode | — |
| Using the HTTP server without permission | Bearer token on every request (401); `campaigns:read` required (403) | `http-app.ts`, `token-store.ts` | `http.spec` |
| A stolen token file | Only SHA-256 hashes are stored; tokens are shown once | `token-store.ts` | `token-store.spec` |
| A leaked token | Every token expires (max 90 days); revocation applies on the next request | `token-store.ts` | `http.spec` |
| A leaked session ID | A session only accepts the token that opened it | `http-app.ts` | `http.spec` |
| Over-broad access | Scopes decide capabilities: without `reports:read` there is no `search_reports` and no report resources | `serverOptionsFor` | `http.spec` |
| A web page reaching the local server (DNS rebinding) | `Host` must be localhost (403) | SDK `createMcpExpressApp` | `http.spec` |
| Exposing the server on a network unencrypted | Listening off localhost is refused unless `MCP_HTTP_ALLOW_REMOTE=true` | `http.ts` | manual |
| Flooding and scraping | Per-token rate limit (429 + `Retry-After`); at most 50 sessions (503); bodies over 100 KB refused (413); results capped at 8,000 characters | `http-app.ts`, registry | `http.spec` |
| Prompt injection through stored text | Instructions say returned content is data; instruction-like text is flagged with a notice the model reads first, and audited | `injection.ts`, `campaign-mcp-server.ts` | `security.spec` |
| Leaking internals in errors | Unexpected errors become "the tool failed" / "Internal error"; details go only to the server log | `guard`, `hideErrorDetails` | `security.spec` |
| Bad arguments | JSON-schema validation before any tool runs; URIs matched by strict patterns; SQL is parameterised | registry, resource readers | throughout |
| Not knowing who did what | Audit log: one JSON line per data request and per refused HTTP request (token ID, user, organisation, method, target, argument names, outcome, flags). No tokens, argument values or content | `audit-log.ts` | `security.spec`, `http.spec`, stdio test |

## What is left (before production)

- **HTTPS.** The server speaks plain HTTP. Put a TLS-terminating reverse proxy in front before listening anywhere but localhost.
- **Real sign-in (OAuth 2.1).** Tokens are issued by a script, like personal access tokens. In production, an identity provider issues short-lived tokens and `tokenVerifier` validates them instead (the MCP authorization spec; the SDK middleware supports `resourceMetadataUrl` and `expectedResource`).
- **Prompt injection is reduced, not solved.** Detection is a pattern heuristic. The client's model must still treat tool output as data, and a person should confirm any action a model proposes after reading stored text.
- **One instance.** Sessions and rate-limit counters live in memory. Several instances would need a shared store (e.g. Redis) and sticky routing.
- **The audit log is a local file.** Ship it to central, append-only storage, set a retention period, and alert on bursts of 401/403/429 or flagged results.
- **Token storage on clients.** A token in Claude Code's settings or in an environment variable is readable by the user's account. Prefer short expiries; revoke tokens that are no longer used.
- **Not audited:** requests refused by the DNS-rebinding check (it runs before the audit middleware), and listings (`tools/list`, `resources/list`), which return no stored data.

## Operating checklist

- Issue tokens with the least scope needed (`--role viewer` unless report text is required) and a short `--days`.
- Review `npm run mcp:token -- list` regularly; revoke unused or expired tokens.
- Keep `backend/data/` (databases, token hashes, audit log) out of version control: it is in `.gitignore`.
- Watch the audit log for `"outcome":"refused"` bursts and any `"flagged"` entries.
- Test changes as a client would: `npx @modelcontextprotocol/inspector --cli …` (see `http.ts` / `main.ts` for the commands).
