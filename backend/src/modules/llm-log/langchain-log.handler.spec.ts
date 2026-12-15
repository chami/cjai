import type { LLMResult } from '@langchain/core/outputs';
import { ConfigService } from '@nestjs/config';
import { LangChainLogHandler } from './langchain-log.handler';
import { LlmLogStore } from './llm-log.store';

describe('LangChainLogHandler', () => {
  it('splits cache tokens out of LangChain input_tokens', () => {
    const logs = new LlmLogStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    const handler = new LangChainLogHandler(logs);
    handler.handleChatModelStart({}, [[]], 'run-1', undefined, {
      invocation_params: { model: 'claude-haiku-5-5' },
    });
    handler.handleLLMEnd(
      {
        generations: [
          [
            {
              text: 'hi',
              message: {
                usage_metadata: {
                  input_tokens: 1110, // 100 normal + 1000 cache read + 10 write
                  output_tokens: 20,
                  input_token_details: { cache_read: 1000, cache_creation: 10 },
                },
              },
            },
          ],
        ],
      } as unknown as LLMResult,
      'run-1',
    );
    expect(logs.list()[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 1000,
      cacheWriteTokens: 10,
    });
    logs.onModuleDestroy();
  });
});
