import { FilterField, groupsOf } from '@/components/filter-utils';
import { AskFilter, FilterOptions } from '@/services/documents';

export default function FilterBar({
  options,
  value,
  onChange,
}: {
  options: FilterOptions;
  value: AskFilter;
  onChange: (f: AskFilter) => void;
}) {
  const groups = groupsOf(options).filter((g) => g.items.length > 0);
  if (groups.length === 0) return null;

  const toggle = (field: FilterField, v: string) => {
    const current = value[field] ?? [];
    const next = current.includes(v) ? current.filter((x) => x !== v) : [...current, v];
    onChange({ ...value, [field]: next });
  };
  const active = groups.some((g) => (value[g.field] ?? []).length > 0);

  return (
    <div className='flex flex-wrap items-center gap-2 text-sm' aria-label='Filters'>
      <span className='text-xs text-gray-500'>Search only in:</span>
      {groups.map((g) => {
        const chosen = value[g.field] ?? [];
        return (
          <details key={g.field} className='relative'>
            <summary
              className={`cursor-pointer list-none rounded-full border px-3 py-1 text-xs ${
                chosen.length
                  ? 'border-blue-400 bg-blue-50 text-blue-700'
                  : 'bg-white text-gray-600 hover:border-blue-300'
              }`}
            >
              {g.label}
              {chosen.length > 0 && ` (${chosen.length})`}
            </summary>
            <ul className='absolute bottom-full z-10 mb-1 max-h-60 w-64 overflow-auto rounded-lg border bg-white p-1 shadow-lg'>
              {g.items.map((i) => (
                <li key={i.value}>
                  <label className='flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-gray-50'>
                    <input
                      type='checkbox'
                      checked={chosen.includes(i.value)}
                      onChange={() => toggle(g.field, i.value)}
                    />
                    <span className='truncate' title={i.label}>
                      {i.label}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
      {active && (
        <button
          type='button'
          onClick={() => onChange({})}
          className='text-xs text-gray-500 hover:text-red-600'
        >
          Clear filters
        </button>
      )}
    </div>
  );
}
