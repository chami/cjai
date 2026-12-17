/**
 * Module 5, step 2: the tool registry.
 *
 * One place that knows every tool, by name. It does two jobs:
 *
 *   definitions()  → the list sent to Claude in `tools: [...]`
 *   execute(call)  → when Claude replies with a tool_use block, find the
 *                    tool by name, run it, and turn whatever happens into a
 *                    tool_result for Claude.
 *
 * execute() never throws. A failed tool is still an answer for Claude
 * (is_error: true), so it can fix its call or tell the user.
 *
 * Not here yet (later steps): checking the input against the schema, time
 * limits and retries, roles, approval for writes, and logging.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { AssistantTool, ToolContext, ToolInputError } from './tools';

/** What happened for one tool_use block. */
export interface ToolCallRecord {
  toolUseId: string;
  name: string;
  input: unknown;
  /** The text Claude gets back. */
  output: string;
  isError: boolean;
  durationMs: number;
}

/** Longer results are cut: every character costs tokens. */
export const MAX_RESULT_CHARS = 8_000;

export class ToolRegistry {
  private readonly tools = new Map<string, AssistantTool>();

  /** Adds tools. Two tools with one name would be ambiguous, so that throws. */
  register(...tools: AssistantTool[]): this {
    for (const tool of tools) {
      const name = tool.definition.name;
      if (this.tools.has(name))
        throw new Error(`Tool "${name}" is registered twice`);
      this.tools.set(name, tool);
    }
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  /**
   * The tool definitions for the Claude request, always in the same order
   * (registration order), so the prompt prefix stays cacheable.
   */
  definitions(): Anthropic.Tool[] {
    return [...this.tools.values()].map((t) => t.definition);
  }

  /** Runs one tool call from Claude. Never throws. */
  async execute(
    call: { id: string; name: string; input: unknown },
    ctx: ToolContext,
  ): Promise<ToolCallRecord> {
    const started = Date.now();
    const record = (output: string, isError: boolean): ToolCallRecord => ({
      toolUseId: call.id,
      name: call.name,
      input: call.input,
      output,
      isError,
      durationMs: Date.now() - started,
    });

    const tool = this.tools.get(call.name);
    if (!tool)
      return record(
        `Error: unknown tool "${call.name}". Available tools: ${this.names().join(', ')}.`,
        true,
      );

    try {
      const result = await tool.run(call.input ?? {}, ctx);
      return record(toResultText(result), false);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // A ToolInputError is written for Claude: pass it on as it is.
      // Anything else is a bug or an outage: say so, so Claude does not keep
      // retrying the same call.
      return record(
        e instanceof ToolInputError
          ? `Error: ${message}`
          : `Error: the tool failed (${message}). Do not retry the same call; tell the user it is unavailable.`,
        true,
      );
    }
  }
}

/** Results go back to Claude as text: strings as they are, the rest as JSON. */
export function toResultText(result: unknown): string {
  const text =
    typeof result === 'string' ? result : (JSON.stringify(result) ?? 'null');
  return text.length <= MAX_RESULT_CHARS
    ? text
    : `${text.slice(0, MAX_RESULT_CHARS)}… (cut at ${MAX_RESULT_CHARS} characters: ask for fewer rows)`;
}

/** The tool_result block Claude expects for a call, matched by tool_use_id. */
export function toToolResult(
  r: ToolCallRecord,
): Anthropic.ToolResultBlockParam {
  return {
    type: 'tool_result',
    tool_use_id: r.toolUseId,
    content: r.output,
    is_error: r.isError,
  };
}
