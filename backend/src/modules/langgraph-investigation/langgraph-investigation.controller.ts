import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { contextFrom } from '../assistant/assistant.controller';
import { ROLES } from '../assistant/tools';
import { InvestigationAskDto, ReviewDto } from './dto/investigation.dto';
import { LangGraphInvestigationService } from './langgraph-investigation.service';

/** The campaign investigation agent (Module 6 deliverable). */
@ApiTags('langgraph-investigation')
@ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
@ApiHeader({ name: 'x-role', required: false, enum: ROLES, example: 'viewer' })
@Controller('langgraph-investigation')
export class LangGraphInvestigationController {
  constructor(private readonly investigations: LangGraphInvestigationService) {}

  @Post('investigations')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Start an investigation; it pauses when its hypotheses need a review',
  })
  start(
    @Body() body: InvestigationAskDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.investigations.start(
      body.question,
      contextFrom(clientId, role),
    );
  }

  @Post('investigations/:id/review')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve, edit, remove or add hypotheses; testing then goes on',
  })
  review(
    @Param('id') id: string,
    @Body() body: ReviewDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.investigations.review(
      id,
      {
        hypotheses: body.hypotheses.map((h) => ({
          id: h.id,
          statement: h.statement.trim(),
          test: h.test.trim(),
        })),
      },
      contextFrom(clientId, role),
    );
  }

  @Post('investigations/:id/resume')
  @HttpCode(200)
  @ApiOperation({ summary: 'Continue a stopped investigation' })
  resume(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.investigations.resume(id, contextFrom(clientId, role));
  }

  @Get('investigations/:id')
  @ApiOperation({ summary: 'An investigation as it stands now' })
  view(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.investigations.view(id, contextFrom(clientId, role));
  }
}
