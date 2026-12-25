import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ToolCallView } from '../../assistant/dto/assistant.dto';
import {
  MAX_HYPOTHESES,
  MAX_STATEMENT,
  MAX_TEST,
} from '../investigation-graph';

export class InvestigationAskDto {
  @ApiProperty({ example: 'Why did our campaign completion rate drop?' })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  question!: string;
}

export class ReviewHypothesisDto {
  @ApiPropertyOptional({
    description:
      'The id of a proposed hypothesis to approve (as edited here). Leave out to add a new one.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  id?: number;

  @ApiProperty({ example: 'Q4 reminders did not reach Operations.' })
  @IsString()
  @MinLength(5)
  @MaxLength(MAX_STATEMENT)
  statement!: string;

  @ApiProperty({
    example: 'reminder_delivery by department for Q4 and Q3.',
  })
  @IsString()
  @MinLength(5)
  @MaxLength(MAX_TEST)
  test!: string;
}

export class ReviewDto {
  @ApiProperty({
    type: [ReviewHypothesisDto],
    description:
      'The hypotheses to test. Proposed ones left out are dropped; an empty list tests none.',
  })
  @IsArray()
  @ArrayMaxSize(MAX_HYPOTHESES)
  @ValidateNested({ each: true })
  @Type(() => ReviewHypothesisDto)
  hypotheses!: ReviewHypothesisDto[];
}

export class BaselineDto {
  @ApiProperty() dropFound!: boolean;
  @ApiPropertyOptional() campaignId?: string;
  @ApiProperty({ type: [String] }) compareWith!: string[];
  @ApiProperty() summary!: string;
}

export class HypothesisDto {
  @ApiProperty() id!: number;
  @ApiProperty() round!: number;
  @ApiProperty() statement!: string;
  @ApiProperty() test!: string;
  @ApiProperty({
    enum: [
      'proposed',
      'approved',
      'dropped',
      'supported',
      'rejected',
      'inconclusive',
    ],
  })
  status!: string;
  @ApiProperty({ enum: ['agent', 'reviewer'] }) author!: string;
  @ApiPropertyOptional() evidence?: string;
  @ApiPropertyOptional() findings?: string;
  @ApiPropertyOptional() error?: string;
}

export class InvestigationToolCall extends ToolCallView {
  @ApiProperty({ description: 'The hypothesis tested; 0 = measuring the drop' })
  hypothesis!: number;
}

export class InvestigationView {
  @ApiProperty() investigationId!: string;
  @ApiProperty() question!: string;
  @ApiProperty({
    enum: ['waiting_for_review', 'done', 'stopped'],
    description:
      'waiting_for_review: send /review. stopped: send /resume to continue.',
  })
  status!: 'waiting_for_review' | 'done' | 'stopped';
  @ApiPropertyOptional({ type: BaselineDto }) baseline?: BaselineDto;
  @ApiProperty({ type: [HypothesisDto] }) hypotheses!: HypothesisDto[];
  @ApiProperty() report!: string;
  @ApiProperty({ type: [InvestigationToolCall] })
  toolCalls!: InvestigationToolCall[];
  @ApiProperty() modelCalls!: number;
  @ApiProperty() rounds!: number;
  @ApiPropertyOptional({ description: 'The node that will run on resume' })
  stoppedAt?: string;
  @ApiPropertyOptional({ description: 'Why it stopped' })
  error?: string;
  @ApiProperty({
    description: 'Temporary errors in this request that led to a retry',
  })
  temporaryErrors!: number;
}
