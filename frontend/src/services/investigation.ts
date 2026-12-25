import { api } from '@/services/api';
import type { Role } from '@/services/assistant';

/** Module 6 deliverable: the campaign investigation agent. */

export type HypothesisStatus =
  'proposed' | 'approved' | 'dropped' | 'supported' | 'rejected' | 'inconclusive';

export interface Hypothesis {
  id: number;
  round: number;
  statement: string;
  test: string;
  status: HypothesisStatus;
  author: 'agent' | 'reviewer';
  evidence?: string;
  findings?: string;
  error?: string;
}

export interface Baseline {
  dropFound: boolean;
  campaignId?: string;
  compareWith: string[];
  summary: string;
}

export interface InvestigationToolCall {
  name: string;
  input: unknown;
  output: string;
  isError: boolean;
  durationMs: number;
  attempts: number;
  /** The hypothesis tested; 0 = measuring the drop. */
  hypothesis: number;
}

export interface InvestigationView {
  investigationId: string;
  question: string;
  status: 'waiting_for_review' | 'done' | 'stopped';
  baseline?: Baseline;
  hypotheses: Hypothesis[];
  report: string;
  toolCalls: InvestigationToolCall[];
  modelCalls: number;
  rounds: number;
  stoppedAt?: string;
  error?: string;
  temporaryErrors: number;
}

/** The reviewer's decision: the hypotheses to test (with an id = a proposed one). */
export interface ReviewDecision {
  hypotheses: { id?: number; statement: string; test: string }[];
}

/** Limits the server checks (same as the backend). */
export const MAX_HYPOTHESES = 5;
export const MAX_STATEMENT = 400;
export const MAX_TEST = 800;

const headers = (clientId: string, role: Role) => ({
  headers: { 'x-client-id': clientId, 'x-role': role },
});
const base = '/langgraph-investigation/investigations';

export const startInvestigation = (question: string, clientId: string, role: Role) =>
  api.post<InvestigationView>(base, { question }, headers(clientId, role)).then((r) => r.data);

export const reviewInvestigation = (
  id: string,
  decision: ReviewDecision,
  clientId: string,
  role: Role,
) =>
  api
    .post<InvestigationView>(`${base}/${id}/review`, decision, headers(clientId, role))
    .then((r) => r.data);

export const resumeInvestigation = (id: string, clientId: string, role: Role) =>
  api
    .post<InvestigationView>(`${base}/${id}/resume`, {}, headers(clientId, role))
    .then((r) => r.data);

export const getInvestigation = (id: string, clientId: string, role: Role) =>
  api.get<InvestigationView>(`${base}/${id}`, headers(clientId, role)).then((r) => r.data);
