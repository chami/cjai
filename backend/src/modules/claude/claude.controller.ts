import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ClaudeService } from './claude.service';
import {
  ChatRequestDto,
  ChatResponseDto,
  CountTokensResponseDto,
} from './dto/chat.dto';

@ApiTags('claude')
@Controller('claude')
export class ClaudeController {
  constructor(private readonly claude: ClaudeService) {}

  @Post('chat')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a conversation to Claude and get a reply' })
  chat(@Body() body: ChatRequestDto): Promise<ChatResponseDto> {
    return this.claude.chat(body);
  }

  @Post('chat/stream')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Stream a reply as Server-Sent Events: meta, delta*, then done | error',
  })
  async stream(
    @Body() body: ChatRequestDto,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // Abort the upstream Anthropic call if the browser goes away or hits Stop.
    const abort = new AbortController();
    res.on('close', () => abort.abort());

    for await (const event of this.claude.chatStream(body, abort.signal)) {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    res.end();
  }

  @Post('count-tokens')
  @HttpCode(200)
  @ApiOperation({ summary: 'Count input tokens for a conversation' })
  countTokens(@Body() body: ChatRequestDto): Promise<CountTokensResponseDto> {
    return this.claude.countTokens(body);
  }

  @Get('config')
  @ApiOperation({ summary: 'Default model, context budget and price table' })
  config() {
    return this.claude.getConfig();
  }

  @Get('usage')
  @ApiOperation({ summary: 'Token and cost totals since the server started' })
  usage() {
    return this.claude.getUsage();
  }
}
