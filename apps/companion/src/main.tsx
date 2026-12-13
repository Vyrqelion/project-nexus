import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Component, StrictMode, useEffect, type ErrorInfo, type ReactNode } from 'react';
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

interface BoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[NEXUS Companion] Uncaught React error:', error, info.componentStack);
  }

  override render() {
    if (this.state.error) {
      return (
        <div
          style={{
            height: '100vh',
            width: '100vw',
            background: '#07080B',
            color: '#F3F4F6',
            padding: 32,
            fontFamily: 'monospace',
            overflow: 'auto',
          }}
        >
          <h2 style={{ color: '#FCA5A5', marginBottom: 12 }}>NEXUS Companion Runtime Error</h2>
          <pre style={{ whiteSpace: 'pre-wrap', color: '#E5E7EB', fontSize: 13 }}>
            {this.state.error.stack || this.state.error.message}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

function showFatalError(label: string, err: unknown) {
  const rootEl = document.getElementById('root');
  if (!rootEl || rootEl.childElementCount > 0) return;
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  rootEl.innerHTML = `<div style="padding:28px;color:#fca5a5;font-family:monospace;white-space:pre-wrap;"><b>${label}</b>\n\n${msg}</div>`;
}

window.addEventListener('error', (event) => {
  showFatalError('NEXUS Companion Startup Error', event.error ?? event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  showFatalError('NEXUS Companion Unhandled Promise Rejection', event.reason);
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
      <RootErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <RootRouter />
        </QueryClientProvider>
      </RootErrorBoundary>
    </StrictMode>,
  );
}
