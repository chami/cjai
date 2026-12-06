import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class AgentRequestDto {
  @ApiProperty({
    example: 'What is 23 * 19, and what time is it in UTC?',
    description: 'Task for the agent',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  prompt: string;
}

export class ToolCallDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  input: Record<string, unknown>;

  @ApiProperty()
  output: string;

  @ApiProperty()
  isError: boolean;
}

export class AgentResponseDto {
  @ApiProperty()
  reply: string;

  @ApiProperty({ type: [ToolCallDto], description: 'Tools the agent used' })
  toolCalls: ToolCallDto[];

  @ApiProperty({ description: 'Model round-trips used' })
  turns: number;
}
