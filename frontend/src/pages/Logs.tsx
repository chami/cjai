import { clearLogs, deleteLog, listLogs, LlmCallKind, LlmLog } from '@/services/logs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';

const asText = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c, null, 2));

const KINDS: { kind: LlmCallKind; label: string; badge: string }[] = [
  { kind: 'llm', label: 'Model', badge: 'bg-blue-50 text-blue-700' },
  { kind: 'tool', label: 'Tool', badge: 'bg-amber-50 text-amber-700' },
  { kind: 'embedding', label: 'Embedding', badge: 'bg-violet-50 text-violet-700' },
  { kind: 'rerank', label: 'Rerank', badge: 'bg-teal-50 text-teal-700' },
];
const fmt = (n: number) => n.toLocaleString();

/** Small prices need more decimals: $0.0123, $1.25. */
const usd = (n: number) =>
  n === 0 ? '$0' : n < 0.0001 ? '<$0.0001' : `$${n.toFixed(n < 1 ? 4 : 2)}`;

/** Price of one call, or why there is none. */
function Price({ log }: { log: LlmLog }) {
  if (log.costUsd == null)
    return (
      <span
        className='text-gray-400'
        title={
          log.kind === 'llm' ? 'Model not in the price table' : 'No price for this kind of call'
        }
      >
        -
      </span>
    );
  return <span title={`$${log.costUsd.toFixed(6)}`}>{usd(log.costUsd)}</span>;
}

/** Tokens for one call: "in / out", plus cache use when there was any. */
function Tokens({ log }: { log: LlmLog }) {
  const { inputTokens: i, outputTokens: o, cacheReadTokens: r, cacheWriteTokens: w } = log;
  if (i == null && o == null && !r && !w) return <span className='text-gray-400'>-</span>;
  return (
    <>
      {i != null ? fmt(i) : '-'} / {o != null ? fmt(o) : '-'}
      {(!!r || !!w) && (
        <div className='text-xs text-gray-500'>
          {!!r && `${fmt(r)} cached`}
          {!!r && !!w && ' · '}
          {!!w && `${fmt(w)} to cache`}
        </div>
      )}
    </>
  );
}

/** Token totals for the calls currently shown. */
function Totals({ logs }: { logs: LlmLog[] }) {
  const sum = (pick: (l: LlmLog) => number | null) => logs.reduce((n, l) => n + (pick(l) ?? 0), 0);
  const items = [
    ['Calls', logs.length],
    ['Input tokens', sum((l) => l.inputTokens)],
    ['Output tokens', sum((l) => l.outputTokens)],
    ['Cache read', sum((l) => l.cacheReadTokens)],
    ['Cache write', sum((l) => l.cacheWriteTokens)],
  ] as const;
  const cost = sum((l) => l.costUsd ?? null);
  return (
    <dl className='mb-4 grid grid-cols-6 gap-3'>
      {items.map(([label, value]) => (
        <div key={label} className='rounded border bg-white px-3 py-2'>
          <dt className='text-xs text-gray-500'>{label}</dt>
          <dd className='text-lg font-semibold tabular-nums'>{fmt(value)}</dd>
        </div>
      ))}
      <div className='rounded border bg-white px-3 py-2' title='Estimated from the token counts'>
        <dt className='text-xs text-gray-500'>Est. cost</dt>
        <dd className='text-lg font-semibold tabular-nums'>{usd(cost)}</dd>
      </div>
    </dl>
  );
}

const kindInfo = (k: LlmCallKind | undefined) => KINDS.find((x) => x.kind === k) ?? KINDS[0];

function Detail({ log }: { log: LlmLog }) {
  return (
    <div className='space-y-3 p-3 text-xs'>
      {log.tools && log.tools.length > 0 && (
        <details>
          <summary className='cursor-pointer font-semibold uppercase text-gray-500'>
            tools ({log.tools.length}): {log.tools.map((t) => t.name).join(', ')}
          </summary>
          <pre className='mt-1 max-h-96 overflow-auto whitespace-pre-wrap rounded [overflow-wrap:anywhere] bg-gray-50 p-2'>
            {JSON.stringify(log.tools, null, 2)}
          </pre>
        </details>
      )}
      {log.system && (
        <section>
          <h3 className='mb-1 font-semibold uppercase text-gray-500'>system</h3>
          <pre className='whitespace-pre-wrap rounded [overflow-wrap:anywhere] bg-gray-50 p-2'>
            {log.system}
          </pre>
        </section>
      )}
      {log.messages.map((m, i) => (
        <section key={i}>
          <h3 className='mb-1 font-semibold uppercase text-gray-500'>{m.role}</h3>
          <pre className='whitespace-pre-wrap rounded [overflow-wrap:anywhere] bg-gray-50 p-2'>
            {asText(m.content)}
          </pre>
        </section>
      ))}
      <section>
        <h3 className='mb-1 font-semibold uppercase text-gray-500'>response</h3>
        <pre className='whitespace-pre-wrap rounded [overflow-wrap:anywhere] bg-blue-50 p-2'>
          {log.response ?? '(none)'}
        </pre>
      </section>
      {log.error && <p className='text-red-600'>Error: {log.error}</p>}
    </div>
  );
}

