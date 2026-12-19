/**
 * Module 5: the assistant's tools.
 *
 * Each tool is two things kept side by side:
 *   - definition: what Claude sees (name, description, JSON schema)
 *   - run():      what our code does when Claude calls it
 *
 * The schema is the contract for the input. ToolRegistry.execute() checks
 * Claude's input against it before run() is called, so run() can trust the
 * types, required fields, enum values, ranges and lengths, and does not
 * check them again.
 *
 * Rules every tool follows:
 * - The organisation comes from ctx (the request), never from Claude's input,
 *   and every query filters by it. Claude cannot ask for another client.
 * - The SQL here is written by us and parameterised. Only query_data runs SQL
 *   that Claude wrote, through the Module 4 safeguards.
 * - A problem Claude can fix (unknown department, wrong participant) throws
 *   ToolInputError with a message that says what would work.
 */
import type { DatabaseSync } from 'node:sqlite';
import { ASSESSMENTS } from '../assessment-data/seed';
import type { SqlAnswer } from '../sql/dto/sql.dto';
import type { JsonSchema } from './json-schema';

/**
 * What a user may do with the assistant.
 * viewer: read data only. admin: also take actions (send reminders).
 */
export const ROLES = ['viewer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Who is asking. Set by our server from the request, never by Claude. */
export interface ToolContext {
  clientId: string;
  role: Role;
}

/** Bad input or a broken business rule: Claude should fix the call. */
export class ToolInputError extends Error {}

/** What Claude is shown about a tool. */
export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: JsonSchema & { type: 'object' };
}

interface ToolBase {
  definition: ToolDefinition;
  /**
   * Roles allowed to use the tool. Others are not shown it, and a call to
   * it is refused (ToolRegistry). Decided here in code, never by Claude.
   */
  roles: readonly Role[];
  /** Stop waiting after this long. Default DEFAULT_TOOL_TIMEOUT_MS. */
  timeoutMs?: number;
}

/** Only looks things up: runs straight away, and is safe to run again. */
export interface ReadTool<I = any> extends ToolBase {
  effect: 'read';
  /** Extra tries after a temporary failure. Default 0. */
  retries?: number;
  run(input: I, ctx: ToolContext): Promise<unknown>;
}

/**
 * Changes something, so a person approves it first:
 *   prepare() checks the request and works out exactly what would happen
 *             (the plan), changing nothing. It is saved as a pending action.
 *   commit()  does it, once, after the action is approved.
 * Never retried automatically: a retry could do it twice.
 */
export interface WriteTool<I = any, P = any> extends ToolBase {
  effect: 'write';
  prepare(input: I, ctx: ToolContext): Promise<{ summary: string; plan: P }>;
  commit(plan: P, ctx: ToolContext, actionId: string): Promise<unknown>;
}

export type AssistantTool = ReadTool | WriteTool;

export interface ReportPassage {
  document: string;
  participantId: string | null;
  participantName: string | null;
  section: string | null;
  score: number;
  text: string;
}

export interface QueuedReminder {
  clientId: string;
  /** The approved action that queued it. */
  actionId: string;
  assignmentId: string;
  participantId: string;
  participantName: string;
  email: string;
  assessmentId: string;
  message: string;
  /** The day it was queued (YYYY-MM-DD). */
  queuedOn: string;
}

/** What the tools need from the rest of the app (easy to fake in tests). */
export interface ToolDeps {
  /** Read-only connection to the assessment database. */
  db: () => DatabaseSync;
  /** The Module 4 Ask Data pipeline. */
  askData: (question: string, clientId: string) => Promise<SqlAnswer>;
  /** Document search over report PDFs, limited to these participants. */
  searchReports: (
    query: string,
    topK: number,
    participantIds: string[],
  ) => Promise<ReportPassage[]>;
  /**
   * Stores reminders; no email is sent. A reminder already queued today for
   * the same assignment is skipped, so repeating it is harmless.
   */
  queueReminders: (
    rows: QueuedReminder[],
  ) => Promise<{ queued: number; alreadyQueued: number }>;
  /** Today's date (YYYY-MM-DD); a function so tests can fix it. */
  today: () => string;
}

