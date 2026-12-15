import Anthropic from '@anthropic-ai/sdk';
import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmLogStore } from '../llm-log/llm-log.store';
import { AssessmentDbSource } from './assessment-db.source';
import { SqlAnswer, SqlClient } from './dto/sql.dto';
import { SQL_TOOLS, SYSTEM_PROMPT } from './prompt';
import { runQuery, scopeToClient } from './scoped-db';
import { checkClientFilter, checkSql } from './sql-guard';

/** Claude calls per question: the first try plus up to two fixes. */
export const MAX_ATTEMPTS = 3;
export const MAX_ROWS = 100;

/**
 * Natural language to SQL over the assessment tables:
 * question → Claude writes SQL filtered by :clientKey → check → run with the
 * client id bound, on a read-only connection locked to the client → rows. If the SQL is rejected or fails, the error goes back
 * to Claude to fix (up to MAX_ATTEMPTS calls).
 */
@Injectable()
export class SqlService {
  private readonly logger = new Logger(SqlService.name);
  private readonly model: string;

  constructor(
    private readonly client: Anthropic,
    private readonly source: AssessmentDbSource,
    config: ConfigService,
    @Optional() private readonly logs?: LlmLogStore,
  ) {
    this.model =
      config.get<string>('SQL_MODEL') ??
      config.get<string>('ANTHROPIC_MODEL') ??
      'claude-opus-5-5';
  }

  /** Organisations a user can ask as (stands in for login for now). */
  clients(): SqlClient[] {
    return this.source
      .get()
      .prepare('SELECT id, name FROM clients ORDER BY name')
      .all() as unknown as SqlClient[];
  }

  async ask(question: string, clientId: string): Promise<SqlAnswer> {
    const known = this.source
      .get()
      .prepare('SELECT 1 FROM clients WHERE id = ?')
      .get(clientId);
    if (!known) throw new NotFoundException(`Unknown client "${clientId}"`);

    // A fresh connection per question, locked to this client.
    const db = this.source.open();
    scopeToClient(db, clientId);
    const answer: SqlAnswer = {
      question,
      clientId,
      status: 'failed',
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      attempts: 0,
    };
    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: question },
    ];

    try {
      while (answer.attempts < MAX_ATTEMPTS) {
        answer.attempts++;
        const res = await this.callClaude(messages);
        const call = res.content.find(
          (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
        );
        if (!call) {
          // Replied in prose instead of calling a tool: ask again.
          answer.reason = 'Claude did not return a query.';
          messages.push(
            { role: 'assistant', content: res.content },
            {
              role: 'user',
              content: 'Answer by calling submit_query or cannot_answer.',
            },
          );
          continue;
        }

        if (call.name === 'cannot_answer') {
          const input = call.input as { reason?: string };
          return {
            ...answer,
            status: 'cannot_answer',
            reason: input.reason ?? 'This data cannot answer the question.',
          };
        }

        const input = call.input as { sql?: string; explanation?: string };
        answer.sql = input.sql ?? '';
        answer.explanation = input.explanation;
        try {
          const submitted = answer.sql;
          const run = async () => {
            const sql = checkSql(submitted);
            checkClientFilter(sql);
            return { sql, ...runQuery(db, sql, clientId, MAX_ROWS) };
          };
          // Logged as a tool call: the SQL in, the rows (or the error) out.
          const { sql, ...result } = this.logs
            ? await this.logs.track(
                {
                  kind: 'tool',
                  model: 'submit_query',
                  messages: [
                    { role: 'client', content: clientId },
                    { role: 'sql', content: submitted },
                  ],
                },
                run,
                (r) => ({
                  response:
                    `${r.rows.length} row(s)${r.truncated ? ' (truncated)' : ''}\n` +
                    JSON.stringify(r.rows.slice(0, 20), null, 2),
                }),
              )
            : await run();
          this.logger.debug(
            `answered in ${answer.attempts} attempt(s): ${result.rows.length} rows`,
          );
          return {
            ...answer,
            sql,
            status: 'answered',
            reason: undefined,
            ...result,
            rowCount: result.rows.length,
          };
        } catch (e) {
          // Show Claude what went wrong so it can write a corrected query.
          answer.reason = e instanceof Error ? e.message : String(e);
          this.logger.debug(`attempt ${answer.attempts}: ${answer.reason}`);
          messages.push(
            { role: 'assistant', content: res.content },
            {
              role: 'user',
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: call.id,
                  is_error: true,
                  content: `The query failed: ${answer.reason}\nFix it and call submit_query again.`,
                },
              ],
            },
          );
        }
      }
      return answer;
    } finally {
      db.close();
    }
  }

  private async callClaude(messages: Anthropic.MessageParam[]) {
    try {
      return await this.client.messages.create({
        model: this.model,
        max_tokens: 1024,
        // The prompt is the same for every question, so cache it.
        system: [
          {
            type: 'text',
            text: SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' },
          },
        ],
        tools: SQL_TOOLS,
        // Forced tool choice is not supported by every model; the prompt
        // asks for a tool call and ask() nudges if the reply is prose.
        tool_choice: { type: 'auto' },
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        throw new ServiceUnavailableException('Claude is not configured');
      }
      if (err instanceof Anthropic.APIError) {
        this.logger.error(`Anthropic API error ${err.status}: ${err.message}`);
        throw new BadGatewayException('Claude request failed');
      }
      this.logger.error(err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException('Claude is not configured');
    }
  }
}
