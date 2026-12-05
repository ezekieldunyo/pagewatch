import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router';
import { ApiRequestError } from './api';
import { AuthProvider, useAuth } from './auth';
import { Layout } from './components/Layout';
import { EmptyState, Loading } from './components/ui';
import './index.css';
import { ChangePage } from './pages/ChangePage';
import { DestinationsPage } from './pages/DestinationsPage';
import { LoginPage } from './pages/LoginPage';
import { WatchDetailPage } from './pages/WatchDetailPage';
import { WatchesPage } from './pages/WatchesPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Don't retry 4xx answers (not found, unauthorized): they won't change.
      retry: (count, err) => !(err instanceof ApiRequestError && err.status < 500) && count < 2,
    },
  },
});

function NotFound() {
  return (
    <EmptyState title="Page not found">
      <Link to="/" className="underline">
        Back to your watches
      </Link>
    </EmptyState>
  );
}

function App() {
  const { state } = useAuth();
  if (state === 'checking') return <Loading label="Starting…" />;
  if (state === 'anonymous') return <LoginPage />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<WatchesPage />} />
        <Route path="watches/:id" element={<WatchDetailPage />} />
        <Route path="changes/:id" element={<ChangePage />} />
        <Route path="destinations" element={<DestinationsPage />} />
        {/* The sign-in form shows on any URL while signed out; once signed in, /login goes home. */}
        <Route path="login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
