import { DocumentsService } from './documents.service';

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
    const s = new DocumentsService();
    const d = await s.process(file('a.txt', 'hello brave world'));
    expect(d).toMatchObject({
      status: 'processed',
      wordCount: 3,
      charCount: 17,
    });
    expect(s.list()).toHaveLength(1);
  });

  it('extracts text from a PDF', async () => {
    const s = new DocumentsService();
    const d = await s.process(file('a.pdf', MINI_PDF, 'application/pdf'));
    expect(d.status).toBe('processed');
    expect(d.preview).toContain('Hello PDF');
  });

  it('fails gracefully on a corrupt PDF', async () => {
    const s = new DocumentsService();
    const d = await s.process(file('bad.pdf', 'not a pdf', 'application/pdf'));
    expect(d.status).toBe('failed');
  });

  it('marks unsupported types as failed', async () => {
    const s = new DocumentsService();
    const d = await s.process(file('a.exe', 'x', 'application/octet-stream'));
    expect(d.status).toBe('failed');
    expect(d.error).toContain('Unsupported');
  });

  it('removes documents and 404s on unknown ids', async () => {
    const s = new DocumentsService();
    const d = await s.process(file('a.md', '# hi'));
    s.remove(d.id);
    expect(s.list()).toHaveLength(0);
    expect(() => s.remove(d.id)).toThrow('not found');
  });
});
