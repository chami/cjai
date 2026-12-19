/**
 * Module 5: the assistant's own writable data, in the app database
 * (data/cjai.db). The assessment database stays read-only.
 *
 * assistant_actions: every write a tool prepared, and what became of it
 *   (pending → running → done / failed, or pending → rejected), with who
 *   decided and when. This is the audit trail.
 * reminders: the outbox send_reminder writes to after approval. No email is
 *   sent. UNIQUE (assignment_id, queued_on): the same person is reminded
 *   about the same assessment at most once a day, however often it is
 *   approved, retried or asked for again (idempotency).
 */
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'path';
import type { QueuedReminder, Role } from './tools';

export type ActionStatus =
  'pending' | 'running' | 'done' | 'failed' | 'rejected';

/** What the user and Claude see of an action. */
export interface ActionView {
  id: string;
  tool: string;
  summary: string;
  status: ActionStatus;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: Role;
  result?: unknown;
  error?: string;
}

/** Everything stored, including the plan commit() will carry out. */
export interface StoredAction extends ActionView {
  clientId: string;
  input: unknown;
  plan: unknown;
  requestedBy: Role;
}

export interface NewAction {
  clientId: string;
  tool: string;
  input: unknown;
  summary: string;
  plan: unknown;
  requestedBy: Role;
}

export interface ReminderRow extends QueuedReminder {
  id: number;
  createdAt: string;
}

/** The part of the store the tool registry needs: parking a pending action. */
export interface ActionSink {
  create(a: NewAction): ActionView;
}

@Injectable()
export class AssistantStore implements ActionSink, OnModuleDestroy {
  private readonly db: DatabaseSync;

  constructor(config: ConfigService) {
    const path = config.get<string>('DATABASE_PATH') ?? 'data/cjai.db';
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS assistant_actions (
        id            TEXT PRIMARY KEY,
        client_id     TEXT NOT NULL,
        tool          TEXT NOT NULL,
        input         TEXT NOT NULL,
        summary       TEXT NOT NULL,
        plan          TEXT NOT NULL,
        status        TEXT NOT NULL,
        requested_by  TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        decided_by    TEXT,
        decided_at    TEXT,
        result        TEXT,
        error         TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_actions_client
        ON assistant_actions(client_id, created_at);
      CREATE TABLE IF NOT EXISTS reminders (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id         TEXT NOT NULL,
        action_id         TEXT NOT NULL,
        assignment_id     TEXT NOT NULL,
        participant_id    TEXT NOT NULL,
        participant_name  TEXT NOT NULL,
        email             TEXT NOT NULL,
        assessment_id     TEXT NOT NULL,
        message           TEXT NOT NULL,
        queued_on         TEXT NOT NULL,
        created_at        TEXT NOT NULL,
        UNIQUE (assignment_id, queued_on)
      );
      CREATE INDEX IF NOT EXISTS idx_reminders_client
        ON reminders(client_id, id);
    `);
  }

  create(a: NewAction): ActionView {
    const id = `ACT-${randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO assistant_actions
           (id, client_id, tool, input, summary, plan, status, requested_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        id,
        a.clientId,
        a.tool,
        JSON.stringify(a.input),
        a.summary,
        JSON.stringify(a.plan),
        a.requestedBy,
        createdAt,
      );
    return {
      id,
      tool: a.tool,
      summary: a.summary,
      status: 'pending',
      createdAt,
    };
  }

  /** The action, only if it belongs to this client. */
  get(id: string, clientId: string): StoredAction | undefined {
    const r = this.db
      .prepare('SELECT * FROM assistant_actions WHERE id = ? AND client_id = ?')
      .get(id, clientId) as Record<string, string | null> | undefined;
    return r && toAction(r);
  }

  /**
   * Moves a pending action to running or rejected in one statement. Only one
   * caller can win, so two approvals at the same moment (a double click, two
   * tabs) cannot both run it. True if this call won.
   */
  decide(
    id: string,
    clientId: string,
    to: 'running' | 'rejected',
    by: Role,
  ): boolean {
    const res = this.db
      .prepare(
        `UPDATE assistant_actions
         SET status = ?, decided_by = ?, decided_at = ?
         WHERE id = ? AND client_id = ? AND status = 'pending'`,
      )
      .run(to, by, new Date().toISOString(), id, clientId);
    return Number(res.changes) === 1;
  }

  finish(
    id: string,
    outcome:
      { status: 'done'; result: unknown } | { status: 'failed'; error: string },
  ): void {
    this.db
      .prepare(
        "UPDATE assistant_actions SET status = ?, result = ?, error = ? WHERE id = ? AND status = 'running'",
      )
      .run(
        outcome.status,
        outcome.status === 'done' ? JSON.stringify(outcome.result) : null,
        outcome.status === 'failed' ? outcome.error : null,
        id,
      );
  }

  /**
   * Queues reminders in one transaction. A reminder already queued today for
   * the same assignment is left alone (INSERT OR IGNORE on the unique key).
   */
  queueReminders(rows: QueuedReminder[]): {
    queued: number;
    alreadyQueued: number;
  } {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO reminders
         (client_id, action_id, assignment_id, participant_id,
          participant_name, email, assessment_id, message, queued_on, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const now = new Date().toISOString();
    let queued = 0;
    this.db.exec('BEGIN');
    try {
      for (const r of rows)
        queued += Number(
          insert.run(
            r.clientId,
            r.actionId,
            r.assignmentId,
            r.participantId,
            r.participantName,
            r.email,
            r.assessmentId,
            r.message,
            r.queuedOn,
            now,
          ).changes,
        );
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return { queued, alreadyQueued: rows.length - queued };
  }

  /** This client's queued reminders, newest first. */
  reminders(clientId: string, limit = 100): ReminderRow[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM reminders WHERE client_id = ? ORDER BY id DESC LIMIT ?',
        )
        .all(clientId, limit) as Record<string, string | number>[]
    ).map((r) => ({
      id: r.id as number,
      clientId: r.client_id as string,
      actionId: r.action_id as string,
      assignmentId: r.assignment_id as string,
      participantId: r.participant_id as string,
      participantName: r.participant_name as string,
      email: r.email as string,
      assessmentId: r.assessment_id as string,
      message: r.message as string,
      queuedOn: r.queued_on as string,
      createdAt: r.created_at as string,
    }));
  }

  onModuleDestroy() {
    this.db.close();
  }
}

/** What may be shown to the user and Claude: not the plan or the input. */
export function toView(a: StoredAction): ActionView {
  return {
    id: a.id,
    tool: a.tool,
    summary: a.summary,
    status: a.status,
    createdAt: a.createdAt,
    decidedAt: a.decidedAt,
    decidedBy: a.decidedBy,
    result: a.result,
    error: a.error,
  };
}

function toAction(r: Record<string, string | null>): StoredAction {
  return {
    id: r.id!,
    clientId: r.client_id!,
    tool: r.tool!,
    input: JSON.parse(r.input!),
    summary: r.summary!,
    plan: JSON.parse(r.plan!),
    status: r.status as ActionStatus,
    requestedBy: r.requested_by as Role,
    createdAt: r.created_at!,
    decidedAt: r.decided_at ?? undefined,
    decidedBy: (r.decided_by as Role | null) ?? undefined,
    result: r.result ? JSON.parse(r.result) : undefined,
    error: r.error ?? undefined,
  };
}
