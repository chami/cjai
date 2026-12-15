import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class AskDataDto {
  @ApiProperty({
    example: "Show participants who haven't completed their assessments.",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(1_000)
  question: string;
}

export interface SqlClient {
  id: string;
  name: string;
}

export interface SqlAnswer {
  question: string;
  clientId: string;
  /**
   * answered: the query ran; cannot_answer: Claude said the data cannot answer
   * it; failed: no valid query after every attempt.
   */
  status: 'answered' | 'cannot_answer' | 'failed';
  /** The last SQL Claude wrote (the one that ran, when answered). */
  sql?: string;
  explanation?: string;
  /** Why Claude could not answer, or why the last attempt failed. */
  reason?: string;
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  /** More rows existed than the limit allowed. */
  truncated: boolean;
  /** Claude calls used, including fixes after an error. */
  attempts: number;
}
