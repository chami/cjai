/** Citation numbers ([1], [2][3]) that appear in an answer, limited to 1..max. */
export function extractCitedIds(answer: string, max: number): Set<number> {
  const ids = new Set<number>();
  for (const m of answer.matchAll(/\[(\d+)\]/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= max) ids.add(n);
  }
  return ids;
}
