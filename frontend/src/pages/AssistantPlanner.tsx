import Markdown from '@/components/Markdown';
import PlanView from '@/components/PlanView';
import type { Role } from '@/services/assistant';
import { investigate, PlannerAnswer } from '@/services/planner';
import { getSqlClients } from '@/services/sql';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { FormEvent, useEffect, useState } from 'react';

const SUGGESTIONS = [
  'Why is the current campaign completing more slowly than earlier assignments?',
  'Which departments are furthest behind on their assessments, and why?',
  'Are expired assessments concentrated in particular levels or assessments?',
];

function errorText(e: unknown): string {
  if (isAxiosError(e)) {
    const msg = (e.response?.data as { message?: string | string[] } | undefined)?.message;
    return (Array.isArray(msg) ? msg.join('; ') : msg) ?? e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Module 6 step 4: an agent that plans, gathers evidence step by step, then answers. */
export default function AssistantPlanner() {
  const clients = useQuery({ queryKey: ['sql-clients'], queryFn: getSqlClients, retry: false });
  const [clientId, setClientId] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<PlannerAnswer | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!clientId && clients.data?.length) setClientId(clients.data[0].id);
  }, [clients.data, clientId]);

  const run = async (q: string) => {
    const text = q.trim();
    if (!text || !clientId || pending) return;
    setQuestion(text);
    setPending(true);
    setResult(null);
    setError('');
    try {
      setResult(await investigate(text, clientId, role));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void run(question);
  };

  return (
    <div className='mx-auto max-w-4xl p-6'>
      <h1 className='text-xl font-semibold text-gray-900'>Assistant (planner)</h1>
      <p className='mt-1 text-sm text-gray-500'>
        An agent that <b>plans</b> before it acts: Claude writes an investigation plan, carries out
        each step with read-only tools, reviews the results after every step (and may change the
        rest of the plan), then answers from the evidence.
      </p>

      <form onSubmit={onSubmit} className='mt-4 space-y-3'>
        <div className='flex flex-wrap items-center gap-3 text-sm text-gray-700'>
          <label className='flex items-center gap-2'>
            Organisation
            <select
              aria-label='Organisation'
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              className='rounded-md border px-2 py-1 text-sm'
              disabled={!clients.data || pending}
            >
              {clients.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex items-center gap-2'>
            Role
            <select
              aria-label='Role'
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className='rounded-md border px-2 py-1 text-sm'
              disabled={pending}
            >
              <option value='viewer'>Viewer</option>
              <option value='admin'>Admin</option>
            </select>
          </label>
        </div>
        <div className='flex gap-2'>
          <input
            aria-label='Question'
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder='e.g. Why is the current campaign completing slowly?'
            className='flex-1 rounded-md border px-3 py-2 text-sm'
          />
          <button
            type='submit'
            disabled={!question.trim() || !clientId || pending}
            className='rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
          >
            {pending ? 'Investigating…' : 'Investigate'}
          </button>
        </div>
        <div className='flex flex-wrap gap-2'>
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type='button'
              onClick={() => void run(s)}
              disabled={!clientId || pending}
              className='rounded-full border px-3 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50'
            >
              {s}
            </button>
          ))}
        </div>
      </form>

      {pending && (
        <p className='mt-6 text-sm text-gray-500'>
          Planning, then working through each step. This takes a little while…
        </p>
      )}
      {error && <p className='mt-6 text-sm text-red-600'>{error}</p>}

      {result && (
        <div className='mt-6 grid gap-6 md:grid-cols-2'>
          <section>
            <h2 className='mb-2 text-sm font-semibold text-gray-700'>The plan</h2>
            <PlanView result={result} />
            <p className='mt-2 text-xs text-gray-500'>
              {result.plan.filter((s) => s.status === 'done').length} steps carried out
              {result.replans > 0 &&
                ` · plan revised ${result.replans} time${result.replans === 1 ? '' : 's'}`}
              {' · '}
              {result.toolCalls.length} tool calls · {result.modelCalls} Claude calls
            </p>
          </section>
          <section>
            <h2 className='mb-2 text-sm font-semibold text-gray-700'>Answer</h2>
            <div className='rounded-lg border bg-white p-4'>
              <Markdown text={result.answer} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
