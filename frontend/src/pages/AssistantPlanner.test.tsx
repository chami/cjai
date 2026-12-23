import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import AssistantPlanner from './AssistantPlanner';

const investigate = vi.hoisted(() => vi.fn());
vi.mock('@/services/planner', () => ({ investigate }));
vi.mock('@/services/sql', () => ({
  getSqlClients: () => Promise.resolve([{ id: 'C-01', name: 'Lumen Freight' }]),
}));

describe('Assistant (planner) page', () => {
  it('shows the plan with each step’s result, and the answer', async () => {
    investigate.mockResolvedValue({
      question: 'Why is completion low?',
      plan: [
        {
          id: 1,
          task: 'Count unfinished by department',
          status: 'done',
          result: 'Operations has 5 of 9.',
        },
        { id: 2, task: 'Check reminders', status: 'dropped' },
        {
          id: 3,
          task: 'Check due dates in Operations',
          status: 'done',
          result: 'Shorter deadlines.',
        },
      ],
      answer: '**Operations** is behind because of shorter deadlines.',
      toolCalls: [
        {
          name: 'list_participants',
          input: { department: 'Operations' },
          output: '{}',
          isError: false,
          durationMs: 3,
          attempts: 1,
          turn: 1,
          step: 1,
        },
      ],
      modelCalls: 8,
      replans: 1,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AssistantPlanner />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Lumen Freight' });

    await user.type(screen.getByLabelText('Question'), 'Why is completion low?{Enter}');

    expect(investigate).toHaveBeenCalledWith('Why is completion low?', 'C-01', 'viewer');
    const plan = await screen.findByRole('list', { name: 'Plan' });
    const steps = within(plan)
      .getAllByRole('listitem')
      .filter((li) => li.parentElement === plan);
    expect(steps).toHaveLength(3);
    expect(within(steps[0]).getByText('Operations has 5 of 9.')).toBeInTheDocument();
    expect(within(steps[0]).getByText('1 tool call')).toBeInTheDocument();
    expect(within(steps[1]).getByText('2. Check reminders')).toHaveClass('line-through');
    expect(screen.getByText('Operations').tagName).toBe('STRONG');
    expect(
      screen.getByText(/2 steps carried out · plan revised 1 time · 1 tool calls · 8 Claude calls/),
    ).toBeInTheDocument();
  });
});
