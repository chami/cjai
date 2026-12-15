import { DatabaseSync } from 'node:sqlite';
import { buildSeedData, SEED_TODAY, seedAssessmentDatabase } from './seed';
import { buildReport, PEOPLE } from './synthetic-reports';

describe('assessment seed data', () => {
  let db: DatabaseSync;
  const all = <T>(sql: string, ...params: (string | number)[]) =>
    db.prepare(sql).all(...params) as T[];

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    seedAssessmentDatabase(db);
  });
  afterEach(() => db.close());

  it('is deterministic', () => {
    expect(buildSeedData()).toEqual(buildSeedData());
  });

  it('loads every table and keeps foreign keys valid', () => {
    const counts = seedAssessmentDatabase(db);
    expect(counts.clients).toBe(3);
    expect(counts.assessments).toBe(3);
    expect(counts.participants).toBeGreaterThan(30);
    expect(counts.scores).toBeGreaterThan(0);
    expect(all('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('can be run twice (replaces the tables)', () => {
    const first = seedAssessmentDatabase(db);
    expect(seedAssessmentDatabase(db)).toEqual(first);
  });

  it('gives report participants the scores printed in their PDFs', () => {
    PEOPLE.forEach((p, i) => {
      const report = buildReport(i);
      const rows = all<{ name: string; score: number; percentile: number }>(
        `SELECT k.name, s.score, s.percentile
           FROM scores s
           JOIN competencies k ON k.id = s.competency_id
           JOIN assignments a ON a.id = s.assignment_id
          WHERE a.participant_id = ? AND a.assessment_id = 'A-LP360'`,
        p.participantId,
      );
      expect(rows).toHaveLength(report.scores.length);
      for (const s of report.scores) {
        expect(rows).toContainEqual({
          name: s.competency,
          score: s.score,
          percentile: s.percentile,
        });
      }
    });
  });

  it('uses every status, with dates that match it', () => {
    const rows = all<{
      status: string;
      due_on: string;
      started_on: string | null;
      completed_on: string | null;
    }>('SELECT status, due_on, started_on, completed_on FROM assignments');
    expect(new Set(rows.map((r) => r.status))).toEqual(
      new Set(['not_started', 'in_progress', 'completed', 'expired']),
    );
    for (const r of rows) {
      if (r.status === 'completed') {
        expect(r.completed_on).not.toBeNull();
        expect(r.completed_on! <= SEED_TODAY).toBe(true);
      } else {
        expect(r.completed_on).toBeNull();
      }
      if (r.status === 'not_started') expect(r.started_on).toBeNull();
      if (r.status === 'in_progress') expect(r.started_on).not.toBeNull();
      if (r.status === 'expired') expect(r.due_on < SEED_TODAY).toBe(true);
      if (r.status === 'not_started' || r.status === 'in_progress') {
        expect(r.due_on >= SEED_TODAY).toBe(true);
      }
    }
  });

  it('has scores only for completed assignments, one per competency', () => {
    const wrong = all(
      `SELECT a.id
         FROM assignments a
         LEFT JOIN scores s ON s.assignment_id = a.id
        GROUP BY a.id
       HAVING (a.status = 'completed') <> (COUNT(s.competency_id) =
              (SELECT COUNT(*) FROM competencies k WHERE k.assessment_id = a.assessment_id))`,
    );
    expect(wrong).toEqual([]);
  });

  it('keeps scores inside each assessment scale', () => {
    const outside = all(
      `SELECT s.*
         FROM scores s
         JOIN competencies k ON k.id = s.competency_id
         JOIN assessments x ON x.id = k.assessment_id
        WHERE s.score < x.scale_min OR s.score > x.scale_max`,
    );
    expect(outside).toEqual([]);
  });

  it('answers the module 4 example question', () => {
    // "Show participants who haven't completed their assessments."
    const rows = all<{ full_name: string }>(
      `SELECT DISTINCT p.full_name
         FROM participants p
         JOIN assignments a ON a.participant_id = p.id
        WHERE a.status <> 'completed' AND p.client_id = 'C-01'`,
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});
