import Markdown from '@/components/Markdown';
import type { Role } from '@/services/assistant';
import {
  getInvestigation,
  Hypothesis,
  HypothesisStatus,
  InvestigationView,
  MAX_HYPOTHESES,
  MAX_STATEMENT,
  MAX_TEST,
  resumeInvestigation,
  ReviewDecision,
  reviewInvestigation,
  startInvestigation,
} from '@/services/investigation';
import { getSqlClients } from '@/services/sql';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { FormEvent, useEffect, useState } from 'react';

const SUGGESTIONS = [
  'Why did our assessment campaign completion rate drop?',
  'Did completion drop in our latest campaign, and why?',
];

/** The browser remembers the last investigation, so a pending review survives a reload. */
const lastKey = (clientId: string, role: Role) => `cjai.campaign-investigation.${clientId}.${role}`;

function errorText(e: unknown): string {
  if (isAxiosError(e)) {
    const msg = (e.response?.data as { message?: string | string[] } | undefined)?.message;
    return (Array.isArray(msg) ? msg.join('; ') : msg) ?? e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

const BADGE: Record<HypothesisStatus, { label: string; className: string }> = {
  proposed: { label: 'proposed', className: 'bg-blue-50 text-blue-700' },
  approved: { label: 'to test', className: 'bg-blue-50 text-blue-700' },
  dropped: { label: 'dropped', className: 'bg-gray-100 text-gray-500' },
  supported: { label: '✓ supported', className: 'bg-green-50 text-green-700' },
  rejected: { label: '✗ rejected', className: 'bg-red-50 text-red-700' },
  inconclusive: { label: '? inconclusive', className: 'bg-amber-50 text-amber-800' },
};

interface Draft {
  key: string;
  id?: number;
  statement: string;
  test: string;
  keep: boolean;
}

/** Module 6 deliverable: investigate why campaign completion dropped. */
export default function AssistantInvestigation() {
  const clients = useQuery({ queryKey: ['sql-clients'], queryFn: getSqlClients, retry: false });
  const [clientId, setClientId] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<'start' | 'review' | 'resume' | null>(null);
  const [result, setResult] = useState<InvestigationView | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!clientId && clients.data?.length) setClientId(clients.data[0].id);
  }, [clients.data, clientId]);

  // Reopen the last investigation for this organisation and role, if any.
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

  const go = async (
    call: () => Promise<InvestigationView>,
    kind: 'start' | 'review' | 'resume',
  ) => {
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

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    start(question);
  };

  const review = (decision: ReviewDecision) => {
    if (!result || pending) return;
    void go(() => reviewInvestigation(result.investigationId, decision, clientId, role), 'review');
  };

  const resume = () => {
    if (!result || pending) return;
    void go(() => resumeInvestigation(result.investigationId, clientId, role), 'resume');
  };

  const waiting = result?.status === 'waiting_for_review';
  const shown = result?.hypotheses.filter((h) => h.status !== 'proposed') ?? [];

  return (
    <div className='mx-auto max-w-4xl p-6'>
      <h1 className='text-xl font-semibold text-gray-900'>Assistant (investigation)</h1>
      <p className='mt-1 text-sm text-gray-500'>
        An agent that investigates why campaign completion dropped. It <b>measures</b> the drop,{' '}
        <b>proposes hypotheses</b>, waits for <b>you to review</b> them, <b>tests</b> each one with
        read-only data tools, and writes a <b>report</b> from the evidence. Progress is saved, so a
        review can wait and a stopped run can be resumed.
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
            placeholder='e.g. Why did our campaign completion rate drop?'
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
          {pending === 'start'
            ? 'Measuring the drop and proposing hypotheses…'
            : pending === 'review'
              ? 'Testing the approved hypotheses and writing the report (about a minute)…'
              : 'Resuming from where it stopped…'}
        </p>
      )}
      {error && <p className='mt-6 text-sm text-red-600'>{error}</p>}

      {result && (
        <div className='mt-6 space-y-6'>
          <p className='text-sm text-gray-600'>
            <span className='font-medium text-gray-800'>Question:</span> {result.question}
          </p>

          {result.status === 'stopped' && (
            <div
              role='alert'
              className='flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3'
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

          {result.baseline && (
            <section>
              <h2 className='mb-2 text-sm font-semibold text-gray-700'>1. The drop</h2>
              <div className='rounded-lg border bg-white p-4 text-sm text-gray-700'>
                <p>{result.baseline.summary}</p>
                {result.baseline.dropFound && (
                  <p className='mt-2 text-xs text-gray-500'>
                    Investigating <code>{result.baseline.campaignId}</code>, compared with{' '}
                    {result.baseline.compareWith.map((c) => (
                      <code key={c} className='mr-1'>
                        {c}
                      </code>
                    ))}
                  </p>
                )}
              </div>
            </section>
          )}

          {waiting && (
            <ReviewForm
              key={`${result.investigationId}-${result.rounds}`}
              round={result.rounds}
              proposed={result.hypotheses.filter((h) => h.status === 'proposed')}
              busy={!!pending}
              onSubmit={review}
            />
          )}

          {shown.length > 0 && (
            <section>
              <h2 className='mb-2 text-sm font-semibold text-gray-700'>
                {waiting ? 'Earlier hypotheses' : '2. Hypotheses tested'}
              </h2>
              <ul className='space-y-2'>
                {shown.map((h) => (
                  <HypothesisCard
                    key={h.id}
                    h={h}
                    calls={result.toolCalls.filter((c) => c.hypothesis === h.id)}
                  />
                ))}
              </ul>
            </section>
          )}

          {result.report && (
            <section>
              <h2 className='mb-2 text-sm font-semibold text-gray-700'>3. Report</h2>
              <div className='rounded-lg border bg-white p-4'>
                <Markdown text={result.report} />
              </div>
            </section>
          )}

          <p className='text-xs text-gray-500'>
            {result.modelCalls} Claude calls · {result.toolCalls.length} tool calls
            {result.rounds > 1 && ` · ${result.rounds} rounds of hypotheses`}
            {result.temporaryErrors > 0 &&
              ` · ${result.temporaryErrors} temporary error${result.temporaryErrors === 1 ? '' : 's'} retried`}
          </p>
        </div>
      )}
    </div>
  );
}

