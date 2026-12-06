import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { RagController } from './rag.controller';
import { RagService } from './rag.service';

@Module({
  imports: [ClaudeModule], // provides the shared Anthropic client
  providers: [RagService],
  controllers: [RagController],
})
export class RagModule {}
