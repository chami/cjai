import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { AssistantModule } from '../assistant/assistant.module';
import { CHECKPOINTER } from '../langgraph-memory/langgraph-memory.service';
import { ThreadStore } from '../langgraph-memory/thread.store';
import { SqlModule } from '../sql/sql.module';
import { LangGraphRecoveryController } from './langgraph-recovery.controller';
import { LangGraphRecoveryService } from './langgraph-recovery.service';

/** Module 6, step 5: retry and recovery for the planning agent. */
@Module({
  imports: [AssistantModule, SqlModule],
  providers: [
    ThreadStore,
    LangGraphRecoveryService,
    {
      // Investigations are saved here as they run, so they can be resumed.
      provide: CHECKPOINTER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const path =
          config.get<string>('LANGGRAPH_RECOVERY_CHECKPOINT_PATH') ??
          'data/langgraph-recovery.db';
        if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
        return SqliteSaver.fromConnString(path);
      },
    },
  ],
  controllers: [LangGraphRecoveryController],
})
export class LangGraphRecoveryModule {}
