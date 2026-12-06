import Layout from '@/components/Layout';
import Chat from '@/pages/Chat';
import UploadDocuments from '@/pages/UploadDocuments';
import { createBrowserRouter } from 'react-router-dom';

export const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <Chat /> },
      { path: '/documents/upload', element: <UploadDocuments /> },
    ],
  },
]);
