import { api } from '@/services/api';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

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

export interface AssistantReply {
  reply: string;
  toolCalls: ToolCallView[];
  /** Claude calls made for this message. */
  turns: number;
  stopReason: string;
}

/** The server limits: 20 messages, 4000 characters each. */
export const MAX_HISTORY = 20;
export const MAX_MESSAGE_CHARS = 4000;

/**
 * The API keeps no memory, so every request carries the conversation so far
 * (text only), ending with the new question. clientId stands in for the
 * signed-in user's organisation until there is a login.
 */
/** viewer: read data only. admin: can also send reminders. */
export type Role = 'viewer' | 'admin';

/**
 * The API keeps no memory, so every request carries the conversation so far.
 * clientId and role stand in for the signed-in user until there is a login;
 * the server, not Claude, decides what the role may do.
 */
export const chatWithAssistant = (messages: ChatMessage[], clientId: string, role: Role) =>
  api
    .post<AssistantReply>(
      '/assistant/chat',
      { messages },
      { headers: { 'x-client-id': clientId, 'x-role': role } },
    )
    .then((r) => r.data);

/** A question on the page, and its reply once it has one. */
export interface ChatEntry {
  question: string;
  reply?: { reply: string };
}

/**
 * The text-only conversation the server needs: every answered question and
 * its reply, then the new question. Failed questions are left out, and it is
 * trimmed to the server's limits.
 */
export function buildHistory(entries: ChatEntry[], question: string): ChatMessage[] {
  const turns: ChatMessage[] = entries.flatMap((e) =>
    e.reply
      ? [
          { role: 'user' as const, content: e.question },
          { role: 'assistant' as const, content: e.reply.reply || '(no answer)' },
        ]
      : [],
  );
  turns.push({ role: 'user', content: question });
  const recent = turns
    .slice(-MAX_HISTORY)
    .map((m) => ({ ...m, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
  // The conversation must start with a user message.
  return recent[0]?.role === 'assistant' ? recent.slice(1) : recent;
}
