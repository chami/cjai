import { Fragment, ReactNode } from 'react';

/**
 * A small markdown renderer for Claude's replies: paragraphs, headings,
 * bullet and numbered lists, tables, **bold**, *italic* and `code`.
 * It builds React elements and never inserts HTML, so text from the model
 * (or from documents it quotes) cannot inject markup or scripts.
 */
export default function Markdown({ text }: { text: string }) {
  return <div className='space-y-2 text-sm leading-6 text-gray-800'>{blocks(text)}</div>;
}

const TABLE_DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const BULLET = /^\s*[-*]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;
const HEADING = /^(#{1,6})\s+/;

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function blocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Table: a header row, then a |---|---| row.
    if (line.includes('|') && TABLE_DIVIDER.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(cells(lines[i]));
        i++;
      }
      out.push(
        <div key={out.length} className='overflow-auto rounded-lg border'>
          <table className='min-w-full text-sm'>
            <thead className='bg-gray-50 text-left text-xs text-gray-500'>
              <tr>
                {head.map((h, k) => (
                  <th key={k} className='px-3 py-1.5 font-medium'>
                    {inline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className='divide-y'>
              {rows.map((r, n) => (
                <tr key={n}>
                  {head.map((_, k) => (
                    <td key={k} className='px-3 py-1.5 align-top'>
                      {inline(r[k] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      out.push(
        <p key={out.length} className='font-semibold text-gray-900'>
          {inline(line.slice(heading[0].length))}
        </p>,
      );
      i++;
      continue;
    }

    if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = NUMBERED.test(line);
      const marker = ordered ? NUMBERED : BULLET;
      const items: string[] = [];
      while (i < lines.length && marker.test(lines[i])) {
        items.push(lines[i].replace(marker, ''));
        i++;
      }
      const List = ordered ? 'ol' : 'ul';
      out.push(
        <List
          key={out.length}
          className={`${ordered ? 'list-decimal' : 'list-disc'} space-y-0.5 pl-5`}
        >
          {items.map((t, k) => (
            <li key={k}>{inline(t)}</li>
          ))}
        </List>,
      );
      continue;
    }

    // Paragraph: lines up to the next blank line or other block.
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !HEADING.test(lines[i]) &&
      !BULLET.test(lines[i]) &&
      !NUMBERED.test(lines[i]) &&
      !(lines[i].includes('|') && TABLE_DIVIDER.test(lines[i + 1] ?? ''))
    ) {
      para.push(lines[i]);
      i++;
    }
    out.push(
      <p key={out.length}>
        {para.map((p, k) => (
          <Fragment key={k}>
            {k > 0 && <br />}
            {inline(p)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return out;
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g).map((part, k) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4)
      return <strong key={k}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
      return (
        <code key={k} className='rounded bg-gray-100 px-1 text-xs'>
          {part.slice(1, -1)}
        </code>
      );
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2)
      return <em key={k}>{part.slice(1, -1)}</em>;
    return <Fragment key={k}>{part}</Fragment>;
  });
}
