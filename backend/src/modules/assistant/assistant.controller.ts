import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AssistantService } from './assistant.service';
import { AssistantChatDto } from './dto/assistant.dto';
import { Role, ROLES } from './tools';

@ApiTags('assistant')
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Post('chat')
  @HttpCode(200)
  @ApiOperation({ summary: 'Chat with Claude using the assessment tools' })
  // Until there is a login, the caller says which organisation it belongs to.
  // This becomes the tools' ToolContext; Claude never sets it.
  @ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
  // Likewise the user's role, until there is a login. Missing means viewer:
  // give the least access unless more is asked for.
  @ApiHeader({
    name: 'x-role',
    required: false,
    enum: ROLES,
    example: 'viewer',
  })
  chat(
    @Body() body: AssistantChatDto,
    @Headers('x-client-id') clientId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    if (!clientId)
      throw new BadRequestException('x-client-id header is required');
    const r = (role ?? 'viewer') as Role;
    if (!ROLES.includes(r))
      throw new BadRequestException(
        `x-role must be one of ${ROLES.join(', ')}`,
      );
    return this.assistant.chat(body.messages, { clientId, role: r });
  }
}
