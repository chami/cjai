import AssistantChat, { RestoredEntry } from '@/components/AssistantChat';
import {
  AssistantApi,
  getMemoryThread,
  memoryAssistantApi,
  memoryChat,
  Role,
} from '@/services/assistant';
import { isAxiosError } from 'axios';
import { useCallback, useMemo } from 'react';

/** The browser only remembers which thread is open, per organisation and role. */
const threadKey = (clientId: string, role: Role) => `cjai.langgraph-thread.${clientId}.${role}`;

/** Module 6 step 2: the LangGraph assistant with memory kept on the server. */
export default function AssistantMemory() {
  const api: AssistantApi = useMemo(
    () => ({
      // The chat screen hands over the whole conversation; only the new
      // message is sent. The server already has the rest.
      chat: async (messages, clientId, role) => {
        const key = threadKey(clientId, role);
        const reply = await memoryChat(
          messages[messages.length - 1].content,
          localStorage.getItem(key) ?? undefined,
          clientId,
          role,
        );
        localStorage.setItem(key, reply.threadId);
        return reply;
      },
      approve: memoryAssistantApi.approve,
      reject: memoryAssistantApi.reject,
    }),
    [],
  );

  // On opening the page (or switching organisation or role): show the
  // conversation the server saved for this thread.
  const restore = useCallback(async (clientId: string, role: Role): Promise<RestoredEntry[]> => {
    const key = threadKey(clientId, role);
    const threadId = localStorage.getItem(key);
    if (!threadId) return [];
    try {
      const thread = await getMemoryThread(threadId, clientId, role);
      return thread.entries.map((e) => {
        const rounds = Math.max(0, ...e.toolCalls.map((c) => c.turn));
        return {
          question: e.question,
          reply: {
            reply: e.reply,
            toolCalls: e.toolCalls,
            pendingActions: e.pendingActions,
            turns: rounds + 1,
            stopReason: 'end_turn',
          },
        };
      });
    } catch (e) {
      // The thread is gone or not ours: forget it and start fresh.
      if (isAxiosError(e) && e.response?.status === 404) localStorage.removeItem(key);
      return [];
    }
  }, []);

  const onNewConversation = useCallback((clientId: string, role: Role) => {
    localStorage.removeItem(threadKey(clientId, role));
  }, []);

  return (
    <AssistantChat
      title='Assistant (LangGraph memory)'
      description={
        <>
          The LangGraph assistant with memory: the server saves the whole conversation (tool calls
          and results included) after every step, so this page sends only your new message. Refresh
          the page and the conversation is still here. <b>New conversation</b> starts a new thread.
        </>
      }
      api={api}
      restore={restore}
      onNewConversation={onNewConversation}
    />
  );
}
