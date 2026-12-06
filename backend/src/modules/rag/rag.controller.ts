import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AskRequestDto, AskResponseDto } from './dto/rag.dto';
import { RagService } from './rag.service';

@ApiTags('rag')
@Controller('rag')
export class RagController {
  constructor(private readonly rag: RagService) {}

  @Post('ask')
  @HttpCode(200)
  @ApiOperation({ summary: 'Answer a question from the knowledge base (RAG)' })
  ask(@Body() body: AskRequestDto): Promise<AskResponseDto> {
    return this.rag.ask(body.question, body.topK);
  }
}
