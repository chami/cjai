/**
 * What Claude is told before writing SQL: the rules, the schema, what business
 * words mean in this schema, and a few worked examples. It never changes
 * between requests, so it is cached (see sql.service.ts).
 */
import Anthropic from '@anthropic-ai/sdk';
import { ASSESSMENT_SCHEMA } from '../assessment-data/schema';

/** Business words and how they map onto the tables. */
export const GLOSSARY: { term: string; meaning: string }[] = [
  {
    term: 'completed / finished / done',
    meaning: "assignments.status = 'completed'",
  },
  {
    term: "not completed / hasn't finished / outstanding / open",
    meaning: "assignments.status <> 'completed'",
  },
  {
    term: 'overdue / missed the deadline / expired',
    meaning: "assignments.status = 'expired'",
  },
  {
    term: 'pending / still to do (deadline not passed)',
    meaning: "assignments.status IN ('not_started', 'in_progress')",
  },
  {
    term: '360 / leadership assessment',
    meaning: "assessments.id = 'A-LP360' (Leadership Potential 360)",
  },
  {
    term: 'personality / workstyle',
    meaning: "assessments.id = 'A-WPI' (Workstyle Personality Inventory)",
  },
  {
    term: 'reasoning / cognitive / ability test',
    meaning: "assessments.id = 'A-RAT' (Reasoning Ability Test)",
  },
  {
    term: 'competency / trait / ability / dimension',
    meaning: 'a row in competencies; scores are per competency',
  },
  {
    term: 'high score / strength',
    meaning: 'scores.percentile >= 75',
  },
  {
    term: 'low score / development area',
    meaning: 'scores.percentile <= 25',
  },
  {
    term: 'overall score',
    meaning:
      'AVG(scores.score) over one assignment; compare only within one assessment because scales differ',
  },
  {
    term: 'leaders',
    meaning: "participants.level IN ('manager', 'senior leader', 'executive')",
  },
  {
    term: 'this year',
    meaning: "dates from '2026-01-01'; today is 2026-12-14",
  },
];

/** Worked examples (question → SQL) that show the house style. */
export const EXAMPLES: { question: string; sql: string }[] = [
  {
    question: "Show participants who haven't completed their assessments.",
    sql: `SELECT p.full_name, x.name AS assessment, a.status, a.due_on
FROM assignments a
JOIN participants p ON p.id = a.participant_id
JOIN assessments x ON x.id = a.assessment_id
WHERE a.client_id = :clientKey
  AND p.client_id = :clientKey
  AND a.status <> 'completed'
ORDER BY a.due_on
LIMIT 100`,
  },
  {
    question: 'Average Decision Quality score by department',
    sql: `SELECT p.department, ROUND(AVG(s.score), 2) AS avg_score, COUNT(*) AS participants
FROM scores s
JOIN competencies k ON k.id = s.competency_id
JOIN assignments a ON a.id = s.assignment_id
JOIN participants p ON p.id = a.participant_id
WHERE s.client_id = :clientKey
  AND a.client_id = :clientKey
  AND p.client_id = :clientKey
  AND k.name = 'Decision Quality'
GROUP BY p.department
ORDER BY avg_score DESC
LIMIT 100`,
  },
  {
    question: 'How many assignments are there per status?',
    sql: `SELECT status, COUNT(*) AS assignments
FROM assignments
WHERE client_id = :clientKey
GROUP BY status
ORDER BY assignments DESC
LIMIT 100`,
  },
];

export const SYSTEM_PROMPT = `You turn questions about assessment data into one SQLite SELECT query.

Rules:
- Write exactly one read-only SELECT (a WITH clause is fine). Never modify data.
- Use only the tables and columns in the schema below, with no schema prefix (write participants, not main.participants).
- SQLite dialect: dates are ISO text 'YYYY-MM-DD', compare them as strings. Today is 2026-12-14; use that date, not date('now').
- The user may only see their own organisation's data. Every time you use participants, assignments or scores (including inside subqueries and WITH clauses), filter that table with <alias>.client_id = :clientKey. For clients use id = :clientKey. :clientKey is a parameter the app fills in: never write a client id such as 'C-01' yourself, and use no other parameters. assessments and competencies are shared, so they need no filter.
- Return readable columns: names rather than ids, and AS aliases for computed values. Round averages to 2 decimals.
- End with LIMIT 100 unless the question asks for fewer rows.
- If the question cannot be answered from this data (for example salary, or anything not in the schema), call cannot_answer instead of guessing.
- Call submit_query with the SQL and a one-sentence explanation in plain English of what it returns.

<schema>
${ASSESSMENT_SCHEMA.trim()}
</schema>

<glossary>
${GLOSSARY.map((g) => `- ${g.term}: ${g.meaning}`).join('\n')}
</glossary>

<examples>
${EXAMPLES.map((e) => `Question: ${e.question}\nSQL:\n${e.sql}`).join('\n\n')}
</examples>`;

export const SQL_TOOLS: Anthropic.Tool[] = [
  {
    name: 'submit_query',
    description: 'Submit the SQLite SELECT query that answers the question.',
    input_schema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'One SQLite SELECT statement.' },
        explanation: {
          type: 'string',
          description: 'One plain-English sentence describing what it returns.',
        },
      },
      required: ['sql', 'explanation'],
    },
  },
  {
    name: 'cannot_answer',
    description:
      'Use when the question cannot be answered from the assessment tables.',
    input_schema: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'Short reason, shown to the user.',
        },
      },
      required: ['reason'],
    },
  },
];
