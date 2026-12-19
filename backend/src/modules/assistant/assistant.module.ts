import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { DocumentsModule } from '../documents/documents.module';
import { SqlModule } from '../sql/sql.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AssistantStore } from './assistant.store';

/** Module 5: Claude with tools over the assessment data. */
@Module({
  // SqlModule gives the assessment database and Ask Data (query_data);
  // DocumentsModule gives document search (search_reports).
  imports: [ClaudeModule, SqlModule, DocumentsModule],
  providers: [AssistantStore, AssistantService],
  // The LangChain version reuses the same tools, approvals and reminders.
  exports: [AssistantService, AssistantStore],
  controllers: [AssistantController],
})
export class AssistantModule {}
