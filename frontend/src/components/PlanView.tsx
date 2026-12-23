import Markdown from '@/components/Markdown';
import type { PlannerAnswer, PlanStep } from '@/services/planner';

const STATUS: Record<PlanStep['status'], { icon: string; label: string; style: string }> = {
  done: { icon: '✓', label: 'done', style: 'border-green-200 bg-green-50' },
  pending: { icon: '…', label: 'not done yet', style: 'border-gray-200 bg-white' },
  dropped: {
    icon: '–',
    label: 'dropped by the replanner',
    style: 'border-gray-200 bg-gray-50 opacity-60',
  },
  failed: { icon: '✗', label: 'could not be done', style: 'border-red-200 bg-red-50' },
};

/**
 * A planning agent's plan: each step with its status, what it found (or why
 * it failed), and the tool calls it made.
 */
export default function PlanView({ result }: { result: PlannerAnswer }) {
  return (
    <ol className='space-y-2' aria-label='Plan'>
      {result.plan.map((s) => {
        const calls = result.toolCalls.filter((c) => c.step === s.id);
        return (
          <li key={s.id} className={`rounded-lg border p-3 ${STATUS[s.status].style}`}>
            <div className='flex items-start gap-2'>
              <span
                className='w-5 shrink-0 text-center font-mono text-sm'
                title={STATUS[s.status].label}
              >
                {STATUS[s.status].icon}
              </span>
              <div className='min-w-0 flex-1'>
                <p
                  className={`text-sm font-medium ${s.status === 'dropped' ? 'line-through' : ''}`}
                >
                  {s.id}. {s.task}
                </p>
                {s.result && (
                  <div className='mt-1'>
                    <Markdown text={s.result} />
                  </div>
                )}
                {s.error && (
                  <p className='mt-1 text-sm text-red-700'>Could not be done: {s.error}</p>
                )}
                {calls.length > 0 && (
                  <details className='mt-1'>
                    <summary className='cursor-pointer text-xs text-gray-500'>
                      {calls.length} tool call{calls.length === 1 ? '' : 's'}
                    </summary>
                    <ul className='mt-1 space-y-1'>
                      {calls.map((c, i) => (
                        <li key={i} className='font-mono text-xs text-gray-600'>
                          <span className={c.isError ? 'text-red-700' : ''}>{c.name}</span>{' '}
                          {JSON.stringify(c.input)} · {c.durationMs} ms
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
