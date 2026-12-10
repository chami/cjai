import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DocumentsService } from './documents.service';
import { EmbeddingsService } from './embeddings.service';
import { VectorStore } from './vector.store';

/** Deterministic fake: 3-dim vector per text, no network. */
const fakeEmbeddings = (fail = false) =>
  ({
    defaultModel: 'ollama:fake-embed',
    embed: jest.fn(async (texts: string[]) => {
      if (fail) throw new Error('boom');
      return texts.map((t) => Float32Array.from([t.length, 1, 0]));
    }),
  }) as unknown as EmbeddingsService;

const make = (embeddings = fakeEmbeddings()) => {
  const store = new VectorStore({
    get: () => ':memory:',
  } as unknown as ConfigService);
  return { s: new DocumentsService(store, embeddings), store, embeddings };
};

const file = (name: string, body: string, mimetype = 'text/plain') =>
  ({
    originalname: name,
    mimetype,
    size: body.length,
    buffer: Buffer.from(body),
  }) as Express.Multer.File;

const MINI_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 38>>stream
BT /F1 18 Tf 20 50 Td (Hello PDF) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R/Size 6>>
%%EOF`;

describe('DocumentsService', () => {
  it('extracts text from a text file', async () => {
    const s = make().s;
    const d = await s.process(file('a.txt', 'hello brave world'));
    expect(d).toMatchObject({
      status: 'processed',
      wordCount: 3,
      charCount: 17,
    });
    expect(s.list()).toHaveLength(1);
  });

  it('extracts text from a PDF', async () => {
    const s = make().s;
    const d = await s.process(file('a.pdf', MINI_PDF, 'application/pdf'));
    expect(d.status).toBe('processed');
    expect(d.preview).toContain('Hello PDF');
  });

  it('fails gracefully on a corrupt PDF', async () => {
    const s = make().s;
    const d = await s.process(file('bad.pdf', 'not a pdf', 'application/pdf'));
    expect(d.status).toBe('failed');
  });

  it('marks unsupported types as failed', async () => {
    const s = make().s;
    const d = await s.process(file('a.exe', 'x', 'application/octet-stream'));
    expect(d.status).toBe('failed');
    expect(d.error).toContain('Unsupported');
  });

  it('removes documents and 404s on unknown ids', async () => {
    const s = make().s;
    const d = await s.process(file('a.md', '# hi'));
    s.remove(d.id);
    expect(s.list()).toHaveLength(0);
    expect(() => s.remove(d.id)).toThrow('not found');
  });

  it('chunks, embeds and saves a document', async () => {
    const { s, store, embeddings } = make();
    const body = Array.from(
      { length: 200 },
      (_, i) => `Sentence number ${i} is here.`,
    ).join(' ');
    const d = await s.process(file('long.txt', body));
    expect(d.status).toBe('processed');
    expect(d.chunkCount).toBeGreaterThan(1);
    expect(d.embeddingModel).toBe('ollama:fake-embed');
    expect(store.chunkCount(d.id)).toBe(d.chunkCount);
    expect(embeddings.embed).toHaveBeenCalledTimes(1);
    expect(s.list()[0].chunkCount).toBe(d.chunkCount);
  });

  it('embeds with the model the user picked', async () => {
    const { s, embeddings } = make();
    const d = await s.process(
      file('a.txt', 'hello world'),
      'voyage:voyage-3.5',
    );
    expect(d.embeddingModel).toBe('voyage:voyage-3.5');
    expect(embeddings.embed).toHaveBeenCalledWith(
      expect.any(Array),
      'document',
      'voyage:voyage-3.5',
    );
  });

  it('records a failed document with no chunks when embedding fails', async () => {
    const { s, store } = make(fakeEmbeddings(true));
    const d = await s.process(file('a.txt', 'hello world'));
    expect(d.status).toBe('failed');
    expect(d.error).toContain('Embedding failed');
    expect(store.chunkCount(d.id)).toBe(0);
  });

  it('deletes chunks together with the document', async () => {
    const { s, store } = make();
    const d = await s.process(file('a.txt', 'hello world'));
    s.remove(d.id);
    expect(store.chunkCount(d.id)).toBe(0);
  });

  it('chunks an assessment report PDF by section', async () => {
    const pdf = readFileSync(
      join(__dirname, '../../../knowledge/reports/P-1001-leadership-360.pdf'),
    );
    const { s, store } = make();
    const upload = {
      originalname: 'P-1001.pdf',
      mimetype: 'application/pdf',
      size: pdf.length,
      buffer: pdf,
    } as Express.Multer.File;
    const d = await s.process(upload);
    expect(d.chunkStrategy).toBe('sections');
    const sections = new Set(store.chunkSections(d.id));
    for (const h of [
      'Overview',
      'Score Summary',
      'Strengths',
      'Development Areas',
      'Rater Comments',
      'Development Recommendations',
    ])
      expect(sections).toContain(h);
  });

  it('uses sentence chunking for ordinary text', async () => {
    const { s } = make();
    const d = await s.process(file('a.txt', 'Just a plain note.'));
    expect(d.chunkStrategy).toBe('sentences');
  });
});
