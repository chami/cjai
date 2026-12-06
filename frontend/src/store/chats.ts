import type { ChatMessage, Usage } from '@/services/claude';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface StoredMessage extends ChatMessage {
  usage?: Usage;
  model?: string;
  /** Marks a reply cut short by an error or the Stop button. */
  incomplete?: boolean;
  /** API-relative URLs (e.g. /images/<id>) of images a tool generated for this reply. */
  images?: string[];
}

export interface Conversation {
  id: string;
  title: string;
  system: string;
  model?: string;
  messages: StoredMessage[];
  contextWindow?: number;
  createdAt: number;
}

interface ChatsState {
  conversations: Conversation[];
  activeId: string;
  newChat: () => void;
  select: (id: string) => void;
  remove: (id: string) => void;
  patch: (id: string, p: Partial<Omit<Conversation, 'id'>>) => void;
  setMessages: (id: string, update: (m: StoredMessage[]) => StoredMessage[]) => void;
}

const blank = (): Conversation => ({
  id: crypto.randomUUID(),
  title: 'New chat',
  system: '',
  messages: [],
  createdAt: Date.now(),
});

const initial = blank();

export const useChats = create<ChatsState>()(
  persist(
    (set) => ({
      conversations: [initial],
      activeId: initial.id,
      newChat: () =>
        set((s) => {
          // Reuse an empty chat instead of piling up blanks.
          const empty = s.conversations.find((c) => c.messages.length === 0);
          if (empty) return { activeId: empty.id };
          const c = blank();
          return { conversations: [c, ...s.conversations], activeId: c.id };
        }),
      select: (id) => set({ activeId: id }),
      remove: (id) =>
        set((s) => {
          const rest = s.conversations.filter((c) => c.id !== id);
          if (rest.length === 0) {
            const c = blank();
            return { conversations: [c], activeId: c.id };
          }
          return { conversations: rest, activeId: s.activeId === id ? rest[0].id : s.activeId };
        }),
      patch: (id, p) =>
        set((s) => ({
          conversations: s.conversations.map((c) => (c.id === id ? { ...c, ...p } : c)),
        })),
      setMessages: (id, update) =>
        set((s) => ({
          conversations: s.conversations.map((c) =>
            c.id === id ? { ...c, messages: update(c.messages) } : c,
          ),
        })),
    }),
    { name: 'cjai-chats' },
  ),
);

export const conversationTotals = (c: Conversation) =>
  c.messages.reduce(
    (t, m) => ({
      inputTokens: t.inputTokens + (m.usage?.inputTokens ?? 0),
      outputTokens: t.outputTokens + (m.usage?.outputTokens ?? 0),
      costUsd: t.costUsd + (m.usage?.costUsd ?? 0),
    }),
    { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  );
