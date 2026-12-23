import { HumanMessage, SystemMessage } from '@langchain/core/messages';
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

  it('logs tools, a cached system prompt and a tool-only reply', () => {
    const logs = new LlmLogStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    const handler = new LangChainLogHandler(logs);
    const tools = [
      { name: 'list_participants', input_schema: { type: 'object' } },
    ];
    handler.handleChatModelStart(
      {},
      [
        [
          new SystemMessage({
            content: [
              {
                type: 'text',
                text: 'You are the assistant.',
                cache_control: { type: 'ephemeral' },
              },
            ],
          }),
          new HumanMessage('Who is Rowan?'),
        ],
      ],
      'run-2',
      undefined,
      { invocation_params: { model: 'claude-sonnet-5-5', tools } },
    );
    handler.handleLLMEnd(
      {
        generations: [
          [
            {
              text: '',
              message: {
                content: '',
                tool_calls: [
                  { name: 'list_participants', args: { name: 'Rowan' } },
                ],
              },
            },
          ],
        ],
      } as unknown as LLMResult,
      'run-2',
    );
    const [log] = logs.list();
    expect(log.system).toBe('You are the assistant.');
    expect(log.tools).toEqual(tools);
    expect(log.response).toBe(
      '[tool_use list_participants] {\n  "name": "Rowan"\n}',
    );
  });

  it('records the LangGraph node from the run metadata', () => {
    const logs = new LlmLogStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    const handler = new LangChainLogHandler(logs);
    handler.handleChatModelStart(
      {},
      [[new HumanMessage('hi')]],
      'run-3',
      undefined,
      { invocation_params: { model: 'claude-haiku-5-5' } },
      [],
      {
        langgraph_node: 'agent',
        langgraph_checkpoint_ns: 'executor:1a2b|agent:3c4d',
      },
    );
    handler.handleLLMEnd(
      { generations: [[{ text: 'ok' }]] } as unknown as LLMResult,
      'run-3',
    );
    expect(logs.list()[0].node).toBe('executor › agent');
  });
});
