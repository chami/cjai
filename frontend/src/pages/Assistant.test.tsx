import { ActionView, buildHistory } from '@/services/assistant';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, vi } from 'vitest';
import Assistant from './Assistant';

const { chatWithAssistant, approveAction, rejectAction } = vi.hoisted(() => ({
  chatWithAssistant: vi.fn(),
  approveAction: vi.fn(),
  rejectAction: vi.fn(),
}));

vi.mock('@/services/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistant')>()),
  chatWithAssistant,
  approveAction,
  rejectAction,
}));
vi.mock('@/services/sql', () => ({
  getSqlClients: () =>
    Promise.resolve([
      { id: 'C-01', name: 'Lumen Freight' },
      { id: 'C-02', name: 'Harbor & Pine Foods' },
    ]),
}));

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Assistant />
    </QueryClientProvider>,
  );

const reply = (text: string, toolCalls = [], pendingActions: ActionView[] = []) => ({
  reply: text,
  toolCalls,
  pendingActions,
  turns: toolCalls.length ? 2 : 1,
  stopReason: 'end_turn',
});

describe('Assistant page', () => {
  beforeEach(() => {
    chatWithAssistant.mockReset();
    approveAction.mockReset();
    rejectAction.mockReset();
  });

  it('sends the question as the chosen organisation and shows the answer and tool steps', async () => {
    chatWithAssistant.mockResolvedValue({
      reply: '**One** person:\n\n| Name | ID |\n|---|---|\n| Sasha Okonkwo-Lind | P-1003 |',
      toolCalls: [
        {
          name: 'list_participants',
          input: { department: 'Finance' },
          output: '{"count":1}',
          isError: false,
          durationMs: 3,
          attempts: 2,
          turn: 1,
        },
        {
          name: 'list_participants',
          input: { department: 'Astrology' },
          output: 'Error: No department "Astrology".',
          isError: true,
          durationMs: 2,
          attempts: 0,
          turn: 1,
        },
      ],
      turns: 2,
      stopReason: 'end_turn',
    });
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Message'), 'Who is in Finance?{Enter}');

    expect(chatWithAssistant).toHaveBeenCalledWith(
      [{ role: 'user', content: 'Who is in Finance?' }],
      'C-01',
      'viewer',
    );
    // Markdown: bold and a table.
    expect(await screen.findByText('One')).toHaveProperty('tagName', 'STRONG');
    const table = screen.getByRole('table');
    expect(within(table).getByText('Sasha Okonkwo-Lind')).toBeInTheDocument();
    // Tool steps summary.
    expect(screen.getByText(/Used 2 tool calls in 1 round · 2 Claude calls/)).toBeInTheDocument();
    expect(screen.getByText('· 1 error')).toBeInTheDocument();
    expect(screen.getByText('Round 1')).toBeInTheDocument();
    // Retries and rejected input are visible on each call.
    expect(screen.getByText(/2 tries · 3 ms/)).toBeInTheDocument();
    expect(screen.getByText(/error · not run · 2 ms/)).toBeInTheDocument();
  });

  it('sends the earlier turns with a follow-up question', async () => {
    chatWithAssistant
      .mockResolvedValueOnce(reply('Sasha (P-1003).'))
      .mockResolvedValueOnce(reply('Her scores…'));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Message'), 'Who is in Finance?{Enter}');
    await screen.findByText('Sasha (P-1003).');
    await user.type(screen.getByLabelText('Message'), 'Her scores?{Enter}');

    expect(chatWithAssistant).toHaveBeenLastCalledWith(
      [
        { role: 'user', content: 'Who is in Finance?' },
        { role: 'assistant', content: 'Sasha (P-1003).' },
        { role: 'user', content: 'Her scores?' },
      ],
      'C-01',
      'viewer',
    );
  });

  it('shows a server error and leaves the failed question out of the history', async () => {
    chatWithAssistant
      .mockRejectedValueOnce(new Error('Claude request failed'))
      .mockResolvedValueOnce(reply('ok'));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Message'), 'first{Enter}');
    expect(await screen.findByText('Claude request failed')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Message'), 'second{Enter}');

    expect(chatWithAssistant).toHaveBeenLastCalledWith(
      [{ role: 'user', content: 'second' }],
      'C-01',
      'viewer',
    );
  });

  it('sends the chosen role and starts a new conversation when it changes', async () => {
    chatWithAssistant.mockResolvedValue(reply('Answer as admin'));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.selectOptions(screen.getByLabelText('Role'), 'admin');
    await user.type(screen.getByLabelText('Message'), 'Remind P-1001{Enter}');
    await screen.findByText('Answer as admin');
    expect(chatWithAssistant).toHaveBeenLastCalledWith(
      [{ role: 'user', content: 'Remind P-1001' }],
      'C-01',
      'admin',
    );

    await user.selectOptions(screen.getByLabelText('Role'), 'viewer');
    expect(screen.queryByText('Answer as admin')).not.toBeInTheDocument();
  });

  it('starts a new conversation when the organisation changes', async () => {
    chatWithAssistant.mockResolvedValue(reply('Answer for Lumen'));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.click(
      screen.getByText("Who hasn't started their assessment in the current campaign?"),
    );
    await screen.findByText('Answer for Lumen');
    await user.selectOptions(screen.getByLabelText('Organisation'), 'C-02');

    expect(screen.queryByText('Answer for Lumen')).not.toBeInTheDocument();
  });
});

describe('approval cards', () => {
  const pending: ActionView = {
    id: 'ACT-1',
    tool: 'send_reminder',
    summary: 'Send 2 reminders: Avery (A-WPI, due 2026-12-20); Rowan (A-WPI, due 2027-01-08).',
    status: 'pending',
    createdAt: '2026-12-18T00:00:00Z',
  };
  const askAsAdmin = async () => {
    chatWithAssistant.mockResolvedValue(
      reply('Two reminders are waiting for your approval.', [], [pending]),
    );
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });
    await user.selectOptions(screen.getByLabelText('Role'), 'admin');
    await user.type(screen.getByLabelText('Message'), 'Remind them{Enter}');
    return { user, card: await screen.findByLabelText('Action ACT-1') };
  };

  beforeEach(() => {
    chatWithAssistant.mockReset();
    approveAction.mockReset();
    rejectAction.mockReset();
  });

  it('shows what will happen and approves it on click', async () => {
    const { user, card } = await askAsAdmin();
    expect(within(card).getByText('Waiting for your approval')).toBeInTheDocument();
    expect(within(card).getByText(pending.summary)).toBeInTheDocument();

    approveAction.mockResolvedValue({
      ...pending,
      status: 'done',
      result: { queued: 1, already_queued_today: 1, no_longer_open: [] },
    });
    await user.click(within(card).getByRole('button', { name: 'Approve' }));

    expect(approveAction).toHaveBeenCalledWith('ACT-1', 'C-01', 'admin');
    expect(await within(card).findByText('Done')).toBeInTheDocument();
    expect(
      within(card).getByText('Queued 1 reminder. 1 already queued today, so not repeated.'),
    ).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('rejects on click', async () => {
    const { user, card } = await askAsAdmin();
    rejectAction.mockResolvedValue({ ...pending, status: 'rejected' });
    await user.click(within(card).getByRole('button', { name: 'Reject' }));
    expect(rejectAction).toHaveBeenCalledWith('ACT-1', 'C-01', 'admin');
    expect(await within(card).findByText('Rejected: nothing was done')).toBeInTheDocument();
  });

  it('shows the server error and keeps the buttons', async () => {
    const { user, card } = await askAsAdmin();
    approveAction.mockRejectedValue(new Error('Action ACT-1 is already rejected.'));
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(await within(card).findByText('Action ACT-1 is already rejected.')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });
});

describe('buildHistory', () => {
  it('tells Claude what became of each action', () => {
    const action = (status: ActionView['status'], extra = {}): ActionView => ({
      id: `ACT-${status}`,
      tool: 'send_reminder',
      summary: 's',
      status,
      createdAt: '',
      ...extra,
    });
    const h = buildHistory(
      [
        {
          question: 'remind',
          reply: reply(
            'Waiting for approval.',
            [],
            [action('done', { result: { queued: 2 } }), action('rejected')],
          ),
        },
      ],
      'did it work?',
    );
    expect(h[1].content).toBe(
      'Waiting for approval.\n\n(The user approved action ACT-done. Result: {"queued":2})\n\n(The user rejected action ACT-rejected; nothing was done.)',
    );
  });

  const answered = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: i,
      question: `q${i}`,
      reply: reply(`a${i}`),
    }));

  it('keeps at most 20 messages and always starts with the user', () => {
    const h = buildHistory(answered(15), 'new');
    expect(h.length).toBeLessThanOrEqual(20);
    expect(h[0].role).toBe('user');
    expect(h.at(-1)).toEqual({ role: 'user', content: 'new' });
  });

  it('cuts long messages to the server limit', () => {
    const long = [{ id: 1, question: 'q', reply: reply('x'.repeat(5000)) }];
    expect(buildHistory(long, 'next')[1].content).toHaveLength(4000);
  });
});
