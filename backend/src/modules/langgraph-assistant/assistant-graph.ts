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
import type { BaseCheckpointSaver } from '@langchain/langgraph';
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
  /**
   * Every tool call, with its result. New records are appended; with memory
   * they build up over the whole conversation.
   */
  records: Annotation<(ToolCallRecord & { turn: number })[]>({
    reducer: (current, update) => current.concat(update),
    default: () => [],
  }),
  /**
   * Model calls so far in this run. Each update replaces the value; with
   * memory, every new message starts it again at 0.
   */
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
  /**
   * Step 2 (memory). A system prompt added in front of the messages on every
   * model call instead of being saved in the state, so a saved conversation
   * always gets today's date and the caller's current role.
   */
  system?: BaseMessage;
  /** Step 2. Send the model only the last N user turns (all are still saved). */
  maxContextTurns?: number;
  /** Step 2. Saves the state after every node, per thread. */
  checkpointer?: BaseCheckpointSaver;
}

/**
 * The messages from the Nth-last user message on. Cutting at a user message
 * never separates a tool call from its result, which the API would reject.
 */
export function lastTurns(
  messages: BaseMessage[],
  maxTurns?: number,
): BaseMessage[] {
  if (!maxTurns) return messages;
  const starts = messages.flatMap((m, i) =>
    m.getType() === 'human' ? [i] : [],
  );
  if (starts.length <= maxTurns) return messages;
  return messages.slice(starts[starts.length - maxTurns]);
}

/** Builds and compiles the graph for one request (the tools depend on the caller). */
export function buildAssistantGraph(deps: GraphDeps) {
  const { agent, tools, next } = assistantNodes(deps);
  return new StateGraph(AssistantState)
    .addNode('agent', agent)
    .addNode('tools', tools)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', next, ['tools', END])
    .addEdge('tools', 'agent')
    .compile({ checkpointer: deps.checkpointer });
}

/**
 * The agent and tools nodes and the edge after agent, shared by every graph
 * built on this one (step 3 adds an approval node).
 */
export function assistantNodes(deps: GraphDeps) {
  /** Node: ask the model, given everything so far. */
  const agent = async (state: AssistantStateType) => {
    const context = lastTurns(state.messages, deps.maxContextTurns);
    const ai = await deps.model.invoke(
      deps.system ? [deps.system, ...context] : context,
    );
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
    return 'tools' as const;
  };

  return { agent, tools, next };
}

/** The last AIMessage in a run's messages. */
export function lastAiMessage(messages: BaseMessage[]): AIMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i] instanceof AIMessage) return messages[i] as AIMessage;
  return undefined;
}
