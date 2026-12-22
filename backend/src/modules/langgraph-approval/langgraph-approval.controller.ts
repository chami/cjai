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
import { MemoryChatDto } from '../langgraph-memory/dto/memory.dto';
import { LangGraphApprovalService } from './langgraph-approval.service';

/**
 * The LangGraph Assistant with approval inside the graph: a prepared action
 * pauses the run, and approving or rejecting resumes it.
 */
@ApiTags('langgraph-approval')
@ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
@ApiHeader({ name: 'x-role', required: false, enum: ROLES, example: 'admin' })
@Controller('langgraph-approval')
export class LangGraphApprovalController {
  constructor(private readonly approval: LangGraphApprovalService) {}

  @Post('chat')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send one message; the run pauses if an action needs approval',
  })
  chat(
    @Body() body: MemoryChatDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.approval.chatInThread(
      body.message,
      body.threadId,
      contextFrom(clientId, role),
    );
  }

  @Get('threads/:id')
  @ApiOperation({
    summary: 'A saved conversation, and what it is waiting for (if anything)',
  })
  thread(
    @Param('id') id: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.approval.thread(id, contextFrom(clientId, role));
  }

  @Post('threads/:threadId/actions/:actionId/approve')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve the waiting action: the paused run resumes and does it',
  })
  approve(
    @Param('threadId') threadId: string,
    @Param('actionId') actionId: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.approval.decide(
      threadId,
      actionId,
      'approve',
      contextFrom(clientId, role),
    );
  }

  @Post('threads/:threadId/actions/:actionId/reject')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reject the waiting action: the paused run resumes without it',
  })
  reject(
    @Param('threadId') threadId: string,
    @Param('actionId') actionId: string,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.approval.decide(
      threadId,
      actionId,
      'reject',
      contextFrom(clientId, role),
    );
  }
}
