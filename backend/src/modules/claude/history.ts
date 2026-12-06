export interface Msg {
  role: 'user' | 'assistant';
  content: string;
}

/** Rough token estimate (~4 chars/token). Exact counts come from count_tokens. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateMessages(messages: Msg[]): number {
  return messages.reduce((n, m) => n + estimateTokens(m.content) + 4, 0);
}

/**
 * Drop the oldest messages until the estimate fits the budget. Always keeps the
 * latest message and makes sure the history still starts with a user turn.
 */
export function trimHistory(
  messages: Msg[],
  budgetTokens: number,
): { messages: Msg[]; dropped: number } {
  let start = 0;
  while (
    start < messages.length - 1 &&
    estimateMessages(messages.slice(start)) > budgetTokens
  ) {
    start++;
  }
  while (start < messages.length - 1 && messages[start].role !== 'user') {
    start++;
  }
  return { messages: messages.slice(start), dropped: start };
}
