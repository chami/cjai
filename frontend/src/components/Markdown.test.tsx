import { render, screen } from '@testing-library/react';
import Markdown from './Markdown';

describe('Markdown', () => {
  it('renders tables, lists, headings and inline styles', () => {
    render(
      <Markdown
        text={[
          '## Summary',
          'Two **completed**, see `P-1001`.',
          '',
          '- first',
          '- second',
          '',
          '| Name | Score |',
          '|---|---:|',
          '| Avery | 4.2 |',
        ].join('\n')}
      />,
    );
    expect(screen.getByText('Summary')).toBeInTheDocument();
    expect(screen.getByText('completed').tagName).toBe('STRONG');
    expect(screen.getByText('P-1001').tagName).toBe('CODE');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('columnheader', { name: 'Score' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '4.2' })).toBeInTheDocument();
  });

  it('shows HTML in the text as text, never as markup', () => {
    const { container } = render(<Markdown text={'<img src=x onerror=alert(1)> **hi**'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
  });
});
