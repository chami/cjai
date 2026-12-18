import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { AskService } from './ask.service';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { EmbeddingsService } from './embeddings.service';
import { RerankService } from './rerank.service';
import { VectorStore } from './vector.store';

@Module({
  imports: [ClaudeModule], // provides the shared Anthropic client
  providers: [
    DocumentsService,
    AskService,
    EmbeddingsService,
    RerankService,
    VectorStore,
  ],
  controllers: [DocumentsController],
  exports: [DocumentsService, VectorStore, AskService],
})
export class DocumentsModule {}
