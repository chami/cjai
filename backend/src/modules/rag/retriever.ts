import { RagDocument } from './data/documents';

export interface SearchHit {
  doc: RagDocument;
  score: number;
}

const STOPWORDS = new Set(
  'a an and are as at be by can do does for from how i in is it my of on or the to was what when where which who will with you your'.split(
    ' ',
  ),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
    (t) => !STOPWORDS.has(t),
  );
}

/**
 * Minimal BM25 keyword retriever. This is the "R" in RAG.
 * To upgrade to semantic search, replace `search` with: embed the query,
 * then rank documents by cosine similarity against stored embeddings
 * (or query a vector DB such as pgvector). The rest of the pipeline is unchanged.
 */
export class Bm25Retriever {
  private readonly k1 = 1.5;
  private readonly b = 0.75;
  private readonly docTokens: string[][];
  private readonly avgLen: number;
  private readonly df = new Map<string, number>();

  constructor(private readonly docs: RagDocument[]) {
    this.docTokens = docs.map((d) => tokenize(`${d.title} ${d.text}`));
    this.avgLen =
      this.docTokens.reduce((n, t) => n + t.length, 0) /
      Math.max(1, this.docTokens.length);
    for (const tokens of this.docTokens) {
      for (const term of new Set(tokens)) {
        this.df.set(term, (this.df.get(term) ?? 0) + 1);
      }
    }
  }

  search(query: string, topK = 3): SearchHit[] {
    const terms = tokenize(query);
    const n = this.docs.length;
    const hits: SearchHit[] = [];

    this.docs.forEach((doc, i) => {
      const tokens = this.docTokens[i];
      let score = 0;
      for (const term of terms) {
        const tf = tokens.filter((t) => t === term).length;
        if (!tf) continue;
        const df = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score +=
          (idf * tf * (this.k1 + 1)) /
          (tf +
            this.k1 * (1 - this.b + (this.b * tokens.length) / this.avgLen));
      }
      if (score > 0) hits.push({ doc, score });
    });

    return hits.sort((a, b) => b.score - a.score).slice(0, topK);
  }
}
