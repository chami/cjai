import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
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

export class HistoryMessageDto {
  @ApiProperty({ enum: ['user', 'assistant'] })
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @ApiProperty()
  @IsString()
  @MaxLength(8_000)
  content: string;
}

export class AskDocumentsDto {
  @ApiProperty({ example: "What are Avery Quinlan's development areas?" })
  @IsString()
  @MinLength(1)
  @MaxLength(2_000)
  question: string;

  @ApiPropertyOptional({ default: 5, description: 'Chunks to retrieve' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  topK?: number;

  @ApiPropertyOptional({
    type: [HistoryMessageDto],
    description: 'Earlier turns of the conversation, oldest first',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => HistoryMessageDto)
  history?: HistoryMessageDto[];
}

export interface AskSource {
  /** 1-based number the model uses to cite this chunk, e.g. [1]. */
  index: number;
  /** True when the answer cites this chunk. */
  cited: boolean;
  document: string;
  section?: string;
  score: number;
  snippet: string;
}

/** What went into the prompt, and what was left out and why. */
export interface AskContextInfo {
  included: number;
  estimatedTokens: number;
  dropped: { lowScore: number; duplicate: number; overBudget: number };
}

export interface AskAnswer {
  answer: string;
  sources: AskSource[];
  context?: AskContextInfo;
}
