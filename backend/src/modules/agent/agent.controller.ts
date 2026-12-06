import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AgentService } from './agent.service';
import { AgentRequestDto, AgentResponseDto } from './dto/agent.dto';

@ApiTags('agent')
@Controller('agent')
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  @Post('run')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run the tool-using agent on a task' })
  run(@Body() body: AgentRequestDto): Promise<AgentResponseDto> {
    return this.agent.run(body.prompt);
  }
}
