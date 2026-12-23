import Markdown from '@/components/Markdown';
import PlanView from '@/components/PlanView';
import type { Role } from '@/services/assistant';
import {
  getInvestigation,
  RecoveryView,
  resumeInvestigation,
  startInvestigation,
} from '@/services/recovery';
import { getSqlClients } from '@/services/sql';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { FormEvent, useEffect, useState } from 'react';

const SUGGESTIONS = [
  'Why is the current campaign completing more slowly than earlier assignments?',
  'Which departments are furthest behind on their assessments, and why?',
];

/** The browser remembers the last investigation, so it can be resumed later. */
const lastKey = (clientId: string, role: Role) => `cjai.investigation.${clientId}.${role}`;

function errorText(e: unknown): string {
  if (isAxiosError(e)) {
    const msg = (e.response?.data as { message?: string | string[] } | undefined)?.message;
    return (Array.isArray(msg) ? msg.join('; ') : msg) ?? e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Module 6 step 5: the planning agent with retries, fallbacks and resume. */
export default function AssistantRecovery() {
  const clients = useQuery({ queryKey: ['sql-clients'], queryFn: getSqlClients, retry: false });
  const [clientId, setClientId] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<'start' | 'resume' | null>(null);
  const [result, setResult] = useState<RecoveryView | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!clientId && clients.data?.length) setClientId(clients.data[0].id);
  }, [clients.data, clientId]);

  // Show the last investigation for this organisation and role, if any.
  useEffect(() => {
    if (!clientId) return;
    const id = localStorage.getItem(lastKey(clientId, role));
    setResult(null);
    if (!id) return;
    let current = true;
    getInvestigation(id, clientId, role)
      .then((r) => current && setResult(r))
      .catch(() => localStorage.removeItem(lastKey(clientId, role)));
    return () => {
      current = false;
    };
  }, [clientId, role]);

  const go = async (call: () => Promise<RecoveryView>, kind: 'start' | 'resume') => {
    setPending(kind);
    setError('');
    try {
      const r = await call();
      localStorage.setItem(lastKey(clientId, role), r.investigationId);
      setResult(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(null);
    }
  };

  const start = (q: string) => {
    const text = q.trim();
    if (!text || !clientId || pending) return;
    setQuestion(text);
    setResult(null);
    void go(() => startInvestigation(text, clientId, role), 'start');
  };

  const resume = () => {
    if (!result || pending) return;
    void go(() => resumeInvestigation(result.investigationId, clientId, role), 'resume');
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    start(question);
  };

  return (
    <div className='mx-auto max-w-4xl p-6'>
      <h1 className='text-xl font-semibold text-gray-900'>Assistant (recovery)</h1>
      <p className='mt-1 text-sm text-gray-500'>
        The planning agent, made robust: a step that fails for a <b>temporary</b> reason (Claude
        busy, rate limited) is <b>retried</b>; a step that fails for good is <b>marked failed</b>{' '}
        and worked around; and if the run still stops, its progress is saved so you can{' '}
        <b>resume</b> it from where it stopped.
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
              disabled={!clients.data || !!pending}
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
              disabled={!!pending}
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
            disabled={!question.trim() || !clientId || !!pending}
            className='rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
          >
            {pending === 'start' ? 'Investigating…' : 'Investigate'}
          </button>
        </div>
        <div className='flex flex-wrap gap-2'>
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type='button'
              onClick={() => start(s)}
              disabled={!clientId || !!pending}
              className='rounded-full border px-3 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50'
            >
              {s}
            </button>
          ))}
        </div>
      </form>

      {pending && (
        <p className='mt-6 text-sm text-gray-500'>
          {pending === 'resume' ? 'Resuming from where it stopped…' : 'Planning and investigating…'}
        </p>
      )}
      {error && <p className='mt-6 text-sm text-red-600'>{error}</p>}

      {result && (
        <>
          {result.status === 'stopped' && (
            <div
              role='alert'
              className='mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3'
            >
              <div className='text-sm text-amber-900'>
                <p className='font-medium'>
                  Stopped at <code>{result.stoppedAt}</code>. Everything before it is saved.
                </p>
                <p className='mt-0.5'>{result.error}</p>
              </div>
              <button
                type='button'
                onClick={resume}
                disabled={!!pending}
                className='rounded-md bg-amber-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
              >
                {pending === 'resume' ? 'Resuming…' : 'Resume'}
              </button>
            </div>
          )}
          <div className='mt-6 grid gap-6 md:grid-cols-2'>
            <section>
              <h2 className='mb-2 text-sm font-semibold text-gray-700'>The plan</h2>
              <PlanView result={result} />
              <p className='mt-2 text-xs text-gray-500'>
                {result.plan.filter((s) => s.status === 'done').length} steps done
                {result.plan.some((s) => s.status === 'failed') &&
                  ` · ${result.plan.filter((s) => s.status === 'failed').length} failed`}
                {result.temporaryErrors > 0 &&
                  ` · ${result.temporaryErrors} temporary error${result.temporaryErrors === 1 ? '' : 's'} retried`}
                {' · '}
                {result.modelCalls} Claude calls
              </p>
            </section>
            <section>
              <h2 className='mb-2 text-sm font-semibold text-gray-700'>Answer</h2>
              <div className='rounded-lg border bg-white p-4'>
                {result.answer ? (
                  <Markdown text={result.answer} />
                ) : (
                  <p className='text-sm text-gray-500'>
                    {result.status === 'stopped'
                      ? 'Not written yet: resume the investigation to finish it.'
                      : 'No answer.'}
                  </p>
                )}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
