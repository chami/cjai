import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, vi } from 'vitest';
import AssistantMemory from './AssistantMemory';

const { memoryChat, getMemoryThread } = vi.hoisted(() => ({
  memoryChat: vi.fn(),
  getMemoryThread: vi.fn(),
}));

vi.mock('@/services/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistant')>()),
  memoryChat,
  getMemoryThread,
}));
vi.mock('@/services/sql', () => ({
  getSqlClients: () => Promise.resolve([{ id: 'C-01', name: 'Lumen Freight' }]),
}));

const KEY = 'cjai.langgraph-thread.C-01.viewer';
const reply = (text: string, threadId = 'TH-1') => ({
  threadId,
  reply: text,
  toolCalls: [],
  pendingActions: [],
  turns: 1,
  stopReason: 'end_turn',
});
const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AssistantMemory />
    </QueryClientProvider>,
  );

describe('Assistant (memory) page', () => {
  beforeEach(() => {
    localStorage.clear();
    memoryChat.mockReset();
    getMemoryThread.mockReset();
  });

  it('sends only the new message, and continues the same thread', async () => {
    memoryChat
      .mockResolvedValueOnce(reply('Rowan is P-1002.'))
      .mockResolvedValueOnce(reply('Their scores…'));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Message'), 'Who is Rowan?{Enter}');
    await screen.findByText('Rowan is P-1002.');
    await user.type(screen.getByLabelText('Message'), 'Their scores?{Enter}');
    await screen.findByText('Their scores…');

    expect(memoryChat.mock.calls).toEqual([
      ['Who is Rowan?', undefined, 'C-01', 'viewer'],
      ['Their scores?', 'TH-1', 'C-01', 'viewer'],
    ]);
    expect(localStorage.getItem(KEY)).toBe('TH-1');
  });

  it('shows the saved conversation when the page opens', async () => {
    localStorage.setItem(KEY, 'TH-7');
    getMemoryThread.mockResolvedValue({
      threadId: 'TH-7',
      title: 'Who is Rowan?',
      entries: [
        {
          question: 'Who is Rowan?',
          reply: 'Rowan Feld, P-1002.',
          toolCalls: [
            {
              name: 'list_participants',
              input: { name: 'Rowan' },
              output: '{}',
              isError: false,
              durationMs: 2,
              attempts: 1,
              turn: 1,
            },
          ],
          pendingActions: [],
        },
      ],
    });

    renderPage();

    expect(await screen.findByText('Rowan Feld, P-1002.')).toBeInTheDocument();
    expect(screen.getByText('Who is Rowan?')).toBeInTheDocument();
    expect(getMemoryThread).toHaveBeenCalledWith('TH-7', 'C-01', 'viewer');
  });

  it('forgets a thread the server no longer has', async () => {
    localStorage.setItem(KEY, 'TH-gone');
    getMemoryThread.mockRejectedValue(
      new AxiosError('Not found', '404', undefined, undefined, {
        status: 404,
        data: {},
        statusText: 'Not Found',
        headers: {},
        config: { headers: new AxiosHeaders() },
      }),
    );
    renderPage();
    await screen.findByRole('option', { name: 'Lumen Freight' });
    await vi.waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it('New conversation starts a new thread', async () => {
    memoryChat
      .mockResolvedValueOnce(reply('first', 'TH-1'))
      .mockResolvedValueOnce(reply('second', 'TH-2'));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Message'), 'one{Enter}');
    await screen.findByText('first');
    await user.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(localStorage.getItem(KEY)).toBeNull();
    await user.type(screen.getByLabelText('Message'), 'two{Enter}');
    await screen.findByText('second');

    expect(memoryChat.mock.calls[1]).toEqual(['two', undefined, 'C-01', 'viewer']);
    expect(localStorage.getItem(KEY)).toBe('TH-2');
  });
});
