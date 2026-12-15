import FilterBar from '@/components/FilterBar';
import { describeFilter } from '@/components/filter-utils';
import { AskFilter, FilterOptions } from '@/services/documents';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

const options: FilterOptions = {
  documents: [{ id: 'd1', name: 'avery.pdf' }],
  participants: [
    { id: 'P-1', name: 'Avery Quinlan' },
    { id: 'P-2', name: 'Rowan Feld' },
  ],
  assessments: ['Leadership 360'],
  sections: ['Strengths', 'Development Areas'],
};

function Harness({ onChange }: { onChange: (f: AskFilter) => void }) {
  const [value, setValue] = useState<AskFilter>({});
  return (
    <FilterBar
      options={options}
      value={value}
      onChange={(f) => {
        setValue(f);
        onChange(f);
      }}
    />
  );
}

describe('FilterBar', () => {
  it('reports the chosen values and clears them', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    fireEvent.click(screen.getByLabelText('Rowan Feld'));
    expect(onChange).toHaveBeenLastCalledWith({ participantIds: ['P-2'] });

    fireEvent.click(screen.getByLabelText('Strengths'));
    expect(onChange).toHaveBeenLastCalledWith({
      participantIds: ['P-2'],
      sections: ['Strengths'],
    });

    fireEvent.click(screen.getByLabelText('Rowan Feld')); // untick
    expect(onChange).toHaveBeenLastCalledWith({
      participantIds: [],
      sections: ['Strengths'],
    });

    fireEvent.click(screen.getByText('Clear filters'));
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(screen.queryByText('Clear filters')).toBeNull();
  });

  it('renders nothing when there is nothing to filter on', () => {
    const { container } = render(
      <FilterBar
        options={{ documents: [], participants: [], assessments: [], sections: [] }}
        value={{}}
        onChange={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('describes a filter with names, not ids', () => {
    expect(
      describeFilter(
        { participantIds: ['P-1'], sections: ['Strengths', 'Development Areas'] },
        options,
      ),
    ).toBe('Participant: Avery Quinlan · Section: Strengths, Development Areas');
    expect(describeFilter({}, options)).toBe('');
  });
});
