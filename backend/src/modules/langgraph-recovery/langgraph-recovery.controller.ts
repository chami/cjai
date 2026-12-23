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
import { PlannerAskDto } from '../langgraph-planner/dto/planner.dto';
import { LangGraphRecoveryService } from './langgraph-recovery.service';

/** The planning agent with retries, fallbacks and resume. */
@ApiTags('langgraph-recovery')
@ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
@ApiHeader({ name: 'x-role', required: false, enum: ROLES, example: 'viewer' })
@Controller('langgraph-recovery')
export class LangGraphRecoveryController {
  constructor(private readonly recovery: LangGraphRecoveryService) {}

  @Post('investigations')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Start an investigation; if it stops part-way it can be resumed',
  })
  start(
    @Body() body: PlannerAskDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.recovery.start(body.question, contextFrom(clientId, role));
  }

  @Post('investigations/:id/resume')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Continue a stopped investigation from where it stopped',
  })
  resume(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.recovery.resume(id, contextFrom(clientId, role));
  }

  @Get('investigations/:id')
  @ApiOperation({ summary: 'An investigation as it stands now' })
  view(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.recovery.view(id, contextFrom(clientId, role));
  }
}
