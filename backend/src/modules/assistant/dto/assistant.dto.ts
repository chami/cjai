import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class ChatMessageDto {
  @ApiProperty({ enum: ['user', 'assistant'] })
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @ApiProperty({ example: "Who in Finance hasn't finished their assessments?" })
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  content!: string;
}

export class AssistantChatDto {
  @ApiProperty({
    type: [ChatMessageDto],
    description:
      'The conversation so far as plain text turns, ending with the new user message.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages!: ChatMessageDto[];
}

export class ToolCallView {
  @ApiProperty() name!: string;
  @ApiProperty({ type: Object }) input!: unknown;
  @ApiProperty() output!: string;
  @ApiProperty() isError!: boolean;
  @ApiProperty() durationMs!: number;
  @ApiProperty({
    description:
      'Times the tool ran: more than 1 after retries, 0 if the input was rejected',
  })
  attempts!: number;
  @ApiProperty({ description: 'Which Claude call (1, 2, …) asked for it' })
  turn!: number;
}

/** A write a tool prepared, and what became of it. */
export class ActionViewDto {
  @ApiProperty({ example: 'ACT-1a2b3c4d' }) id!: string;
  @ApiProperty({ example: 'send_reminder' }) tool!: string;
  @ApiProperty({ description: 'What approving will do' }) summary!: string;
  @ApiProperty({ enum: ['pending', 'running', 'done', 'failed', 'rejected'] })
  status!: 'pending' | 'running' | 'done' | 'failed' | 'rejected';
  @ApiProperty() createdAt!: string;
  @ApiPropertyOptional() decidedAt?: string;
  @ApiPropertyOptional({ enum: ['viewer', 'admin'] }) decidedBy?:
    'viewer' | 'admin';
  @ApiPropertyOptional({ type: Object }) result?: unknown;
  @ApiPropertyOptional() error?: string;
}

export class AssistantReply {
  @ApiProperty() reply!: string;
  @ApiProperty({ type: [ToolCallView] }) toolCalls!: ToolCallView[];
  @ApiProperty({
    type: [ActionViewDto],
    description: 'Actions waiting for the user to approve or reject',
  })
  pendingActions!: ActionViewDto[];
  @ApiProperty({ description: 'Claude calls made for this message' })
  turns!: number;
  @ApiProperty({ example: 'end_turn' }) stopReason!: string;
}