export default function Logs() {
  const qc = useQueryClient();
  const [open, setOpen] = useState<number | null>(null);
  const [kind, setKind] = useState<LlmCallKind | 'all'>('all');
  const logs = useQuery({ queryKey: ['llm-logs'], queryFn: listLogs, retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ['llm-logs'] });
  const remove = useMutation({ mutationFn: deleteLog, onSuccess: refresh });
  const clear = useMutation({ mutationFn: clearLogs, onSuccess: refresh });
  const shown = logs.data?.filter((l) => kind === 'all' || (l.kind ?? 'llm') === kind);

  return (
    <main className='mx-auto max-w-6xl p-8'>
      <div className='mb-6 flex items-start justify-between'>
        <div>
          <h1 className='text-2xl font-bold'>AI Logs</h1>
          <p className='text-gray-500'>
            Every call to an AI model, every tool the app ran for one, and every embedding and
            rerank request, with what came back.
          </p>
        </div>
        <div className='flex gap-2'>
          <select
            aria-label='Call type'
            value={kind}
            onChange={(e) => setKind(e.target.value as LlmCallKind | 'all')}
            className='rounded border bg-white px-2 py-1.5 text-sm'
          >
            <option value='all'>All calls</option>
            {KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
          <button
            onClick={() => refresh()}
            className='rounded border bg-white px-3 py-1.5 text-sm hover:bg-gray-50'
          >
            Refresh
          </button>
          <button
            disabled={!logs.data?.length || clear.isPending}
            onClick={() => window.confirm('Delete all logs?') && clear.mutate()}
            className='rounded border border-red-300 bg-white px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 disabled:opacity-40'
          >
            Delete all
          </button>
        </div>
      </div>

      {logs.isError && <p className='text-sm text-red-600'>Cannot reach the API.</p>}
      {shown?.length === 0 && <p className='text-sm text-gray-500'>No logs yet.</p>}
      {!!shown?.length && <Totals logs={shown} />}

      {!!shown?.length && (
        <table className='w-full border bg-white text-sm'>
          <thead className='bg-gray-50 text-left text-xs uppercase text-gray-500'>
            <tr>
              <th className='p-2'>Time</th>
              <th className='p-2'>Type</th>
              <th className='p-2' title='The LangGraph node that made the call'>
                Node
              </th>
              <th className='p-2'>Model / tool</th>
              <th className='p-2'>Last message</th>
              <th className='p-2 text-right' title='Input excludes cached prompt tokens'>
                Tokens in / out
              </th>
              <th className='p-2 text-right' title='Estimated from tokens and list prices'>
                Price
              </th>
              <th className='p-2 text-right'>Duration</th>
              <th className='p-2'>Status</th>
              <th className='p-2' />
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => {
              const last = l.messages[l.messages.length - 1];
              const isOpen = open === l.id;
              return (
                <Fragment key={l.id}>
                  <tr
                    onClick={() => setOpen(isOpen ? null : l.id)}
                    className='cursor-pointer border-t hover:bg-gray-50'
                  >
                    <td className='whitespace-nowrap p-2'>
                      {new Date(l.createdAt).toLocaleString()}
                    </td>
                    <td className='p-2'>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs ${kindInfo(l.kind).badge}`}
                      >
                        {kindInfo(l.kind).label}
                      </span>
                    </td>
                    <td className='whitespace-nowrap p-2 font-mono text-xs text-gray-600'>
                      {l.node ?? <span className='text-gray-300'>-</span>}
                    </td>
                    <td className='p-2'>{l.model}</td>
                    <td className='max-w-xs truncate p-2 text-gray-600'>
                      {last ? asText(last.content).slice(0, 120) : ''}
                    </td>
                    <td className='whitespace-nowrap p-2 text-right'>
                      <Tokens log={l} />
                    </td>
                    <td className='whitespace-nowrap p-2 text-right tabular-nums'>
                      <Price log={l} />
                    </td>
                    <td className='whitespace-nowrap p-2 text-right'>
                      {(l.durationMs / 1000).toFixed(1)}s
                    </td>
                    <td className={`p-2 ${l.status === 'ok' ? 'text-green-600' : 'text-red-600'}`}>
                      {l.status}
                    </td>
                    <td className='p-2 text-right'>
                      <button
                        aria-label={`Delete log ${l.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          remove.mutate(l.id);
                        }}
                        className='text-gray-400 hover:text-red-600'
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className='border-t bg-white'>
                      <td colSpan={10}>
                        <Detail log={l} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </main>
  );
}
