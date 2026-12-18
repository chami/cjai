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
  chat(
    @Body() body: AssistantChatDto,
    @Headers('x-client-id') clientId: string | undefined,
  ) {
    if (!clientId)
      throw new BadRequestException('x-client-id header is required');
    return this.assistant.chat(body.messages, { clientId });
  }
}
