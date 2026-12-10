import { PDFParse } from 'pdf-parse';

/** Plain text out of a PDF. Fonts and layout are lost: headings become ordinary lines. */
export async function extractPdfText(data: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(data) });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

export interface ReportMeta {
  participantId: string;
  participantName: string;
  assessment: string;
}

export interface Section {
  heading: string;
  text: string;
}

/** One row of the score table. These go to a Postgres table, not to embeddings. */
export interface ScoreRow {
  participantId: string;
  competency: string;
  score: number;
  percentile: number;
}

export interface ParsedReport {
  meta: ReportMeta;
  sections: Section[];
  scores: ScoreRow[];
}

/**
 * The section headings this report template uses. pdf-parse drops the bold
 * font, so a heading looks like any other short line. Enterprise reports
 * usually come from a known template, so listing its headings is the most
 * reliable way to find them. For unknown documents you would need a layout-aware
 * extractor (one that keeps font sizes) or a heuristic.
 */
export const REPORT_HEADINGS = [
  'Overview',
  'Score Summary',
  'Strengths',
  'Development Areas',
  'Rater Comments',
  'Development Recommendations',
];

const PAGE_MARKER = /^-- \d+ of \d+ --$/;
const SCORE_ROW = /^(.+?) (\d\.\d) (\d{1,2})$/;

export function parseReport(
  raw: string,
  headings: string[] = REPORT_HEADINGS,
  { scoreSummaryAsSection = false } = {},
): ParsedReport {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !PAGE_MARKER.test(l));

  const participant = lines
    .map((l) => l.match(/^Participant: (.+) \((P-\d+)\)$/))
    .find(Boolean);
  const meta: ReportMeta = {
    participantName: participant?.[1] ?? 'unknown',
    participantId: participant?.[2] ?? 'unknown',
    assessment: (lines[0] ?? '').replace(/ Report$/, ''),
  };

  const sections: Section[] = [];
  const scores: ScoreRow[] = [];
  let current: { heading: string; lines: string[] } | undefined;

  const flush = () => {
    if (!current) return;
    if (current.heading === 'Score Summary') {
      // Keep the table as text too when asked, so it can be searched.
      if (scoreSummaryAsSection)
        sections.push({
          heading: current.heading,
          text: current.lines.join('; '),
        });
      for (const line of current.lines) {
        const m = line.match(SCORE_ROW);
        if (m)
          scores.push({
            participantId: meta.participantId,
            competency: m[1],
            score: Number(m[2]),
            percentile: Number(m[3]),
          });
      }
    } else {
      // Lines were wrapped by the PDF layout; join them back into running text.
      sections.push({
        heading: current.heading,
        text: current.lines.join(' ').replace(/\s+/g, ' ').trim(),
      });
    }
  };

  for (const line of lines) {
    if (headings.includes(line)) {
      flush();
      current = { heading: line, lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
    // Lines before the first heading are the title block, already read into meta.
  }
  flush();

  return { meta, sections, scores };
}
