import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PDFParse } from 'pdf-parse';
import { Chunk, structureChunks, textChunks } from '../chunking/chunkers';
import { parseReport, ReportMeta } from '../chunking/report-parser';
import { EmbeddingsService } from './embeddings.service';
import { ChunkRow, DocumentRow, VectorStore } from './vector.store';

export type DocumentStatus = DocumentRow['status'];
export type DocumentSummary = DocumentRow;

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const TEXT_EXT = new Set(['txt', 'md', 'csv', 'json', 'log', 'xml', 'html']);
const SUPPORTED = [...TEXT_EXT, 'pdf'];

@Injectable()
export class DocumentsService implements OnModuleInit {
  constructor(
    private readonly store: VectorStore,
    private readonly embeddings: EmbeddingsService,
  ) {}

  /**
   * Read the file, extract text, chunk it, embed the chunks and save everything
   * to the database. Unsupported/unreadable files, and embedding failures, are
   * recorded as failed (with no chunks) so the UI can show why.
   */
  async process(
    file: Express.Multer.File,
    model?: string,
  ): Promise<DocumentSummary> {
    if (!file) throw new BadRequestException('No file uploaded');
    if (file.size > MAX_FILE_BYTES)
      throw new PayloadTooLargeException('File exceeds 10 MB');

    // multer decodes filenames as latin1
    const name = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const isPdf = file.mimetype === 'application/pdf' || ext === 'pdf';
    const isText = file.mimetype.startsWith('text/') || TEXT_EXT.has(ext);

    const doc: DocumentRow = {
      id: randomUUID(),
      name,
      mimeType: file.mimetype,
      size: file.size,
      status: 'processed',
      charCount: 0,
      wordCount: 0,
      chunkCount: 0,
      preview: '',
      uploadedAt: new Date().toISOString(),
    };

    // 1. Read
    let text: string | undefined;
    if (isPdf) {
      try {
        text = await this.extractPdf(file.buffer);
        if (!text.trim())
          doc.error = 'No extractable text (scanned or image-only PDF?)';
      } catch {
        doc.status = 'failed';
        doc.error = 'Could not read PDF (corrupt or password-protected)';
      }
    } else if (isText) {
      text = file.buffer.toString('utf8');
    } else {
      doc.status = 'failed';
      doc.error = `Unsupported file type ".${ext}". Supported: ${SUPPORTED.join(', ')}`;
    }

    let fullText = '';
    if (text !== undefined) {
      fullText = text.replace(/\r\n/g, '\n').trim();
      doc.charCount = fullText.length;
      doc.wordCount = fullText ? fullText.split(/\s+/).length : 0;
      doc.preview = fullText.slice(0, 240);
    }

    // 2. Chunk and 3. Embed
    let chunks: ChunkRow[] = [];
    if (doc.status === 'processed' && fullText) {
      const { pieces, strategy, meta } = this.chunk(fullText, doc.id);
      doc.chunkStrategy = strategy;
      if (meta) {
        doc.participantId = meta.participantId;
        doc.participantName = meta.participantName;
        doc.assessment = meta.assessment;
      }
      try {
        const vectors = await this.embeddings.embed(
          pieces.map((p) => p.text),
          'document',
          model || undefined,
        );
        chunks = pieces.map((p, index) => ({
          id: p.id,
          index,
          text: p.text,
          section: p.metadata.section,
          embedding: vectors[index],
        }));
        doc.embeddingModel = model || this.embeddings.defaultModel;
      } catch (e) {
        doc.status = 'failed';
        doc.error = `Embedding failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    // 4. Save
    doc.chunkCount = chunks.length;
    this.store.save(doc, fullText, chunks);
    return doc;
  }

  /**
   * Assessment reports are chunked by section (Overview, Score Summary, ...),
   * each chunk carrying a context header. Anything else, or a document where
   * fewer than 3 known headings are found, falls back to sentence chunking.
   */
  private chunk(
    text: string,
    docId: string,
  ): {
    pieces: Chunk[];
    strategy: 'sections' | 'sentences';
    /** Participant details, for reports only. */
    meta?: ReportMeta;
  } {
    const report = parseReport(text, undefined, {
      scoreSummaryAsSection: true,
    });
    if (report.sections.length >= 3 && report.meta.participantId !== 'unknown')
      return {
        pieces: structureChunks(report, docId),
        strategy: 'sections',
        meta: report.meta,
      };
    return { pieces: textChunks(text, docId), strategy: 'sentences' };
  }

  /**
   * Reports saved before participant details were kept have none. Read them
   * again from the stored text; the chunks and embeddings are untouched.
   */
  onModuleInit() {
    for (const { id, text } of this.store.documentsMissingParticipant()) {
      const { meta } = parseReport(text);
      if (meta.participantId !== 'unknown') this.store.setParticipant(id, meta);
    }
  }

  filterOptions() {
    return this.store.filterOptions();
  }

  private async extractPdf(data: Buffer): Promise<string> {
    const parser = new PDFParse({ data: new Uint8Array(data) });
    try {
      return (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  }

  models() {
    return this.embeddings.listModels();
  }

  list(): DocumentSummary[] {
    return this.store.list();
  }

  remove(id: string): void {
    if (!this.store.remove(id))
      throw new NotFoundException('Document not found');
  }
}
