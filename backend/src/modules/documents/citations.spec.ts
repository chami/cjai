import { extractCitedIds } from './citations';

describe('extractCitedIds', () => {
  it('finds single and adjacent citations', () => {
    expect([...extractCitedIds('A [1]. B [2][3].', 5)].sort()).toEqual([
      1, 2, 3,
    ]);
  });

  it('drops numbers outside 1..max', () => {
    expect([...extractCitedIds('A [0] B [6] C [2]', 5)]).toEqual([2]);
  });

  it('de-duplicates and ignores non-citation brackets', () => {
    expect([...extractCitedIds('A [1] B [1] [x] [1a]', 5)]).toEqual([1]);
  });

  it('returns nothing when the answer has no citations', () => {
    expect(extractCitedIds("I don't know.", 5).size).toBe(0);
  });
});
