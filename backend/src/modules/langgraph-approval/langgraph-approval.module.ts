import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { AssistantModule } from '../assistant/assistant.module';
import { CHECKPOINTER } from '../langgraph-memory/langgraph-memory.service';
import { ThreadStore } from '../langgraph-memory/thread.store';
import { SqlModule } from '../sql/sql.module';
import { LangGraphApprovalController } from './langgraph-approval.controller';
import { LangGraphApprovalService } from './langgraph-approval.service';

/** Module 6, step 3: approval as a pause inside the graph. */
@Module({
  imports: [AssistantModule, SqlModule],
  providers: [
    ThreadStore,
    LangGraphApprovalService,
    {
      // Its own checkpoint file: these threads run a different graph (with
      // an approval node) from the step 2 ones.
      provide: CHECKPOINTER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const path =
          config.get<string>('LANGGRAPH_APPROVAL_CHECKPOINT_PATH') ??
          'data/langgraph-approval.db';
        if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
        return SqliteSaver.fromConnString(path);
      },
    },
  ],
  controllers: [LangGraphApprovalController],
})
export class LangGraphApprovalModule {}
