import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { ToolCallView } from '../../assistant/dto/assistant.dto';

export class PlannerAskDto {
  @ApiProperty({
    example:
      'Why is the current campaign completing more slowly than earlier ones?',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  question!: string;
}

export class PlanStepDto {
  @ApiProperty() id!: number;
  @ApiProperty() task!: string;
  @ApiProperty({ enum: ['pending', 'done', 'dropped', 'failed'] })
  status!: 'pending' | 'done' | 'dropped' | 'failed';
  @ApiPropertyOptional({ description: 'What the step found' })
  result?: string;
  @ApiPropertyOptional({ description: 'Why the step failed' })
  error?: string;
}

export class StepToolCall extends ToolCallView {
  @ApiProperty({ description: 'The plan step that made this call' })
  step!: number;
}

export class PlannerAnswer {
  @ApiProperty() question!: string;
  @ApiProperty({ type: [PlanStepDto] }) plan!: PlanStepDto[];
  @ApiProperty() answer!: string;
  @ApiProperty({ type: [StepToolCall] }) toolCalls!: StepToolCall[];
  @ApiProperty({
    description: 'Claude calls made, by every node and sub-agent',
  })
  modelCalls!: number;
  @ApiProperty({ description: 'Times the remaining steps were rewritten' })
  replans!: number;
}
