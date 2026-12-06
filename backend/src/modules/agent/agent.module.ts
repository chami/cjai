import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';

@Module({
  imports: [ClaudeModule], // provides the shared Anthropic client
  providers: [AgentService],
  controllers: [AgentController],
})
export class AgentModule {}
