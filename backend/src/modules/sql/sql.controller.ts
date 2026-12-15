import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AskDataDto } from './dto/sql.dto';
import { SqlService } from './sql.service';

@ApiTags('sql')
@Controller('sql')
export class SqlController {
  constructor(private readonly sql: SqlService) {}

  @Get('clients')
  @ApiOperation({ summary: 'Organisations you can ask questions as' })
  clients() {
    return this.sql.clients();
  }

  @Post('ask')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Answer a question about assessment data with SQL written by Claude',
  })
  // Until there is a login, the caller says which organisation it belongs to.
  @ApiHeader({ name: 'x-client-id', required: true, example: 'C-01' })
  ask(
    @Body() body: AskDataDto,
    @Headers('x-client-id') clientId: string | undefined,
  ) {
    if (!clientId)
      throw new BadRequestException('x-client-id header is required');
    return this.sql.ask(body.question, clientId);
  }
}
