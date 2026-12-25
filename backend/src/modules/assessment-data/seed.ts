/**
 * Builds and loads synthetic assessment data. Every name, email and score is
 * made up. The data is deterministic: the same seed always gives the same rows,
 * so tests and examples can rely on exact values.
 *
 * The five report participants (P-1001 to P-1005) get exactly the scores
 * printed in their PDFs (see synthetic-reports.ts).
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  buildCampaignData,
  CAMPAIGN_SCHEMA,
  CAMPAIGN_TABLES,
  type CampaignRow,
  type InvitationRow,
  type ReminderRow,
} from './campaigns';
import { ASSESSMENT_SCHEMA, ASSESSMENT_TABLES } from './schema';
import { buildReport, COMPETENCIES, PEOPLE, rng } from './synthetic-reports';

/** "Today" for the seed, fixed so statuses never drift between runs. */
export const SEED_TODAY = '2026-12-14';

export interface ClientRow {
  id: string;
  name: string;
  industry: string;
}
export interface ParticipantRow {
  id: string;
  client_id: string;
  full_name: string;
  email: string;
  job_title: string;
  department: string;
  level: 'individual contributor' | 'manager' | 'senior leader' | 'executive';
  hired_on: string;
}
export interface AssessmentRow {
  id: string;
  name: string;
  kind: '360' | 'personality' | 'cognitive';
  scale_min: number;
  scale_max: number;
}
export interface CompetencyRow {
  id: string;
  assessment_id: string;
  name: string;
}
export type AssignmentStatus =
  'not_started' | 'in_progress' | 'completed' | 'expired';
export interface AssignmentRow {
  id: string;
  client_id: string;
  participant_id: string;
  assessment_id: string;
  status: AssignmentStatus;
  assigned_on: string;
  due_on: string;
  started_on: string | null;
  completed_on: string | null;
}
export interface ScoreRow {
  assignment_id: string;
  client_id: string;
  competency_id: string;
  score: number;
  percentile: number;
}

export interface SeedData {
  clients: ClientRow[];
  participants: ParticipantRow[];
  assessments: AssessmentRow[];
  competencies: CompetencyRow[];
  assignments: AssignmentRow[];
  scores: ScoreRow[];
  campaigns: CampaignRow[];
  campaign_invitations: InvitationRow[];
  campaign_reminders: ReminderRow[];
}

/** Every table the seed loads, in dependency order. */
export const SEED_TABLES = [...ASSESSMENT_TABLES, ...CAMPAIGN_TABLES] as const;
type SeedTable = (typeof SEED_TABLES)[number];

export const CLIENTS: ClientRow[] = [
  { id: 'C-01', name: 'Lumen Freight', industry: 'Logistics' },
  { id: 'C-02', name: 'Harbor & Pine Foods', industry: 'Food Manufacturing' },
  { id: 'C-03', name: 'Corvid Health Partners', industry: 'Healthcare' },
];

const DOMAINS: Record<string, string> = {
  'C-01': 'lumenfreight.example',
  'C-02': 'harborpine.example',
  'C-03': 'corvidhealth.example',
};

export const ASSESSMENTS: AssessmentRow[] = [
  {
    id: 'A-LP360',
    name: 'Leadership Potential 360',
    kind: '360',
    scale_min: 1,
    scale_max: 5,
  },
  {
    id: 'A-WPI',
    name: 'Workstyle Personality Inventory',
    kind: 'personality',
    scale_min: 1,
    scale_max: 10,
  },
  {
    id: 'A-RAT',
    name: 'Reasoning Ability Test',
    kind: 'cognitive',
    scale_min: 1,
    scale_max: 10,
  },
];

const MEASURES: Record<string, string[]> = {
  'A-LP360': COMPETENCIES,
  'A-WPI': [
    'Drive',
    'Sociability',
    'Composure',
    'Curiosity',
    'Conscientiousness',
    'Adaptability',
  ],
  'A-RAT': ['Numerical Reasoning', 'Verbal Reasoning', 'Abstract Reasoning'],
};

/** Client, department and level for the five report participants. */
const REPORT_PEOPLE_EXTRA: Record<
  string,
  Pick<ParticipantRow, 'client_id' | 'department' | 'level' | 'hired_on'>
> = {
  'P-1001': {
    client_id: 'C-01',
    department: 'Operations',
    level: 'manager',
    hired_on: '2019-03-04',
  },
  'P-1002': {
    client_id: 'C-01',
    department: 'Product',
    level: 'senior leader',
    hired_on: '2017-09-18',
  },
  'P-1003': {
    client_id: 'C-01',
    department: 'Finance',
    level: 'senior leader',
    hired_on: '2015-06-01',
  },
  'P-1004': {
    client_id: 'C-01',
    department: 'Engineering',
    level: 'manager',
    hired_on: '2021-01-11',
  },
  'P-1005': {
    client_id: 'C-01',
    department: 'Customer Success',
    level: 'manager',
    hired_on: '2020-08-24',
  },
};

