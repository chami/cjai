import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { AssistantModule } from '../assistant/assistant.module';
import { CHECKPOINTER } from '../langgraph-memory/langgraph-memory.service';
import { ThreadStore } from '../langgraph-memory/thread.store';
import { SqlModule } from '../sql/sql.module';
import { LangGraphInvestigationController } from './langgraph-investigation.controller';
import { LangGraphInvestigationService } from './langgraph-investigation.service';

/** Module 6 deliverable: the campaign investigation agent. */
@Module({
  imports: [AssistantModule, SqlModule],
  providers: [
    ThreadStore,
    LangGraphInvestigationService,
    {
      // Investigations are saved here: they wait for a review across
      // requests, and can be resumed if they stop.
      provide: CHECKPOINTER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const path =
          config.get<string>('LANGGRAPH_INVESTIGATION_CHECKPOINT_PATH') ??
          'data/langgraph-investigation.db';
        if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
        return SqliteSaver.fromConnString(path);
      },
    },
  ],
  controllers: [LangGraphInvestigationController],
})
export class LangGraphInvestigationModule {}
