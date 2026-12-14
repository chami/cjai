import { api } from '@/services/api';

export interface LogMessage {
  role: string;
  content: unknown;
}

export interface LlmLog {
  id: number;
  createdAt: string;
  model: string;
  system: string | null;
  messages: LogMessage[];
  response: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
  status: 'ok' | 'error';
  error: string | null;
}

export const listLogs = () => api.get<LlmLog[]>('/llm-logs').then((r) => r.data);

export const deleteLog = (id: number) => api.delete(`/llm-logs/${id}`).then(() => undefined);

export const clearLogs = () => api.delete('/llm-logs').then(() => undefined);
