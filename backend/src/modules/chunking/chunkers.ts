import { ParsedReport } from './report-parser';

export interface Chunk {
  id: string;
  /** The text you embed. For structure chunks this starts with a context header. */
  text: string;
  /** Kept next to the vector so you can filter (tenant, participant) and cite (section). */
  metadata: {
    docId: string;
    participantId?: string;
    section?: string;
    strategy: 'fixed' | 'structure';
  };
}

/**
 * Rough token count: about 4 characters per token for English text.
 * Good enough for sizing chunks. Use the API's count_tokens endpoint when
 * you need exact numbers.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Strategy 1: fixed-size. Cut every `size` words, stepping back `overlap` words.
 * Ignores the document's structure, so chunks start and end mid-section.
 */
export function fixedSizeChunks(
  text: string,
  docId: string,
  { size = 100, overlap = 20 } = {},
): Chunk[] {
  if (overlap >= size) throw new Error('overlap must be smaller than size');
  const words = text.split(/\s+/).filter(Boolean);
  const chunks: Chunk[] = [];
  for (let start = 0; start < words.length; start += size - overlap) {
    chunks.push({
      id: `${docId}#fixed-${chunks.length}`,
      text: words.slice(start, start + size).join(' '),
      metadata: { docId, strategy: 'fixed' },
    });
    if (start + size >= words.length) break;
  }
  return chunks;
}

/** Split into sentences, keeping the closing punctuation (and a closing quote). */
export function splitSentences(text: string): string[] {
  return text.match(/[^.!?]+[.!?]+["”]?|[^.!?]+$/g)?.map((s) => s.trim()) ?? [];
}

/**
 * Pack sentences into pieces of at most `maxTokens`, repeating the last
 * `overlapSentences` sentences at the start of the next piece. This is the
 * "recursive" fallback for a section that is too long to be one chunk.
 */
export function packSentences(
  text: string,
  maxTokens: number,
  overlapSentences = 1,
): string[] {
  const sentences = splitSentences(text);
  const pieces: string[] = [];
  let current: string[] = [];
  for (const s of sentences) {
    const candidate = [...current, s].join(' ');
    if (current.length && estimateTokens(candidate) > maxTokens) {
      pieces.push(current.join(' '));
      current = current.slice(-overlapSentences);
    }
    current.push(s);
  }
  if (current.length) pieces.push(current.join(' '));
  return pieces;
}

/**
 * Strategy 2: structure-aware. One chunk per section; a long section is split
 * on sentence boundaries. Every chunk gets a context header, because a chunk
 * like "Raters suggest leading with the conclusion" means nothing on its own:
 * whose report, which section?
 */
export function structureChunks(
  report: ParsedReport,
  docId: string,
  { maxTokens = 250 } = {},
): Chunk[] {
  const { meta } = report;
  const chunks: Chunk[] = [];
  for (const section of report.sections) {
    const header = `Participant: ${meta.participantName} (${meta.participantId}) | Assessment: ${meta.assessment} | Section: ${section.heading}`;
    const budget = maxTokens - estimateTokens(header);
    const pieces = packSentences(section.text, budget);
    pieces.forEach((piece, i) => {
      chunks.push({
        id: `${docId}#${slug(section.heading)}-${i}`,
        text: `${header}\n${piece}`,
        metadata: {
          docId,
          participantId: meta.participantId,
          section: section.heading,
          strategy: 'structure',
        },
      });
    });
  }
  return chunks;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Strategy for arbitrary uploaded text (no known structure): pack sentences
 * into chunks of at most `maxTokens`, with a one-sentence overlap. A "sentence"
 * longer than a chunk (CSV, JSON, minified text) is first cut on word counts.
 */
export function textChunks(
  text: string,
  docId: string,
  { maxTokens = 250 } = {},
): Chunk[] {
  const maxChars = maxTokens * 4;
  const clean = text.replace(/\s+/g, ' ').trim();
  const sentences = splitSentences(clean).flatMap((s) =>
    s.length <= maxChars ? [s] : hardSplit(s, maxChars),
  );

  const pieces: string[] = [];
  let current: string[] = [];
  for (const s of sentences) {
    if (
      current.length &&
      estimateTokens([...current, s].join(' ')) > maxTokens
    ) {
      pieces.push(current.join(' '));
      // Overlap one sentence, but only if it leaves room for the next one.
      const last = current[current.length - 1];
      current = estimateTokens(`${last} ${s}`) <= maxTokens ? [last] : [];
    }
    current.push(s);
  }
  if (current.length) pieces.push(current.join(' '));

  return pieces.map((piece, i) => ({
    id: `${docId}#text-${i}`,
    text: piece,
    metadata: { docId, strategy: 'fixed' as const },
  }));
}

function hardSplit(s: string, maxChars: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of s.split(' ')) {
    if (cur && cur.length + w.length + 1 > maxChars) {
      out.push(cur);
      cur = '';
    }
    // a single token longer than a chunk: slice it
    for (let i = 0; i < w.length; i += maxChars) {
      const part = w.slice(i, i + maxChars);
      if (part.length === maxChars) out.push(part);
      else cur = cur ? `${cur} ${part}` : part;
    }
  }
  if (cur) out.push(cur);
  return out;
}
