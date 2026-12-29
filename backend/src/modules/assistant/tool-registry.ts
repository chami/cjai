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
 * execute() checks Claude's input against the tool's schema first, and only
 * runs the tool if it is valid, so every run() can trust its input.
 *
 * Then it runs the tool with a time limit. A read tool that fails for a
 * temporary reason (rate limit, a service that is briefly down) is tried
 * again after a short, growing wait. A write tool is never retried
 * automatically: the first try may have worked before it failed, and a
 * retry would do it twice.
 *
 * execute() never throws. A failed tool is still an answer for Claude
 * (is_error: true), so it can fix its call or tell the user.
 *
 * Roles: each tool lists the roles that may use it. definitions(ctx) shows
 * Claude only those tools, and execute() refuses any other, so a user cannot
 * talk Claude into using a tool their role does not allow.
 *
 * Write tools are never done here. execute() only runs their prepare() and
 * stores the plan as a pending action (ActionSink); Claude is told it is
 * waiting for approval. A person approves it later (AssistantService.approve),
 * and only then does commit() run.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { HttpException } from '@nestjs/common';
import type { ActionSink, ActionView } from './assistant.store';
import { toApiSchema, validate } from './json-schema';
import { AssistantTool, Role, ToolContext, ToolInputError } from './tools';

/** What happened for one tool_use block. */
export interface ToolCallRecord {
  toolUseId: string;
  name: string;
  input: unknown;
  /** The text Claude gets back. */
  output: string;
  isError: boolean;
  /** Including retries and the waits between them. */
  durationMs: number;
  /** How many times run() was called: 0 if the input was rejected. */
  attempts: number;
  /** For a write tool: the action now waiting for approval. */
  pendingAction?: ActionView;
}

/** Longer results are cut: every character costs tokens. */
export const MAX_RESULT_CHARS = 8_000;
/** For tools that do not set their own time limit. */
export const DEFAULT_TOOL_TIMEOUT_MS = 15_000;

/** A tool did not finish in time. */
export class ToolTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`took longer than ${timeoutMs / 1000} s and was stopped`);
  }
}

/**
 * Worth trying again: the same call may well work a moment later.
 * 429 = rate limited; 500/502/504 = a service (Claude, the embedding model)
 * failed or timed out; network errors = the connection dropped.
 * Not 503 here: this app uses it for "not configured", which a retry will
 * not fix. Not a ToolTimeoutError: a slow query will be slow again.
 */
export function isTemporary(e: unknown): boolean {
  const status =
    e instanceof HttpException
      ? e.getStatus()
      : (e as { status?: unknown } | null)?.status;
  if (status === 429 || status === 500 || status === 502 || status === 504)
    return true;
  const code = (e as { code?: unknown } | null)?.code;
  return (
    code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'ECONNREFUSED'
  );
}

