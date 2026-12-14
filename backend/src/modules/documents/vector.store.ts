import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'path';

export interface DocumentRow {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  status: 'processed' | 'failed';
  error?: string;
  charCount: number;
  wordCount: number;
  chunkCount: number;
  embeddingModel?: string;
  chunkStrategy?: 'sections' | 'sentences';
  preview: string;
  uploadedAt: string;
}

export interface ChunkRow {
  id: string;
  index: number;
  text: string;
  /** Report section the chunk came from (section chunking only). */
  section?: string;
  embedding: Float32Array;
}

export interface SearchableChunk {
  id: string;
  documentId: string;
  documentName: string;
  /** Position of the chunk in its document (reading order). */
  index: number;
  section: string | null;
  text: string;
  embeddingModel: string;
  embedding: Float32Array;
}

/** SQLite persistence for documents, their chunks and the chunk embeddings. */
@Injectable()
export class VectorStore implements OnModuleDestroy {
  private readonly db: DatabaseSync;

  constructor(config: ConfigService) {
    const path = config.get<string>('DATABASE_PATH') ?? 'data/cjai.db';
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, mime_type TEXT NOT NULL,
        size INTEGER NOT NULL, status TEXT NOT NULL, error TEXT,
        char_count INTEGER NOT NULL, word_count INTEGER NOT NULL,
        chunk_count INTEGER NOT NULL DEFAULT 0, embedding_model TEXT,
        preview TEXT NOT NULL, text TEXT NOT NULL, uploaded_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL, text TEXT NOT NULL,
        embedding BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);
    `);
    // Add columns introduced after the first release to existing databases.
    this.addColumn('documents', 'chunk_strategy', 'TEXT');
    this.addColumn('chunks', 'section', 'TEXT');
  }

  private addColumn(table: string, column: string, type: string) {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
    }[];
    if (!cols.some((c) => c.name === column))
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  /** Save the document and all its chunks atomically. */
  save(doc: DocumentRow, text: string, chunks: ChunkRow[]): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO documents (id, name, mime_type, size, status, error, char_count,
             word_count, chunk_count, embedding_model, chunk_strategy, preview, text, uploaded_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          doc.id,
          doc.name,
          doc.mimeType,
          doc.size,
          doc.status,
          doc.error ?? null,
          doc.charCount,
          doc.wordCount,
          chunks.length,
          doc.embeddingModel ?? null,
          doc.chunkStrategy ?? null,
          doc.preview,
          text,
          doc.uploadedAt,
        );
      const ins = this.db.prepare(
        'INSERT INTO chunks (id, document_id, chunk_index, text, section, embedding) VALUES (?,?,?,?,?,?)',
      );
      for (const c of chunks) {
        ins.run(
          c.id,
          doc.id,
          c.index,
          c.text,
          c.section ?? null,
          new Uint8Array(
            c.embedding.buffer,
            c.embedding.byteOffset,
            c.embedding.byteLength,
          ),
        );
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  list(): DocumentRow[] {
    const rows = this.db
      .prepare('SELECT * FROM documents ORDER BY uploaded_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      mimeType: r.mime_type as string,
      size: r.size as number,
      status: r.status as DocumentRow['status'],
      error: (r.error as string | null) ?? undefined,
      charCount: r.char_count as number,
      wordCount: r.word_count as number,
      chunkCount: r.chunk_count as number,
      embeddingModel: (r.embedding_model as string | null) ?? undefined,
      chunkStrategy:
        (r.chunk_strategy as DocumentRow['chunkStrategy'] | null) ?? undefined,
      preview: r.preview as string,
      uploadedAt: r.uploaded_at as string,
    }));
  }

  chunkCount(documentId: string): number {
    const r = this.db
      .prepare('SELECT COUNT(*) AS n FROM chunks WHERE document_id = ?')
      .get(documentId) as { n: number };
    return r.n;
  }

  /** Every embedded chunk with its document, for similarity search. */
  searchableChunks(): SearchableChunk[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.document_id, d.name, c.chunk_index, c.section, c.text, d.embedding_model, c.embedding
         FROM chunks c JOIN documents d ON d.id = c.document_id
         WHERE d.status = 'processed' AND d.embedding_model IS NOT NULL`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => {
      const blob = r.embedding as Uint8Array;
      // copy into an aligned buffer: the blob's byteOffset may not be a multiple of 4
      const copy = new Uint8Array(blob).buffer;
      return {
        id: r.id as string,
        documentId: r.document_id as string,
        documentName: r.name as string,
        index: r.chunk_index as number,
        section: (r.section as string | null) ?? null,
        text: r.text as string,
        embeddingModel: r.embedding_model as string,
        embedding: new Float32Array(copy),
      };
    });
  }

  /** Section label of each chunk, in order. */
  chunkSections(documentId: string): (string | null)[] {
    const rows = this.db
      .prepare(
        'SELECT section FROM chunks WHERE document_id = ? ORDER BY chunk_index',
      )
      .all(documentId) as { section: string | null }[];
    return rows.map((r) => r.section);
  }

  /** Returns false when the id does not exist. Chunks go via ON DELETE CASCADE. */
  remove(id: string): boolean {
    return (
      Number(
        this.db.prepare('DELETE FROM documents WHERE id = ?').run(id).changes,
      ) > 0
    );
  }

  onModuleDestroy() {
    this.db.close();
  }
}
