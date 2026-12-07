/**
 * Generates synthetic leadership assessment reports as PDFs.
 * Every person, score and comment here is made up: use these instead of real
 * participant reports while you learn.
 *
 * Run: npx ts-node scripts/generate-reports.ts
 * Output: backend/knowledge/reports/*.pdf
 */
import { createWriteStream, mkdirSync } from 'fs';
import { join } from 'path';
import PDFDocument from 'pdfkit';

interface Score {
  competency: string;
  score: number;
  percentile: number;
}

interface Report {
  participantId: string;
  name: string;
  role: string;
  assessment: string;
  date: string;
  scores: Score[];
}

const COMPETENCIES = [
  'Strategic Vision',
  'Decision Quality',
  'Builds Effective Teams',
  'Drives Results',
  'Communicates Effectively',
  'Manages Ambiguity',
  'Develops Talent',
  'Customer Focus',
];

const PEOPLE: Omit<Report, 'scores' | 'assessment' | 'date'>[] = [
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

// Small seeded random generator so every run makes the same reports.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

const STRENGTH_TEXT: Record<string, string> = {
  'Strategic Vision':
    'connects day-to-day work to a longer-term direction and helps others see why priorities matter. Raters describe a clear sense of where the function should be in two to three years, and note that plans are explained in terms of outcomes rather than activities.',
  'Decision Quality':
    'weighs evidence carefully, invites challenge before committing, and is willing to make a call when information is incomplete. Peers say decisions rarely need to be revisited because the reasoning is shared up front.',
  'Builds Effective Teams':
    'creates teams where people know their roles and trust each other. Direct reports mention regular one-to-ones, fair distribution of work, and quick action when conflict appears.',
  'Drives Results':
    'sets demanding targets and follows through. Raters point to consistent delivery against quarterly goals and a habit of removing blockers personally when a deadline is at risk.',
  'Communicates Effectively':
    'adapts the message to the audience and is concise in writing and in meetings. Stakeholders value short, structured updates that lead with the decision needed.',
  'Manages Ambiguity':
    'stays calm and productive when plans change, and helps the team re-prioritise without losing momentum. Several raters highlight the response to a recent reorganisation as an example.',
  'Develops Talent':
    'invests time in coaching and gives stretch assignments. Two former direct reports have moved into leadership roles, and raters credit specific, frequent feedback.',
  'Customer Focus':
    'brings the customer perspective into internal discussions and uses customer data to set priorities. External partners describe the participant as responsive and easy to work with.',
};

const DEVELOPMENT_TEXT: Record<string, string> = {
  'Strategic Vision':
    'Raters would like more time spent on the longer-term picture. Current conversations focus on this quarter, and the team is not always sure how its work links to company strategy. Setting aside time each month to review the two-year plan with the team would help.',
  'Decision Quality':
    'Some decisions are made quickly without enough input from the people affected, which has led to rework. Raters suggest naming who needs to be consulted before a decision and writing down the reasoning afterwards.',
  'Builds Effective Teams':
    'Roles inside the team overlap, and some members are unclear who owns what. Raters recommend agreeing a simple responsibility matrix and revisiting it after each major change.',
  'Drives Results':
    'Goals are sometimes set without clear measures, so progress is hard to track. Raters suggest defining two or three measurable outcomes per objective and reviewing them every fortnight.',
  'Communicates Effectively':
    'Updates can be long and detailed, and the key message is sometimes lost. Raters suggest leading with the conclusion and the ask, and moving detail to an appendix.',
  'Manages Ambiguity':
    'When priorities shift, the participant tends to wait for full clarity before acting, which slows the team. Raters recommend agreeing a "good enough to start" threshold and adjusting as information arrives.',
  'Develops Talent':
    'Development conversations happen mainly during annual reviews. Raters would like more frequent, informal coaching and more opportunities for team members to lead visible work.',
  'Customer Focus':
    'Internal priorities sometimes take precedence over customer feedback. Raters suggest reviewing customer metrics in team meetings and inviting customer-facing colleagues to planning sessions.',
};

function buildReport(i: number): Report {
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

function writePdf(r: Report, file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 56 });
    const out = createWriteStream(file);
    doc.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);

    const heading = (text: string) =>
      doc
        .moveDown(1)
        .font('Helvetica-Bold')
        .fontSize(14)
        .text(text)
        .moveDown(0.4);
    const body = (text: string) =>
      doc
        .font('Helvetica')
        .fontSize(10.5)
        .text(text, { align: 'left' })
        .moveDown(0.6);

    const sorted = [...r.scores].sort((a, b) => b.score - a.score);
    const top = sorted.slice(0, 3);
    const bottom = sorted.slice(-3).reverse();
    const avg = r.scores.reduce((n, s) => n + s.score, 0) / r.scores.length;
    const first = r.name.split(' ')[0];

    doc.font('Helvetica-Bold').fontSize(20).text(`${r.assessment} Report`);
    doc.font('Helvetica').fontSize(11).moveDown(0.3);
    doc.text(`Participant: ${r.name} (${r.participantId})`);
    doc.text(`Role: ${r.role}`);
    doc.text(`Assessment date: ${r.date}`);
    doc.text('Confidential: synthetic data for training purposes only');

    heading('Overview');
    body(
      `This report summarises feedback from ${r.name}'s manager, peers and direct reports collected through the ${r.assessment}. ` +
        `${first} was rated on eight leadership competencies on a scale of 1 (rarely demonstrated) to 5 (consistently demonstrated). ` +
        `The overall average was ${avg.toFixed(1)}. Percentiles compare ${first} with a benchmark group of mid-level leaders.`,
    );
    body(
      'Use this report as a starting point for a development conversation, not as a performance rating. ' +
        'Scores reflect how others see behaviour today and can change with deliberate practice.',
    );

    heading('Score Summary');
    doc.font('Helvetica-Bold').fontSize(10.5);
    const y0 = doc.y;
    doc
      .text('Competency', 56, y0)
      .text('Score', 300, y0)
      .text('Percentile', 380, y0);
    doc.font('Helvetica');
    for (const s of r.scores) {
      const y = doc.y + 2;
      doc
        .text(s.competency, 56, y)
        .text(s.score.toFixed(1), 300, y)
        .text(String(s.percentile), 380, y);
    }
    doc.x = 56;
    doc.moveDown(0.6);

    heading('Strengths');
    for (const s of top) {
      body(
        `${s.competency} (score ${s.score.toFixed(1)}): ${first} ${STRENGTH_TEXT[s.competency]}`,
      );
    }

    heading('Development Areas');
    for (const s of bottom) {
      body(
        `${s.competency} (score ${s.score.toFixed(1)}): ${DEVELOPMENT_TEXT[s.competency]}`,
      );
    }

    heading('Rater Comments');
    body(
      `Manager: "${first} is someone I rely on when things get difficult. The next step is to think beyond the immediate team and shape the wider agenda."`,
    );
    body(
      `Peer: "Very easy to work with and always prepared. I would like to see ${first} share more of the reasoning behind decisions earlier."`,
    );
    body(
      `Direct report: "Gives me room to grow and backs me up when I make mistakes. Meetings could be shorter and more focused."`,
    );

    heading('Development Recommendations');
    body(
      `1. Focus on ${bottom[0].competency}: agree one concrete behaviour to practise over the next 90 days and ask two colleagues for monthly feedback on it.`,
    );
    body(
      `2. Use ${top[0].competency} as a lever: look for a cross-functional project where this strength can be applied while practising ${bottom[1].competency}.`,
    );
    body(
      '3. Review progress with your manager after three months, and consider repeating the 360 assessment in twelve months to measure change.',
    );

    doc.end();
  });
}

async function main() {
  const dir = join(__dirname, '..', 'knowledge', 'reports');
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < PEOPLE.length; i++) {
    const r = buildReport(i);
    const file = join(dir, `${r.participantId}-leadership-360.pdf`);
    await writePdf(r, file);
    console.log(`wrote ${file}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
