import { env } from '@/config/env';
import { getHealth } from '@/services/api';
import { ChatStreamError, getClaudeConfig, streamChat } from '@/services/claude';
import { conversationTotals, useChats } from '@/store/chats';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';

const PRESETS: { label: string; prompt: string }[] = [
  { label: 'Default (no system prompt)', prompt: '' },
  {
    label: 'Air line booking assistant',
    prompt:
      'You are a helpful assistant. You are an expert in air line booking and travel. If you dont know the answer, say so and do not make up an answer.',
  },
  {
    label: 'Concise assistant',
    prompt: 'You are a helpful assistant. Answer in as few words as accurately possible.',
  },
  {
    label: 'Code reviewer',
    prompt:
      'You are a senior engineer reviewing code. Point out bugs, security issues and unclear naming first, then suggest improvements. Show corrected snippets.',
  },
  {
    label: 'Socratic tutor',
    prompt:
      'You are a patient tutor. Do not give the answer directly; guide the learner with short questions and hints.',
  },
];

const usd = (n: number) => (n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(n < 1 ? 4 : 2)}`);
const num = (n: number) => n.toLocaleString();

function errorText(err: unknown): string {
  if (err instanceof ChatStreamError) {
    if (err.status === 429) return 'Rate limit reached. Wait a moment and try again.';
    if (err.status === 503)
      return 'Claude is not configured (set ANTHROPIC_API_KEY on the backend).';
    return err.message;
  }
  if (err instanceof TypeError) return 'Cannot reach the API. Is the backend running?';
  return 'Something went wrong. Please try again.';
}

export default function Chat() {
  const { conversations, activeId, newChat, select, remove, patch, setMessages } = useChats();
  const conv = conversations.find((c) => c.id === activeId) ?? conversations[0];

  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const health = useQuery({ queryKey: ['health'], queryFn: getHealth, retry: false });
  const config = useQuery({ queryKey: ['claude-config'], queryFn: getClaudeConfig, retry: false });

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [conv.messages, streaming]);

  useEffect(() => setError(null), [conv.id]);

  const model = conv.model ?? config.data?.defaultModel;
  const modelInfo = config.data?.models.find((m) => m.id === model);
  const totals = conversationTotals(conv);
  const lastUsage = [...conv.messages].reverse().find((m) => m.usage)?.usage;
  const contextWindow = conv.contextWindow ?? modelInfo?.contextWindow;
  // Input of the last call plus its reply is roughly what the next call starts with.
  const contextUsed = lastUsage ? lastUsage.inputTokens + lastUsage.outputTokens : 0;
  const contextPct = contextWindow ? Math.min(100, (contextUsed / contextWindow) * 100) : 0;

  const submit = async () => {
    const text = input.trim();
    if (!text || streaming) return;
    const id = conv.id;

    const history = conv.messages
      .filter((m) => !m.incomplete)
      .map(({ role, content }) => ({ role, content }));
    const request = {
      messages: [...history, { role: 'user' as const, content: text }],
      system: conv.system || undefined,
      model: conv.model,
    };

    setMessages(id, (m) => [
      ...m,
      { role: 'user', content: text },
      { role: 'assistant', content: '', incomplete: true },
    ]);
    if (conv.messages.length === 0) patch(id, { title: text.slice(0, 40) });
    setInput('');
    setError(null);
    setStreaming(true);

    const abort = new AbortController();
    abortRef.current = abort;
    const updateLast = (fn: (c: string) => Partial<(typeof conv.messages)[number]>) =>
      setMessages(id, (m) => {
        const last = m[m.length - 1];
        return [...m.slice(0, -1), { ...last, ...fn(last.content) }];
      });

    try {
      const done = await streamChat(request, {
        signal: abort.signal,
        onDelta: (t) => updateLast((c) => ({ content: c + t })),
        onTool: (tool) => {
          if (tool.isError) return;
          try {
            const { imageUrl } = JSON.parse(tool.output) as { imageUrl?: string };
            if (!imageUrl) return;
            setMessages(id, (m) => {
              const last = m[m.length - 1];
              return [...m.slice(0, -1), { ...last, images: [...(last.images ?? []), imageUrl] }];
            });
          } catch {
            // Not an image result; nothing to render.
          }
        },
      });
      updateLast(() => ({ incomplete: false, usage: done.usage, model: done.model }));
      patch(id, { contextWindow: done.contextWindow });
      if (done.trimmed > 0)
        setError(
          `Context budget reached: the ${done.trimmed} oldest message(s) were left out of this request.`,
        );
    } catch (err) {
      const stopped = abort.signal.aborted;
      if (!stopped) setError(errorText(err));
      // Drop an empty placeholder; keep partial text but flag it.
      setMessages(id, (m) => {
        const last = m[m.length - 1];
        return last.content ? m : m.slice(0, -1);
      });
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  const status = health.isLoading ? 'checking…' : health.isError ? 'unreachable' : 'ok';

  return (
    <div className='flex h-screen'>
      <aside className='hidden w-64 shrink-0 flex-col border-r bg-gray-50 p-3 md:flex'>
        <button
          onClick={newChat}
          disabled={streaming}
          className='mb-3 rounded-lg bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50'
        >
          + New chat
        </button>
        <ul className='flex-1 space-y-1 overflow-y-auto' aria-label='Conversations'>
          {conversations.map((c) => (
            <li
              key={c.id}
              className={
                'group flex items-center justify-between rounded-lg px-2 py-1.5 text-sm ' +
                (c.id === conv.id ? 'bg-blue-100' : 'hover:bg-gray-200')
              }
            >
              <button
                className='flex-1 truncate text-left'
                disabled={streaming}
                onClick={() => select(c.id)}
              >
                {c.title}
              </button>
              <button
                aria-label={`Delete ${c.title}`}
                disabled={streaming}
                className='ml-2 hidden text-gray-400 hover:text-red-600 group-hover:inline'
                onClick={() => remove(c.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className='mx-auto flex min-w-0 max-w-3xl flex-1 flex-col p-4'>
        <header className='flex items-center justify-between border-b pb-3'>
          <h1 className='text-xl font-semibold'>cjai</h1>
          <div className='flex items-center gap-3 text-sm text-gray-500'>
            <button className='underline' onClick={() => setShowSettings((s) => !s)}>
              {showSettings ? 'Hide settings' : 'Settings'}
            </button>
            <span data-testid='api-status'>API: {status}</span>
          </div>
        </header>

        {showSettings && (
          <section className='space-y-2 border-b py-3 text-sm' aria-label='Conversation settings'>
            <div className='flex flex-wrap items-center gap-2'>
              <label htmlFor='model'>Model</label>
              <select
                id='model'
                className='rounded border px-2 py-1'
                value={model ?? ''}
                disabled={streaming || !config.data}
                onChange={(e) => patch(conv.id, { model: e.target.value })}
              >
                {config.data?.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} (${m.inputPerMTok}/${m.outputPerMTok} per MTok)
                  </option>
                ))}
              </select>
              <label htmlFor='preset'>Preset</label>
              <select
                id='preset'
                className='rounded border px-2 py-1'
                value=''
                onChange={(e) => {
                  const p = PRESETS[Number(e.target.value)];
                  if (p) patch(conv.id, { system: p.prompt });
                }}
              >
                <option value='' disabled>
                  Choose…
                </option>
                {PRESETS.map((p, i) => (
                  <option key={p.label} value={i}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <label htmlFor='system' className='block'>
              System prompt
            </label>
            <textarea
              id='system'
              rows={3}
              className='w-full rounded border p-2'
              placeholder='Instructions that shape every reply in this conversation'
              value={conv.system}
              onChange={(e) => patch(conv.id, { system: e.target.value })}
            />
          </section>
        )}

        <main className='flex-1 space-y-3 overflow-y-auto py-4'>
          {conv.messages.length === 0 && (
            <p className='text-center text-gray-400'>
              Send a message to start chatting with Claude.
            </p>
          )}
          {conv.messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
              <div className='max-w-[80%]'>
                <div
                  className={
                    'whitespace-pre-wrap rounded-2xl px-4 py-2 ' +
                    (m.role === 'user' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-900')
                  }
                >
                  {m.content ||
                    (streaming && i === conv.messages.length - 1 && !m.images?.length ? '…' : '')}
                  {m.images?.map((src) => (
                    <img
                      key={src}
                      src={`${env.apiBaseUrl}${src}`}
                      alt='Generated city'
                      className='mt-2 max-h-96 rounded-lg'
                    />
                  ))}
                </div>
                {m.usage && (
                  <p className='mt-1 text-xs text-gray-400' data-testid='message-usage'>
                    {num(m.usage.inputTokens)} in · {num(m.usage.outputTokens)} out ·{' '}
                    {usd(m.usage.costUsd)}
                  </p>
                )}
                {m.incomplete && !streaming && m.content && (
                  <p className='mt-1 text-xs text-amber-600'>Reply was interrupted.</p>
                )}
              </div>
            </div>
          ))}
          {error && (
            <p role='alert' className='text-sm text-red-600'>
              {error}
            </p>
          )}
          <div ref={bottomRef} />
        </main>

        <div className='border-t pt-2 text-xs text-gray-500' data-testid='usage-bar'>
          <div className='flex justify-between'>
            <span>
              Context {num(contextUsed)}
              {contextWindow ? ` / ${num(contextWindow)}` : ''} tokens
            </span>
            <span>
              Conversation: {num(totals.inputTokens)} in · {num(totals.outputTokens)} out ·{' '}
              {usd(totals.costUsd)}
            </span>
          </div>
          <div
            className='mt-1 h-1.5 overflow-hidden rounded bg-gray-200'
            role='progressbar'
            aria-label='Context window used'
            aria-valuenow={Math.round(contextPct)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={'h-full ' + (contextPct > 80 ? 'bg-red-500' : 'bg-blue-500')}
              style={{ width: `${Math.max(contextPct, contextUsed ? 1 : 0)}%` }}
            />
          </div>
        </div>

        <form onSubmit={onSubmit} className='mt-2 flex gap-2'>
          <textarea
            aria-label='Message'
            className='flex-1 resize-none rounded-lg border p-2 focus:outline-none focus:ring-2 focus:ring-blue-500'
            rows={2}
            placeholder='Type a message… (Enter to send, Shift+Enter for a new line)'
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {streaming ? (
            <button
              type='button'
              onClick={() => abortRef.current?.abort()}
              className='rounded-lg bg-gray-700 px-4 text-white'
            >
              Stop
            </button>
          ) : (
            <button
              type='submit'
              disabled={!input.trim()}
              className='rounded-lg bg-blue-600 px-4 text-white disabled:opacity-50'
            >
              Send
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
