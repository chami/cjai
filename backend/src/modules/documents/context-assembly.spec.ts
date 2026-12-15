import { assembleContext, Candidate, jaccard } from './context-assembly';

let nextId = 0;
const cand = (
  text: string,
  score: number,
  opts: {
    doc?: string;
    index?: number;
    section?: string | null;
    name?: string;
  } = {},
): Candidate => ({
  score,
  chunk: {
    id: `c${nextId++}`,
    documentId: opts.doc ?? 'd1',
    documentName: opts.name ?? `${opts.doc ?? 'd1'}.pdf`,
    section: opts.section ?? null,
    participantId: null,
    participantName: null,
    assessment: null,
    index: opts.index ?? 0,
    text,
    embeddingModel: 'm',
    embedding: new Float32Array(),
  },
});

describe('jaccard', () => {
  it('measures shared words', () => {
    expect(jaccard(new Set(['a', 'b']), new Set(['a', 'b']))).toBe(1);
    expect(jaccard(new Set(['a', 'b']), new Set(['c']))).toBe(0);
    expect(jaccard(new Set(['a', 'b']), new Set(['b', 'c']))).toBeCloseTo(
      1 / 3,
    );
  });
});

describe('assembleContext', () => {
  it('drops candidates below the minimum score', () => {
    const r = assembleContext([cand('alpha', 0.9), cand('beta', 0.1)], {
      minScore: 0.5,
    });
    expect(r.chunks.map((c) => c.chunk.text)).toEqual(['alpha']);
    expect(r.stats.dropped.lowScore).toBe(1);
  });

  it('drops near-duplicate chunks and keeps the better-scored one', () => {
    const r = assembleContext([
      cand('Updates can be long and detailed and the message is lost', 0.9, {
        doc: 'a',
      }),
      cand('Updates can be long and detailed and the message is lost.', 0.8, {
        doc: 'b',
      }),
      cand('Something else entirely', 0.5, { doc: 'a', index: 1 }),
    ]);
    expect(r.chunks.map((c) => c.chunk.documentId)).toEqual(['a', 'a']);
    expect(r.stats.dropped.duplicate).toBe(1);
  });

  it('stops at maxChunks and at the token budget', () => {
    const words = (n: number, w: string) => Array(n).fill(w).join(' ');
    const many = [
      cand(words(30, 'one'), 0.9),
      cand(words(30, 'two'), 0.8),
      cand(words(30, 'three'), 0.7),
    ];
    expect(assembleContext(many, { maxChunks: 2 }).chunks).toHaveLength(2);

    // each chunk is ~40 tokens with its tag; a 60-token budget fits only one
    const r = assembleContext(many, { tokenBudget: 60 });
    expect(r.chunks).toHaveLength(1);
    expect(r.stats.dropped.overBudget).toBe(2);
    expect(r.stats.estimatedTokens).toBeLessThanOrEqual(60);
  });

  it('always keeps the top chunk even when it alone exceeds the budget', () => {
    const r = assembleContext([cand('x '.repeat(500), 0.9)], {
      tokenBudget: 10,
    });
    expect(r.chunks).toHaveLength(1);
  });

  it('groups by document (best first) and uses reading order inside a document', () => {
    const r = assembleContext([
      cand('a-second', 0.9, { doc: 'a', index: 2 }),
      cand('b-only', 0.8, { doc: 'b', index: 0 }),
      cand('a-first', 0.7, { doc: 'a', index: 0 }),
    ]);
    expect(r.chunks.map((c) => c.chunk.text)).toEqual([
      'a-first',
      'a-second',
      'b-only',
    ]);
    expect(r.chunks.map((c) => c.number)).toEqual([1, 2, 3]);
  });

  it('numbers chunks in final order and escapes attribute values', () => {
    const r = assembleContext([
      cand('text', 0.9, { name: 'Q&A "notes" <v2>.pdf', section: 'Overview' }),
    ]);
    expect(r.context).toBe(
      '<chunk id="1" document="Q&amp;A &quot;notes&quot; &lt;v2&gt;.pdf" section="Overview">\ntext\n</chunk>',
    );
  });

  it('reports counts', () => {
    const r = assembleContext([cand('alpha beta', 0.9), cand('gamma', 0.8)]);
    expect(r.stats).toMatchObject({ candidates: 2, included: 2 });
    expect(r.stats.estimatedTokens).toBeGreaterThan(0);
  });

  it('handles no candidates', () => {
    const r = assembleContext([]);
    expect(r).toMatchObject({ context: '', chunks: [] });
  });
});
