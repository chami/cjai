import { clearLogs, deleteLog, listLogs, LlmLog } from '@/services/logs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';

const asText = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c, null, 2));

function Detail({ log }: { log: LlmLog }) {
  return (
    <div className='space-y-3 p-3 text-xs'>
      {log.system && (
        <section>
          <h3 className='mb-1 font-semibold uppercase text-gray-500'>system</h3>
          <pre className='whitespace-pre-wrap rounded bg-gray-50 p-2'>{log.system}</pre>
        </section>
      )}
      {log.messages.map((m, i) => (
        <section key={i}>
          <h3 className='mb-1 font-semibold uppercase text-gray-500'>{m.role}</h3>
          <pre className='whitespace-pre-wrap rounded bg-gray-50 p-2'>{asText(m.content)}</pre>
        </section>
      ))}
      <section>
        <h3 className='mb-1 font-semibold uppercase text-gray-500'>response</h3>
        <pre className='whitespace-pre-wrap rounded bg-blue-50 p-2'>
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
  const logs = useQuery({ queryKey: ['llm-logs'], queryFn: listLogs, retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ['llm-logs'] });
  const remove = useMutation({ mutationFn: deleteLog, onSuccess: refresh });
  const clear = useMutation({ mutationFn: clearLogs, onSuccess: refresh });

  return (
    <main className='mx-auto max-w-6xl p-8'>
      <div className='mb-6 flex items-start justify-between'>
        <div>
          <h1 className='text-2xl font-bold'>AI Logs</h1>
          <p className='text-gray-500'>Every message sent to an AI model, and what came back.</p>
        </div>
        <div className='flex gap-2'>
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
      {logs.data?.length === 0 && <p className='text-sm text-gray-500'>No logs yet.</p>}

      {!!logs.data?.length && (
        <table className='w-full border bg-white text-sm'>
          <thead className='bg-gray-50 text-left text-xs uppercase text-gray-500'>
            <tr>
              <th className='p-2'>Time</th>
              <th className='p-2'>Model</th>
              <th className='p-2'>Last message</th>
              <th className='p-2 text-right'>Tokens in / out</th>
              <th className='p-2 text-right'>Duration</th>
              <th className='p-2'>Status</th>
              <th className='p-2' />
            </tr>
          </thead>
          <tbody>
            {logs.data.map((l) => {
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
                    <td className='p-2'>{l.model}</td>
                    <td className='max-w-xs truncate p-2 text-gray-600'>
                      {last ? asText(last.content).slice(0, 120) : ''}
                    </td>
                    <td className='whitespace-nowrap p-2 text-right'>
                      {l.inputTokens ?? '-'} / {l.outputTokens ?? '-'}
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
                      <td colSpan={7}>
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