/** The seeded "current campaign" started on this date (see seed.ts). */
export const CURRENT_CAMPAIGN_START = '2026-11-14';
const ASSESSMENT_IDS = ASSESSMENTS.map((a) => a.id);
const OPEN_STATUSES = ['not_started', 'in_progress'];
/** Participant IDs look like P-1001. */
const PARTICIPANT_ID = '^P-\\d{4}$';
const placeholders = (n: number) => Array(n).fill('?').join(', ');

type Row = Record<string, unknown>;

// ------------------------------------------------------- list_participants

interface ListInput {
  status?:
    'not_completed' | 'not_started' | 'in_progress' | 'completed' | 'expired';
  department?: string;
  name?: string;
  assessment_id?: string;
  campaign?: 'current' | 'all';
  limit?: number;
}

export function listParticipantsTool(deps: ToolDeps): ReadTool<ListInput> {
  return {
    // Fast local queries.
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 5_000,
    retries: 1,
    definition: {
      name: 'list_participants',
      description:
        "List the organisation's assessment assignments: who was asked to take which assessment and their status. " +
        'Use it for who has or has not completed, who is in progress or expired, filtered by status, department, part of a name, assessment or campaign. ' +
        'Also use it to find a participant ID from a name. ' +
        'Returns one row per assignment with participant_id, name, department, level, assessment, status and dates (at most `limit` rows, default 50, max 100). ' +
        'It does not return scores: use get_participant_scores. For counts, averages or anything these filters cannot express, use query_data.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: {
            type: 'string',
            enum: [
              'not_completed',
              'not_started',
              'in_progress',
              'completed',
              'expired',
            ],
            description:
              "'not_completed' means every status except completed. Leave out for all statuses.",
          },
          department: {
            type: 'string',
            minLength: 2,
            maxLength: 60,
            description: "Department name, e.g. 'Finance'.",
          },
          name: {
            type: 'string',
            minLength: 2,
            maxLength: 80,
            description:
              "All or part of a participant's name, any case, e.g. 'rowan' or 'Feld'.",
          },
          assessment_id: {
            type: 'string',
            enum: ASSESSMENT_IDS,
            description:
              'A-LP360 = Leadership Potential 360, A-WPI = Work Personality Inventory, A-RAT = Reasoning Aptitude Test.',
          },
          campaign: {
            type: 'string',
            enum: ['current', 'all'],
            description: `'current' = assigned on or after ${CURRENT_CAMPAIGN_START} (the open campaign). Default 'all'.`,
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: 'Maximum rows, 1-100. Default 50.',
          },
        },
      },
    },

    async run(input, ctx) {
      const db = deps.db();
      const where = ['a.client_id = ?', 'p.client_id = ?'];
      const params: (string | number)[] = [ctx.clientId, ctx.clientId];

      if (input.status === 'not_completed')
        where.push("a.status <> 'completed'");
      else if (input.status) {
        where.push('a.status = ?');
        params.push(input.status);
      }
      if (input.department) {
        // Match the name loosely, and if it is wrong say what would work.
        const known = (
          db
            .prepare(
              'SELECT DISTINCT department FROM participants WHERE client_id = ? ORDER BY 1',
            )
            .all(ctx.clientId) as { department: string }[]
        ).map((r) => r.department);
        const match = known.find(
          (d) => d.toLowerCase() === input.department!.trim().toLowerCase(),
        );
        if (!match)
          throw new ToolInputError(
            `No department "${input.department}". Departments here: ${known.join(', ')}.`,
          );
        where.push('p.department = ?');
        params.push(match);
      }
      if (input.name) {
        // Part of a name, any case. % and _ are wildcards in LIKE, so they
        // are escaped to match only themselves.
        const part = input.name
          .trim()
          .toLowerCase()
          .replace(/[\\%_]/g, (c) => `\\${c}`);
        where.push("LOWER(p.full_name) LIKE ? ESCAPE '\\'");
        params.push(`%${part}%`);
      }
      if (input.assessment_id) {
        where.push('a.assessment_id = ?');
        params.push(input.assessment_id);
      }
      if (input.campaign === 'current') {
        where.push('a.assigned_on >= ?');
        params.push(CURRENT_CAMPAIGN_START);
      }
      const limit = input.limit ?? 50; // 1-100: checked against the schema

      const rows = db
        .prepare(
          `SELECT p.id AS participant_id, p.full_name, p.department, p.level,
                  a.id AS assignment_id, a.assessment_id, a.status,
                  a.assigned_on, a.due_on, a.completed_on
           FROM assignments a
           JOIN participants p ON p.id = a.participant_id
           WHERE ${where.join(' AND ')}
           ORDER BY p.full_name, a.assessment_id
           LIMIT ?`,
        )
        .all(...params, limit + 1) as Row[];
      return {
        count: Math.min(rows.length, limit),
        truncated: rows.length > limit,
        rows: rows.slice(0, limit),
      };
    },
  };
}