const FIRST_NAMES = [
  'Morgan',
  'Tobin',
  'Priya',
  'Elio',
  'Hana',
  'Dario',
  'Wren',
  'Idris',
  'Lena',
  'Mateo',
  'Noor',
  'Callum',
  'Yara',
  'Felix',
  'Ines',
  'Oskar',
  'Talia',
  'Remy',
  'Zuri',
  'Anders',
];
const LAST_NAMES = [
  'Ashdown',
  'Bellweather',
  'Carrow',
  'Delacorte',
  'Ekwueme',
  'Faircloth',
  'Gallant',
  'Halloway',
  'Ivers',
  'Jessup',
  'Kestrel',
  'Lomax',
  'Mendara',
  'Northcote',
  'Oduya',
  'Pellingham',
  'Quarry',
  'Rasmussen-Ortiz',
];
const DEPARTMENTS: [string, string[]][] = [
  ['Operations', ['Operations Analyst', 'Site Manager', 'Head of Operations']],
  ['Finance', ['Financial Analyst', 'Finance Manager', 'Finance Director']],
  [
    'Engineering',
    ['Software Engineer', 'Engineering Manager', 'VP Engineering'],
  ],
  ['Sales', ['Account Executive', 'Sales Manager', 'Head of Sales']],
  ['People', ['HR Advisor', 'HR Business Partner', 'Chief People Officer']],
  [
    'Customer Success',
    [
      'Support Specialist',
      'Customer Success Manager',
      'Director of Customer Success',
    ],
  ],
];
const LEVELS: ParticipantRow['level'][] = [
  'individual contributor',
  'manager',
  'senior leader',
  'executive',
];

/** Extra participants per client, on top of the five report participants. */
const EXTRA_PER_CLIENT: Record<string, number> = {
  'C-01': 10,
  'C-02': 14,
  'C-03': 12,
};

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)];
}

function emailFor(name: string, clientId: string): string {
  const local = name
    .toLowerCase()
    .replace(/[^a-z ]/g, '')
    .trim()
    .replace(/\s+/g, '.');
  return `${local}@${DOMAINS[clientId]}`;
}

function percentileFor(score: number, min: number, max: number): number {
  const p = Math.round(((score - min) / (max - min)) * 100);
  return Math.max(1, Math.min(99, p));
}

/** Random score on an assessment's scale: one decimal for 1–5, whole for 1–10. */
function randomScore(rand: () => number, a: AssessmentRow): number {
  if (a.scale_max === 5) return Math.round((2 + rand() * 3) * 10) / 10;
  return 1 + Math.floor(rand() * 10);
}

