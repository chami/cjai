/**
 * Shortens long inputs before they are logged (an upload can embed hundreds of
 * chunks): at most `max` texts, each cut to `chars` characters.
 */
export function previewTexts(
  role: string,
  texts: string[],
  max = 20,
  chars = 300,
): { role: string; content: string }[] {
  const cut = (t: string) =>
    t.length > chars ? `${t.slice(0, chars)}… (${t.length} chars)` : t;
  const shown = texts.slice(0, max).map((t, i) => ({
    role: texts.length > 1 ? `${role} ${i + 1}` : role,
    content: cut(t),
  }));
  if (texts.length > max) {
    shown.push({ role, content: `… and ${texts.length - max} more` });
  }
  return shown;
}

/** "3 vectors × 768 dimensions" */
export function describeVectors<V extends ArrayLike<number>>(
  vectors: V[],
): {
  response: string;
} {
  const dims = vectors[0]?.length ?? 0;
  return {
    response: `${vectors.length} vector${vectors.length === 1 ? '' : 's'} × ${dims} dimensions`,
  };
}
