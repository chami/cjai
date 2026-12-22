import AssistantChat, { RestoredEntry } from '@/components/AssistantChat';
import {
  approvalChat,
  AssistantApi,
  decideInThread,
  getApprovalThread,
  Role,
} from '@/services/assistant';
import { isAxiosError } from 'axios';
import { useCallback, useMemo } from 'react';

/** The browser only remembers which thread is open, per organisation and role. */
const threadKey = (clientId: string, role: Role) =>
  `cjai.langgraph-approval-thread.${clientId}.${role}`;

/** Module 6 step 3: approval pauses the LangGraph run; deciding resumes it. */
export default function AssistantApproval() {
  const api: AssistantApi = useMemo(() => {
    const decide =
      (decision: 'approve' | 'reject') => (actionId: string, clientId: string, role: Role) => {
        const threadId = localStorage.getItem(threadKey(clientId, role));
        if (!threadId) throw new Error('This conversation is no longer open.');
        return decideInThread(threadId, actionId, decision, clientId, role);
      };
    return {
      // Only the new message is sent; the server keeps the conversation.
      chat: async (messages, clientId, role) => {
        const key = threadKey(clientId, role);
        const reply = await approvalChat(
          messages[messages.length - 1].content,
          localStorage.getItem(key) ?? undefined,
          clientId,
          role,
        );
        localStorage.setItem(key, reply.threadId);
        return reply;
      },
      approve: decide('approve'),
      reject: decide('reject'),
    };
  }, []);

  const restore = useCallback(async (clientId: string, role: Role): Promise<RestoredEntry[]> => {
    const key = threadKey(clientId, role);
    const threadId = localStorage.getItem(key);
    if (!threadId) return [];
    try {
      const thread = await getApprovalThread(threadId, clientId, role);
      return thread.entries.map((e) => ({
        question: e.question,
        reply: {
          reply: e.reply,
          toolCalls: e.toolCalls,
          pendingActions: e.pendingActions,
          turns: Math.max(0, ...e.toolCalls.map((c) => c.turn)) + 1,
          stopReason: 'end_turn',
        },
      }));
    } catch (e) {
      if (isAxiosError(e) && e.response?.status === 404) localStorage.removeItem(key);
      return [];
    }
  }, []);

  const onNewConversation = useCallback((clientId: string, role: Role) => {
    localStorage.removeItem(threadKey(clientId, role));
  }, []);

  return (
    <AssistantChat
      title='Assistant (approval in graph)'
      description={
        <>
          When Claude prepares a reminder, the LangGraph run <b>pauses</b> inside the graph and
          waits. <b>Approve</b> or <b>Reject</b> resumes the same run: the action is done (or not),
          and Claude tells you what happened. The conversation is saved on the server.
        </>
      }
      api={api}
      restore={restore}
      onNewConversation={onNewConversation}
      waitForDecisions
    />
  );
}