// -------------------------------------------------- get_participant_scores

export function participantScoresTool(
  deps: ToolDeps,
): ReadTool<{ participant_id: string }> {
  return {
    // Fast local queries.
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 5_000,
    retries: 1,
    definition: {
      name: 'get_participant_scores',
      description:
        "Get one participant's profile and competency scores for each completed assessment (score on the assessment's scale, plus percentile 1-99 against a benchmark group). " +
        'Assessments that are not completed are listed with no scores. Use list_participants first if you only know a name.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['participant_id'],
        properties: {
          participant_id: {
            type: 'string',
            pattern: PARTICIPANT_ID,
            description:
              "Participant ID, e.g. 'P-1001' (not a name: find IDs with list_participants).",
          },
        },
      },
    },

    async run({ participant_id }, ctx) {
      const db = deps.db();
      const person = db
        .prepare(
          `SELECT id AS participant_id, full_name, job_title, department, level
           FROM participants WHERE id = ? AND client_id = ?`,
        )
        .get(participant_id, ctx.clientId) as Row | undefined;
      // Same message whether the ID is unknown or belongs to another client,
      // so the tool does not reveal that it exists elsewhere.
      if (!person)
        throw new ToolInputError(
          `No participant ${participant_id} in this organisation. Use list_participants to find IDs.`,
        );

      const assignments = db
        .prepare(
          `SELECT a.id, a.assessment_id, s.name AS assessment, a.status,
                  a.completed_on, s.scale_min, s.scale_max
           FROM assignments a JOIN assessments s ON s.id = a.assessment_id
           WHERE a.participant_id = ? AND a.client_id = ?
           ORDER BY a.assessment_id`,
        )
        .all(participant_id, ctx.clientId) as Row[];
      const scoresOf = db.prepare(
        `SELECT c.name AS competency, sc.score, sc.percentile
         FROM scores sc JOIN competencies c ON c.id = sc.competency_id
         WHERE sc.assignment_id = ? AND sc.client_id = ?
         ORDER BY c.id`,
      );
      return {
        participant: person,
        assessments: assignments.map((a) => ({
          assessment_id: a.assessment_id,
          assessment: a.assessment,
          status: a.status,
          completed_on: a.completed_on,
          scale: `${a.scale_min}-${a.scale_max}`,
          scores: scoresOf.all(a.id as string, ctx.clientId),
        })),
      };
    },
  };
}

// -------------------------------------------------------------- query_data

export function queryDataTool(deps: ToolDeps): ReadTool<{ question: string }> {
  return {
    // Up to 3 Claude calls plus a query stopped at 5 s.
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 60_000,
    retries: 1,
    definition: {
      name: 'query_data',
      description:
        'Answer a question about assessment data that the other tools cannot, such as counts, averages, rankings or comparisons across departments. ' +
        "Takes the question in plain English; another model writes read-only SQL over this organisation's participants, assignments and scores, and returns the rows (at most 50) with the SQL. " +
        'Slower than the other tools, so prefer list_participants or get_participant_scores when they fit.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['question'],
        properties: {
          question: {
            type: 'string',
            minLength: 3,
            maxLength: 500,
            description:
              "One self-contained question, e.g. 'Average Decision Quality score by department'.",
          },
        },
      },
    },

    async run({ question }, ctx) {
      // Same pipeline as the Ask Data page: tenant filter, read-only, timeout.
      const a = await deps.askData(question, ctx.clientId);
      return {
        status: a.status,
        explanation: a.explanation,
        reason: a.reason,
        sql: a.sql,
        row_count: a.rowCount,
        truncated: a.truncated || a.rows.length > 50,
        rows: a.rows.slice(0, 50),
      };
    },
  };
}

