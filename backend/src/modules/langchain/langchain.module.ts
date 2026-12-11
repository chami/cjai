import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { LangChainAskService } from './langchain-ask.service';
import { LangChainController } from './langchain.controller';

@Module({
  imports: [DocumentsModule], // exports the shared VectorStore
  providers: [LangChainAskService],
  controllers: [LangChainController],
})
export class LangChainModule {}
