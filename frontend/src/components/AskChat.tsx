import FilterBar from '@/components/FilterBar';
import { describeFilter } from '@/components/filter-utils';
import { AskAnswer, AskFilter, getFilterOptions, HistoryMessage } from '@/services/documents';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';

interface Message {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  sources?: AskAnswer['sources'];
  query?: string;
  /** Human-readable filter the question was asked with, if any. */
  filterLabel?: string;
  error?: boolean;
}

const SUGGESTIONS = [
  "What are Avery Quinlan's development areas?",
  'What strengths do raters see in Rowan Feld?',
  'How many days of annual leave do employees get?',
];

export type AskFn = (
  question: string,
  history: HistoryMessage[],
  filter?: AskFilter,
) => Promise<AskAnswer & { query?: string }>;

/** Turns [1] / [2][3] in an answer into clickable markers. */
function AnswerText({
  text,
  count,
  onCite,
}: {
  text: string;
  count: number;
  onCite: (n: number) => void;
}) {
  return (
    <>
      {text.split(/(\[\d+\])/g).map((part, i) => {
        const n = /^\[(\d+)\]$/.exec(part)?.[1];
        if (!n || Number(n) < 1 || Number(n) > count) return part;
        return (
          <button
            key={i}
            type='button'
            onClick={() => onCite(Number(n))}
            className='mx-0.5 align-super text-[10px] font-semibold text-blue-600 hover:underline'
            title={`Show source ${n}`}
          >
            [{n}]
          </button>
        );
      })}
    </>
  );
}

function SourceItem({
  s,
  id,
  active,
}: {
  s: NonNullable<AskAnswer['sources']>[number];
  id: string;
  active: boolean;
}) {
  return (
    <li
      id={id}
      className={`rounded-lg border p-3 ${active ? 'border-blue-400 bg-blue-50' : 'bg-gray-50'}`}
    >
      <div className='flex items-center justify-between gap-3 text-xs'>
        <span className='min-w-0 truncate font-medium text-gray-700'>
          [{s.index}] {s.document}
          {s.section && (
            <span className='ml-2 rounded-full bg-blue-50 px-2 py-0.5 font-normal text-blue-700'>
              {s.section}
            </span>
          )}
        </span>
        <span className='shrink-0 text-gray-500' title='Similarity score'>
          {s.score.toFixed(2)}
        </span>
      </div>
      <p className='mt-1 text-gray-600'>{s.snippet}</p>
    </li>
  );
}