// ---------------------------------------------------------- search_reports

export function searchReportsTool(
  deps: ToolDeps,
): ReadTool<{ query: string; top_k?: number }> {
  return {
    // Embeds the query (an outside service) and may rerank.
    effect: 'read',
    roles: ['viewer', 'admin'],
    timeoutMs: 20_000,
    retries: 2,
    definition: {
      name: 'search_reports',
      description:
        "Search the text of uploaded assessment report PDFs (narrative feedback, strengths, development areas, recommendations) for this organisation's participants. " +
        'Returns the most relevant passages with document, participant and section. Use for "what does the report say" questions, not for numbers or status.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: {
            type: 'string',
            minLength: 3,
            maxLength: 300,
            description:
              "What to look for, with names spelled out, e.g. 'Avery Quinlan development areas'.",
          },
          top_k: {
            type: 'integer',
            minimum: 1,
            maximum: 8,
            description: 'Number of passages, 1-8. Default 5.',
          },
        },
      },
    },

    async run({ query, top_k }, ctx) {
      // Reports are not stored per client, so limit the search to this
      // client's participants.
      const ids = (
        deps
          .db()
          .prepare('SELECT id FROM participants WHERE client_id = ?')
          .all(ctx.clientId) as { id: string }[]
      ).map((r) => r.id);
      // An empty filter would mean "no restriction", so stop here instead.
      if (ids.length === 0) return { passages: [] };

      const passages = await deps.searchReports(query, top_k ?? 5, ids);
      return {
        passages: passages.map((p) => ({
          ...p,
          score: Number(p.score.toFixed(3)),
          text: p.text.length > 700 ? `${p.text.slice(0, 700)}…` : p.text,
        })),
      };
    },
  };
}

// ----------------------------------------------------------- send_reminder

interface ReminderArgs {
  participant_ids: string[];
  assessment_id?: string;
  message?: string;
}

/** Exactly what approving will do: saved with the pending action. */
export interface ReminderPlan {
  /** The user's own text, or null for the standard reminder. */
  message: string | null;
  items: {
    assignmentId: string;
    participantId: string;
    participantName: string;
    email: string;
    assessmentId: string;
    assessment: string;
    dueOn: string;
  }[];
  /** Asked for, but with nothing open to remind them about. */
  skipped: string[];
}

