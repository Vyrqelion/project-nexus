import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { useCompanionStore } from './db/bootstrap';
import './styles/tokens.css';
import { CommandOverlay } from './windows/CommandOverlay';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: false,
    },
  },
});

function RootRouter() {
  const bootstrap = useCompanionStore((s) => s.bootstrap);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const params = new URLSearchParams(window.location.search);
  const isCommandWindow = params.get('window') === 'command';

  return isCommandWindow ? <CommandOverlay /> : <App />;
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RootRouter />
      </QueryClientProvider>
    </StrictMode>,
  );
}