function SourcesPanel({
  msgId,
  sources,
  open,
  onToggle,
  activeN,
}: {
  msgId: number;
  sources: NonNullable<AskAnswer['sources']>;
  open: boolean;
  onToggle: (open: boolean) => void;
  activeN: number | null;
}) {
  const cited = sources.filter((s) => s.cited);
  const others = sources.filter((s) => !s.cited);
  const item = (s: (typeof sources)[number]) => (
    <SourceItem key={s.index} s={s} id={`src-${msgId}-${s.index}`} active={activeN === s.index} />
  );
  return (
    <details
      className='mt-2 text-sm'
      open={open}
      onToggle={(e) => onToggle((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className='cursor-pointer text-xs text-gray-500'>
        {cited.length > 0
          ? `${cited.length} cited source${cited.length > 1 ? 's' : ''}`
          : `${sources.length} retrieved source${sources.length > 1 ? 's' : ''}`}
      </summary>
      {cited.length > 0 && <ul className='mt-2 space-y-2'>{cited.map(item)}</ul>}
      {others.length > 0 && (
        <>
          {cited.length > 0 && <p className='mt-3 text-xs text-gray-400'>Also retrieved</p>}
          <ul className='mt-2 space-y-2'>{others.map(item)}</ul>
        </>
      )}
    </details>
  );
}

export default function AskChat({
  title,
  subtitle,
  ask,
}: {
  title: string;
  subtitle: string;
  ask: AskFn;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(false);
  const [filter, setFilter] = useState<AskFilter>({});
  const options = useQuery({
    queryKey: ['filter-options'],
    queryFn: getFilterOptions,
    retry: false,
  });
  const bottomRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);
  // Message whose sources panel is open, and the source currently highlighted.
  const [openMsg, setOpenMsg] = useState<number | null>(null);
  const [active, setActive] = useState<{ msg: number; n: number } | null>(null);

  const showSource = (msg: number, n: number) => {
    setOpenMsg(msg);
    setActive({ msg, n });
    // Wait for the <details> to open before scrolling to the item.
    setTimeout(
      () =>
        document
          .getElementById(`src-${msg}-${n}`)
          ?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }),
      0,
    );
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages, pending]);

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || pending) return;
    setInput('');
    setMessages((m) => [...m, { id: nextId.current++, role: 'user', text: q }]);
    setPending(true);
    try {
      // Earlier turns let the backend resolve follow-ups like "what about her score?".
      const history = messages
        .filter((m) => !m.error)
        .map((m) => ({ role: m.role, content: m.text }));
      const { answer, sources, query } = await ask(q, history, filter);
      const filterLabel = options.data ? describeFilter(filter, options.data) : '';
      setMessages((m) => [
        ...m,
        {
          id: nextId.current++,
          role: 'assistant',
          text: answer,
          sources,
          query,
          filterLabel: filterLabel || undefined,
        },
      ]);
    } catch (e) {
      const msg =
        (e as { response?: { data?: { message?: string } } }).response?.data?.message ??
        (e as Error).message;
      setMessages((m) => [
        ...m,
        { id: nextId.current++, role: 'assistant', text: msg, error: true },
      ]);
    } finally {
      setPending(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(input);
    }
  };

  return (
    <div className='flex h-full flex-col'>
      <header className='border-b bg-white px-8 py-4'>
        <h1 className='text-xl font-bold'>{title}</h1>
        <p className='text-sm text-gray-500'>{subtitle}</p>
      </header>

      <div className='flex-1 overflow-auto px-8 py-6'>
        <div className='mx-auto max-w-3xl space-y-5'>
          {messages.length === 0 && (
            <div className='py-10 text-center'>
              <p className='mb-4 text-gray-500'>Try a question:</p>
              <div className='flex flex-col items-center gap-2'>
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => void send(s)}
                    className='rounded-full border bg-white px-4 py-2 text-sm text-gray-700 hover:border-blue-400 hover:text-blue-700'
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div className={m.role === 'user' ? 'max-w-[80%]' : 'w-full max-w-[90%]'}>
                <div
                  className={`whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm ${
                    m.role === 'user'
                      ? 'bg-blue-600 text-white'
                      : m.error
                        ? 'border border-red-200 bg-red-50 text-red-700'
                        : 'border bg-white text-gray-800'
                  }`}
                >
                  {m.role === 'assistant' && !m.error && m.sources?.length ? (
                    <AnswerText
                      text={m.text}
                      count={m.sources.length}
                      onCite={(n) => showSource(m.id, n)}
                    />
                  ) : (
                    m.text
                  )}
                </div>
                {m.query && <p className='mt-1 text-xs text-gray-400'>Searched for: {m.query}</p>}
                {m.filterLabel && (
                  <p className='text-xs text-gray-400'>Filtered to: {m.filterLabel}</p>
                )}
                {m.sources && m.sources.length > 0 && (
                  <SourcesPanel
                    msgId={m.id}
                    sources={m.sources}
                    open={openMsg === m.id}
                    onToggle={(o) => setOpenMsg(o ? m.id : null)}
                    activeN={active?.msg === m.id ? active.n : null}
                  />
                )}
              </div>
            </div>
          ))}

          {pending && (
            <div className='flex justify-start' role='status' aria-label='Claude is answering'>
              <div className='rounded-2xl border bg-white px-4 py-3 text-sm text-gray-400'>
                Searching documents…
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <form onSubmit={onSubmit} className='border-t bg-white px-8 py-4'>
        {options.data && (
          <div className='mx-auto mb-3 max-w-3xl'>
            <FilterBar options={options.data} value={filter} onChange={setFilter} />
          </div>
        )}
        <div className='mx-auto flex max-w-3xl items-end gap-2'>
          <textarea
            aria-label='Ask a question'
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder='Ask a question about your documents…'
            className='max-h-40 min-w-0 flex-1 resize-none rounded-xl border px-4 py-2.5 text-sm focus:border-blue-500 focus:outline-none'
          />
          <button
            type='submit'
            disabled={!input.trim() || pending}
            className='rounded-xl bg-blue-600 px-5 py-2.5 text-sm text-white hover:bg-blue-700 disabled:opacity-50'
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