/** One hypothesis with its verdict, evidence and the tool calls that tested it. */
function HypothesisCard({ h, calls }: { h: Hypothesis; calls: InvestigationView['toolCalls'] }) {
  const badge = BADGE[h.status];
  return (
    <li className={`rounded-lg border bg-white p-3 ${h.status === 'dropped' ? 'opacity-60' : ''}`}>
      <div className='flex flex-wrap items-center gap-2'>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${badge.className}`}>
          {badge.label}
        </span>
        {h.author === 'reviewer' && (
          <span className='rounded bg-purple-50 px-2 py-0.5 text-xs text-purple-700'>reviewer</span>
        )}
        {h.round > 1 && <span className='text-xs text-gray-400'>round {h.round}</span>}
      </div>
      <p className='mt-1.5 text-sm font-medium text-gray-900'>{h.statement}</p>
      {(h.evidence || h.error) && (
        <p className='mt-1 text-sm text-gray-700'>
          {h.evidence ?? <span className='text-red-600'>Could not be tested: {h.error}</span>}
        </p>
      )}
      {(h.findings || calls.length > 0) && (
        <details className='mt-2 text-xs text-gray-600'>
          <summary className='cursor-pointer text-gray-500'>
            How it was tested ({calls.length} tool call{calls.length === 1 ? '' : 's'})
          </summary>
          <p className='mt-1 text-gray-500'>Test: {h.test}</p>
          <ul className='mt-1 space-y-0.5'>
            {calls.map((c, i) => (
              <li key={i}>
                <code>{c.name}</code>{' '}
                <span className='break-all text-gray-400'>{JSON.stringify(c.input)}</span>
                {c.isError && <span className='text-red-600'> (error)</span>}
              </li>
            ))}
          </ul>
          {h.findings && (
            <div className='mt-2 rounded bg-gray-50 p-2'>
              <Markdown text={h.findings} />
            </div>
          )}
        </details>
      )}
    </li>
  );
}

/** The human check: keep, edit, drop or add hypotheses before anything is tested. */
function ReviewForm({
  round,
  proposed,
  busy,
  onSubmit,
}: {
  round: number;
  proposed: Hypothesis[];
  busy: boolean;
  onSubmit: (d: ReviewDecision) => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    proposed.map((h) => ({
      key: `h${h.id}`,
      id: h.id,
      statement: h.statement,
      test: h.test,
      keep: true,
    })),
  );
  const [problem, setProblem] = useState('');
  const [added, setAdded] = useState(0);

  const update = (key: string, patch: Partial<Draft>) => {
    setProblem('');
    setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  };
  const kept = drafts.filter((d) => d.keep);

  const submit = () => {
    const tooShort = kept.find((d) => d.statement.trim().length < 5 || d.test.trim().length < 5);
    if (tooShort)
      return setProblem('Each kept hypothesis needs a statement and a test (5+ characters).');
    if (kept.length > MAX_HYPOTHESES)
      return setProblem(`Keep at most ${MAX_HYPOTHESES} hypotheses.`);
    onSubmit({
      hypotheses: kept.map((d) => ({
        ...(d.id ? { id: d.id } : {}),
        statement: d.statement.trim(),
        test: d.test.trim(),
      })),
    });
  };

  return (
    <section
      aria-label='Review hypotheses'
      className='rounded-lg border border-blue-200 bg-blue-50/40 p-4'
    >
      <h2 className='text-sm font-semibold text-gray-800'>
        {round > 1 ? `Review round ${round}: new hypotheses` : '2. Review the hypotheses'}
      </h2>
      <p className='mt-1 text-xs text-gray-600'>
        Nothing is tested until you approve. Untick a hypothesis to drop it, edit any text, or add
        your own.
      </p>
      <ul className='mt-3 space-y-3'>
        {drafts.map((d, i) => (
          <li
            key={d.key}
            className={`rounded-md border bg-white p-3 ${d.keep ? '' : 'opacity-50'}`}
          >
            <label className='flex items-center gap-2 text-xs font-medium text-gray-700'>
              <input
                type='checkbox'
                checked={d.keep}
                onChange={(e) => update(d.key, { keep: e.target.checked })}
                aria-label={`Keep hypothesis ${i + 1}`}
              />
              {d.id ? `Hypothesis ${i + 1}` : `Your hypothesis ${i + 1}`}
            </label>
            <textarea
              aria-label={`Statement ${i + 1}`}
              value={d.statement}
              maxLength={MAX_STATEMENT}
              onChange={(e) => update(d.key, { statement: e.target.value })}
              disabled={!d.keep}
              rows={2}
              className='mt-2 w-full rounded border px-2 py-1 text-sm'
            />
            <textarea
              aria-label={`Test ${i + 1}`}
              value={d.test}
              maxLength={MAX_TEST}
              onChange={(e) => update(d.key, { test: e.target.value })}
              disabled={!d.keep}
              rows={2}
              className='mt-1 w-full rounded border px-2 py-1 text-xs text-gray-600'
            />
          </li>
        ))}
      </ul>
      {problem && <p className='mt-2 text-sm text-red-600'>{problem}</p>}
      <div className='mt-3 flex flex-wrap items-center gap-2'>
        <button
          type='button'
          onClick={() => {
            setAdded((n) => n + 1);
            setDrafts((ds) => [...ds, { key: `new${added}`, statement: '', test: '', keep: true }]);
          }}
          disabled={busy}
          className='rounded-md border bg-white px-3 py-1.5 text-sm text-gray-700 disabled:opacity-50'
        >
          Add hypothesis
        </button>
        <button
          type='button'
          onClick={submit}
          disabled={busy}
          className='rounded-md bg-blue-600 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50'
        >
          {busy
            ? 'Testing…'
            : kept.length
              ? `Approve & test ${kept.length}`
              : 'Test none, write the report'}
        </button>
      </div>
    </section>
  );
}