export function sendReminderTool(
  deps: ToolDeps,
): WriteTool<ReminderArgs, ReminderPlan> {
  const standardMessage = (i: ReminderPlan['items'][number]) =>
    `Hi ${i.participantName.split(' ')[0]}, a reminder to complete your ${i.assessment} by ${i.dueOn}.`;

  return {
    // A write: prepared now, done only after a person approves it.
    effect: 'write',
    roles: ['admin'],
    timeoutMs: 10_000,
    definition: {
      name: 'send_reminder',
      description:
        'Prepare reminder messages to participants about assessments they have not finished (status not_started or in_progress; completed and expired ones are skipped). ' +
        'Nothing is sent straight away: the result is an action waiting for the user to approve or reject in the app, and no email is ever sent (reminders go to a queue). ' +
        'Only use it when the user asks to remind people. Get participant IDs with list_participants first.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['participant_ids'],
        properties: {
          participant_ids: {
            type: 'array',
            minItems: 1,
            maxItems: 25,
            uniqueItems: true,
            items: { type: 'string', pattern: PARTICIPANT_ID },
            description: "1-25 participant IDs, e.g. ['P-1001', 'P-1042'].",
          },
          assessment_id: {
            type: 'string',
            enum: ASSESSMENT_IDS,
            description:
              'Only remind about this assessment. Leave out for every unfinished one.',
          },
          message: {
            type: 'string',
            minLength: 1,
            maxLength: 400,
            description:
              'Message text if the user gave one. Leave out for the standard reminder.',
          },
        },
      },
    },

    /** Checks the request and works out who gets what. Changes nothing. */
    async prepare(input, ctx) {
      const db = deps.db();
      // 1-25 unique IDs in the right format: checked against the schema.
      const ids = input.participant_ids;

      // Every ID must belong to this organisation; otherwise plan nothing.
      const found = (
        db
          .prepare(
            `SELECT id FROM participants
             WHERE client_id = ? AND id IN (${placeholders(ids.length)})`,
          )
          .all(ctx.clientId, ...ids) as { id: string }[]
      ).map((r) => r.id);
      const unknown = ids.filter((id) => !found.includes(id));
      if (unknown.length)
        throw new ToolInputError(
          `Not participants in this organisation: ${unknown.join(', ')}. Nothing was prepared.`,
        );

      // Only assignments that are still open can be reminded about.
      const items = db
        .prepare(
          `SELECT a.id AS assignmentId, p.id AS participantId,
                  p.full_name AS participantName, p.email,
                  a.assessment_id AS assessmentId, s.name AS assessment,
                  a.due_on AS dueOn
           FROM assignments a
           JOIN participants p ON p.id = a.participant_id
           JOIN assessments s ON s.id = a.assessment_id
           WHERE a.client_id = ? AND p.client_id = ?
             AND a.participant_id IN (${placeholders(ids.length)})
             AND a.status IN (${placeholders(OPEN_STATUSES.length)})
             ${input.assessment_id ? 'AND a.assessment_id = ?' : ''}
           ORDER BY p.full_name, a.assessment_id`,
        )
        .all(
          ctx.clientId,
          ctx.clientId,
          ...ids,
          ...OPEN_STATUSES,
          ...(input.assessment_id ? [input.assessment_id] : []),
        ) as unknown as ReminderPlan['items'];
      if (items.length === 0)
        throw new ToolInputError(
          'None of these participants has an unfinished assessment that is still open (completed and expired ones cannot be reminded). Nothing was prepared.',
        );

      const skipped = ids.filter(
        (id) => !items.some((i) => i.participantId === id),
      );
      const list = items
        .map((i) => `${i.participantName} (${i.assessmentId}, due ${i.dueOn})`)
        .join('; ');
      return {
        summary:
          `Send ${items.length} reminder${items.length === 1 ? '' : 's'}: ${list}.` +
          (skipped.length
            ? ` Skipped, nothing open: ${skipped.join(', ')}.`
            : ''),
        plan: {
          message: input.message?.trim() || null,
          items: items.map((i) => ({ ...i })),
          skipped,
        },
      };
    },

    /** Runs after approval: queues the reminders that still make sense. */
    async commit(plan, ctx, actionId) {
      // Check again: someone may have finished since the plan was made.
      const ids = plan.items.map((i) => i.assignmentId);
      const stillOpen = new Set(
        (
          deps
            .db()
            .prepare(
              `SELECT id FROM assignments
               WHERE client_id = ? AND id IN (${placeholders(ids.length)})
                 AND status IN (${placeholders(OPEN_STATUSES.length)})`,
            )
            .all(ctx.clientId, ...ids, ...OPEN_STATUSES) as { id: string }[]
        ).map((r) => r.id),
      );
      const items = plan.items.filter((i) => stillOpen.has(i.assignmentId));
      const queuedOn = deps.today();
      const { queued, alreadyQueued } = await deps.queueReminders(
        items.map((i) => ({
          clientId: ctx.clientId,
          actionId,
          assignmentId: i.assignmentId,
          participantId: i.participantId,
          participantName: i.participantName,
          email: i.email,
          assessmentId: i.assessmentId,
          message: plan.message ?? standardMessage(i),
          queuedOn,
        })),
      );
      return {
        queued,
        // Idempotency: the same reminder is queued at most once a day.
        already_queued_today: alreadyQueued,
        no_longer_open: plan.items
          .filter((i) => !stillOpen.has(i.assignmentId))
          .map((i) => i.participantId),
      };
    },
  };
}

/** All five, in the order Claude will see them. */
export function buildAssistantTools(deps: ToolDeps): AssistantTool[] {
  return [
    listParticipantsTool(deps),
    participantScoresTool(deps),
    queryDataTool(deps),
    searchReportsTool(deps),
    sendReminderTool(deps),
  ];
}
