import { Module } from '@nestjs/common';
import { AssistantModule } from '../assistant/assistant.module';
import { SqlModule } from '../sql/sql.module';
import { LangGraphPlannerController } from './langgraph-planner.controller';
import { LangGraphPlannerService } from './langgraph-planner.service';

/** Module 6, step 4: reasoning and planning (plan-and-execute). */
@Module({
  imports: [AssistantModule, SqlModule],
  providers: [LangGraphPlannerService],
  controllers: [LangGraphPlannerController],
})
export class LangGraphPlannerModule {}
