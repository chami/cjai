import { api } from '@/services/api';
import { AskAnswer, AskFilter, HistoryMessage } from '@/services/documents';

export interface LangChainAnswer extends AskAnswer {
  /** The standalone query the chain used for retrieval. */
  query: string;
}

export const askLangChain = (
  question: string,
  history: HistoryMessage[] = [],
  filter?: AskFilter,
) => api.post<LangChainAnswer>('/langchain/ask', { question, history, filter }).then((r) => r.data);