export function buildSeedData(seed = 42): SeedData {
  const rand = rng(seed);

  const competencies: CompetencyRow[] = ASSESSMENTS.flatMap((a) =>
    MEASURES[a.id].map((name, i) => ({
      id: `${a.id}-${String(i + 1).padStart(2, '0')}`,
      assessment_id: a.id,
      name,
    })),
  );
  const competencyId = (assessmentId: string, name: string) =>
    competencies.find(
      (c) => c.assessment_id === assessmentId && c.name === name,
    )!.id;

  // Participants: the five report people first, then generated ones.
  const participants: ParticipantRow[] = PEOPLE.map((p) => ({
    id: p.participantId,
    full_name: p.name,
    job_title: p.role,
    email: emailFor(p.name, REPORT_PEOPLE_EXTRA[p.participantId].client_id),
    ...REPORT_PEOPLE_EXTRA[p.participantId],
  }));
  const usedNames = new Set(participants.map((p) => p.full_name));
  let nextId = 1006;
  for (const client of CLIENTS) {
    for (let n = 0; n < EXTRA_PER_CLIENT[client.id]; n++) {
      let name: string;
      do {
        name = `${pick(rand, FIRST_NAMES)} ${pick(rand, LAST_NAMES)}`;
      } while (usedNames.has(name));
      usedNames.add(name);

      const [department, titles] = pick(rand, DEPARTMENTS);
      const levelIndex = Math.min(3, Math.floor(rand() * 4));
      participants.push({
        id: `P-${nextId++}`,
        client_id: client.id,
        full_name: name,
        email: emailFor(name, client.id),
        job_title: titles[Math.min(levelIndex, titles.length - 1)],
        department,
        level: LEVELS[levelIndex],
        hired_on: addDays('2012-01-01', Math.floor(rand() * 4700)),
      });
    }
  }

  const assignments: AssignmentRow[] = [];
  const scores: ScoreRow[] = [];
  const addAssignment = (row: Omit<AssignmentRow, 'id'>) => {
    const a = {
      id: `AS-${String(assignments.length + 1).padStart(4, '0')}`,
      ...row,
    };
    assignments.push(a);
    return a;
  };

  // The report participants completed their 360 on the date in the PDF.
  PEOPLE.forEach((p, i) => {
    const report = buildReport(i);
    const assigned = addDays(report.date, -21);
    const a = addAssignment({
      client_id: REPORT_PEOPLE_EXTRA[p.participantId].client_id,
      participant_id: p.participantId,
      assessment_id: 'A-LP360',
      status: 'completed',
      assigned_on: assigned,
      due_on: addDays(assigned, 30),
      started_on: addDays(assigned, 3),
      completed_on: report.date,
    });
    for (const s of report.scores) {
      scores.push({
        assignment_id: a.id,
        client_id: a.client_id,
        competency_id: competencyId('A-LP360', s.competency),
        score: s.score,
        percentile: s.percentile,
      });
    }
  });

  // Everyone else (and further assessments for the report people).
  for (const p of participants) {
    const isReportPerson = p.id in REPORT_PEOPLE_EXTRA;
    const wanted = ASSESSMENTS.filter((a) => {
      if (a.id === 'A-LP360') return !isReportPerson && rand() < 0.8;
      return rand() < (a.id === 'A-WPI' ? 0.6 : 0.45);
    });
    if (wanted.length === 0 && !isReportPerson) wanted.push(ASSESSMENTS[0]);

    for (const assessment of wanted) {
      // About 40% belong to the current campaign (assigned in the last month,
      // still open); the rest were assigned earlier in the year and are closed.
      const current = rand() < 0.4;
      const assigned = current
        ? addDays('2026-11-14', Math.floor(rand() * 28))
        : addDays('2026-01-05', Math.floor(rand() * 290));
      const due = addDays(assigned, 30);
      const roll = rand();
      const completeBy = addDays(assigned, 2 + Math.floor(rand() * 27));
      let status: AssignmentStatus;
      let started: string | null = null;
      let completed: string | null = null;

      if (!current) {
        if (roll < 0.75) {
          status = 'completed';
          started = addDays(assigned, 1);
          completed = completeBy;
        } else {
          status = 'expired';
          started = rand() < 0.5 ? addDays(assigned, 4) : null;
        }
      } else if (roll < 0.35 && completeBy <= SEED_TODAY) {
        status = 'completed';
        started = addDays(assigned, 1);
        completed = completeBy;
      } else if (roll < 0.7) {
        status = 'in_progress';
        started = addDays(assigned, 1);
      } else {
        status = 'not_started';
      }

      const a = addAssignment({
        client_id: p.client_id,
        participant_id: p.id,
        assessment_id: assessment.id,
        status,
        assigned_on: assigned,
        due_on: due,
        started_on: started,
        completed_on: completed,
      });
      if (status !== 'completed') continue;
      for (const name of MEASURES[assessment.id]) {
        const score = randomScore(rand, assessment);
        scores.push({
          assignment_id: a.id,
          client_id: a.client_id,
          competency_id: competencyId(assessment.id, name),
          score,
          percentile: percentileFor(
            score,
            assessment.scale_min - 0.5,
            assessment.scale_max,
          ),
        });
      }
    }
  }

  // Campaigns (Module 6 deliverable) come last, from their own random
  // stream, so every row above stays exactly as it was.
  const campaignData = buildCampaignData(participants, seed);

  return {
    clients: CLIENTS,
    participants: [...participants, ...campaignData.participants],
    assessments: ASSESSMENTS,
    competencies,
    assignments,
    scores,
    campaigns: campaignData.campaigns,
    campaign_invitations: campaignData.campaign_invitations,
    campaign_reminders: campaignData.campaign_reminders,
  };
}

/**
 * Drops and recreates the assessment tables, then loads the data, in one
 * transaction. Returns the number of rows per table.
 */
export function seedAssessmentDatabase(
  db: DatabaseSync,
  data: SeedData = buildSeedData(),
): Record<SeedTable, number> {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('BEGIN');
  try {
    for (const table of [...SEED_TABLES].reverse()) {
      db.exec(`DROP TABLE IF EXISTS ${table}`);
    }
    db.exec(ASSESSMENT_SCHEMA);
    db.exec(CAMPAIGN_SCHEMA);
    for (const table of SEED_TABLES) {
      const rows = data[table] as unknown as Record<
        string,
        string | number | null
      >[];
      if (rows.length === 0) continue;
      const cols = Object.keys(rows[0]);
      const insert = db.prepare(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      );
      for (const row of rows) insert.run(...cols.map((c) => row[c]));
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  const counts = {} as Record<SeedTable, number>;
  for (const table of SEED_TABLES) {
    const r = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
      n: number;
    };
    counts[table] = r.n;
  }
  return counts;
}
