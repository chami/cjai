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
  /** Read from assessment reports (section chunking); unset for other files. */
  participantId?: string;
  participantName?: string;
  assessment?: string;
  preview: string;
  uploadedAt: string;
}

/**
 * Narrows a search before scoring. Fields combine with AND, the values inside
 * one field with OR. An empty or missing field means no restriction.
 */
export interface AskFilter {
  documentIds?: string[];
  participantIds?: string[];
  assessments?: string[];
  sections?: string[];
}

export interface FilterOptions {
  documents: { id: string; name: string }[];
  participants: { id: string; name: string }[];
  assessments: string[];
  sections: string[];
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
  participantId: string | null;
  participantName: string | null;
  assessment: string | null;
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
    // Read-only (DATABASE_READ_ONLY=true): for processes that only search,
    // such as the MCP server. The tables must exist already.
    if (config.get<string>('DATABASE_READ_ONLY') === 'true') {
      this.db = new DatabaseSync(path, { readOnly: true });
      return;
    }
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
    this.addColumn('documents', 'participant_id', 'TEXT');
    this.addColumn('documents', 'participant_name', 'TEXT');
    this.addColumn('documents', 'assessment', 'TEXT');
  }

  private addColumn(table: string, column: string, type: string) {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
    }[];
    if (!cols.some((c) => c.name === column))
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  /** A document's full extracted text, or undefined if there is no such document. */
  documentText(id: string): string | undefined {
    const row = this.db
      .prepare('SELECT text FROM documents WHERE id = ?')
      .get(id) as { text: string } | undefined;
    return row?.text;
  }

  /** Save the document and all its chunks atomically. */
  save(doc: DocumentRow, text: string, chunks: ChunkRow[]): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO documents (id, name, mime_type, size, status, error, char_count,
             word_count, chunk_count, embedding_model, chunk_strategy, participant_id,
             participant_name, assessment, preview, text, uploaded_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
          doc.participantId ?? null,
          doc.participantName ?? null,
          doc.assessment ?? null,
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
      participantId: (r.participant_id as string | null) ?? undefined,
      participantName: (r.participant_name as string | null) ?? undefined,
      assessment: (r.assessment as string | null) ?? undefined,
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

  /**
   * Every embedded chunk with its document, for similarity search. The filter
   * is applied here, in SQL, so excluded chunks are never scored.
   */
  searchableChunks(filter?: AskFilter): SearchableChunk[] {
    const where = ["d.status = 'processed'", 'd.embedding_model IS NOT NULL'];
    const params: string[] = [];
    const add = (column: string, values?: string[]) => {
      if (!values?.length) return;
      where.push(`${column} IN (${values.map(() => '?').join(',')})`);
      params.push(...values);
    };
    add('d.id', filter?.documentIds);
    add('d.participant_id', filter?.participantIds);
    add('d.assessment', filter?.assessments);
    add('c.section', filter?.sections);

    const rows = this.db
      .prepare(
        `SELECT c.id, c.document_id, d.name, c.chunk_index, c.section, c.text,
                d.participant_id, d.participant_name, d.assessment,
                d.embedding_model, c.embedding
         FROM chunks c JOIN documents d ON d.id = c.document_id
         WHERE ${where.join(' AND ')}`,
      )
      .all(...params) as Record<string, unknown>[];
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
        participantId: (r.participant_id as string | null) ?? null,
        participantName: (r.participant_name as string | null) ?? null,
        assessment: (r.assessment as string | null) ?? null,
        text: r.text as string,
        embeddingModel: r.embedding_model as string,
        embedding: new Float32Array(copy),
      };
    });
  }

  /** Values the UI can filter on: only what exists in searchable documents. */
  filterOptions(): FilterOptions {
    const rows = (sql: string) =>
      this.db.prepare(sql).all() as Record<string, string>[];
    const searchable = "status = 'processed' AND embedding_model IS NOT NULL";
    return {
      documents: rows(
        `SELECT id, name FROM documents WHERE ${searchable} ORDER BY name`,
      ).map((r) => ({ id: r.id, name: r.name })),
      participants: rows(
        `SELECT DISTINCT participant_id AS id, participant_name AS name
         FROM documents WHERE ${searchable} AND participant_id IS NOT NULL
         ORDER BY participant_name`,
      ).map((r) => ({ id: r.id, name: r.name })),
      assessments: rows(
        `SELECT DISTINCT assessment AS v FROM documents
         WHERE ${searchable} AND assessment IS NOT NULL ORDER BY assessment`,
      ).map((r) => r.v),
      sections: rows(
        `SELECT DISTINCT c.section AS v FROM chunks c
         JOIN documents d ON d.id = c.document_id
         WHERE d.status = 'processed' AND d.embedding_model IS NOT NULL
           AND c.section IS NOT NULL ORDER BY c.section`,
      ).map((r) => r.v),
    };
  }

  /** Section-chunked documents saved before participant metadata was kept. */
  documentsMissingParticipant(): { id: string; text: string }[] {
    return this.db
      .prepare(
        `SELECT id, text FROM documents
         WHERE chunk_strategy = 'sections' AND participant_id IS NULL`,
      )
      .all() as { id: string; text: string }[];
  }

  setParticipant(
    id: string,
    meta: {
      participantId: string;
      participantName: string;
      assessment: string;
    },
  ): void {
    this.db
      .prepare(
        'UPDATE documents SET participant_id = ?, participant_name = ?, assessment = ? WHERE id = ?',
      )
      .run(meta.participantId, meta.participantName, meta.assessment, id);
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
