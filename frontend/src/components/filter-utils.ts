import { AskFilter, FilterOptions } from '@/services/documents';

export type FilterField = keyof AskFilter;

export interface FilterGroup {
  field: FilterField;
  label: string;
  items: { value: string; label: string }[];
}

export const groupsOf = (o: FilterOptions): FilterGroup[] => [
  {
    field: 'participantIds',
    label: 'Participant',
    items: o.participants.map((p) => ({ value: p.id, label: p.name })),
  },
  {
    field: 'assessments',
    label: 'Assessment',
    items: o.assessments.map((a) => ({ value: a, label: a })),
  },
  {
    field: 'sections',
    label: 'Section',
    items: o.sections.map((s) => ({ value: s, label: s })),
  },
  {
    field: 'documentIds',
    label: 'Document',
    items: o.documents.map((d) => ({ value: d.id, label: d.name })),
  },
];

/** "Participant: Avery Quinlan · Section: Strengths, Development Areas" */
export function describeFilter(filter: AskFilter, options: FilterOptions): string {
  return groupsOf(options)
    .flatMap((g) => {
      const chosen = filter[g.field] ?? [];
      if (!chosen.length) return [];
      const names = chosen.map((v) => g.items.find((i) => i.value === v)?.label ?? v);
      return [`${g.label}: ${names.join(', ')}`];
    })
    .join(' · ');
}
