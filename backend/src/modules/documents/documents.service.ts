import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PDFParse } from 'pdf-parse';

export type DocumentStatus = 'processed' | 'failed';

export interface StoredDocument {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  status: DocumentStatus;
  error?: string;
  charCount: number;
  wordCount: number;
  preview: string;
  uploadedAt: string;
  text: string;
}

export type DocumentSummary = Omit<StoredDocument, 'text'>;

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const TEXT_EXT = new Set(['txt', 'md', 'csv', 'json', 'log', 'xml', 'html']);
const SUPPORTED = [...TEXT_EXT, 'pdf'];

@Injectable()
export class DocumentsService {
  private readonly docs = new Map<string, StoredDocument>();

  /** Extract text and store the document. Unsupported/unreadable files are recorded as failed. */
  async process(file: Express.Multer.File): Promise<DocumentSummary> {
    if (!file) throw new BadRequestException('No file uploaded');
    if (file.size > MAX_FILE_BYTES)
      throw new PayloadTooLargeException('File exceeds 10 MB');

    // multer decodes filenames as latin1
    const name = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const isPdf = file.mimetype === 'application/pdf' || ext === 'pdf';
    const isText = file.mimetype.startsWith('text/') || TEXT_EXT.has(ext);

    const doc: StoredDocument = {
      id: randomUUID(),
      name,
      mimeType: file.mimetype,
      size: file.size,
      status: 'processed',
      charCount: 0,
      wordCount: 0,
      preview: '',
      uploadedAt: new Date().toISOString(),
      text: '',
    };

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

    if (text !== undefined) {
      text = text.replace(/\r\n/g, '\n').trim();
      doc.text = text;
      doc.charCount = text.length;
      doc.wordCount = text ? text.split(/\s+/).length : 0;
      doc.preview = text.slice(0, 240);
    }
    this.docs.set(doc.id, doc);
    return this.summary(doc);
  }

  private async extractPdf(data: Buffer): Promise<string> {
    const parser = new PDFParse({ data: new Uint8Array(data) });
    try {
      return (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  }

  list(): DocumentSummary[] {
    return [...this.docs.values()]
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
      .map((d) => this.summary(d));
  }

  remove(id: string): void {
    if (!this.docs.delete(id))
      throw new NotFoundException('Document not found');
  }

  private summary({ text: _text, ...rest }: StoredDocument): DocumentSummary {
    return rest;
  }
}
