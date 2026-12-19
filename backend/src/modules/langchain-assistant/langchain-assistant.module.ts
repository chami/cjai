import { Module } from '@nestjs/common';
import { AssistantModule } from '../assistant/assistant.module';
import { SqlModule } from '../sql/sql.module';
import { LangChainAssistantController } from './langchain-assistant.controller';
import { LangChainAssistantService } from './langchain-assistant.service';

/** Module 5 again, with LangChain (the "Assistant (LangChain)" page). */
@Module({
  // AssistantModule: the shared tools, approvals and reminders.
  // SqlModule: the assessment database (organisation names).
  imports: [AssistantModule, SqlModule],
  providers: [LangChainAssistantService],
  controllers: [LangChainAssistantController],
})
export class LangChainAssistantModule {}
