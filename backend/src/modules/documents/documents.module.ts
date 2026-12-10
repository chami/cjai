import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { EmbeddingsService } from './embeddings.service';
import { VectorStore } from './vector.store';

@Module({
  providers: [DocumentsService, EmbeddingsService, VectorStore],
  controllers: [DocumentsController],
  exports: [DocumentsService],
})
export class DocumentsModule {}
