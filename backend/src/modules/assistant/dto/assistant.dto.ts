import { ApiProperty } from '@nestjs/swagger';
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

export class AssistantReply {
  @ApiProperty() reply!: string;
  @ApiProperty({ type: [ToolCallView] }) toolCalls!: ToolCallView[];
  @ApiProperty({ description: 'Claude calls made for this message' })
  turns!: number;
  @ApiProperty({ example: 'end_turn' }) stopReason!: string;
}
