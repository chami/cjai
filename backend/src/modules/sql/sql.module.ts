import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { AssessmentDbSource } from './assessment-db.source';
import { SqlController } from './sql.controller';
import { SqlService } from './sql.service';

@Module({
  imports: [ClaudeModule], // provides the shared Anthropic client
  providers: [AssessmentDbSource, SqlService],
  controllers: [SqlController],
})
export class SqlModule {}
