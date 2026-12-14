import Anthropic from '@anthropic-ai/sdk';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { instrumentAnthropic } from '../llm-log/instrument';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { ClaudeController } from './claude.controller';
import { ClaudeService } from './claude.service';
import { UsageTracker } from './usage.tracker';

@Module({
  providers: [
    {
      provide: Anthropic,
      inject: [ConfigService, LlmLogStore],
      // apiKey may be undefined: the app still boots, and calls fail with 503
      useFactory: (cfg: ConfigService, logs: LlmLogStore) =>
        instrumentAnthropic(
          new Anthropic({ apiKey: cfg.get<string>('ANTHROPIC_API_KEY') }),
          logs,
        ),
    },
    UsageTracker,
    ClaudeService,
  ],
  controllers: [ClaudeController],
  exports: [ClaudeService, Anthropic],
})
export class ClaudeModule {}
