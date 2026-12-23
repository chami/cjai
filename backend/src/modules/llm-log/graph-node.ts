/**
 * Which LangGraph node is running right now, if any.
 *
 * LangGraph keeps the current run's settings in async context storage while
 * a node runs (it survives awaits). Its metadata has the node's "checkpoint
 * namespace": the path from the outer graph down, e.g.
 *   "executor:<id>|agent:<id>"  (the agent node of a graph run inside the
 *                                executor node)
 * which becomes "executor › agent". Outside a graph run there is none.
 */
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';

export function currentGraphNode(): string | undefined {
  return graphNodeFrom(
    AsyncLocalStorageProviderSingleton.getRunnableConfig()?.metadata,
  );
}

/**
 * The node path from a run's metadata. LangChain passes this metadata to
 * callback handlers, which run outside the node's own context.
 */
export function graphNodeFrom(meta: unknown): string | undefined {
  const metadata = meta as Record<string, unknown> | undefined;
  if (!metadata) return undefined;
  const ns = metadata.langgraph_checkpoint_ns ?? metadata.checkpoint_ns;
  if (typeof ns === 'string' && ns)
    return ns
      .split('|')
      .map((part) => part.split(':')[0])
      .join(' › ');
  const node = metadata.langgraph_node;
  return typeof node === 'string' ? node : undefined;
}
