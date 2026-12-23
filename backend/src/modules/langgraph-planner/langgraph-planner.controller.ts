import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { contextFrom } from '../assistant/assistant.controller';
import { ROLES } from '../assistant/tools';
import { PlannerAskDto } from './dto/planner.dto';
import { LangGraphPlannerService } from './langgraph-planner.service';

/** The planning agent: plans an investigation, carries it out, answers. */
@ApiTags('langgraph-planner')
@ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
@ApiHeader({ name: 'x-role', required: false, enum: ROLES, example: 'viewer' })
@Controller('langgraph-planner')
export class LangGraphPlannerController {
  constructor(private readonly planner: LangGraphPlannerService) {}

  @Post('ask')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Investigate a question: plan, gather evidence step by step, answer',
  })
  ask(
    @Body() body: PlannerAskDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.planner.investigate(body.question, contextFrom(clientId, role));
  }
}
