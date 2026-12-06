import { useChats } from '@/store/chats';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, vi } from 'vitest';
import App from './App';

const streamChat = vi.hoisted(() => vi.fn());

vi.mock('@/services/api', () => ({
  getHealth: () => Promise.resolve({ status: 'ok', timestamp: '' }),
  api: {},
}));
vi.mock('@/services/claude', async () => {
  class ChatStreamError extends Error {
    constructor(
      message: string,
      public status: number,
    ) {
      super(message);
    }
  }
  return {
    ChatStreamError,
    streamChat,
    getClaudeConfig: () =>
      Promise.resolve({
        defaultModel: 'claude-opus-5-5',
        contextBudget: 150000,
        models: [
          { id: 'claude-opus-5-5', inputPerMTok: 4, outputPerMTok: 20, contextWindow: 1_000_000 },
        ],
      }),
  };
});

describe('App', () => {
  beforeEach(() => {
    streamChat.mockReset();
    localStorage.clear();
    const c = {
      id: 'c1',
      title: 'New chat',
      system: '',
      messages: [],
      createdAt: 0,
    };
    useChats.setState({ conversations: [c], activeId: 'c1' });
  });

  it('renders the heading', () => {
    render(<App />);
    expect(screen.getAllByText('cjai').length).toBeGreaterThan(0);
  });

  it('streams a reply and shows tokens and cost', async () => {
    streamChat.mockImplementation(async (_req, h) => {
      h.onDelta('Hi from ');
      h.onDelta('Claude');
      return {
        model: 'claude-opus-5-5',
        usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.00014 },
        contextWindow: 1_000_000,
        trimmed: 0,
        stopReason: 'end_turn',
      };
    });
    render(<App />);
    await userEvent.type(screen.getByLabelText('Message'), 'Hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(within(screen.getByRole('main')).getByText('Hello')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Hi from Claude')).toBeInTheDocument());
    expect(screen.getByTestId('message-usage')).toHaveTextContent('10 in · 5 out');
    expect(screen.getByTestId('usage-bar')).toHaveTextContent('Context 15 / 1,000,000');
  });

  it('sends the system prompt and prior history', async () => {
    streamChat.mockResolvedValue({
      model: 'claude-opus-5-5',
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      contextWindow: 1_000_000,
      trimmed: 0,
      stopReason: 'end_turn',
    });
    useChats.getState().patch('c1', { system: 'Be terse' });
    render(<App />);
    await userEvent.type(screen.getByLabelText('Message'), 'one');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(1));
    expect(streamChat.mock.calls[0][0]).toMatchObject({
      system: 'Be terse',
      messages: [{ role: 'user', content: 'one' }],
    });
  });

  it('shows a friendly error when the stream fails', async () => {
    const { ChatStreamError } = await import('@/services/claude');
    streamChat.mockRejectedValue(new ChatStreamError('x', 429));
    render(<App />);
    await userEvent.type(screen.getByLabelText('Message'), 'Hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Rate limit reached');
  });
});
