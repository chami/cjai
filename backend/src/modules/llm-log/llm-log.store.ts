import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'path';

export interface LlmLogInput {
  model: string;
  /** System prompt, if the call had one. */
  system?: string | null;
  /** Every message sent to the model, in order. */
  messages: unknown;
  response?: string;
  inputTokens?: number;
  outputTokens?: number;
  durationMs: number;
  status: 'ok' | 'error';
  error?: string;
}

export interface LlmLogEntry {
  id: number;
  createdAt: string;
  model: string;
  system: string | null;
  messages: unknown;
  response: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
  status: 'ok' | 'error';
  error: string | null;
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
  }

  /** Never throws: a logging failure must not break the AI request. */
  record(e: LlmLogInput): void {
    try {
      this.db
        .prepare(
          `INSERT INTO llm_logs (created_at, model, system, messages, response,
             input_tokens, output_tokens, duration_ms, status, error)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          new Date().toISOString(),
          e.model,
          e.system ?? null,
          JSON.stringify(e.messages ?? []),
          e.response ?? null,
          e.inputTokens ?? null,
          e.outputTokens ?? null,
          Math.round(e.durationMs),
          e.status,
          e.error ?? null,
        );
    } catch (err) {
      this.logger.warn(`Could not write LLM log: ${String(err)}`);
    }
  }

  list(limit = 200): LlmLogEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM llm_logs ORDER BY id DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as number,
      createdAt: r.created_at as string,
      model: r.model as string,
      system: (r.system as string | null) ?? null,
      messages: JSON.parse(r.messages as string) as unknown,
      response: (r.response as string | null) ?? null,
      inputTokens: (r.input_tokens as number | null) ?? null,
      outputTokens: (r.output_tokens as number | null) ?? null,
      durationMs: r.duration_ms as number,
      status: r.status as LlmLogEntry['status'],
      error: (r.error as string | null) ?? null,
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
