import Layout from '@/components/Layout';
import AskData from '@/pages/AskData';
import Assistant from '@/pages/Assistant';
import AskDocuments from '@/pages/AskDocuments';
import AskLangChain from '@/pages/AskLangChain';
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
      { path: '/logs', element: <Logs /> },
    ],
  },
]);
