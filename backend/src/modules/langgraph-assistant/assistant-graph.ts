/**
 * Module 6, step 1: the Assistant as a LangGraph graph.
 *
 * The LangChain Assistant runs a hand-written loop. Here the same loop is a
 * graph that LangGraph runs:
 *
 *     START → agent ──(tool calls?)──yes──► tools
 *               ▲                            │
 *               └────────────────────────────┘
 *               │ no tool calls (or too many turns)
 *               ▼
 *              END
 *
 * - State: one object every node reads and updates (messages, tool records,
 *   turns). Each field has a reducer saying how updates are combined.
 * - Nodes: functions that take the state and return an update.
 *     agent: asks the model; returns its AIMessage.
 *     tools: runs the AIMessage's tool calls; returns the ToolMessages.
 * - Edges: which node runs next. A conditional edge decides from the state.
 *
 * The tools and their safety layers (roles, validation, time limits,
 * approval for writes) are the same as in the other two Assistants.
 */
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import type { DynamicStructuredTool } from '@langchain/core/tools';
import {
  Annotation,
  END,
  MessagesAnnotation,
  START,
  StateGraph,
} from '@langchain/langgraph';
import type { ToolCallRecord, ToolRegistry } from '../assistant/tool-registry';
import type { ToolContext } from '../assistant/tools';
import type { ToolCallingModel } from '../langchain-assistant/langchain-assistant.service';
import { runToolCall } from '../langchain-assistant/langchain-tools';

/** Model calls per user message, as in the other Assistants. */
export const MAX_TURNS = 8;

/**
 * The graph's state. MessagesAnnotation brings `messages`, whose reducer
 * appends new messages to the list. The other two fields are ours.
 */
export const AssistantState = Annotation.Root({
  ...MessagesAnnotation.spec,
  /** Every tool call this run, with its result. New records are appended. */
  records: Annotation<(ToolCallRecord & { turn: number })[]>({
    reducer: (current, update) => current.concat(update),
    default: () => [],
  }),
  /** Model calls so far. Each update replaces the value. */
  turns: Annotation<number>({
    reducer: (_current, update) => update,
    default: () => 0,
  }),
});

export type AssistantStateType = typeof AssistantState.State;

export interface GraphDeps {
  /** The model with the tools bound. */
  model: ToolCallingModel;
  /** The LangChain tools, by name. */
  tools: Map<string, DynamicStructuredTool>;
  registry: ToolRegistry;
  ctx: ToolContext;
  /** Called for each tool call as it finishes (for logging). */
  onToolCall?: (record: ToolCallRecord) => void;
}

/** Builds and compiles the graph for one request (the tools depend on the caller). */
export function buildAssistantGraph(deps: GraphDeps) {
  /** Node: ask the model, given everything so far. */
  const agent = async (state: AssistantStateType) => {
    const ai = await deps.model.invoke(state.messages);
    return { messages: [ai], turns: state.turns + 1 };
  };

  /** Node: run the tool calls of the last AIMessage, at the same time. */
  const tools = async (state: AssistantStateType) => {
    const last = state.messages.at(-1) as AIMessage;
    const results = await Promise.all(
      (last.tool_calls ?? []).map((call) =>
        runToolCall(call, deps.tools, deps.registry, deps.ctx),
      ),
    );
    for (const r of results) deps.onToolCall?.(r.record);
    return {
      messages: results.map((r) => r.message),
      records: results.map((r) => ({ ...r.record, turn: state.turns })),
    };
  };

  /** Conditional edge: more tools, or finished? */
  const next = (state: AssistantStateType) => {
    const last = state.messages.at(-1) as AIMessage;
    if (!last.tool_calls?.length) return END; // an answer
    if (state.turns >= MAX_TURNS) return END; // safety limit
    return 'tools';
  };

  return new StateGraph(AssistantState)
    .addNode('agent', agent)
    .addNode('tools', tools)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', next, ['tools', END])
    .addEdge('tools', 'agent')
    .compile();
}

/** The last AIMessage in a run's messages. */
export function lastAiMessage(messages: BaseMessage[]): AIMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i] instanceof AIMessage) return messages[i] as AIMessage;
  return undefined;
}
