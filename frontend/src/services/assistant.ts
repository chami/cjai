import { api } from '@/services/api';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** viewer: read data only. admin: can also send reminders. */
export type Role = 'viewer' | 'admin';

/** One tool Claude asked for, and what the server sent back. */
export interface ToolCallView {
  name: string;
  input: unknown;
  output: string;
  isError: boolean;
  durationMs: number;
  /** Times the tool ran: more than 1 after retries, 0 if the input was rejected. */
  attempts: number;
  /** Which Claude call (1, 2, …) asked for it. */
  turn: number;
}

export type ActionStatus = 'pending' | 'running' | 'done' | 'failed' | 'rejected';

/** A write Claude prepared. Nothing happens until someone approves it. */
export interface ActionView {
  id: string;
  tool: string;
  /** What approving will do. */
  summary: string;
  status: ActionStatus;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: Role;
  result?: unknown;
  error?: string;
}

export interface AssistantReply {
  reply: string;
  toolCalls: ToolCallView[];
  /** Actions waiting for the user to approve or reject. */
  pendingActions: ActionView[];
  /** Claude calls made for this message. */
  turns: number;
  stopReason: string;
}

/** The server limits: 20 messages, 4000 characters each. */
export const MAX_HISTORY = 20;
export const MAX_MESSAGE_CHARS = 4000;

/**
 * clientId and role stand in for the signed-in user until there is a login;
 * the server, not Claude, decides what the role may do.
 */
const headers = (clientId: string, role: Role) => ({
  headers: { 'x-client-id': clientId, 'x-role': role },
});

/**
 * The API keeps no memory, so every request carries the conversation so far
 * (text only), ending with the new question.
 */
export const chatWithAssistant = (messages: ChatMessage[], clientId: string, role: Role) =>
  api
    .post<AssistantReply>('/assistant/chat', { messages }, headers(clientId, role))
    .then((r) => r.data);

/** Runs the action, once. Approving again returns the same result. */
export const approveAction = (id: string, clientId: string, role: Role) =>
  api
    .post<ActionView>(`/assistant/actions/${id}/approve`, {}, headers(clientId, role))
    .then((r) => r.data);

/** Marks the action rejected; nothing is done. */
export const rejectAction = (id: string, clientId: string, role: Role) =>
  api
    .post<ActionView>(`/assistant/actions/${id}/reject`, {}, headers(clientId, role))
    .then((r) => r.data);

/** What the chat page needs from a backend: chat, approve, reject. */
export interface AssistantApi {
  chat: (messages: ChatMessage[], clientId: string, role: Role) => Promise<AssistantReply>;
  /**
   * Returns the decided action; a backend that resumes a paused run (step 3)
   * also returns Claude's follow-up.
   */
  approve: (id: string, clientId: string, role: Role) => Promise<ActionView | DecisionReply>;
  reject: (id: string, clientId: string, role: Role) => Promise<ActionView | DecisionReply>;
}

/**
 * The same assistant built with LangChain: its own endpoints under
 * /langchain-assistant, with the same request and reply shapes.
 */
export const langchainAssistantApi = assistantApiAt('/langchain-assistant');

/** The same assistant run by LangGraph: endpoints under /langgraph-assistant. */
export const langgraphAssistantApi = assistantApiAt('/langgraph-assistant');

/** The LangGraph agent's graph, as Mermaid text. */
export const getLangGraphDiagram = () =>
  api.get<{ mermaid: string }>('/langgraph-assistant/graph').then((r) => r.data.mermaid);

/** chat, approve and reject for a backend whose endpoints live under `base`. */
function assistantApiAt(base: string): AssistantApi {
  return {
    chat: (messages, clientId, role) =>
      api
        .post<AssistantReply>(`${base}/chat`, { messages }, headers(clientId, role))
        .then((r) => r.data),
    approve: (id, clientId, role) =>
      api
        .post<ActionView>(`${base}/actions/${id}/approve`, {}, headers(clientId, role))
        .then((r) => r.data),
    reject: (id, clientId, role) =>
      api
        .post<ActionView>(`${base}/actions/${id}/reject`, {}, headers(clientId, role))
        .then((r) => r.data),
  };
}

