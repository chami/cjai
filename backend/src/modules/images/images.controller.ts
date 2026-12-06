import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { getImage } from './image.store';

@ApiTags('images')
@Controller('images')
export class ImagesController {
  @Get(':id')
  @ApiOperation({ summary: 'Fetch a generated image (PNG)' })
  get(@Param('id') id: string, @Res() res: Response): void {
    const png = getImage(id);
    if (!png) throw new NotFoundException('Image not found');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(png);
  }
}
