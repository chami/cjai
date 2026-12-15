import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AskService } from './ask.service';
import { DocumentsService, MAX_FILE_BYTES } from './documents.service';
import { AskDocumentsDto } from './dto/ask.dto';

@ApiTags('documents')
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly asker: AskService,
  ) {}

  @Post('ask')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Answer a question from the uploaded documents (RAG)',
  })
  ask(@Body() body: AskDocumentsDto) {
    return this.asker.ask(body.question, body.topK, body.history, body.filter);
  }

  @Post('upload')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Upload and process a document (field: file, optional field: model)',
  })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES } }),
  )
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @Body('model') model?: string,
  ) {
    return this.documents.process(file, model);
  }

  @Get('models')
  @ApiOperation({ summary: 'Embedding models (Ollama and Voyage AI)' })
  models() {
    return this.documents.models();
  }

  @Get('filters')
  @ApiOperation({
    summary: 'Values the ask endpoints can filter on (participant, section...)',
  })
  filters() {
    return this.documents.filterOptions();
  }

  @Get()
  @ApiOperation({ summary: 'List uploaded documents' })
  list() {
    return this.documents.list();
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a document' })
  remove(@Param('id') id: string) {
    this.documents.remove(id);
  }
}
