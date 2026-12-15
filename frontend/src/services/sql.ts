import { api } from '@/services/api';

export interface SqlClient {
  id: string;
  name: string;
}

export interface SqlAnswer {
  question: string;
  clientId: string;
  status: 'answered' | 'cannot_answer' | 'failed';
  sql?: string;
  explanation?: string;
  reason?: string;
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  attempts: number;
}

export const getSqlClients = () => api.get<SqlClient[]>('/sql/clients').then((r) => r.data);

/** clientId stands in for the signed-in user's organisation until there is a login. */
export const askData = (question: string, clientId: string) =>
  api
    .post<SqlAnswer>('/sql/ask', { question }, { headers: { 'x-client-id': clientId } })
    .then((r) => r.data);
