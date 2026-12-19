import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AssistantService } from './assistant.service';
import { AssistantChatDto } from './dto/assistant.dto';
import { Role, ROLES, ToolContext } from './tools';

/**
 * Who is calling: organisation and role, from headers until there is a
 * login. Everything after this trusts only this context, never Claude.
 */
export function contextFrom(
  clientId: string | undefined,
  role: string | undefined,
): ToolContext {
  if (!clientId)
    throw new BadRequestException('x-client-id header is required');
  // Missing means viewer: least access unless more is asked for.
  const r = (role ?? 'viewer') as Role;
  if (!ROLES.includes(r))
    throw new BadRequestException(`x-role must be one of ${ROLES.join(', ')}`);
  return { clientId, role: r };
}

@ApiTags('assistant')
@ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
@ApiHeader({ name: 'x-role', required: false, enum: ROLES, example: 'admin' })
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Post('chat')
  @HttpCode(200)
  @ApiOperation({ summary: 'Chat with Claude using the assessment tools' })
  chat(
    @Body() body: AssistantChatDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return this.assistant.chat(body.messages, contextFrom(clientId, role));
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
