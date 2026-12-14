import {
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { LlmLogStore } from './llm-log.store';

@ApiTags('llm-logs')
@Controller('llm-logs')
export class LlmLogController {
  constructor(private readonly logs: LlmLogStore) {}

  @Get()
  @ApiOperation({ summary: 'Messages sent to AI models, newest first' })
  list(@Query('limit') limit?: string) {
    const n = Number(limit);
    return this.logs.list(n > 0 ? Math.min(n, 1000) : 200);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete one log entry' })
  remove(@Param('id', ParseIntPipe) id: number) {
    if (!this.logs.remove(id)) throw new NotFoundException('Log not found');
  }

  @Delete()
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete all log entries' })
  clear() {
    this.logs.clear();
  }
}
