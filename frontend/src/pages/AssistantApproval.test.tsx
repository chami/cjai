import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, vi } from 'vitest';
import AssistantApproval from './AssistantApproval';

const { approvalChat, decideInThread, getApprovalThread } = vi.hoisted(() => ({
  approvalChat: vi.fn(),
  decideInThread: vi.fn(),
  getApprovalThread: vi.fn(),
}));

vi.mock('@/services/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistant')>()),
  approvalChat,
  decideInThread,
  getApprovalThread,
}));
vi.mock('@/services/sql', () => ({
  getSqlClients: () => Promise.resolve([{ id: 'C-01', name: 'Lumen Freight' }]),
}));

const action = {
  id: 'ACT-1',
  tool: 'send_reminder',
  summary: 'Send 1 reminder: Rowan Feld (A-WPI, due 2027-01-08).',
  status: 'pending' as const,
  createdAt: '2026-12-22T00:00:00Z',
};

describe('Assistant (approval in graph) page', () => {
  beforeEach(() => {
    localStorage.clear();
    approvalChat.mockReset();
    decideInThread.mockReset();
    getApprovalThread.mockReset();
  });

  it('pauses on a waiting action, and approving resumes with Claude’s follow-up', async () => {
    approvalChat.mockResolvedValue({
      threadId: 'TH-1',
      reply: `Waiting for your approval: ${action.summary}`,
      toolCalls: [],
      pendingActions: [action],
      turns: 1,
      stopReason: 'tool_use',
      waitingFor: 'ACT-1',
    });
    decideInThread.mockResolvedValue({
      action: { ...action, status: 'done', result: { queued: 1, already_queued_today: 0 } },
      followUp: {
        threadId: 'TH-1',
        reply: 'Done: I queued a reminder for Rowan Feld.',
        toolCalls: [],
        pendingActions: [],
        turns: 1,
        stopReason: 'end_turn',
        waitingFor: null,
      },
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AssistantApproval />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });
    await user.selectOptions(screen.getByLabelText('Role'), 'admin');

    await user.type(screen.getByLabelText('Message'), 'Remind Rowan{Enter}');
    const card = await screen.findByLabelText('Action ACT-1');

    // While the run is paused, no new message can be sent.
    expect(
      screen.getByText('Approve or reject the waiting action to continue the conversation.'),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('Message'), 'Anything else?');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();

    await user.click(within(card).getByRole('button', { name: 'Approve' }));

    expect(decideInThread).toHaveBeenCalledWith('TH-1', 'ACT-1', 'approve', 'C-01', 'admin');
    expect(await within(card).findByText('Done')).toBeInTheDocument();
    expect(screen.getByText('Done: I queued a reminder for Rowan Feld.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });
});
