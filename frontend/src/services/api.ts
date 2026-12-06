import { env } from '@/config/env';
import axios from 'axios';

export const api = axios.create({ baseURL: env.apiBaseUrl });

export interface HealthResponse {
  status: string;
  timestamp: string;
}

export const getHealth = () => api.get<HealthResponse>('/health').then((r) => r.data);
