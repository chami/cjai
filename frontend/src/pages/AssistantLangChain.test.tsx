import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import AssistantLangChain from './AssistantLangChain';

const { langchain, chatWithAssistant } = vi.hoisted(() => ({
  langchain: { chat: vi.fn(), approve: vi.fn(), reject: vi.fn() },
  chatWithAssistant: vi.fn(),
}));

vi.mock('@/services/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistant')>()),
  langchainAssistantApi: langchain,
  chatWithAssistant,
}));
vi.mock('@/services/sql', () => ({
  getSqlClients: () => Promise.resolve([{ id: 'C-01', name: 'Lumen Freight' }]),
}));

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AssistantLangChain />
    </QueryClientProvider>,
  );

describe('Assistant (LangChain) page', () => {
  it('chats and approves through the LangChain endpoints only', async () => {
    const action = {
      id: 'ACT-9',
      tool: 'send_reminder',
      summary: 'Send 1 reminder: Rowan Feld (A-WPI, due 2027-01-08).',
      status: 'pending',
      createdAt: '2026-12-18T00:00:00Z',
    };
    langchain.chat.mockResolvedValue({
      reply: 'One reminder is waiting for your approval.',
      toolCalls: [],
      pendingActions: [action],
      turns: 2,
      stopReason: 'end_turn',
    });
    langchain.approve.mockResolvedValue({
      ...action,
      status: 'done',
      result: { queued: 1, already_queued_today: 0, no_longer_open: [] },
    });
    renderPage();
    const user = userEvent.setup();

    expect(screen.getByRole('heading', { name: 'Assistant (LangChain)' })).toBeInTheDocument();
    await screen.findByRole('option', { name: 'Lumen Freight' });
    await user.selectOptions(screen.getByLabelText('Role'), 'admin');
    await user.type(screen.getByLabelText('Message'), 'Remind Rowan{Enter}');

    expect(langchain.chat).toHaveBeenCalledWith(
      [{ role: 'user', content: 'Remind Rowan' }],
      'C-01',
      'admin',
    );
    const card = await screen.findByLabelText('Action ACT-9');
    await user.click(within(card).getByRole('button', { name: 'Approve' }));

    expect(langchain.approve).toHaveBeenCalledWith('ACT-9', 'C-01', 'admin');
    expect(await within(card).findByText('Queued 1 reminder.')).toBeInTheDocument();
    expect(chatWithAssistant).not.toHaveBeenCalled();
  });
});
