import { api } from '@/services/api';

export interface LogMessage {
  role: string;
  content: unknown;
}

/** A tool as Claude was shown it. */
export interface ToolDefinition {
  name: string;
  description?: string;
  input_schema?: unknown;
}

/** llm: a chat model; tool: a tool the app ran for the model. */
export type LlmCallKind = 'llm' | 'tool' | 'embedding' | 'rerank';

export interface LlmLog {
  id: number;
  createdAt: string;
  kind: LlmCallKind;
  model: string;
  system: string | null;
  messages: LogMessage[];
  /** Tool definitions sent with the request, if any. */
  tools?: ToolDefinition[] | null;
  /** The LangGraph node that made the call, e.g. "executor › agent". */
  node?: string | null;
  response: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Prompt tokens read from / written to Claude's prompt cache. */
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  durationMs: number;
  status: 'ok' | 'error';
  error: string | null;
  /** Estimated USD price: 0 for local models, null when unknown (tools, unpriced models). */
  costUsd?: number | null;
}

export const listLogs = () => api.get<LlmLog[]>('/llm-logs').then((r) => r.data);

export const deleteLog = (id: number) => api.delete(`/llm-logs/${id}`).then(() => undefined);

export const clearLogs = () => api.delete('/llm-logs').then(() => undefined);
