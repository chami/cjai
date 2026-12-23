import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PlannerAnswer } from '../../langgraph-planner/dto/planner.dto';

/** An investigation run with retries, fallbacks and resume (step 5). */
export class RecoveryView extends PlannerAnswer {
  @ApiProperty({ description: 'Send it to /resume to continue a stopped run' })
  investigationId!: string;

  @ApiProperty({
    enum: ['done', 'stopped'],
    description: 'stopped: it can be resumed from where it stopped',
  })
  status!: 'done' | 'stopped';

  @ApiPropertyOptional({ description: 'The node that will run on resume' })
  stoppedAt?: string;

  @ApiPropertyOptional({ description: 'Why it stopped' })
  error?: string;

  @ApiProperty({
    description: 'Temporary errors in this request that led to a retry',
  })
  temporaryErrors!: number;
}