/**
 * Resolves or rejects like `work`, or rejects with ToolTimeoutError after ms.
 * It stops waiting; it cannot stop the work itself (JavaScript has no way to
 * kill a promise). Tools that must really stop, like query_data's SQL, do it
 * themselves (the query runs in a child process that is killed).
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ToolTimeoutError(ms)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ToolRegistry {
  private readonly tools = new Map<string, AssistantTool>();

  /**
   * @param actions where write tools' plans wait for approval. Without it,
   *   write tools cannot be used.
   * @param retryDelayMs wait before the first retry; it doubles each time
   *   (300 ms, 600 ms, …). Tests pass 0.
   * @param hideErrorDetails for callers outside the app (the MCP server):
   *   an unexpected error's message (SQL, paths, URLs) is not put in the
   *   result; onUnexpectedError gets it instead, for the server's own log.
   */
  constructor(
    private readonly opts: {
      actions?: ActionSink;
      retryDelayMs?: number;
      hideErrorDetails?: boolean;
      onUnexpectedError?: (error: unknown, tool: string) => void;
    } = {},
  ) {}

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

  get(name: string): AssistantTool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  /** Every tool's name, or only those this role may use. */
  names(role?: Role): string[] {
    return [...this.tools.values()]
      .filter((t) => !role || t.roles.includes(role))
      .map((t) => t.definition.name);
  }

  /**
   * The tool definitions for the Claude request, always in the same order
   * (registration order), so the prompt prefix stays cacheable.
   *
   * strict: true makes the API guarantee the input's shape (types, required
   * fields, enum values, no extra fields). Strict mode does not accept range
   * and length rules, so Claude gets a copy without them; execute() still
   * enforces them.
   */
  definitions(ctx: Pick<ToolContext, 'role'>): Anthropic.Tool[] {
    // Claude is only shown what this user may use, so it will not offer the
    // rest. Hiding is for a better answer; execute() does the enforcing.
    return [...this.tools.values()]
      .filter((t) => t.roles.includes(ctx.role))
      .map(({ definition: d }) => ({
        name: d.name,
        description: d.description,
        input_schema: toApiSchema(
          d.input_schema,
        ) as unknown as Anthropic.Tool.InputSchema,
        strict: true,
      }));
  }

  /** Runs one tool call from Claude. Never throws. */
  async execute(
    call: { id: string; name: string; input: unknown },
    ctx: ToolContext,
  ): Promise<ToolCallRecord> {
    const started = Date.now();
    let attempts = 0;
    const record = (output: string, isError: boolean): ToolCallRecord => ({
      toolUseId: call.id,
      name: call.name,
      input: call.input,
      output,
      isError,
      durationMs: Date.now() - started,
      attempts,
    });

    const tool = this.tools.get(call.name);
    if (!tool)
      return record(
        `Error: unknown tool "${call.name}". Available tools: ${this.names(ctx.role).join(', ')}.`,
        true,
      );

    // Authorization: checked again here, whatever Claude was shown or told.
    if (!tool.roles.includes(ctx.role))
      return record(
        `Error: ${call.name} is not allowed for the ${ctx.role} role. Nothing was run. Tell the user their role cannot do this.`,
        true,
      );

    // Never trust a model's arguments: check them before anything runs.
    // All problems are listed at once, so Claude can fix them in one retry.
    const input = call.input ?? {};
    const problems = validate(tool.definition.input_schema, input);
    if (problems.length)
      return record(
        `Error: invalid input for ${call.name}. ${problems.join('; ')}. Nothing was run; fix the input and call it again.`,
        true,
      );

    const timeoutMs = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;

    // A write is only prepared here: checked and planned, nothing changed.
    // The plan waits for a person to approve it. Never retried.
    if (tool.effect === 'write') {
      attempts = 1;
      const actions = this.opts.actions;
      if (!actions)
        return record(
          `Error: ${call.name} cannot be used here (no approval store). Tell the user it is unavailable.`,
          true,
        );
      try {
        const { summary, plan } = await withTimeout(
          tool.prepare(input, ctx),
          timeoutMs,
        );
        const action = actions.create({
          clientId: ctx.clientId,
          tool: call.name,
          input,
          summary,
          plan,
          requestedBy: ctx.role,
        });
        return {
          ...record(
            JSON.stringify({
              status: 'awaiting_approval',
              action_id: action.id,
              summary,
              note: 'Nothing has been done yet. The user must approve or reject this in the app. Tell them what is waiting for their approval; do not say it was done.',
            }),
            false,
          ),
          pendingAction: action,
        };
      } catch (e) {
        return record(this.errorText(e, tool, attempts), true);
      }
    }

    // Reads: retried after a temporary failure.
    const maxAttempts = 1 + (tool.retries ?? 0);
    for (;;) {
      attempts++;
      try {
        const result = await withTimeout(tool.run(input, ctx), timeoutMs);
        return record(toResultText(result), false);
      } catch (e) {
        if (attempts < maxAttempts && isTemporary(e)) {
          await sleep((this.opts.retryDelayMs ?? 300) * 2 ** (attempts - 1));
          continue;
        }
        return record(this.errorText(e, tool, attempts), true);
      }
    }
  }

  /** What Claude is told when a tool fails for good. */
  private errorText(e: unknown, tool: AssistantTool, attempts: number) {
    const message = e instanceof Error ? e.message : String(e);
    // Written for Claude by the tool: pass it on as it is.
    if (e instanceof ToolInputError) return `Error: ${message}`;
    const tries = attempts > 1 ? ` after ${attempts} tries` : '';
    if (e instanceof ToolTimeoutError)
      return tool.effect === 'write'
        ? `Error: ${tool.definition.name} ${message} while preparing. Nothing was done. Tell the user it is slow right now.`
        : `Error: ${tool.definition.name} ${message}${tries}. Try a narrower request (fewer rows, a more specific question), or tell the user it is slow right now.`;
    // A bug or an outage: say so, so Claude does not keep trying.
    this.opts.onUnexpectedError?.(e, tool.definition.name);
    const detail = this.opts.hideErrorDetails ? '' : ` (${message})`;
    return `Error: the tool failed${tries}${detail}. Do not retry the same call; tell the user it is unavailable.`;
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
