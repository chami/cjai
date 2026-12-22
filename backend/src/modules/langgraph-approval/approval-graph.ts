/**
 * Module 6, step 3: approval inside the graph.
 *
 *     START → agent ──tool calls──► tools ──a write was prepared──► approval
 *               ▲  └──no calls──► END   │                             │
 *               │                       └──reads only──► agent        │
 *               └─────────────────────────────────────────────────────┘
 *
 * The approval node calls LangGraph's interrupt() once per prepared action.
 * interrupt() saves the state and stops the run; the request ends with the
 * action waiting. A later request resumes the same run with the person's
 * decision (Command({ resume: 'approve' | 'reject' })), interrupt() returns
 * it, the action is done or dropped, and Claude is told the real outcome.
 *
 * On every resume LangGraph runs the approval node again from the top, and
 * the decisions already given are returned by the earlier interrupt() calls
 * at once. So deciding must be safe to repeat: it is, because approving or
 * rejecting the same action again returns the first result (Module 5).
 */
import { ToolMessage } from '@langchain/core/messages';
import {
  END,
  interrupt,
  START,
  StateGraph,
  type StateSnapshot,
} from '@langchain/langgraph';
import type { ActionView } from '../assistant/assistant.store';
import type { ToolCallRecord } from '../assistant/tool-registry';
import type { ToolContext } from '../assistant/tools';
import {
  assistantNodes,
  AssistantState,
  type AssistantStateType,
  type GraphDeps,
} from '../langgraph-assistant/assistant-graph';

export type Decision = 'approve' | 'reject';

/** What the run waits on: one prepared action. Saved with the interrupt. */
export interface ApprovalRequest {
  action: ActionView;
}

/** Carries out a decision; must be safe to repeat for the same action. */
export interface Approver {
  decide(
    action: ActionView,
    decision: Decision,
    ctx: ToolContext,
  ): Promise<ActionView>;
}

/** The actions prepared by the latest tools step that still need a decision. */
function preparedThisTurn(state: AssistantStateType): ActionView[] {
  return state.records
    .filter((r) => r.turn === state.turns && r.pendingAction)
    .map((r) => r.pendingAction!);
}

/** The tool result Claude sees once the person has decided. */
export function outcomeText(a: ActionView): string {
  switch (a.status) {
    case 'done':
      return `The user approved this and it was done. Result: ${JSON.stringify(a.result)}`;
    case 'rejected':
      return 'The user rejected this action. Nothing was done.';
    case 'failed':
      return `The user approved this, but it failed: ${a.error}`;
    default:
      return `This action is ${a.status}.`;
  }
}

export function buildApprovalGraph(deps: GraphDeps & { approver: Approver }) {
  const { agent, tools, next } = assistantNodes(deps);

  /** After tools: wait for a person if a write was prepared, else back to Claude. */
  const afterTools = (state: AssistantStateType) =>
    preparedThisTurn(state).length ? 'approval' : 'agent';

  /** Node: pause for each prepared action, then act on the decisions. */
  const approval = async (state: AssistantStateType) => {
    const decided: ActionView[] = [];
    for (const action of preparedThisTurn(state)) {
      // First time: saves the state and stops the run here.
      // On resume: returns the decision given for this action.
      const decision = interrupt<ApprovalRequest, Decision>({ action });
      decided.push(await deps.approver.decide(action, decision, deps.ctx));
    }

    // Replace each "awaiting approval" tool result with the real outcome.
    // A message with the same id replaces the old one (messages reducer).
    const byId = new Map(decided.map((a) => [a.id, a]));
    const updated = state.messages.flatMap((m) => {
      if (!(m instanceof ToolMessage)) return [];
      const record = m.artifact as ToolCallRecord | undefined;
      const action = record?.pendingAction && byId.get(record.pendingAction.id);
      if (!action) return [];
      const output = outcomeText(action);
      return [
        new ToolMessage({
          id: m.id,
          tool_call_id: m.tool_call_id,
          name: m.name,
          content: output,
          status: action.status === 'failed' ? 'error' : 'success',
          artifact: { ...record, output, pendingAction: action },
        }),
      ];
    });
    return { messages: updated };
  };

  return new StateGraph(AssistantState)
    .addNode('agent', agent)
    .addNode('tools', tools)
    .addNode('approval', approval)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', next, ['tools', END])
    .addConditionalEdges('tools', afterTools, ['approval', 'agent'])
    .addEdge('approval', 'agent')
    .compile({ checkpointer: deps.checkpointer });
}

/** The actions a paused run is waiting on, in the order it asks for them. */
export function waitingFor(snapshot: StateSnapshot): ActionView[] {
  return snapshot.tasks.flatMap((t) =>
    (t.interrupts ?? []).map((i) => (i.value as ApprovalRequest).action),
  );
}
