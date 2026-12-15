/**
 * Tables for structured assessment data: who was asked to take which
 * assessment, how far they got, and their scores. Module 4 (natural language
 * to SQL) queries these. The comments are written for the people and the
 * model that will write SQL against them, so keep them accurate.
 */
export const ASSESSMENT_SCHEMA = `
-- A customer organisation. participants, assignments and scores each carry
-- client_id; a user must only ever see their own client's rows (tenant
-- isolation).
CREATE TABLE clients (
  id        TEXT PRIMARY KEY,          -- e.g. 'C-01'
  name      TEXT NOT NULL,
  industry  TEXT NOT NULL
);

-- A person who is assessed.
CREATE TABLE participants (
  id          TEXT PRIMARY KEY,        -- e.g. 'P-1001'
  client_id   TEXT NOT NULL REFERENCES clients(id),
  full_name   TEXT NOT NULL,
  email       TEXT NOT NULL UNIQUE,
  job_title   TEXT NOT NULL,
  department  TEXT NOT NULL,           -- e.g. 'Finance', 'Operations'
  level       TEXT NOT NULL CHECK (level IN
                ('individual contributor', 'manager', 'senior leader', 'executive')),
  hired_on    TEXT NOT NULL            -- ISO date 'YYYY-MM-DD'
);

-- An assessment product in the catalogue.
CREATE TABLE assessments (
  id         TEXT PRIMARY KEY,         -- e.g. 'A-LP360'
  name       TEXT NOT NULL UNIQUE,     -- e.g. 'Leadership Potential 360'
  kind       TEXT NOT NULL CHECK (kind IN ('360', 'personality', 'cognitive')),
  scale_min  REAL NOT NULL,            -- lowest possible competency score
  scale_max  REAL NOT NULL             -- highest possible competency score
);

-- What an assessment measures: a competency, trait or ability.
CREATE TABLE competencies (
  id             TEXT PRIMARY KEY,     -- e.g. 'A-LP360-01'
  assessment_id  TEXT NOT NULL REFERENCES assessments(id),
  name           TEXT NOT NULL,        -- e.g. 'Strategic Vision'
  UNIQUE (assessment_id, name)
);

-- A participant asked to take an assessment, and how far they got.
--   not_started: assigned, never opened
--   in_progress: started, not submitted, due date not passed yet
--   completed:   submitted; has one row per competency in scores
--   expired:     due date passed without completing
-- "Has not completed" means status <> 'completed'.
CREATE TABLE assignments (
  id             TEXT PRIMARY KEY,     -- e.g. 'AS-0001'
  client_id      TEXT NOT NULL REFERENCES clients(id),  -- same as the participant's
  participant_id TEXT NOT NULL REFERENCES participants(id),
  assessment_id  TEXT NOT NULL REFERENCES assessments(id),
  status         TEXT NOT NULL CHECK (status IN
                   ('not_started', 'in_progress', 'completed', 'expired')),
  assigned_on    TEXT NOT NULL,        -- ISO date
  due_on         TEXT NOT NULL,        -- ISO date
  started_on     TEXT,                 -- NULL when not_started
  completed_on   TEXT,                 -- set only when completed
  UNIQUE (participant_id, assessment_id)
);

-- One score per competency for each completed assignment.
CREATE TABLE scores (
  assignment_id  TEXT NOT NULL REFERENCES assignments(id),
  client_id      TEXT NOT NULL REFERENCES clients(id),  -- same as the assignment's
  competency_id  TEXT NOT NULL REFERENCES competencies(id),
  score          REAL NOT NULL,        -- between the assessment's scale_min and scale_max
  percentile     INTEGER NOT NULL CHECK (percentile BETWEEN 1 AND 99),
                                       -- compared with a benchmark group
  PRIMARY KEY (assignment_id, competency_id)
);

-- Every client-owned table carries client_id and is indexed on it first, so
-- filtering one client's rows stays fast with millions of rows.
CREATE INDEX idx_participants_client ON participants(client_id);
CREATE INDEX idx_assignments_client ON assignments(client_id, status);
CREATE INDEX idx_assignments_participant ON assignments(participant_id);
CREATE INDEX idx_scores_client ON scores(client_id, competency_id);
`;

/** Tables in dependency order (children last). */
export const ASSESSMENT_TABLES = [
  'clients',
  'participants',
  'assessments',
  'competencies',
  'assignments',
  'scores',
] as const;
