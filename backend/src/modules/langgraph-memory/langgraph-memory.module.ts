import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { AssistantModule } from '../assistant/assistant.module';
import { SqlModule } from '../sql/sql.module';
import { LangGraphMemoryController } from './langgraph-memory.controller';
import {
  CHECKPOINTER,
  LangGraphMemoryService,
} from './langgraph-memory.service';
import { ThreadStore } from './thread.store';

/** Module 6, step 2: the LangGraph Assistant with memory. */
@Module({
  imports: [AssistantModule, SqlModule],
  providers: [
    ThreadStore,
    LangGraphMemoryService,
    {
      // Saved conversations, in their own SQLite file. LangGraph's
      // checkpointer creates its tables there on first use.
      provide: CHECKPOINTER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const path =
          config.get<string>('LANGGRAPH_CHECKPOINT_PATH') ??
          'data/langgraph-checkpoints.db';
        if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
        return SqliteSaver.fromConnString(path);
      },
    },
  ],
  controllers: [LangGraphMemoryController],
})
export class LangGraphMemoryModule {}
