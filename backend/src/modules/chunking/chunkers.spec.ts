import {
  estimateTokens,
  fixedSizeChunks,
  packSentences,
  splitSentences,
  structureChunks,
  textChunks,
} from './chunkers';
import { parseReport } from './report-parser';

const RAW = `Leadership Potential 360 Report
Participant: Test Person (P-9999)
Role: Tester
Overview
This is the overview. It has two sentences.
Score Summary
Competency Score Percentile
Strategic Vision 2.7 34
Drives Results 4.8 94
Strengths
Drives Results (score 4.8): sets demanding
targets and follows through.

-- 1 of 2 --

Development Areas
Updates can be long.`;

describe('parseReport', () => {
  const report = parseReport(RAW);

  it('reads the participant and assessment from the title block', () => {
    expect(report.meta).toEqual({
      participantId: 'P-9999',
      participantName: 'Test Person',
      assessment: 'Leadership Potential 360',
    });
  });

  it('turns the score table into rows instead of a text section', () => {
    expect(report.scores).toEqual([
      {
        participantId: 'P-9999',
        competency: 'Strategic Vision',
        score: 2.7,
        percentile: 34,
      },
      {
        participantId: 'P-9999',
        competency: 'Drives Results',
        score: 4.8,
        percentile: 94,
      },
    ]);
    expect(report.sections.map((s) => s.heading)).toEqual([
      'Overview',
      'Strengths',
      'Development Areas',
    ]);
  });

  it('rejoins wrapped lines and drops page markers', () => {
    expect(report.sections[1].text).toBe(
      'Drives Results (score 4.8): sets demanding targets and follows through.',
    );
    expect(report.sections[2].text).toBe('Updates can be long.');
  });
});

describe('fixedSizeChunks', () => {
  it('steps by size minus overlap and repeats the overlap', () => {
    const text = Array.from({ length: 25 }, (_, i) => `w${i}`).join(' ');
    const chunks = fixedSizeChunks(text, 'd', { size: 10, overlap: 2 });
    expect(chunks.map((c) => c.text.split(' ').length)).toEqual([10, 10, 9]);
    expect(chunks[1].text.startsWith('w8 w9')).toBe(true);
  });

  it('rejects an overlap as large as the chunk', () => {
    expect(() =>
      fixedSizeChunks('a b', 'd', { size: 2, overlap: 2 }),
    ).toThrow();
  });
});

describe('packSentences', () => {
  it('splits sentences and keeps a closing quote with its sentence', () => {
    expect(splitSentences('One. "Two!" Three')).toEqual([
      'One.',
      '"Two!"',
      'Three',
    ]);
  });

  it('never splits a sentence and keeps pieces under the budget', () => {
    const text =
      'Aaaa aaaa aaaa. Bbbb bbbb bbbb. Cccc cccc cccc. Dddd dddd dddd.';
    const pieces = packSentences(text, 10, 1);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(estimateTokens(p)).toBeLessThanOrEqual(10);
    // the last sentence of one piece starts the next (overlap)
    expect(pieces[1].startsWith(splitSentences(pieces[0]).pop()!)).toBe(true);
  });
});

describe('structureChunks', () => {
  it('gives each chunk a context header and section metadata', () => {
    const chunks = structureChunks(parseReport(RAW), 'doc1');
    expect(chunks).toHaveLength(3);
    expect(chunks[2].text).toBe(
      'Participant: Test Person (P-9999) | Assessment: Leadership Potential 360 | Section: Development Areas\nUpdates can be long.',
    );
    expect(chunks[2].metadata).toEqual({
      docId: 'doc1',
      participantId: 'P-9999',
      section: 'Development Areas',
      strategy: 'structure',
    });
  });
});

describe('textChunks', () => {
  it('keeps every chunk within the token budget, even for unpunctuated text', () => {
    const blob = Array.from({ length: 2000 }, (_, i) => `w${i}`).join(' ');
    const chunks = textChunks(blob, 'd', { maxTokens: 100 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks)
      expect(estimateTokens(c.text)).toBeLessThanOrEqual(100);
  });

  it('returns nothing for empty text', () => {
    expect(textChunks('   ', 'd')).toEqual([]);
  });
});
