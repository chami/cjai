import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class AskRequestDto {
  @ApiProperty({ example: 'How many days of annual leave do I get?' })
  @IsString()
  @MinLength(1)
  @MaxLength(2_000)
  question: string;

  @ApiPropertyOptional({ default: 3, description: 'Documents to retrieve' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  topK?: number;
}

export class SourceDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ description: 'Retrieval relevance score (BM25)' })
  score: number;
}

export class AskResponseDto {
  @ApiProperty()
  answer: string;

  @ApiProperty({
    type: [SourceDto],
    description: 'Documents the answer was grounded in',
  })
  sources: SourceDto[];
}
