import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AskDocumentsDto } from '../documents/dto/ask.dto';
import { LangChainAskService } from './langchain-ask.service';

@ApiTags('langchain')
@Controller('langchain')
export class LangChainController {
  constructor(private readonly ask: LangChainAskService) {}

  @Post('ask')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Answer a question from the uploaded documents (LangChain RAG chain)',
  })
  post(@Body() body: AskDocumentsDto) {
    return this.ask.ask(body.question, body.topK, body.history, body.filter);
  }
}
