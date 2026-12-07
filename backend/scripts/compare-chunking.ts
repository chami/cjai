/**
 * Chunks the synthetic reports two ways and compares them.
 *
 * Run: npm run chunk:compare   (after npm run reports:generate)
 * Writes every chunk to knowledge/chunks/ so you can read them.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import {
  Chunk,
  estimateTokens,
  fixedSizeChunks,
  structureChunks,
} from '../src/modules/chunking/chunkers';
import {
  extractPdfText,
  parseReport,
  REPORT_HEADINGS,
  ScoreRow,
} from '../src/modules/chunking/report-parser';
import { Bm25Retriever } from '../src/modules/rag/retriever';

const ROOT = join(__dirname, '..', 'knowledge');

// Questions a coach might ask, with the report and section that should answer them.
const QUESTIONS = [
  {
    q: "What are Avery Quinlan's development areas?",
    participant: 'P-1001',
    section: 'Development Areas',
  },
  {
    q: 'What strengths do raters see in Rowan Feld?',
    participant: 'P-1002',
    section: 'Strengths',
  },
  {
    q: 'What did the manager say about Sasha Okonkwo-Lind?',
    participant: 'P-1003',
    section: 'Rater Comments',
  },
  {
    q: 'What development recommendations were made for Jules Marrow?',
    participant: 'P-1004',
    section: 'Development Recommendations',
  },
  {
    q: "What was Kit Brannagh's overall average?",
    participant: 'P-1005',
    section: 'Overview',
  },
];

function stats(label: string, chunks: Chunk[]) {
  const tokens = chunks.map((c) => estimateTokens(c.text));
  console.log(
    `  ${label.padEnd(11)} ${String(chunks.length).padStart(3)} chunks, ` +
      `tokens min ${Math.min(...tokens)} / avg ${Math.round(tokens.reduce((a, b) => a + b, 0) / tokens.length)} / max ${Math.max(...tokens)}`,
  );
}

async function main() {
  const dir = join(ROOT, 'reports');
  const files = readdirSync(dir).filter((f) => f.endsWith('.pdf'));
  if (!files.length)
    throw new Error('No PDFs found. Run: npm run reports:generate');

  const fixed: Chunk[] = [];
  const structure: Chunk[] = [];
  const scores: ScoreRow[] = [];
  const participantOfDoc = new Map<string, string>();

  for (const file of files) {
    const docId = basename(file, '.pdf');
    const raw = await extractPdfText(readFileSync(join(dir, file)));
    const report = parseReport(raw);
    participantOfDoc.set(docId, report.meta.participantId);
    fixed.push(...fixedSizeChunks(raw, docId, { size: 100, overlap: 20 }));
    structure.push(...structureChunks(report, docId, { maxTokens: 250 }));
    scores.push(...report.scores);
  }

  console.log(`\n== Chunk sizes (${files.length} reports) ==`);
  stats('fixed', fixed);
  stats('structure', structure);

  // How often does a fixed chunk mix sections, or cut the score table?
  const headingsIn = (c: Chunk) =>
    REPORT_HEADINGS.filter((h) => new RegExp(`(^|\\s)${h}(\\s|$)`).test(c.text))
      .length;
  const mixed = fixed.filter((c) => headingsIn(c) >= 1).length;
  const withScores = fixed.filter((c) =>
    /\b\d\.\d \d{1,2}\b/.test(c.text),
  ).length;
  const noName = fixed.filter((c) => !/P-\d{4}/.test(c.text)).length;
  console.log('\n== What fixed-size chunking does to these reports ==');
  console.log(
    `  ${mixed}/${fixed.length} fixed chunks run across a section heading`,
  );
  console.log(
    `  ${withScores}/${fixed.length} contain raw score-table numbers`,
  );
  console.log(
    `  ${noName}/${fixed.length} never say whose report they come from`,
  );

  console.log(`\n== Score rows pulled out for Postgres (${scores.length}) ==`);
  console.log('  e.g.', JSON.stringify(scores[0]));

  // Same keyword retriever, two chunk sets: which one finds the right passage?
  console.log(
    '\n== Top hit per question (BM25 over all chunks of all reports) ==',
  );
  const toDocs = (chunks: Chunk[]) =>
    chunks.map((c) => ({ id: c.id, title: '', text: c.text }));
  const byId = new Map([...fixed, ...structure].map((c) => [c.id, c]));
  const retrievers = {
    fixed: new Bm25Retriever(toDocs(fixed)),
    structure: new Bm25Retriever(toDocs(structure)),
  };
  const score = { fixed: 0, structure: 0, 'structure+filter': 0 };
  // In the app the user picks the participant, so filter on metadata first and
  // search only that person's chunks (pgvector: WHERE participant_id = $1).
  const filtered = (participantId: string) =>
    new Bm25Retriever(
      toDocs(
        structure.filter((c) => c.metadata.participantId === participantId),
      ),
    );

  for (const item of QUESTIONS) {
    console.log(
      `\n  Q: ${item.q}   (want ${item.participant} / ${item.section})`,
    );
    for (const name of ['fixed', 'structure', 'structure+filter'] as const) {
      const retriever =
        name === 'structure+filter'
          ? filtered(item.participant)
          : retrievers[name];
      const hit = retriever.search(item.q, 1)[0];
      const chunk = hit && byId.get(hit.doc.id)!;
      const rightPerson =
        chunk &&
        participantOfDoc.get(chunk.metadata.docId) === item.participant;
      // fixed chunks have no section label, so check whether the passage text sits in it
      const rightSection =
        chunk &&
        (chunk.metadata.section
          ? chunk.metadata.section === item.section
          : chunk.text.includes(item.section));
      const ok = rightPerson && rightSection;
      if (ok) score[name]++;
      const preview = chunk
        ? chunk.text.replace(/\n/g, ' ').slice(0, 90)
        : '(no hit)';
      console.log(
        `    ${ok ? 'PASS' : 'MISS'} ${name.padEnd(16)} ${hit?.doc.id ?? ''}\n         "${preview}…"`,
      );
    }
  }
  const n = QUESTIONS.length;
  console.log(
    `\n  Right person and section: fixed ${score.fixed}/${n}, structure ${score.structure}/${n}, structure+filter ${score['structure+filter']}/${n}`,
  );

  const out = join(ROOT, 'chunks');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'fixed.json'), JSON.stringify(fixed, null, 2));
  writeFileSync(
    join(out, 'structure.json'),
    JSON.stringify(structure, null, 2),
  );
  writeFileSync(join(out, 'scores.json'), JSON.stringify(scores, null, 2));
  console.log(`\nWrote chunks to ${out}\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
