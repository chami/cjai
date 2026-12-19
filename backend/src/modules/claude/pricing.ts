export interface ModelInfo {
  /** USD per 1M input tokens */
  inputPerMTok: number;
  /** USD per 1M output tokens */
  outputPerMTok: number;
  /** USD per 1M tokens read from the prompt cache. Default: 10% of input. */
  cacheReadPerMTok?: number;
  contextWindow: number;
}

// Cached from the Anthropic pricing page (2026-11). Unknown models cost 0 and are flagged.
export const MODELS: Record<string, ModelInfo> = {
  'claude-fable-5-2': {
    inputPerMTok: 8,
    outputPerMTok: 40,
    cacheReadPerMTok: 0.2,
    contextWindow: 1_000_000,
  },
  'claude-fable-5-1': {
    inputPerMTok: 10,
    outputPerMTok: 50,
    contextWindow: 1_000_000,
  },
  'claude-opus-5-5': {
    inputPerMTok: 4,
    outputPerMTok: 20,
    cacheReadPerMTok: 0.2,
    contextWindow: 1_000_000,
  },
  'claude-opus-5': {
    inputPerMTok: 5,
    outputPerMTok: 25,
    contextWindow: 1_000_000,
  },
  'claude-opus-4-8': {
    inputPerMTok: 5,
    outputPerMTok: 25,
    contextWindow: 1_000_000,
  },
  'claude-sonnet-5-5': {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cacheReadPerMTok: 0.1,
    contextWindow: 1_000_000,
  },
  'claude-sonnet-5': {
    inputPerMTok: 2,
    outputPerMTok: 10,
    contextWindow: 1_000_000,
  },
  'claude-sonnet-4-6': {
    inputPerMTok: 3,
    outputPerMTok: 15,
    contextWindow: 1_000_000,
  },
  'claude-haiku-5-5': {
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    contextWindow: 1_000_000,
  },
  'claude-haiku-4-5': {
    inputPerMTok: 1,
    outputPerMTok: 5,
    contextWindow: 200_000,
  },
};

export const DEFAULT_CONTEXT_WINDOW = 200_000;

export function modelInfo(model: string): ModelInfo | undefined {
  return MODELS[model];
}

export function contextWindowFor(model: string): number {
  return MODELS[model]?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
}

/** Cost in USD for one request; 0 for models missing from the table. */
export function computeCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const info = MODELS[model];
  if (!info) return 0;
  return (
    (inputTokens * info.inputPerMTok + outputTokens * info.outputPerMTok) /
    1_000_000
  );
}

/** Token counts of one logged call (input excludes cached tokens). */
export interface CallTokens {
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
}

/** Writing to the 5-minute prompt cache costs 1.25x the input price. */
export const CACHE_WRITE_MULTIPLIER = 1.25;

/**
 * Cost in USD of one model call, counting cache reads and writes at their
 * own prices. null when the model is not in the price table.
 */
export function callCost(model: string, t: CallTokens): number | null {
  const info = MODELS[model];
  if (!info) return null;
  const cacheRead = info.cacheReadPerMTok ?? info.inputPerMTok * 0.1;
  return (
    ((t.inputTokens ?? 0) * info.inputPerMTok +
      (t.outputTokens ?? 0) * info.outputPerMTok +
      (t.cacheReadTokens ?? 0) * cacheRead +
      (t.cacheWriteTokens ?? 0) * info.inputPerMTok * CACHE_WRITE_MULTIPLIER) /
    1_000_000
  );
}
