import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import DownloadNotice from '../shared/DownloadNotice';
import PostPage from './PostPage';
import './post.css';
import { applyInitialPostTheme } from './usePostTheme';

applyInitialPostTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <PostPage />
    <DownloadNotice />
  </QueryClientProvider>,
);
