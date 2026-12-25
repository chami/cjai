import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, vi } from 'vitest';
import AssistantInvestigation from './AssistantInvestigation';

const { startInvestigation, reviewInvestigation, resumeInvestigation, getInvestigation } =
  vi.hoisted(() => ({
    startInvestigation: vi.fn(),
    reviewInvestigation: vi.fn(),
    resumeInvestigation: vi.fn(),
    getInvestigation: vi.fn(),
  }));
vi.mock('@/services/investigation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startInvestigation,
  reviewInvestigation,
  resumeInvestigation,
  getInvestigation,
}));
vi.mock('@/services/sql', () => ({
  getSqlClients: () => Promise.resolve([{ id: 'C-01', name: 'Lumen Freight' }]),
}));

const base = {
  investigationId: 'TH-1',
  question: 'Why did completion drop?',
  baseline: {
    dropFound: true,
    campaignId: 'CMP-0104',
    compareWith: ['CMP-0103'],
    summary: 'Q4 completed at 50% against 74-81% before.',
  },
  report: '',
  toolCalls: [],
  modelCalls: 3,
  rounds: 1,
  temporaryErrors: 0,
};
const proposed = (id: number, statement: string) => ({
  id,
  round: 1,
  statement,
  test: `Check ${statement}`,
  status: 'proposed',
  author: 'agent',
});

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AssistantInvestigation />
    </QueryClientProvider>,
  );

describe('Assistant (investigation) page', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const f of [
      startInvestigation,
      reviewInvestigation,
      resumeInvestigation,
      getInvestigation,
    ])
      f.mockReset();
  });

  it('shows the drop and the hypotheses to review, then sends the review', async () => {
    startInvestigation.mockResolvedValue({
      ...base,
      status: 'waiting_for_review',
      hypotheses: [
        proposed(1, 'Reminders bounced'),
        proposed(2, 'The window was shorter'),
        proposed(3, 'Bad weather'),
      ],
    });
    reviewInvestigation.mockResolvedValue({
      ...base,
      status: 'done',
      hypotheses: [
        {
          ...proposed(1, 'Reminders bounced in Operations'),
          status: 'supported',
          author: 'reviewer',
          evidence: '46 of 47 bounced.',
        },
        {
          ...proposed(2, 'The window was shorter'),
          status: 'supported',
          evidence: 'Window 14 days.',
        },
        { ...proposed(3, 'Bad weather'), status: 'dropped' },
        {
          ...proposed(4, 'Sales was always low'),
          status: 'rejected',
          author: 'reviewer',
          evidence: 'Same before.',
        },
      ],
      toolCalls: [
        {
          name: 'reminder_delivery',
          input: { campaign_ids: ['CMP-0104'] },
          output: '[]',
          isError: false,
          durationMs: 3,
          attempts: 1,
          hypothesis: 1,
        },
      ],
      report: '**Summary.** Two causes.',
      modelCalls: 16,
    });
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Question'), 'Why did completion drop?{Enter}');

    expect(
      await screen.findByText('Q4 completed at 50% against 74-81% before.'),
    ).toBeInTheDocument();
    const form = screen.getByRole('region', { name: 'Review hypotheses' });
    expect(within(form).getByLabelText('Statement 1')).toHaveValue('Reminders bounced');

    // Edit 1, keep 2, drop 3, add one.
    await user.type(within(form).getByLabelText('Statement 1'), ' in Operations');
    await user.click(within(form).getByLabelText('Keep hypothesis 3'));
    await user.click(within(form).getByRole('button', { name: 'Add hypothesis' }));
    await user.type(within(form).getByLabelText('Statement 4'), 'Sales was always low');
    await user.type(within(form).getByLabelText('Test 4'), 'completion_breakdown');
    await user.click(within(form).getByRole('button', { name: 'Approve & test 3' }));

    expect(reviewInvestigation).toHaveBeenCalledWith(
      'TH-1',
      {
        hypotheses: [
          { id: 1, statement: 'Reminders bounced in Operations', test: 'Check Reminders bounced' },
          { id: 2, statement: 'The window was shorter', test: 'Check The window was shorter' },
          { statement: 'Sales was always low', test: 'completion_breakdown' },
        ],
      },
      'C-01',
      'viewer',
    );

    // The results: verdicts, evidence, who wrote them, the report.
    expect(await screen.findByText('Two causes.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Review hypotheses' })).not.toBeInTheDocument();
    expect(screen.getAllByText('✓ supported')).toHaveLength(2);
    expect(screen.getByText('✗ rejected')).toBeInTheDocument();
    expect(screen.getByText('dropped')).toBeInTheDocument();
    expect(screen.getAllByText('reviewer')).toHaveLength(2);
    expect(screen.getByText('46 of 47 bounced.')).toBeInTheDocument();
    expect(screen.getByText('How it was tested (1 tool call)')).toBeInTheDocument();
  });

  it('will not send a kept hypothesis without a test', async () => {
    startInvestigation.mockResolvedValue({
      ...base,
      status: 'waiting_for_review',
      hypotheses: [proposed(1, 'Reminders bounced')],
    });
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });
    await user.type(screen.getByLabelText('Question'), 'Why?{Enter}');
    const form = await screen.findByRole('region', { name: 'Review hypotheses' });

    await user.clear(within(form).getByLabelText('Test 1'));
    await user.click(within(form).getByRole('button', { name: 'Approve & test 1' }));

    expect(within(form).getByText(/needs a statement and a test/)).toBeInTheDocument();
    expect(reviewInvestigation).not.toHaveBeenCalled();
  });

  it('reopens an investigation waiting for review, and resumes a stopped one', async () => {
    localStorage.setItem('cjai.campaign-investigation.C-01.viewer', 'TH-9');
    getInvestigation.mockResolvedValue({
      ...base,
      investigationId: 'TH-9',
      status: 'stopped',
      stoppedAt: 'hypothesize',
      error: 'Claude is busy or unreachable (Overloaded)',
      hypotheses: [],
    });
    resumeInvestigation.mockResolvedValue({
      ...base,
      investigationId: 'TH-9',
      status: 'waiting_for_review',
      hypotheses: [proposed(1, 'Reminders bounced')],
    });
    renderPage();
    const user = userEvent.setup();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Stopped at hypothesize.');
    await user.click(within(alert).getByRole('button', { name: 'Resume' }));

    expect(resumeInvestigation).toHaveBeenCalledWith('TH-9', 'C-01', 'viewer');
    expect(await screen.findByRole('region', { name: 'Review hypotheses' })).toBeInTheDocument();
  });
});
