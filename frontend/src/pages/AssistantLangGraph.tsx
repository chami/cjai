import AssistantChat from '@/components/AssistantChat';
import { getLangGraphDiagram, langgraphAssistantApi } from '@/services/assistant';
import { useQuery } from '@tanstack/react-query';

/** The graph the backend runs, as Mermaid text (paste into mermaid.live to draw it). */
function GraphView() {
  const diagram = useQuery({
    queryKey: ['langgraph-diagram'],
    queryFn: getLangGraphDiagram,
    retry: false,
  });
  return (
    <details className='mt-2'>
      <summary className='cursor-pointer text-xs text-gray-600'>
        How this agent runs (the graph)
      </summary>
      <div className='mt-2 grid gap-3 text-xs text-gray-600 md:grid-cols-2'>
        <ul className='list-disc space-y-1 pl-5'>
          <li>
            <b>agent</b> node: asks Claude, given every message so far.
          </li>
          <li>
            <b>tools</b> node: runs the tool calls Claude asked for, then goes back to <b>agent</b>.
          </li>
          <li>
            After <b>agent</b>: tool calls → <b>tools</b>; none (or 8 turns reached) → <b>END</b>.
          </li>
          <li>
            The <b>state</b> (messages, tool records, turns) is passed between nodes; each node
            returns only what it adds.
          </li>
        </ul>
        <pre
          aria-label='Graph diagram'
          className='max-h-48 overflow-auto rounded bg-gray-900 p-2 text-gray-100'
        >
          {diagram.data ?? (diagram.isError ? 'Could not load the graph.' : 'Loading…')}
        </pre>
      </div>
    </details>
  );
}

/** The same assistant, with the loop run by LangGraph as a graph. */
export default function AssistantLangGraph() {
  return (
    <AssistantChat
      title='Assistant (LangGraph)'
      description={
        <>
          The same assistant as a LangGraph graph: an <b>agent</b> node and a <b>tools</b> node,
          with an edge that loops until Claude stops calling tools. Same tools, roles and approvals.
          <GraphView />
        </>
      }
      api={langgraphAssistantApi}
    />
  );
}
