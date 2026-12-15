/**
 * The five synthetic "Leadership Potential 360" participants and their scores.
 * Shared by scripts/generate-reports.ts (the PDFs) and the assessment database
 * seed, so the PDFs and the database tables always agree.
 * Every person and score here is made up.
 */

export interface Score {
  competency: string;
  score: number;
  percentile: number;
}

export interface Report {
  participantId: string;
  name: string;
  role: string;
  assessment: string;
  date: string;
  scores: Score[];
}

export const COMPETENCIES = [
  'Strategic Vision',
  'Decision Quality',
  'Builds Effective Teams',
  'Drives Results',
  'Communicates Effectively',
  'Manages Ambiguity',
  'Develops Talent',
  'Customer Focus',
];

export const PEOPLE: Omit<Report, 'scores' | 'assessment' | 'date'>[] = [
  {
    participantId: 'P-1001',
    name: 'Avery Quinlan',
    role: 'Regional Operations Manager',
  },
  {
    participantId: 'P-1002',
    name: 'Rowan Feld',
    role: 'Head of Product Design',
  },
  {
    participantId: 'P-1003',
    name: 'Sasha Okonkwo-Lind',
    role: 'Finance Director',
  },
  {
    participantId: 'P-1004',
    name: 'Jules Marrow',
    role: 'Engineering Team Lead',
  },
  {
    participantId: 'P-1005',
    name: 'Kit Brannagh',
    role: 'Customer Success Manager',
  },
];

/** Small seeded random generator so every run makes the same data. */
export function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

export function buildReport(i: number): Report {
  const rand = rng(i + 7);
  return {
    ...PEOPLE[i],
    assessment: 'Leadership Potential 360',
    date: `2026-0${(i % 9) + 1}-15`,
    scores: COMPETENCIES.map((competency) => {
      const score = Math.round((2 + rand() * 3) * 10) / 10; // 2.0 – 5.0
      return {
        competency,
        score,
        percentile: Math.min(99, Math.round(((score - 1.5) / 3.5) * 100)),
      };
    }),
  };
}
