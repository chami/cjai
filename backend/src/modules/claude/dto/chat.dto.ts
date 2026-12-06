import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class ChatMessageDto {
  @ApiProperty({ enum: ['user', 'assistant'] })
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(100_000)
  content: string;
}

export class ChatRequestDto {
  @ApiProperty({ type: [ChatMessageDto], description: 'Conversation so far' })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages: ChatMessageDto[];

  @ApiPropertyOptional({ description: 'Optional system prompt' })
  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  system?: string;

  @ApiPropertyOptional({ description: 'Override the configured model' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @ApiPropertyOptional({ description: 'Max output tokens (default 16000)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(64_000)
  maxTokens?: number;
}

export class UsageDto {
  @ApiProperty() inputTokens: number;
  @ApiProperty() outputTokens: number;
  @ApiProperty({ description: 'Estimated cost in USD' }) costUsd: number;
}

export class ChatResponseDto {
  @ApiProperty()
  reply: string;

  @ApiProperty()
  model: string;

  @ApiProperty({ type: UsageDto })
  usage: UsageDto;

  @ApiProperty({ description: 'Model context window in tokens' })
  contextWindow: number;

  @ApiProperty({
    description: 'Oldest messages dropped to fit the context budget',
  })
  trimmed: number;

  @ApiProperty({ description: 'end_turn, max_tokens, ...' })
  stopReason: string | null;
}

export class CountTokensResponseDto {
  @ApiProperty() inputTokens: number;
  @ApiProperty() contextWindow: number;
}
