import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, vi } from 'vitest';
import AskData from './AskData';

const askData = vi.hoisted(() => vi.fn());

vi.mock('@/services/sql', () => ({
  askData,
  getSqlClients: () =>
    Promise.resolve([
      { id: 'C-02', name: 'Harbor & Pine Foods' },
      { id: 'C-01', name: 'Lumen Freight' },
    ]),
}));

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AskData />
    </QueryClientProvider>,
  );

describe('AskData', () => {
  beforeEach(() => askData.mockReset());

  it('asks as the chosen organisation and shows the rows and SQL', async () => {
    askData.mockResolvedValue({
      question: 'Who is late?',
      clientId: 'C-01',
      status: 'answered',
      sql: "SELECT full_name FROM assignments WHERE status = 'expired'",
      explanation: 'People with an expired assessment.',
      columns: ['full_name', 'due_on'],
      rows: [{ full_name: 'Talia Carrow', due_on: '2026-03-06' }],
      rowCount: 1,
      truncated: false,
      attempts: 2,
    });
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('option', { name: 'Lumen Freight' });
    await user.selectOptions(screen.getByLabelText('Organisation'), 'C-01');
    await user.type(screen.getByLabelText('Question'), 'Who is late?');
    await user.click(screen.getByRole('button', { name: 'Ask' }));

    expect(askData).toHaveBeenCalledWith('Who is late?', 'C-01');
    expect(await screen.findByText('People with an expired assessment.')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getByText('Talia Carrow')).toBeInTheDocument();
    expect(within(table).getByText('due_on')).toBeInTheDocument();
    expect(screen.getByText(/fixed after 1 failed attempt/)).toBeInTheDocument();
    expect(screen.getByText(/SELECT full_name/)).toBeInTheDocument();
  });

  it('explains when the data cannot answer', async () => {
    askData.mockResolvedValue({
      status: 'cannot_answer',
      reason: 'Salaries are not stored.',
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      attempts: 1,
    });
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('option', { name: 'Lumen Freight' });
    await user.click(
      screen.getByRole('button', { name: 'Average Decision Quality score by department' }),
    );
    expect(await screen.findByText(/Salaries are not stored/)).toBeInTheDocument();
    expect(askData).toHaveBeenCalledWith('Average Decision Quality score by department', 'C-02');
  });
});
