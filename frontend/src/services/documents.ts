import { api } from '@/services/api';

export interface DocumentSummary {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  status: 'processed' | 'failed';
  error?: string;
  charCount: number;
  wordCount: number;
  chunkCount: number;
  embeddingModel?: string;
  chunkStrategy?: 'sections' | 'sentences';
  preview: string;
  uploadedAt: string;
}

export const listDocuments = () => api.get<DocumentSummary[]>('/documents').then((r) => r.data);

export interface ModelOption {
  id: string;
  provider: 'ollama' | 'voyage';
  name: string;
}

export interface EmbeddingModels {
  models: ModelOption[];
  default: string;
  errors: string[];
}

export const listModels = () => api.get<EmbeddingModels>('/documents/models').then((r) => r.data);

export const uploadDocument = ({ file, model }: { file: File; model?: string }) => {
  const form = new FormData();
  if (model) form.append('model', model);
  form.append('file', file);
  return api.post<DocumentSummary>('/documents/upload', form).then((r) => r.data);
};

export const deleteDocument = (id: string) => api.delete(`/documents/${id}`).then(() => undefined);

export interface AskSource {
  index: number;
  cited: boolean;
  document: string;
  section?: string;
  score: number;
  snippet: string;
}

export interface AskAnswer {
  answer: string;
  sources: AskSource[];
}

export interface HistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Narrows a search. Different fields are ANDed, values within a field are ORed. */
export interface AskFilter {
  documentIds?: string[];
  participantIds?: string[];
  assessments?: string[];
  sections?: string[];
}

export interface FilterOptions {
  documents: { id: string; name: string }[];
  participants: { id: string; name: string }[];
  assessments: string[];
  sections: string[];
}

export const getFilterOptions = () =>
  api.get<FilterOptions>('/documents/filters').then((r) => r.data);

export const askDocuments = (
  question: string,
  history: HistoryMessage[] = [],
  filter?: AskFilter,
) => api.post<AskAnswer>('/documents/ask', { question, history, filter }).then((r) => r.data);
