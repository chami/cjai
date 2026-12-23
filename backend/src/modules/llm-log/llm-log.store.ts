import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'path';
import { callCost } from '../claude/pricing';
import { currentGraphNode } from './graph-node';

/**
 * What was called: a chat model, a tool the app ran for a model, an
 * embedding model, or a reranker.
 */
export type LlmCallKind = 'llm' | 'tool' | 'embedding' | 'rerank';

export interface LlmLogInput {
  /** Defaults to 'llm'. */
  kind?: LlmCallKind;
  /** Model name, or the tool name when kind is 'tool'. */
  model: string;
  /** System prompt, if the call had one. */
  system?: string | null;
  /** Every message sent to the model, in order. */
  messages: unknown;
  /** Tool definitions sent with the request (name, description, schema). */
  tools?: unknown;
  /**
   * The LangGraph node that made the call, e.g. "executor › agent". Filled in
   * automatically for calls made while a graph node runs.
   */
  node?: string;
  response?: string;
  /** Input tokens billed at the normal rate (excludes cached tokens). */
  inputTokens?: number;
  outputTokens?: number;
  /** Prompt tokens read from the prompt cache (billed at about 10%). */
  cacheReadTokens?: number;
  /** Prompt tokens written to the prompt cache (billed at about 125%). */
  cacheWriteTokens?: number;
  durationMs: number;
  status: 'ok' | 'error';
  error?: string;
}

export interface LlmLogEntry {
  id: number;
  createdAt: string;
  kind: LlmCallKind;
  model: string;
  system: string | null;
  messages: unknown;
  tools: unknown[] | null;
  /** The LangGraph node that made the call, if any. */
  node: string | null;
  response: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  durationMs: number;
  status: 'ok' | 'error';
  error: string | null;
  /**
   * Estimated price in USD from the token counts and the price table.
   * 0 for local models (Ollama); null when unknown (tools, unpriced models).
   */
  costUsd: number | null;
}

/** SQLite table of every request sent to an AI model, with its response. */
@Injectable()
export class LlmLogStore implements OnModuleDestroy {
  private readonly logger = new Logger(LlmLogStore.name);
  private readonly db: DatabaseSync;

  constructor(config: ConfigService) {
    const path = config.get<string>('DATABASE_PATH') ?? 'data/cjai.db';
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // VectorStore holds its own connection to the same file.
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS llm_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        model TEXT NOT NULL,
        system TEXT,
        messages TEXT NOT NULL,
        response TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        duration_ms INTEGER NOT NULL,
        status TEXT NOT NULL,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_llm_logs_created ON llm_logs(created_at);
    `);
    // Columns added after the table existed. Older rows count as model calls
    // with unknown cache usage.
    const cols = this.db.prepare('PRAGMA table_info(llm_logs)').all() as {
      name: string;
    }[];
    const added: [string, string][] = [
      ['kind', "TEXT NOT NULL DEFAULT 'llm'"],
      ['cache_read_tokens', 'INTEGER'],
      ['cache_write_tokens', 'INTEGER'],
      ['tools', 'TEXT'],
      ['node', 'TEXT'],
    ];
    for (const [name, type] of added) {
      if (!cols.some((c) => c.name === name)) {
        this.db.exec(`ALTER TABLE llm_logs ADD COLUMN ${name} ${type}`);
      }
    }
  }

  /** Never throws: a logging failure must not break the AI request. */
  record(e: LlmLogInput): void {
    try {
      this.db
        .prepare(
          `INSERT INTO llm_logs (created_at, kind, model, system, messages,
             tools, node, response, input_tokens, output_tokens,
             cache_read_tokens, cache_write_tokens, duration_ms, status, error)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          new Date().toISOString(),
          e.kind ?? 'llm',
          e.model,
          e.system ?? null,
          JSON.stringify(e.messages ?? []),
          Array.isArray(e.tools) && e.tools.length
            ? JSON.stringify(e.tools)
            : null,
          e.node ?? currentGraphNode() ?? null,
          e.response ?? null,
          e.inputTokens ?? null,
          e.outputTokens ?? null,
          e.cacheReadTokens ?? null,
          e.cacheWriteTokens ?? null,
          Math.round(e.durationMs),
          e.status,
          e.error ?? null,
        );
    } catch (err) {
      this.logger.warn(`Could not write LLM log: ${String(err)}`);
    }
  }

  /**
   * Runs `fn` and logs it as one call: the input, a summary of the result
   * (from `describe`), how long it took, and any error. Returns or rethrows
   * exactly what `fn` does, so wrapping a call never changes its behaviour.
   */
  async track<T>(
    call: Pick<LlmLogInput, 'kind' | 'model' | 'system' | 'messages'>,
    fn: () => Promise<T>,
    describe: (
      result: T,
    ) => Pick<LlmLogInput, 'response' | 'inputTokens' | 'outputTokens'>,
  ): Promise<T> {
    const t0 = Date.now();
    try {
      const result = await fn();
      let summary: Pick<
        LlmLogInput,
        'response' | 'inputTokens' | 'outputTokens'
      > = {};
      try {
        summary = describe(result);
      } catch {
        // a bad summary must not fail the call
      }
      this.record({
        ...call,
        ...summary,
        durationMs: Date.now() - t0,
        status: 'ok',
      });
      return result;
    } catch (e) {
      this.record({
        ...call,
        durationMs: Date.now() - t0,
        status: 'error',
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }

  list(limit = 200): LlmLogEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM llm_logs ORDER BY id DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as number,
      createdAt: r.created_at as string,
      kind: (r.kind as LlmCallKind | null) ?? 'llm',
      model: r.model as string,
      system: (r.system as string | null) ?? null,
      messages: JSON.parse(r.messages as string) as unknown,
      tools: r.tools ? (JSON.parse(r.tools as string) as unknown[]) : null,
      node: (r.node as string | null) ?? null,
      response: (r.response as string | null) ?? null,
      inputTokens: (r.input_tokens as number | null) ?? null,
      outputTokens: (r.output_tokens as number | null) ?? null,
      cacheReadTokens: (r.cache_read_tokens as number | null) ?? null,
      cacheWriteTokens: (r.cache_write_tokens as number | null) ?? null,
      durationMs: r.duration_ms as number,
      status: r.status as LlmLogEntry['status'],
      error: (r.error as string | null) ?? null,
      costUsd: priceOf(r),
    }));
  }

  /** Returns false when the id does not exist. */
  remove(id: number): boolean {
    return (
      Number(
        this.db.prepare('DELETE FROM llm_logs WHERE id = ?').run(id).changes,
      ) > 0
    );
  }

  clear(): number {
    return Number(this.db.prepare('DELETE FROM llm_logs').run().changes);
  }

  onModuleDestroy() {
    this.db.close();
  }
}

/** Price of a logged call, worked out when listing so price changes apply. */
function priceOf(r: Record<string, unknown>): number | null {
  const model = r.model as string;
  if (model.startsWith('ollama:')) return 0; // runs locally: free
  if ((r.kind ?? 'llm') !== 'llm') return null; // tools; embedding/rerank prices are not in the table
  return callCost(model, {
    inputTokens: r.input_tokens as number | null,
    outputTokens: r.output_tokens as number | null,
    cacheReadTokens: r.cache_read_tokens as number | null,
    cacheWriteTokens: r.cache_write_tokens as number | null,
  });
}
