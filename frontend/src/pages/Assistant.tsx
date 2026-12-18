import Markdown from '@/components/Markdown';
import {
  AssistantReply,
  buildHistory,
  chatWithAssistant,
  MAX_MESSAGE_CHARS,
  Role,
  ToolCallView,
} from '@/services/assistant';
import { getSqlClients } from '@/services/sql';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';

const SUGGESTIONS = [
  "Who hasn't started their assessment in the current campaign?",
  'Average Decision Quality score by department',
  "Who in Finance hasn't finished, and what are their latest scores?",
  'Who is in the Astrology department?',
];

interface Entry {
  id: number;
  question: string;
  reply?: AssistantReply;
  error?: string;
}

function errorText(e: unknown): string {
  if (isAxiosError(e)) {
    const msg = (e.response?.data as { message?: string | string[] } | undefined)?.message;
    return (Array.isArray(msg) ? msg.join('; ') : msg) ?? e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Tool output is JSON text; show it indented when it is. */
function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function ToolCall({ call }: { call: ToolCallView }) {
  return (
    <li
      className={`rounded-md border p-2 ${call.isError ? 'border-red-200 bg-red-50' : 'bg-white'}`}
    >
      <div className='flex items-center justify-between gap-2'>
        <code className='text-xs font-semibold text-gray-800'>{call.name}</code>
        <span className={`text-xs ${call.isError ? 'text-red-700' : 'text-gray-400'}`}>
          {call.isError ? 'error · ' : ''}
          {call.attempts === 0 && 'not run · '}
          {call.attempts > 1 && `${call.attempts} tries · `}
          {call.durationMs} ms
        </span>
      </div>
      <p className='mt-1 break-all font-mono text-xs text-gray-600'>{JSON.stringify(call.input)}</p>
      <details className='mt-1'>
        <summary className='cursor-pointer text-xs text-gray-500'>Result</summary>
        <pre className='mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-gray-900 p-2 text-xs text-gray-100'>
          {pretty(call.output)}
        </pre>
      </details>
    </li>
  );
}

/** What Claude did to get the answer, grouped by Claude call ("round"). */
function ToolSteps({ reply }: { reply: AssistantReply }) {
  const { toolCalls, turns } = reply;
  if (toolCalls.length === 0) {
    return <p className='mt-2 text-xs text-gray-400'>No tools used · 1 Claude call</p>;
  }
  const rounds = [...new Set(toolCalls.map((c) => c.turn))];
  const errors = toolCalls.filter((c) => c.isError).length;
  return (
    <details className='mt-3 rounded-lg border bg-gray-50 p-2'>
      <summary className='cursor-pointer text-xs text-gray-600'>
        Used {toolCalls.length} tool call{toolCalls.length === 1 ? '' : 's'} in {rounds.length}{' '}
        round{rounds.length === 1 ? '' : 's'} · {turns} Claude call{turns === 1 ? '' : 's'}
        {errors > 0 && (
          <span className='text-red-600'>
            {' '}
            · {errors} error{errors === 1 ? '' : 's'}
          </span>
        )}
      </summary>
      <ol className='mt-2 space-y-3'>
        {rounds.map((turn) => (
          <li key={turn}>
            <p className='mb-1 text-xs font-medium text-gray-500'>Round {turn}</p>
            <ul className='space-y-1.5'>
              {toolCalls
                .filter((c) => c.turn === turn)
                .map((c, i) => (
                  <ToolCall key={i} call={c} />
                ))}
            </ul>
          </li>
        ))}
      </ol>
    </details>
  );
}

export default function Assistant() {
  const clients = useQuery({ queryKey: ['sql-clients'], queryFn: getSqlClients, retry: false });
  const [clientId, setClientId] = useState('');
  // Least access by default.
  const [role, setRole] = useState<Role>('viewer');
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!clientId && clients.data?.length) setClientId(clients.data[0].id);
  }, [clients.data, clientId]);

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [entries, pending]);

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || !clientId || pending) return;
    const messages = buildHistory(entries, q);
    const id = Date.now();
    setEntries((prev) => [...prev, { id, question: q }]);
    setInput('');
    setPending(true);
    try {
      const reply = await chatWithAssistant(messages, clientId, role);
      setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, reply } : e)));
    } catch (e) {
      setEntries((prev) => prev.map((x) => (x.id === id ? { ...x, error: errorText(e) } : x)));
    } finally {
      setPending(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };

  // Enter sends; Shift+Enter starts a new line.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(input);
    }
  };

  // Another organisation means other data: start a fresh conversation.
  // A different role means different tools: start fresh too.
  const switchRole = (r: Role) => {
    setRole(r);
    setEntries([]);
  };

  const switchClient = (id: string) => {
    setClientId(id);
    setEntries([]);
  };

  return (
    <div className='mx-auto flex h-full max-w-4xl flex-col p-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-xl font-semibold text-gray-900'>Assistant</h1>
          <p className='mt-1 text-sm text-gray-500'>
            Ask about your people&apos;s assessments. Claude picks tools to look up participants,
            scores, reports and data, and only ever sees your organisation.
          </p>
        </div>
        <div className='flex items-center gap-2'>
          <label className='flex items-center gap-2 text-sm text-gray-700'>
            Organisation
            <select
              aria-label='Organisation'
              value={clientId}
              onChange={(e) => switchClient(e.target.value)}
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
          <label className='flex items-center gap-2 text-sm text-gray-700'>
            Role
            <select
              aria-label='Role'
              value={role}
              onChange={(e) => switchRole(e.target.value as Role)}
              className='rounded-md border px-2 py-1 text-sm'
              disabled={pending}
              title='viewer: read data only. admin: can also send reminders.'
            >
              <option value='viewer'>Viewer</option>
              <option value='admin'>Admin</option>
            </select>
          </label>
          <button
            type='button'
            onClick={() => setEntries([])}
            disabled={entries.length === 0 || pending}
            className='rounded-md border px-3 py-1 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-50'
          >
            New conversation
          </button>
        </div>
      </div>
      {clients.isError && (
        <p className='mt-2 text-sm text-red-600'>
          Could not load organisations: {errorText(clients.error)}
        </p>
      )}

      <div className='mt-4 flex-1 space-y-4 overflow-auto' aria-live='polite'>
        {entries.length === 0 && (
          <div className='rounded-lg border border-dashed p-6 text-center'>
            <p className='text-sm text-gray-500'>Try one of these:</p>
            <div className='mt-3 flex flex-wrap justify-center gap-2'>
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type='button'
                  onClick={() => void send(s)}
                  disabled={!clientId || pending}
                  className='rounded-full border bg-white px-3 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50'
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {entries.map((e) => (
          <div key={e.id} className='space-y-2'>
            <div className='flex justify-end'>
              <p className='max-w-[80%] whitespace-pre-wrap rounded-2xl bg-blue-600 px-4 py-2 text-sm text-white'>
                {e.question}
              </p>
            </div>
            <div className='rounded-2xl border bg-white px-4 py-3'>
              {e.error ? (
                <p className='text-sm text-red-600'>{e.error}</p>
              ) : e.reply ? (
                <>
                  <Markdown text={e.reply.reply} />
                  <ToolSteps reply={e.reply} />
                </>
              ) : (
                <p className='text-sm text-gray-400'>Thinking and using tools…</p>
              )}
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <form onSubmit={onSubmit} className='mt-4 flex gap-2'>
        <textarea
          aria-label='Message'
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          rows={2}
          maxLength={MAX_MESSAGE_CHARS}
          placeholder='e.g. Who in Operations has an expired assessment?'
          className='flex-1 resize-none rounded-md border px-3 py-2 text-sm'
        />
        <button
          type='submit'
          disabled={!input.trim() || !clientId || pending}
          className='self-end rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
        >
          {pending ? 'Working…' : 'Send'}
        </button>
      </form>
    </div>
  );
}
