/**
 * Module 5, step 1: the assistant's tools.
 *
 * Each tool is two things kept side by side:
 *   - definition: what Claude sees (name, description, JSON schema)
 *   - run():      what our code does when Claude calls it
 *
 * Nothing calls these yet. Later steps add the registry and the chat loop
 * that send the definitions to Claude and run the tool it picks, then
 * validation, approval for send_reminder, and a page.
 *
 * Rules every tool follows:
 * - The organisation comes from ctx (the request), never from Claude's input,
 *   and every query filters by it. Claude cannot ask for another client.
 * - The SQL here is written by us and parameterised. Only query_data runs SQL
 *   that Claude wrote, through the Module 4 safeguards.
 * - A problem Claude can fix (unknown department, wrong participant) throws
 *   ToolInputError with a message that says what would work.
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { DatabaseSync } from 'node:sqlite';
import { ASSESSMENTS } from '../assessment-data/seed';
import type { SqlAnswer } from '../sql/dto/sql.dto';

/** Who is asking. Set by our server from the request, never by Claude. */
export interface ToolContext {
  clientId: string;
}

/** Bad input or a broken business rule: Claude should fix the call. */
export class ToolInputError extends Error {}

export interface AssistantTool<I = any> {
  definition: Anthropic.Tool;
  run(input: I, ctx: ToolContext): Promise<unknown>;
}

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
  assignmentId: string;
  participantId: string;
  participantName: string;
  email: string;
  assessmentId: string;
  message: string;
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
  /** Stores reminders. No email is sent. */
  queueReminders: (rows: QueuedReminder[]) => Promise<number>;
}

/** The seeded "current campaign" started on this date (see seed.ts). */
export const CURRENT_CAMPAIGN_START = '2026-11-14';
const ASSESSMENT_IDS = ASSESSMENTS.map((a) => a.id);
const OPEN_STATUSES = ['not_started', 'in_progress'];
const placeholders = (n: number) => Array(n).fill('?').join(', ');

type Row = Record<string, unknown>;

// ------------------------------------------------------- list_participants

interface ListInput {
  status?:
    'not_completed' | 'not_started' | 'in_progress' | 'completed' | 'expired';
  department?: string;
  assessment_id?: string;
  campaign?: 'current' | 'all';
  limit?: number;
}

export function listParticipantsTool(deps: ToolDeps): AssistantTool<ListInput> {
  return {
    definition: {
      name: 'list_participants',
      description:
        "List the organisation's assessment assignments: who was asked to take which assessment and their status. " +
        'Use it for who has or has not completed, who is in progress or expired, filtered by department, assessment or campaign. ' +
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
            description: "Department name, e.g. 'Finance'.",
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
      if (input.assessment_id) {
        where.push('a.assessment_id = ?');
        params.push(input.assessment_id);
      }
      if (input.campaign === 'current') {
        where.push('a.assigned_on >= ?');
        params.push(CURRENT_CAMPAIGN_START);
      }
      const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 100);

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
): AssistantTool<{ participant_id: string }> {
  return {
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
            description: "Participant ID, e.g. 'P-1001'.",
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

export function queryDataTool(
  deps: ToolDeps,
): AssistantTool<{ question: string }> {
  return {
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
): AssistantTool<{ query: string; top_k?: number }> {
  return {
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
            description:
              "What to look for, with names spelled out, e.g. 'Avery Quinlan development areas'.",
          },
          top_k: {
            type: 'integer',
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

      const topK = Math.min(Math.max(Math.trunc(top_k ?? 5), 1), 8);
      const passages = await deps.searchReports(query, topK, ids);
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

export function sendReminderTool(deps: ToolDeps): AssistantTool<ReminderArgs> {
  return {
    definition: {
      name: 'send_reminder',
      description:
        'Queue reminder messages to participants about assessments they have not finished (status not_started or in_progress; completed and expired ones are skipped). ' +
        'No email is sent: reminders go to a queue. Only use it when the user asks to remind people. Get participant IDs with list_participants first.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['participant_ids'],
        properties: {
          participant_ids: {
            type: 'array',
            items: { type: 'string' },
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
            description:
              'Message text if the user gave one. Leave out for the standard reminder.',
          },
        },
      },
    },

    async run(input, ctx) {
      const db = deps.db();
      const ids = [...new Set(input.participant_ids)];
      if (ids.length === 0 || ids.length > 25)
        throw new ToolInputError('Give between 1 and 25 participant IDs.');

      // Every ID must belong to this organisation; otherwise change nothing.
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
          `Not participants in this organisation: ${unknown.join(', ')}. Nothing was queued.`,
        );

      // Only assignments that are still open can be reminded about.
      const open = db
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
        ) as Record<string, string>[];
      if (open.length === 0)
        throw new ToolInputError(
          'None of these participants has an unfinished assessment that is still open (completed and expired ones cannot be reminded). Nothing was queued.',
        );

      const custom = input.message?.trim();
      const queued = await deps.queueReminders(
        open.map((r) => ({
          clientId: ctx.clientId,
          assignmentId: r.assignmentId,
          participantId: r.participantId,
          participantName: r.participantName,
          email: r.email,
          assessmentId: r.assessmentId,
          message:
            custom ||
            `Hi ${r.participantName.split(' ')[0]}, a reminder to complete your ${r.assessment} by ${r.dueOn}.`,
        })),
      );
      return {
        queued,
        reminders: open.map((r) => ({
          participant_id: r.participantId,
          name: r.participantName,
          assessment_id: r.assessmentId,
          due_on: r.dueOn,
        })),
        skipped_nothing_open: ids.filter(
          (id) => !open.some((r) => r.participantId === id),
        ),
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
