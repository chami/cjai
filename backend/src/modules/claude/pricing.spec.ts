import { callCost, computeCost } from './pricing';

describe('callCost', () => {
  it('prices input and output per million tokens', () => {
    // Opus 5.5: $4 in, $20 out
    expect(
      callCost('claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 0 }),
    ).toBe(4);
    expect(
      callCost('claude-opus-5-5', { inputTokens: 500, outputTokens: 250 }),
    ).toBeCloseTo((500 * 4 + 250 * 20) / 1_000_000, 12);
  });

  it('prices cache reads and writes at their own rates', () => {
    // Opus 5.5: cache read $0.20, cache write 1.25 x $4 = $5
    expect(
      callCost('claude-opus-5-5', { cacheReadTokens: 1_000_000 }),
    ).toBeCloseTo(0.2, 12);
    expect(
      callCost('claude-opus-5-5', { cacheWriteTokens: 1_000_000 }),
    ).toBeCloseTo(5, 12);
  });

  it('charges Sonnet 5.5 half of Opus 5.5', () => {
    const t = {
      inputTokens: 3000,
      outputTokens: 400,
      cacheReadTokens: 2000,
      cacheWriteTokens: 0,
    };
    expect(callCost('claude-sonnet-5-5', t)).toBeCloseTo(
      callCost('claude-opus-5-5', t)! / 2,
      12,
    );
  });

  it('uses 10% of input for cache reads when no rate is listed', () => {
    // Haiku 4.5: $1 input → $0.10 cache read
    expect(
      callCost('claude-haiku-4-5', { cacheReadTokens: 1_000_000 }),
    ).toBeCloseTo(0.1, 12);
  });

  it('treats missing token counts as zero', () => {
    expect(callCost('claude-opus-5-5', {})).toBe(0);
    expect(
      callCost('claude-opus-5-5', { inputTokens: null, outputTokens: null }),
    ).toBe(0);
  });

  it('is null for a model not in the table', () => {
    expect(callCost('sonnet-5-5', { inputTokens: 100 })).toBeNull();
  });

  it('leaves the existing computeCost unchanged', () => {
    expect(computeCost('claude-opus-5-5', 1_000_000, 1_000_000)).toBe(24);
  });
});
