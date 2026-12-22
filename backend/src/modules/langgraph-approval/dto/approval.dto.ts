import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ActionViewDto } from '../../assistant/dto/assistant.dto';
import { MemoryReply } from '../../langgraph-memory/dto/memory.dto';

export class ApprovalReply extends MemoryReply {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The action the paused run is waiting for, or null when the run finished',
  })
  waitingFor!: string | null;
}

/** The decided action, and Claude's follow-up if the run moved on. */
export class DecisionReply {
  @ApiProperty({ type: ActionViewDto }) action!: ActionViewDto;
  @ApiPropertyOptional({ type: ApprovalReply }) followUp?: ApprovalReply;
}
