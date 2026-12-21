import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import AssistantLangGraph from './AssistantLangGraph';

const { langgraph, langchain } = vi.hoisted(() => ({
  langgraph: { chat: vi.fn(), approve: vi.fn(), reject: vi.fn() },
  langchain: { chat: vi.fn(), approve: vi.fn(), reject: vi.fn() },
}));

vi.mock('@/services/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistant')>()),
  langgraphAssistantApi: langgraph,
  langchainAssistantApi: langchain,
  getLangGraphDiagram: () => Promise.resolve('graph TD;\n  __start__ --> agent;'),
}));
vi.mock('@/services/sql', () => ({
  getSqlClients: () => Promise.resolve([{ id: 'C-01', name: 'Lumen Freight' }]),
}));

describe('Assistant (LangGraph) page', () => {
  it('shows the graph and chats through the LangGraph endpoints', async () => {
    langgraph.chat.mockResolvedValue({
      reply: 'Hello from the graph.',
      toolCalls: [],
      pendingActions: [],
      turns: 1,
      stopReason: 'end_turn',
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AssistantLangGraph />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();

    expect(screen.getByRole('heading', { name: 'Assistant (LangGraph)' })).toBeInTheDocument();
    await user.click(screen.getByText('How this agent runs (the graph)'));
    expect(await screen.findByText(/__start__ --> agent/)).toBeInTheDocument();

    await screen.findByRole('option', { name: 'Lumen Freight' });
    await user.type(screen.getByLabelText('Message'), 'hi{Enter}');

    expect(await screen.findByText('Hello from the graph.')).toBeInTheDocument();
    expect(langgraph.chat).toHaveBeenCalledWith(
      [{ role: 'user', content: 'hi' }],
      'C-01',
      'viewer',
    );
    expect(langchain.chat).not.toHaveBeenCalled();
  });
});
