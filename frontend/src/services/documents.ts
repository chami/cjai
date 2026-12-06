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
  preview: string;
  uploadedAt: string;
}

export const listDocuments = () => api.get<DocumentSummary[]>('/documents').then((r) => r.data);

export const uploadDocument = (file: File) => {
  const form = new FormData();
  form.append('file', file);
  return api.post<DocumentSummary>('/documents/upload', form).then((r) => r.data);
};

export const deleteDocument = (id: string) => api.delete(`/documents/${id}`).then(() => undefined);
