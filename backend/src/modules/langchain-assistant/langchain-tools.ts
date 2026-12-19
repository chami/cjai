/**
 * Module 5 with LangChain: the same five tools, as LangChain tools.
 *
 * LangChain's tool() takes a name, a description and an input schema (Zod
 * or plain JSON Schema; the existing JSON Schemas are reused as they are),
 * plus a function to run. The model gets the tools with model.bindTools(),
 * and a tool call is run with tool.invoke(toolCall), which returns a
 * ToolMessage for the model.
 *
 * The function itself hands the call to the existing ToolRegistry, so the
 * LangChain version keeps every safety layer of the hand-written one:
 * roles, full input validation, time limits, retries, and approval for
 * writes. LangChain decides how calls flow; our code decides what is allowed.
 */
import { ToolMessage } from '@langchain/core/messages';
import type { ToolCall } from '@langchain/core/messages/tool';
import {
  DynamicStructuredTool,
  tool,
  ToolInputParsingException,
} from '@langchain/core/tools';
import type { ToolCallRecord, ToolRegistry } from '../assistant/tool-registry';
import type { ToolContext } from '../assistant/tools';

/** The LangChain tools this caller may use (the role decides which). */
export function langChainTools(
  registry: ToolRegistry,
  ctx: ToolContext,
): DynamicStructuredTool[] {
  return registry.names(ctx.role).map((name) => {
    const def = registry.get(name)!.definition;
    return tool(
      async (input: unknown, config) => {
        const record = await registry.execute(
          { id: config.toolCall?.id ?? `call_${name}`, name, input },
          ctx,
        );
        // content goes to the model; the artifact (the whole record) stays
        // with us, for the reply, the page and the logs.
        return [record.output, record];
      },
      {
        name,
        description: def.description,
        // The full schema, ranges and lengths included: LangChain checks the
        // input against it before calling the function.
        schema: def.input_schema as unknown as Record<string, unknown>,
        responseFormat: 'content_and_artifact',
      },
    ) as DynamicStructuredTool;
  });
}

/**
 * Runs one tool call from the model and returns the ToolMessage to send
 * back, plus our record of what happened. Never throws.
 */
export async function runToolCall(
  call: ToolCall,
  tools: Map<string, DynamicStructuredTool>,
  registry: ToolRegistry,
  ctx: ToolContext,
): Promise<{ message: ToolMessage; record: ToolCallRecord }> {
  const id = call.id ?? `call_${call.name}`;
  const lcTool = tools.get(call.name);
  if (lcTool) {
    try {
      const message = (await lcTool.invoke({ ...call, id })) as ToolMessage;
      const record = message.artifact as ToolCallRecord;
      if (record.isError) message.status = 'error';
      return { message, record };
    } catch (e) {
      // LangChain rejected the input against the schema before running the
      // function. Fall through to the registry, which reports every problem
      // in words the model can act on.
      if (!(e instanceof ToolInputParsingException)) throw e;
    }
  }
  // Unknown tool, a tool this role may not use, or invalid input: the
  // registry turns each into a clear error result without running anything.
  const record = await registry.execute(
    { id, name: call.name, input: call.args },
    ctx,
  );
  return {
    message: new ToolMessage({
      content: record.output,
      tool_call_id: id,
      name: call.name,
      status: record.isError ? 'error' : 'success',
      artifact: record,
    }),
    record,
  };
}
