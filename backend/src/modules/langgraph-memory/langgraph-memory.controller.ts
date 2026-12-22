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
import { ROLES } from '../assistant/tools';
import { MemoryChatDto } from './dto/memory.dto';
import { LangGraphMemoryService } from './langgraph-memory.service';

/**
 * The LangGraph Assistant with memory: the page sends one message and a
 * thread id, and the server keeps the conversation. Approving, rejecting
 * and the reminders list use the same approval logic as /assistant.
 */
@ApiTags('langgraph-memory')
@ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
@ApiHeader({ name: 'x-role', required: false, enum: ROLES, example: 'admin' })
@Controller('langgraph-memory')
export class LangGraphMemoryController {
  constructor(
    private readonly memory: LangGraphMemoryService,
    private readonly assistant: AssistantService,
  ) {}

  @Post('chat')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send one message; the server remembers the conversation',
  })
  chat(
    @Body() body: MemoryChatDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.memory.chatInThread(
      body.message,
      body.threadId,
      contextFrom(clientId, role),
    );
  }

  @Get('threads/:id')
  @ApiOperation({ summary: 'A saved conversation, to show it again' })
  thread(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.memory.thread(id, contextFrom(clientId, role));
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
}
