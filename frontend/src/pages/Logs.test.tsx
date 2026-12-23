import { LlmLog } from '@/services/logs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Logs from './Logs';

const base: Omit<LlmLog, 'id' | 'kind' | 'model' | 'inputTokens' | 'outputTokens'> = {
  createdAt: '2026-12-14T08:00:00Z',
  system: null,
  messages: [{ role: 'user', content: 'hi' }],
  response: 'ok',
  durationMs: 100,
  status: 'ok',
  error: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  costUsd: null,
};

const LOGS: LlmLog[] = [
  {
    ...base,
    id: 3,
    kind: 'tool',
    model: 'submit_query',
    inputTokens: null,
    outputTokens: null,
  },
  {
    ...base,
    id: 2,
    kind: 'llm',
    model: 'claude-opus-5-5',
    inputTokens: 86,
    outputTokens: 241,
    cacheReadTokens: 3100,
    node: 'executor › agent',
    costUsd: 0.00579,
    tools: [
      {
        name: 'list_participants',
        description: 'List assignments.',
        input_schema: { type: 'object', properties: { status: { type: 'string' } } },
      },
    ],
  },
  {
    ...base,
    id: 1,
    kind: 'embedding',
    model: 'voyage:voyage-3.5',
    inputTokens: 1200,
    outputTokens: null,
  },
];

vi.mock('@/services/logs', () => ({
  listLogs: () => Promise.resolve(LOGS),
  deleteLog: vi.fn(),
  clearLogs: vi.fn(),
}));

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Logs />
    </QueryClientProvider>,
  );

const total = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

describe('Logs', () => {
  it('shows tokens per call, cache use and totals', async () => {
    renderPage();
    const row = (await screen.findByText('claude-opus-5-5')).closest('tr')!;
    expect(within(row).getByText(/86 \/ 241/)).toBeInTheDocument();
    expect(within(row).getByText('3,100 cached')).toBeInTheDocument();
    // The graph node that made the call.
    expect(within(row).getByText('executor › agent')).toBeInTheDocument();

    expect(total('Calls')).toBe('3');
    expect(total('Input tokens')).toBe('1,286');
    expect(total('Output tokens')).toBe('241');
    expect(total('Cache read')).toBe('3,100');
    // Price per call, and the total of the known prices.
    expect(within(row).getByText('$0.0058')).toBeInTheDocument();
    expect(total('Est. cost')).toBe('$0.0058');
  });

  it('totals only the filtered calls', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('claude-opus-5-5');
    await user.selectOptions(screen.getByLabelText('Call type'), 'embedding');

    expect(screen.queryByText('claude-opus-5-5')).not.toBeInTheDocument();
    expect(total('Calls')).toBe('1');
    expect(total('Input tokens')).toBe('1,200');
  });

  it('shows the tool definitions sent to Claude', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByText('claude-opus-5-5'));

    const tools = screen.getByText('tools (1): list_participants');
    await user.click(tools);
    expect(tools.closest('details')?.textContent).toContain('"input_schema"');
  });
});
