/**
 * Creates (or recreates) the assessment database with synthetic data.
 * Every row is made up. Running it again replaces the tables with the same data.
 *
 * Run:  npm run db:seed
 * File: ASSESSMENT_DATABASE_PATH, default backend/data/assessments.db
 *
 * It is a separate file from data/cjai.db (documents and embeddings) so the
 * text-to-SQL module can open it read-only and see nothing else.
 */
import { mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'path';
import { seedAssessmentDatabase } from '../src/modules/assessment-data/seed';

const path = resolve(
  process.env.ASSESSMENT_DATABASE_PATH ??
    resolve(__dirname, '..', 'data', 'assessments.db'),
);
mkdirSync(dirname(path), { recursive: true });

const db = new DatabaseSync(path);
const counts = seedAssessmentDatabase(db);
db.close();

console.log(`Seeded ${path}`);
console.table(counts);
