import { estimateTokens } from '../chunking/chunkers';
import { SearchableChunk } from './vector.store';

/**
 * Context assembly: turn retrieved chunks into the context block Claude sees.
 * Retrieval decides what MIGHT be relevant; this step decides what goes in,
 * in what order and format, within a token budget.
 */

export interface Candidate {
  chunk: SearchableChunk;
  score: number;
}

export interface AssembledChunk extends Candidate {
  /** 1-based number the model cites, e.g. [1]. Follows the final order. */
  number: number;
}

export interface AssemblyStats {
  candidates: number;
  included: number;
  estimatedTokens: number;
  dropped: { lowScore: number; duplicate: number; overBudget: number };
}

export interface AssemblyOptions {
  /** Most chunks to include. */
  maxChunks?: number;
  /** Most estimated tokens of chunk text (tags included) to include. */
  tokenBudget?: number;
  /** Candidates scoring below this are left out. */
  minScore?: number;
  /** Word-set overlap at or above which a chunk counts as a duplicate. */
  duplicateThreshold?: number;
}

export interface AssembledContext {
  context: string;
  chunks: AssembledChunk[];
  stats: AssemblyStats;
}

const wordSet = (text: string) =>
  new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? []);

/** Share of words two texts have in common: 1 = same words, 0 = none shared. */
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / (a.size + b.size - shared);
}

const escapeAttr = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function formatChunk(c: Candidate, number: number): string {
  const section = c.chunk.section
    ? ` section="${escapeAttr(c.chunk.section)}"`
    : '';
  return `<chunk id="${number}" document="${escapeAttr(c.chunk.documentName)}"${section}>\n${c.chunk.text}\n</chunk>`;
}

/**
 * @param candidates retrieved chunks, best score first
 */
export function assembleContext(
  candidates: Candidate[],
  {
    maxChunks = 5,
    tokenBudget = 3000,
    minScore = 0,
    duplicateThreshold = 0.8,
  }: AssemblyOptions = {},
): AssembledContext {
  const dropped = { lowScore: 0, duplicate: 0, overBudget: 0 };
  const ranked = [...candidates].sort((a, b) => b.score - a.score);

  // 1. Relevance cutoff
  const relevant = ranked.filter((c) => {
    if (c.score >= minScore) return true;
    dropped.lowScore++;
    return false;
  });

  // 2. Duplicates (overlapping chunks, or the same file uploaded twice)
  const unique: { c: Candidate; words: Set<string> }[] = [];
  for (const c of relevant) {
    const words = wordSet(c.chunk.text);
    if (unique.some((u) => jaccard(u.words, words) >= duplicateThreshold)) {
      dropped.duplicate++;
      continue;
    }
    unique.push({ c, words });
  }

  // 3. Budget, best first. Always keep the top chunk, even if it is large.
  const kept: Candidate[] = [];
  let tokens = 0;
  for (const { c } of unique) {
    const cost = estimateTokens(formatChunk(c, kept.length + 1));
    if (
      kept.length > 0 &&
      (kept.length >= maxChunks || tokens + cost > tokenBudget)
    ) {
      dropped.overBudget++;
      continue;
    }
    kept.push(c);
    tokens += cost;
  }

  // 4. Order: documents by their best score, chunks in reading order within each
  const docRank = new Map<string, number>();
  kept.forEach((c, i) => {
    if (!docRank.has(c.chunk.documentId)) docRank.set(c.chunk.documentId, i);
  });
  const ordered = [...kept].sort(
    (a, b) =>
      docRank.get(a.chunk.documentId)! - docRank.get(b.chunk.documentId)! ||
      a.chunk.index - b.chunk.index,
  );

  // 5. Number in final order and format
  const chunks = ordered.map((c, i) => ({ ...c, number: i + 1 }));
  const context = chunks.map((c) => formatChunk(c, c.number)).join('\n');

  return {
    context,
    chunks,
    stats: {
      candidates: candidates.length,
      included: chunks.length,
      estimatedTokens: estimateTokens(context),
      dropped,
    },
  };
}
