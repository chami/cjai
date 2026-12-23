import { api } from '@/services/api';
import type { Role, ToolCallView } from '@/services/assistant';

export interface PlanStep {
  id: number;
  task: string;
  status: 'pending' | 'done' | 'dropped' | 'failed';
  result?: string;
  /** Why the step failed (step 5). */
  error?: string;
}

export interface PlannerAnswer {
  question: string;
  plan: PlanStep[];
  answer: string;
  /** Each tool call, with the plan step that made it. */
  toolCalls: (ToolCallView & { step: number })[];
  modelCalls: number;
  replans: number;
}

/** Plans an investigation, carries it out step by step, and answers. */
export const investigate = (question: string, clientId: string, role: Role) =>
  api
    .post<PlannerAnswer>(
      '/langgraph-planner/ask',
      { question },
      { headers: { 'x-client-id': clientId, 'x-role': role } },
    )
    .then((r) => r.data);
