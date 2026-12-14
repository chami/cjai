import { Global, Module } from '@nestjs/common';
import { LlmLogController } from './llm-log.controller';
import { LlmLogStore } from './llm-log.store';

/** Global so the Anthropic client factory and LangChain can log without imports. */
@Global()
@Module({
  providers: [LlmLogStore],
  controllers: [LlmLogController],
  exports: [LlmLogStore],
})
export class LlmLogModule {}
