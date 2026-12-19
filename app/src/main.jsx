import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/plus-jakarta-sans';
import './styles.css';
import App from './App.jsx';
import { ErrorBoundary } from './ui/ErrorBoundary.jsx';
import { initWasm } from './lib/wasm.js';

const rootEl = document.getElementById('root');

// Boot the compiled Rust WASM core before first render so all engine calls are
// hot and synchronous from frame 0.
initWasm()
  .then(() => {
    createRoot(rootEl).render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>
    );
  })
  .catch((err) => {
    if (rootEl) {
      rootEl.innerHTML = `<div style="padding:24px;font-family:system-ui,sans-serif;max-width:480px;margin:48px auto">
        <h1 style="font-size:18px;font-weight:700;margin:0 0 8px">Unable to start BudgetFlow</h1>
        <p style="font-size:14px;opacity:.75;margin:0">${String(err?.message || err)}</p>
      </div>`;
    }
  });

// Offline support. The worker only exists in the production build.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
