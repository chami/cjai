import Layout from '@/components/Layout';
import AskData from '@/pages/AskData';
import AskDocuments from '@/pages/AskDocuments';
import AskLangChain from '@/pages/AskLangChain';
import Assistant from '@/pages/Assistant';
import AssistantApproval from '@/pages/AssistantApproval';
import AssistantInvestigation from '@/pages/AssistantInvestigation';
import AssistantLangChain from '@/pages/AssistantLangChain';
import AssistantLangGraph from '@/pages/AssistantLangGraph';
import AssistantMemory from '@/pages/AssistantMemory';
import AssistantPlanner from '@/pages/AssistantPlanner';
import AssistantRecovery from '@/pages/AssistantRecovery';
import Chat from '@/pages/Chat';
import Logs from '@/pages/Logs';
import UploadDocuments from '@/pages/UploadDocuments';
import { createBrowserRouter } from 'react-router-dom';

export const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <Chat /> },
      { path: '/documents/upload', element: <UploadDocuments /> },
      { path: '/documents/ask', element: <AskDocuments /> },
      { path: '/documents/ask-langchain', element: <AskLangChain /> },
      { path: '/data/ask', element: <AskData /> },
      { path: '/assistant', element: <Assistant /> },
      { path: '/assistant-langchain', element: <AssistantLangChain /> },
      { path: '/assistant-langgraph', element: <AssistantLangGraph /> },
      { path: '/assistant-memory', element: <AssistantMemory /> },
      { path: '/assistant-approval', element: <AssistantApproval /> },
      { path: '/assistant-planner', element: <AssistantPlanner /> },
      { path: '/assistant-recovery', element: <AssistantRecovery /> },
      { path: '/assistant-investigation', element: <AssistantInvestigation /> },
      { path: '/logs', element: <Logs /> },
    ],
  },
]);
