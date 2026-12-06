import { env } from '@/config/env';
import { api } from './api';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface ChatDone {
  model: string;
  usage: Usage;
  contextWindow: number;
  trimmed: number;
  stopReason: string | null;
}

export interface ChatRequest {
  messages: ChatMessage[];
  system?: string;
  model?: string;
  maxTokens?: number;
}

export interface ModelOption {
  id: string;
  inputPerMTok: number;
  outputPerMTok: number;
  contextWindow: number;
}

export interface ClaudeConfig {
  defaultModel: string;
  contextBudget: number;
  models: ModelOption[];
}

export class ChatStreamError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export const getClaudeConfig = () => api.get<ClaudeConfig>('/claude/config').then((r) => r.data);

export const countTokens = (req: ChatRequest) =>
  api
    .post<{ inputTokens: number; contextWindow: number }>('/claude/count-tokens', req)
    .then((r) => r.data);

export interface ToolEvent {
  name: string;
  input: Record<string, unknown>;
  output: string;
  isError: boolean;
}

interface StreamHandlers {
  onDelta: (text: string) => void;
  onTool?: (tool: ToolEvent) => void;
  signal?: AbortSignal;
}

function parseFrame(frame: string): { event: string; data: string } | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trim());
  }
  return data.length ? { event, data: data.join('\n') } : null;
}

/**
 * POST /claude/chat/stream and consume Server-Sent Events (EventSource can't POST).
 * Resolves with the final usage/cost; rejects with ChatStreamError on failures.
 */
export async function streamChat(req: ChatRequest, h: StreamHandlers): Promise<ChatDone> {
  const res = await fetch(`${env.apiBaseUrl}/claude/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal: h.signal,
  });

  // Validation errors (400) come back as plain JSON before the stream starts.
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null);
    const msg = Array.isArray(body?.message) ? body.message.join(', ') : body?.message;
    throw new ChatStreamError(msg ?? `Request failed (${res.status})`, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done: ChatDone | undefined;

  for (;;) {
    const { value, done: finished } = await reader.read();
    if (finished) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const raw of frames) {
      const frame = parseFrame(raw);
      if (!frame) continue;
      const payload = JSON.parse(frame.data);
      if (frame.event === 'delta') h.onDelta(payload.text);
      else if (frame.event === 'tool') h.onTool?.(payload as ToolEvent);
      else if (frame.event === 'done') done = payload as ChatDone;
      else if (frame.event === 'error') throw new ChatStreamError(payload.message, payload.status);
    }
  }

  if (!done) throw new ChatStreamError('Stream ended unexpectedly', 502);
  return done;
}
