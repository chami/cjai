import { Injectable } from '@nestjs/common';

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** In-memory running totals since process start (per-model and overall). */
@Injectable()
export class UsageTracker {
  private readonly byModel = new Map<string, UsageTotals>();

  record(
    model: string,
    inputTokens: number,
    outputTokens: number,
    costUsd: number,
  ) {
    const t = this.byModel.get(model) ?? {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    };
    t.requests++;
    t.inputTokens += inputTokens;
    t.outputTokens += outputTokens;
    t.costUsd += costUsd;
    this.byModel.set(model, t);
  }

  snapshot() {
    const models = Object.fromEntries(this.byModel);
    const total = [...this.byModel.values()].reduce<UsageTotals>(
      (a, t) => ({
        requests: a.requests + t.requests,
        inputTokens: a.inputTokens + t.inputTokens,
        outputTokens: a.outputTokens + t.outputTokens,
        costUsd: a.costUsd + t.costUsd,
      }),
      { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
    );
    return { total, models };
  }
}
