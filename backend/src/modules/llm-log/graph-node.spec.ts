import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { ConfigService } from '@nestjs/config';
import { currentGraphNode } from './graph-node';
import { LlmLogStore } from './llm-log.store';

describe('currentGraphNode', () => {
  const State = Annotation.Root({
    seen: Annotation<string[]>({
      reducer: (a, b) => a.concat(b),
      default: () => [],
    }),
  });

  it('names the running node, with the path through nested graphs', async () => {
    const inner = new StateGraph(State)
      .addNode('agent', async () => {
        await new Promise((r) => setTimeout(r, 1)); // still known after an await
        return { seen: [currentGraphNode() ?? ''] };
      })
      .addEdge(START, 'agent')
      .addEdge('agent', END)
      .compile();
    const outer = new StateGraph(State)
      .addNode('planner', () => ({ seen: [currentGraphNode() ?? ''] }))
      .addNode(
        'executor',
        async () => (await inner.invoke({})) as { seen: string[] },
      )
      .addEdge(START, 'planner')
      .addEdge('planner', 'executor')
      .addEdge('executor', END)
      .compile();

    const { seen } = await outer.invoke({});

    expect(seen).toEqual(['planner', 'executor › agent']);
    expect(currentGraphNode()).toBeUndefined();
  });

  it('is saved with every log row written while a node runs', async () => {
    const logs = new LlmLogStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    const base = {
      model: 'm',
      messages: [],
      durationMs: 1,
      status: 'ok' as const,
    };
    const graph = new StateGraph(State)
      .addNode('replanner', () => {
        logs.record(base); // no node given: found automatically
        return { seen: [] };
      })
      .addEdge(START, 'replanner')
      .addEdge('replanner', END)
      .compile();

    await graph.invoke({});
    logs.record(base); // outside any graph
    logs.record({ ...base, node: 'given' }); // an explicit node wins

    expect(logs.list().map((l) => l.node)).toEqual([
      'given',
      null,
      'replanner',
    ]);
  });
});
