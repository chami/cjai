import Anthropic from '@anthropic-ai/sdk';
import {
  BadGatewayException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { toolFuncs, tools } from './agent.tools';
import { AgentResponseDto, ToolCallDto } from './dto/agent.dto';

const MAX_TURNS = 10;
const SYSTEM =
  'You are a helpful assistant. Use the provided tools when they help; be concise.';

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  private readonly model: string;

  constructor(
    private readonly client: Anthropic,
    config: ConfigService,
    @Optional() private readonly logs?: LlmLogStore,
  ) {
    this.model = config.get<string>('ANTHROPIC_MODEL') ?? 'claude-opus-5-5';
  }

  /** Loops until the model stops requesting tools (or MAX_TURNS is hit). */
  async run(prompt: string): Promise<AgentResponseDto> {
    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: prompt },
    ];
    const toolCalls: ToolCallDto[] = [];

    try {
      for (let turn = 1; turn <= MAX_TURNS; turn++) {
        const res = await this.client.messages.create({
          model: this.model,
          max_tokens: 2048,
          system: SYSTEM,
          tools,
          messages,
        });
        messages.push({ role: 'assistant', content: res.content });

        if (res.stop_reason !== 'tool_use') {
          return {
            reply: res.content
              .flatMap((b) => (b.type === 'text' ? [b.text] : []))
              .join(''),
            toolCalls,
            turns: turn,
          };
        }

        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const block of res.content) {
          if (block.type !== 'tool_use') continue;
          let output: string;
          let isError = false;
          try {
            const fn = toolFuncs[block.name];
            if (!fn) throw new Error(`unknown tool ${block.name}`);
            const input = block.input as Record<string, unknown>;
            output = this.logs
              ? await this.logs.track(
                  {
                    kind: 'tool',
                    model: block.name,
                    messages: [{ role: 'input', content: input }],
                  },
                  async () => fn(input),
                  (out) => ({ response: out }),
                )
              : await fn(input);
          } catch (e) {
            output = `Error: ${(e as Error).message}`; // let the model see it
            isError = true;
          }
          toolCalls.push({
            name: block.name,
            input: block.input as Record<string, unknown>,
            output,
            isError,
          });
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: output,
            is_error: isError,
          });
        }
        messages.push({ role: 'user', content: results });
      }
      return {
        reply: '(stopped: max turns reached)',
        toolCalls,
        turns: MAX_TURNS,
      };
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        this.logger.error('Anthropic authentication failed');
        throw new ServiceUnavailableException('Claude is not configured');
      }
      if (err instanceof Anthropic.APIError) {
        this.logger.error(`Anthropic API error ${err.status}: ${err.message}`);
        throw new BadGatewayException('Claude request failed');
      }
      // Missing key surfaces as a plain Error from the SDK
      this.logger.error(err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException('Claude is not configured');
    }
  }
}
