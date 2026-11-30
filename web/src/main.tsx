/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import './styles/tokens.css';
import './styles/app.css';
import App, { queueImport } from './App.tsx';
import { watchInstallPrompt } from './installPrompt.ts';

// Before the first render: the browser can offer installation at any moment.
watchInstallPrompt();

// "Open with Design Curation" in Finder (manifest file_handlers) delivers files through the launch queue.
type LaunchParams = { files: readonly FileSystemFileHandle[] };
type LaunchQueue = { setConsumer: (consumer: (params: LaunchParams) => void) => void };

const launchQueue = (window as Window & { launchQueue?: LaunchQueue }).launchQueue;
launchQueue?.setConsumer(async params => {
  if (!params.files.length) return;
  const files = await Promise.all(params.files.map(handle => handle.getFile()));
  queueImport({ files });
});

// Only built copies get a service worker; in `vite` dev it would serve stale code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(error => console.error('Service worker registration failed:', error));
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
