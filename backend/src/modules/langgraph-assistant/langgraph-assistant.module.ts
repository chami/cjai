import { Module } from '@nestjs/common';
import { AssistantModule } from '../assistant/assistant.module';
import { SqlModule } from '../sql/sql.module';
import { LangGraphAssistantController } from './langgraph-assistant.controller';
import { LangGraphAssistantService } from './langgraph-assistant.service';

/** Module 6: the Assistant as a LangGraph graph ("Assistant (LangGraph)" page). */
@Module({
  // AssistantModule: the shared tools, approvals and reminders.
  // SqlModule: the assessment database (organisation names).
  imports: [AssistantModule, SqlModule],
  providers: [LangGraphAssistantService],
  controllers: [LangGraphAssistantController],
})
export class LangGraphAssistantModule {}
