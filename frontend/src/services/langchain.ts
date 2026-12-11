import { api } from '@/services/api';
import { AskAnswer, HistoryMessage } from '@/services/documents';

export interface LangChainAnswer extends AskAnswer {
  /** The standalone query the chain used for retrieval. */
  query: string;
}

export const askLangChain = (question: string, history: HistoryMessage[] = []) =>
  api.post<LangChainAnswer>('/langchain/ask', { question, history }).then((r) => r.data);
