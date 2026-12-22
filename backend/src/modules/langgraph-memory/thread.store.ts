/**
 * Who owns each conversation thread. The checkpointer saves a thread's
 * state under its id but knows nothing about organisations or roles, so
 * this table does: a thread can only be continued or read by the same
 * organisation and role that started it.
 */
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'path';
import type { Role, ToolContext } from '../assistant/tools';

export interface ThreadRow {
  id: string;
  clientId: string;
  role: Role;
  /** The first question, shortened. */
  title: string;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class ThreadStore implements OnModuleDestroy {
  private readonly db: DatabaseSync;

  constructor(config: ConfigService) {
    const path = config.get<string>('DATABASE_PATH') ?? 'data/cjai.db';
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS assistant_threads (
        id          TEXT PRIMARY KEY,
        client_id   TEXT NOT NULL,
        role        TEXT NOT NULL,
        title       TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_threads_owner
        ON assistant_threads(client_id, role, updated_at);
    `);
  }

  create(ctx: ToolContext, firstQuestion: string): ThreadRow {
    const now = new Date().toISOString();
    const row: ThreadRow = {
      id: `TH-${randomUUID()}`,
      clientId: ctx.clientId,
      role: ctx.role,
      title: firstQuestion.slice(0, 80),
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO assistant_threads (id, client_id, role, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.clientId, row.role, row.title, now, now);
    return row;
  }

  /** The thread, only if this organisation and role own it. */
  get(id: string, ctx: ToolContext): ThreadRow | undefined {
    const r = this.db
      .prepare(
        'SELECT * FROM assistant_threads WHERE id = ? AND client_id = ? AND role = ?',
      )
      .get(id, ctx.clientId, ctx.role) as Record<string, string> | undefined;
    return (
      r && {
        id: r.id,
        clientId: r.client_id,
        role: r.role as Role,
        title: r.title,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }
    );
  }

  touch(id: string): void {
    this.db
      .prepare('UPDATE assistant_threads SET updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
  }

  onModuleDestroy() {
    this.db.close();
  }
}
