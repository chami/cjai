import Anthropic from '@anthropic-ai/sdk';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClaudeController } from './claude.controller';
import { ClaudeService } from './claude.service';
import { UsageTracker } from './usage.tracker';

@Module({
  providers: [
    {
      provide: Anthropic,
      inject: [ConfigService],
      // apiKey may be undefined: the app still boots, and calls fail with 503
      useFactory: (cfg: ConfigService) =>
        new Anthropic({ apiKey: cfg.get<string>('ANTHROPIC_API_KEY') }),
    },
    UsageTracker,
    ClaudeService,
  ],
  controllers: [ClaudeController],
  exports: [ClaudeService, Anthropic],
})
export class ClaudeModule {}
