import { api } from '@/services/api';
import type { Role } from '@/services/assistant';
import type { PlannerAnswer } from '@/services/planner';

/** An investigation with retries, fallbacks and resume (Module 6 step 5). */
export interface RecoveryView extends PlannerAnswer {
  investigationId: string;
  /** stopped: it can be resumed from where it stopped. */
  status: 'done' | 'stopped';
  /** The node that runs first on resume. */
  stoppedAt?: string;
  error?: string;
  /** Temporary errors in this request that led to a retry. */
  temporaryErrors: number;
}

const headers = (clientId: string, role: Role) => ({
  headers: { 'x-client-id': clientId, 'x-role': role },
});

export const startInvestigation = (question: string, clientId: string, role: Role) =>
  api
    .post<RecoveryView>('/langgraph-recovery/investigations', { question }, headers(clientId, role))
    .then((r) => r.data);

export const resumeInvestigation = (id: string, clientId: string, role: Role) =>
  api
    .post<RecoveryView>(
      `/langgraph-recovery/investigations/${id}/resume`,
      {},
      headers(clientId, role),
    )
    .then((r) => r.data);

export const getInvestigation = (id: string, clientId: string, role: Role) =>
  api
    .get<RecoveryView>(`/langgraph-recovery/investigations/${id}`, headers(clientId, role))
    .then((r) => r.data);
