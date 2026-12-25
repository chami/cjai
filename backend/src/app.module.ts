import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import appConfig from './config/app.config';
import { HealthController } from './controllers/health.controller';
import { AgentModule } from './modules/agent/agent.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { ClaudeModule } from './modules/claude/claude.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { ImagesModule } from './modules/images/images.module';
import { LangChainAssistantModule } from './modules/langchain-assistant/langchain-assistant.module';
import { LangChainModule } from './modules/langchain/langchain.module';
import { LangGraphApprovalModule } from './modules/langgraph-approval/langgraph-approval.module';
import { LangGraphAssistantModule } from './modules/langgraph-assistant/langgraph-assistant.module';
import { LangGraphInvestigationModule } from './modules/langgraph-investigation/langgraph-investigation.module';
import { LangGraphMemoryModule } from './modules/langgraph-memory/langgraph-memory.module';
import { LangGraphPlannerModule } from './modules/langgraph-planner/langgraph-planner.module';
import { LangGraphRecoveryModule } from './modules/langgraph-recovery/langgraph-recovery.module';
import { LlmLogModule } from './modules/llm-log/llm-log.module';
import { RagModule } from './modules/rag/rag.module';
import { SqlModule } from './modules/sql/sql.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [appConfig] }),
    LlmLogModule,
    ClaudeModule,
    AgentModule,
    RagModule,
    DocumentsModule,
    ImagesModule,
    LangChainModule,
    SqlModule,
    AssistantModule,
    LangChainAssistantModule,
    LangGraphAssistantModule,
    LangGraphMemoryModule,
    LangGraphApprovalModule,
    LangGraphPlannerModule,
    LangGraphRecoveryModule,
    LangGraphInvestigationModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
