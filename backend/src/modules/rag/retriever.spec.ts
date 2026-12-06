import { DOCUMENTS } from './data/documents';
import { Bm25Retriever } from './retriever';

describe('Bm25Retriever', () => {
  const retriever = new Bm25Retriever(DOCUMENTS);

  it.each([
    ['How many days of annual leave do I get?', 'leave-policy'],
    ['Can I work from home?', 'remote-work'],
    ['How do I claim travel meal expenses?', 'expenses'],
    ['Do I need multi-factor authentication?', 'security'],
  ])('ranks the right document first for "%s"', (query, expectedId) => {
    expect(retriever.search(query)[0].doc.id).toBe(expectedId);
  });

  it('returns nothing for unrelated queries', () => {
    expect(retriever.search('quantum chromodynamics')).toEqual([]);
  });

  it('respects topK', () => {
    expect(retriever.search('employees policy', 2).length).toBeLessThanOrEqual(
      2,
    );
  });
});