/** The assistant with memory: the server keeps the conversation. */
export interface MemoryReply extends AssistantReply {
  /** Send it back to continue the same conversation. */
  threadId: string;
}

/** A saved conversation, as the server returns it. */
export interface MemoryThread {
  threadId: string;
  title: string;
  entries: {
    question: string;
    reply: string;
    toolCalls: ToolCallView[];
    pendingActions: ActionView[];
  }[];
}

/** Sends one message; the server adds it to the thread (or starts one). */
export const memoryChat = (
  message: string,
  threadId: string | undefined,
  clientId: string,
  role: Role,
) =>
  api
    .post<MemoryReply>('/langgraph-memory/chat', { message, threadId }, headers(clientId, role))
    .then((r) => r.data);

export const getMemoryThread = (threadId: string, clientId: string, role: Role) =>
  api
    .get<MemoryThread>(`/langgraph-memory/threads/${threadId}`, headers(clientId, role))
    .then((r) => r.data);

/** Approve and reject for the memory assistant (chat is `memoryChat`). */
export const memoryAssistantApi = assistantApiAt('/langgraph-memory');

/** Step 3: deciding resumes the paused run; Claude may answer straight away. */
export interface DecisionReply {
  action: ActionView;
  followUp?: AssistantReply;
}

/** Step 3: a reply that may stop at an action waiting for a decision. */
export interface ApprovalReply extends MemoryReply {
  waitingFor: string | null;
}

export const approvalChat = (
  message: string,
  threadId: string | undefined,
  clientId: string,
  role: Role,
) =>
  api
    .post<ApprovalReply>('/langgraph-approval/chat', { message, threadId }, headers(clientId, role))
    .then((r) => r.data);

export const getApprovalThread = (threadId: string, clientId: string, role: Role) =>
  api
    .get<MemoryThread & { waitingFor: string | null }>(
      `/langgraph-approval/threads/${threadId}`,
      headers(clientId, role),
    )
    .then((r) => r.data);

/** Approve or reject the action a paused run is waiting for; the run resumes. */
export const decideInThread = (
  threadId: string,
  actionId: string,
  decision: 'approve' | 'reject',
  clientId: string,
  role: Role,
) =>
  api
    .post<DecisionReply>(
      `/langgraph-approval/threads/${threadId}/actions/${actionId}/${decision}`,
      {},
      headers(clientId, role),
    )
    .then((r) => r.data);

/** A question on the page, and its reply once it has one. */
export interface ChatEntry {
  question: string;
  reply?: { reply: string; pendingActions?: ActionView[] };
}

/** One line for Claude about what the user decided, so follow-ups make sense. */
function outcomeNote(a: ActionView): string | null {
  if (a.status === 'pending') return `(Action ${a.id} is still waiting for approval.)`;
  if (a.status === 'rejected') return `(The user rejected action ${a.id}; nothing was done.)`;
  if (a.status === 'done')
    return `(The user approved action ${a.id}. Result: ${JSON.stringify(a.result)})`;
  if (a.status === 'failed') return `(Action ${a.id} was approved but failed: ${a.error})`;
  return null;
}

/**
 * The text-only conversation the server needs: every answered question and
 * its reply (with what became of any actions), then the new question.
 * Failed questions are left out, and it is trimmed to the server's limits.
 */
export function buildHistory(entries: ChatEntry[], question: string): ChatMessage[] {
  const turns: ChatMessage[] = entries.flatMap((e) => {
    if (!e.reply) return [];
    const notes = (e.reply.pendingActions ?? []).map(outcomeNote).filter(Boolean);
    const answer = [e.reply.reply || '(no answer)', ...notes].join('\n\n');
    return [
      { role: 'user' as const, content: e.question },
      { role: 'assistant' as const, content: answer },
    ];
  });
  turns.push({ role: 'user', content: question });
  const recent = turns
    .slice(-MAX_HISTORY)
    .map((m) => ({ ...m, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
  // The conversation must start with a user message.
  return recent[0]?.role === 'assistant' ? recent.slice(1) : recent;
}
