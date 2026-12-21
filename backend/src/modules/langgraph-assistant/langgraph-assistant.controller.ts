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
import { AssistantService } from '../assistant/assistant.service';
import { AssistantChatDto } from '../assistant/dto/assistant.dto';
import { ROLES } from '../assistant/tools';
import { LangGraphAssistantService } from './langgraph-assistant.service';

/**
 * The Assistant run by LangGraph: its own endpoints, same request and
 * reply shapes as /assistant. Approving, rejecting and the reminders list
 * are not AI calls, so they use the same approval logic as /assistant.
 */
@ApiTags('langgraph-assistant')
@ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
@ApiHeader({ name: 'x-role', required: false, enum: ROLES, example: 'admin' })
@Controller('langgraph-assistant')
export class LangGraphAssistantController {
  constructor(
    private readonly langgraph: LangGraphAssistantService,
    private readonly assistant: AssistantService,
  ) {}

  @Post('chat')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Chat with Claude using the assessment tools (LangGraph)',
  })
  chat(
    @Body() body: AssistantChatDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.langgraph.chat(body.messages, contextFrom(clientId, role));
  }

  @Get('graph')
  @ApiOperation({ summary: 'The agent graph, as a Mermaid diagram' })
  async graph() {
    return { mermaid: await this.langgraph.diagram() };
  }

  @Post('actions/:id/approve')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve a pending action and run it (once; repeating is safe)',
  })
  approve(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.assistant.approve(id, contextFrom(clientId, role));
  }

  @Post('actions/:id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject a pending action; nothing is done' })
  reject(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.assistant.reject(id, contextFrom(clientId, role));
  }

  @Get('reminders')
  @ApiOperation({
    summary: "This organisation's queued reminders (no email is sent)",
  })
  reminders(
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.assistant.reminders(contextFrom(clientId, role));
  }
}
