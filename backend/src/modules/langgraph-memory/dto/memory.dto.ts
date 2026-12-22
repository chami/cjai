import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  ActionViewDto,
  AssistantReply,
  ToolCallView,
} from '../../assistant/dto/assistant.dto';

export class MemoryChatDto {
  @ApiPropertyOptional({
    description: 'The conversation to continue. Leave out to start a new one.',
    example: 'TH-6f1c…',
  })
  @IsOptional()
  @Matches(/^TH-[0-9a-f-]{36}$/)
  threadId?: string;

  @ApiProperty({ example: "Who in Finance hasn't finished?" })
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  message!: string;
}

export class MemoryReply extends AssistantReply {
  @ApiProperty({ description: 'Send this back to continue the conversation' })
  threadId!: string;
}

/** One question in a saved conversation, and what happened. */
export class ThreadEntry {
  @ApiProperty() question!: string;
  @ApiProperty() reply!: string;
  @ApiProperty({ type: [ToolCallView] }) toolCalls!: ToolCallView[];
  @ApiProperty({ type: [ActionViewDto] }) pendingActions!: ActionViewDto[];
}

export class ThreadView {
  @ApiProperty() threadId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: [ThreadEntry] }) entries!: ThreadEntry[];
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Step 3: the action the paused run is waiting for',
  })
  waitingFor?: string | null;
}
