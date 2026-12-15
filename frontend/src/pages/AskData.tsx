import { askData, getSqlClients, SqlAnswer } from '@/services/sql';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { FormEvent, useEffect, useState } from 'react';

const SUGGESTIONS = [
  "Show participants who haven't completed their assessments.",
  'Average Decision Quality score by department',
  'Who scored in the top quarter on Strategic Vision?',
  'How many assignments expired this year?',
];

interface Entry {
  id: number;
  question: string;
  clientName: string;
  answer?: SqlAnswer;
  error?: string;
}

function errorText(e: unknown): string {
  if (isAxiosError(e)) {
    const msg = (e.response?.data as { message?: string } | undefined)?.message;
    return msg ?? e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

function formatCell(v: unknown): string {
  if (v === null || v === undefined) return '—';
  return String(v);
}

function ResultTable({ answer }: { answer: SqlAnswer }) {
  if (answer.rows.length === 0) {
    return <p className='mt-2 text-sm text-gray-500'>No rows matched.</p>;
  }
  return (
    <div className='mt-2 max-h-96 overflow-auto rounded-lg border'>
      <table className='min-w-full text-sm'>
        <thead className='sticky top-0 bg-gray-50 text-left text-xs uppercase text-gray-500'>
          <tr>
            {answer.columns.map((c) => (
              <th key={c} className='px-3 py-2 font-medium'>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className='divide-y'>
          {answer.rows.map((row, i) => (
            <tr key={i} className='hover:bg-gray-50'>
              {answer.columns.map((c) => (
                <td key={c} className='whitespace-nowrap px-3 py-1.5 text-gray-700'>
                  {formatCell(row[c])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AnswerView({ entry }: { entry: Entry }) {
  const { answer, error } = entry;
  if (error) {
    return <p className='mt-2 text-sm text-red-600'>{error}</p>;
  }
  if (!answer) {
    return <p className='mt-2 text-sm text-gray-400'>Writing SQL…</p>;
  }
  if (answer.status === 'cannot_answer') {
    return (
      <p className='mt-2 text-sm text-amber-700'>
        This data can&apos;t answer that: {answer.reason}
      </p>
    );
  }
  return (
    <>
      {answer.status === 'failed' && (
        <p className='mt-2 text-sm text-red-600'>
          No working query after {answer.attempts} attempts: {answer.reason}
        </p>
      )}
      {answer.status === 'answered' && (
        <>
          <p className='mt-2 text-sm text-gray-700'>{answer.explanation}</p>
          <p className='mt-1 text-xs text-gray-500'>
            {answer.rowCount} row{answer.rowCount === 1 ? '' : 's'}
            {answer.truncated && ' (first 100 shown; there are more)'}
            {answer.attempts > 1 && ` · fixed after ${answer.attempts - 1} failed attempt(s)`}
          </p>
          <ResultTable answer={answer} />
        </>
      )}
      {answer.sql && (
        <details className='mt-2 text-sm' open={answer.status === 'failed'}>
          <summary className='cursor-pointer text-xs text-gray-500'>SQL</summary>
          <pre className='mt-1 overflow-auto rounded-lg bg-gray-900 p-3 text-xs text-gray-100'>
            {answer.sql}
          </pre>
        </details>
      )}
    </>
  );
}

export default function AskData() {
  const clients = useQuery({ queryKey: ['sql-clients'], queryFn: getSqlClients, retry: false });
  const [clientId, setClientId] = useState('');
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);

  useEffect(() => {
    if (!clientId && clients.data?.length) setClientId(clients.data[0].id);
  }, [clients.data, clientId]);

  const ask = async (question: string) => {
    const q = question.trim();
    if (!q || !clientId || pending) return;
    const id = Date.now();
    const clientName = clients.data?.find((c) => c.id === clientId)?.name ?? clientId;
    setEntries((prev) => [{ id, question: q, clientName }, ...prev]);
    setInput('');
    setPending(true);
    try {
      const answer = await askData(q, clientId);
      setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, answer } : e)));
    } catch (e) {
      setEntries((prev) => prev.map((x) => (x.id === id ? { ...x, error: errorText(e) } : x)));
    } finally {
      setPending(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(input);
  };

  return (
    <div className='mx-auto max-w-5xl p-6'>
      <h1 className='text-xl font-semibold text-gray-900'>Ask Data</h1>
      <p className='mt-1 text-sm text-gray-500'>
        Ask about participants, assignments and scores. Claude writes the SQL; it runs read-only on
        your organisation&apos;s data only.
      </p>

      <form onSubmit={onSubmit} className='mt-4 space-y-3'>
        <label className='flex items-center gap-2 text-sm text-gray-700'>
          Organisation
          <select
            aria-label='Organisation'
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            className='rounded-md border px-2 py-1 text-sm'
            disabled={!clients.data}
          >
            {clients.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {clients.isError && (
            <span className='text-red-600'>
              Could not load organisations: {errorText(clients.error)}
            </span>
          )}
        </label>
        <div className='flex gap-2'>
          <input
            aria-label='Question'
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder='e.g. Who has an expired assessment?'
            className='flex-1 rounded-md border px-3 py-2 text-sm'
          />
          <button
            type='submit'
            disabled={!input.trim() || !clientId || pending}
            className='rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
          >
            {pending ? 'Asking…' : 'Ask'}
          </button>
        </div>
        <div className='flex flex-wrap gap-2'>
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type='button'
              onClick={() => void ask(s)}
              disabled={!clientId || pending}
              className='rounded-full border px-3 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50'
            >
              {s}
            </button>
          ))}
        </div>
      </form>

      <ul className='mt-6 space-y-4'>
        {entries.map((e) => (
          <li key={e.id} className='rounded-lg border bg-white p-4'>
            <div className='flex items-baseline justify-between gap-3'>
              <p className='font-medium text-gray-900'>{e.question}</p>
              <span className='shrink-0 text-xs text-gray-400'>{e.clientName}</span>
            </div>
            <AnswerView entry={e} />
          </li>
        ))}
      </ul>
    </div>
  );
}
