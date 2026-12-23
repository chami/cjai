import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, vi } from 'vitest';
import AssistantRecovery from './AssistantRecovery';

const { startInvestigation, resumeInvestigation, getInvestigation } = vi.hoisted(() => ({
  startInvestigation: vi.fn(),
  resumeInvestigation: vi.fn(),
  getInvestigation: vi.fn(),
}));
vi.mock('@/services/recovery', () => ({
  startInvestigation,
  resumeInvestigation,
  getInvestigation,
}));
vi.mock('@/services/sql', () => ({
  getSqlClients: () => Promise.resolve([{ id: 'C-01', name: 'Lumen Freight' }]),
}));

const base = {
  question: 'Why?',
  investigationId: 'TH-1',
  toolCalls: [],
  replans: 0,
};

describe('Assistant (recovery) page', () => {
  beforeEach(() => {
    localStorage.clear();
    startInvestigation.mockReset();
    resumeInvestigation.mockReset();
    getInvestigation.mockReset();
  });

  it('shows a stopped run with its saved progress, and resumes it', async () => {
    startInvestigation.mockResolvedValue({
      ...base,
      status: 'stopped',
      stoppedAt: 'replanner',
      error: 'Claude is busy or unreachable (Overloaded)',
      plan: [
        { id: 1, task: 'Count the unfinished', status: 'done', result: '9 unfinished.' },
        { id: 2, task: 'Check reminders', status: 'failed', error: 'Bad request' },
      ],
      answer: '',
      modelCalls: 4,
      temporaryErrors: 3,
    });
    resumeInvestigation.mockResolvedValue({
      ...base,
      status: 'done',
      plan: [{ id: 1, task: 'Count the unfinished', status: 'done', result: '9 unfinished.' }],
      answer: 'Operations is behind.',
      modelCalls: 2,
      temporaryErrors: 0,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AssistantRecovery />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Question'), 'Why?{Enter}');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Stopped at replanner. Everything before it is saved.');
    expect(alert).toHaveTextContent('Claude is busy or unreachable (Overloaded)');
    expect(screen.getByText('9 unfinished.')).toBeInTheDocument();
    expect(screen.getByText('Could not be done: Bad request')).toBeInTheDocument();
    expect(
      screen.getByText(/1 steps done · 1 failed · 3 temporary errors retried/),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Not written yet: resume the investigation to finish it.'),
    ).toBeInTheDocument();
    expect(localStorage.getItem('cjai.investigation.C-01.viewer')).toBe('TH-1');

    await user.click(screen.getByRole('button', { name: 'Resume' }));

    expect(resumeInvestigation).toHaveBeenCalledWith('TH-1', 'C-01', 'viewer');
    expect(await screen.findByText('Operations is behind.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('reopens the last investigation, e.g. after a restart', async () => {
    localStorage.setItem('cjai.investigation.C-01.viewer', 'TH-9');
    getInvestigation.mockResolvedValue({
      ...base,
      investigationId: 'TH-9',
      status: 'stopped',
      stoppedAt: 'executor',
      error: 'Stopped before finishing.',
      plan: [],
      answer: '',
      modelCalls: 1,
      temporaryErrors: 0,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AssistantRecovery />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(getInvestigation).toHaveBeenCalledWith('TH-9', 'C-01', 'viewer');
  });
});
