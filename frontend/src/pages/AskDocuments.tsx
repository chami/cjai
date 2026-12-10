import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';

// UI only: no Q&A API exists yet. Replace `askDocuments` with a call to the backend.
interface Source {
  document: string;
  section?: string;
  score: number;
  snippet: string;
}

interface Message {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  sources?: Source[];
}

const SUGGESTIONS = [
  "What are Avery Quinlan's development areas?",
  'What strengths do raters see in Rowan Feld?',
  'How many days of annual leave do employees get?',
];

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const askDocuments = async (_question: string): Promise<Omit<Message, 'id' | 'role'>> => {
  await new Promise((r) => setTimeout(r, 900));
  return {
    text: 'This is a sample answer. Once connected, Claude will answer using only the chunks retrieved from your documents and cite them below.',
    sources: [
      {
        document: 'P-1001-leadership-360.pdf',
        section: 'Development Areas',
        score: 0.86,
        snippet:
          'Communicates Effectively (score 2.1): raters say updates are often long and bury the main point.',
      },
      {
        document: 'P-1001-leadership-360.pdf',
        section: 'Development Recommendations',
        score: 0.71,
        snippet:
          'Lead with the conclusion, then give the supporting detail in three points or fewer.',
      },
    ],
  };
};

export default function AskDocuments() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages, pending]);

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || pending) return;
    setInput('');
    setMessages((m) => [...m, { id: nextId.current++, role: 'user', text: q }]);
    setPending(true);
    const reply = await askDocuments(q);
    setMessages((m) => [...m, { id: nextId.current++, role: 'assistant', ...reply }]);
    setPending(false);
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
        <h1 className='text-xl font-bold'>Ask Documents</h1>
        <p className='text-sm text-gray-500'>Ask questions about your uploaded documents.</p>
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
                    m.role === 'user' ? 'bg-blue-600 text-white' : 'border bg-white text-gray-800'
                  }`}
                >
                  {m.text}
                </div>
                {m.sources && m.sources.length > 0 && (
                  <details className='mt-2 text-sm'>
                    <summary className='cursor-pointer text-xs text-gray-500'>
                      {m.sources.length} source{m.sources.length > 1 ? 's' : ''}
                    </summary>
                    <ul className='mt-2 space-y-2'>
                      {m.sources.map((s, i) => (
                        <li key={i} className='rounded-lg border bg-gray-50 p-3'>
                          <div className='flex items-center justify-between gap-3 text-xs'>
                            <span className='min-w-0 truncate font-medium text-gray-700'>
                              [{i + 1}] {s.document}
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
                      ))}
                    </ul>
                  </details>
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
        <p className='mx-auto mt-2 max-w-3xl text-xs text-gray-400'>
          Sample answers only: not connected to the documents yet.
        </p>
      </form>
    </div>
  );
}
