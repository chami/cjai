export interface ModelInfo {
  /** USD per 1M input tokens */
  inputPerMTok: number;
  /** USD per 1M output tokens */
  outputPerMTok: number;
  contextWindow: number;
}

// Cached from the Anthropic pricing page (2026-11). Unknown models cost 0 and are flagged.
export const MODELS: Record<string, ModelInfo> = {
  'claude-fable-5-2': {
    inputPerMTok: 8,
    outputPerMTok: 40,
    contextWindow: 1_000_000,
  },
  'claude-opus-5-5': {
    inputPerMTok: 4,
    outputPerMTok: 20,
    contextWindow: 1_000_000,
  },
  'claude-opus-5': {
    inputPerMTok: 5,
    outputPerMTok: 25,
    contextWindow: 1_000_000,
  },
  'claude-sonnet-5-5': {
    inputPerMTok: 2,
    outputPerMTok: 10,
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
